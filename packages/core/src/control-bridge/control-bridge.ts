/**
 * Control-plane shadow HTTP bridge (bound strictly to 127.0.0.1, default port 6711).
 * Exposes core compatibility routes (/health, /state, /reload-persona, /reset-session,
 * /chat/send, /chat/state, /chat/approve, /chat/policy, /chat/clear) using native node:http.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ApprovalPolicy } from '@companionbot/protocol';
import type { BrainRouter } from '../brain/router.js';
import type { ChatMessage } from '../brain/openai-client.js';
import {
  ContextAssembler,
  loadPersonaFromFiles,
  type ContextSource,
  type PersonaPack,
} from '../context/index.js';
import type { EventBus } from '../event-bus/event-bus.js';
import { createReplyPipeline } from '../pipeline/reply-pipeline.js';
import { PolicyEngine, type PendingApproval } from '../policy/policy-engine.js';
import { runTurnLoop, type TurnTool, type TurnToolTrace } from '../scheduler/turn-loop.js';
import type { SessionManager } from '../session/session-manager.js';

export type PanelPolicy = 'approve' | 'readonly' | 'disabled';
const VALID_PANEL_POLICIES: ReadonlySet<string> = new Set(['approve', 'readonly', 'disabled']);

export interface PanelTurnMetrics {
  totalMs: number;
  llmRttMs: number;
  toolExecMs: number;
  approvalWaitMs: number;
  coreOverheadMs: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface PanelTurnState {
  id: string;
  status: 'queued' | 'running' | 'waiting_approval' | 'done' | 'error';
  userText: string;
  reply?: string;
  bubbles?: string[];
  error?: string;
  toolTraces: TurnToolTrace[];
  pendingApproval: PendingApproval | null;
  metrics?: PanelTurnMetrics;
  startedAt: string;
  finishedAt?: string;
}

export interface ControlBridgeOptions {
  /** Shadow port; defaults to 6711 (never 8123 or 6710). */
  port?: number;
  router: BrainRouter;
  sessionManager: SessionManager;
  policyEngine?: PolicyEngine;
  contextAssembler?: ContextAssembler;
  contextSources?: () => ContextSource[];
  eventBus?: EventBus;
  personaPath?: string;
  personaExamplesPath?: string;
  initialPersona?: PersonaPack;
  tools?: () => TurnTool[];
  maxSteps?: number;
  maxTokens?: number;
}

const MAX_BODY_BYTES = 1 << 20;

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    let size = 0;
    const chunks: string[] = [];
    req.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
      size += text.length;
      if (size > MAX_BODY_BYTES) {
        rejectPromise(new Error('request body too large'));
        return;
      }
      chunks.push(text);
    });
    req.on('end', () => {
      const raw = chunks.join('').trim();
      if (!raw) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        resolvePromise(
          typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch {
        rejectPromise(new Error('invalid JSON body'));
      }
    });
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export class ControlBridgeServer {
  private readonly host = '127.0.0.1';
  private port: number;
  private readonly router: BrainRouter;
  private readonly sessionManager: SessionManager;
  private readonly policyEngine: PolicyEngine;
  private readonly contextAssembler: ContextAssembler;
  private readonly getContextSources: () => ContextSource[];
  private readonly eventBus?: EventBus;
  private readonly personaPath?: string;
  private readonly personaExamplesPath?: string;
  private readonly getTools: () => TurnTool[];
  private readonly maxSteps: number;
  private readonly maxTokens?: number;
  private readonly processReply = createReplyPipeline({ humanize: () => ({ enabled: false }) });

  private server: Server | null = null;
  private persona: PersonaPack | undefined;
  private panelPolicy: PanelPolicy = 'approve';
  private activeTurn: PanelTurnState | null = null;
  private turnSeq = 1;

  constructor(options: ControlBridgeOptions) {
    this.port = options.port ?? 6711;
    this.router = options.router;
    this.sessionManager = options.sessionManager;
    this.contextAssembler = options.contextAssembler ?? new ContextAssembler();
    this.getContextSources = options.contextSources ?? (() => []);
    this.eventBus = options.eventBus;
    this.personaPath = options.personaPath;
    this.personaExamplesPath = options.personaExamplesPath;
    this.getTools = options.tools ?? (() => []);
    this.maxSteps = options.maxSteps ?? 6;
    this.maxTokens = options.maxTokens;
    this.persona = options.initialPersona;

    if (!this.persona && this.personaPath) {
      this.persona = loadPersonaFromFiles({
        personaPath: this.personaPath,
        examplesPath: this.personaExamplesPath,
      });
    }

    this.policyEngine =
      options.policyEngine ??
      new PolicyEngine({
        onApprovalRequired: (pending) => {
          if (this.activeTurn) {
            this.activeTurn.status = 'waiting_approval';
            this.activeTurn.pendingApproval = pending;
          }
        },
      });
  }

  getPort(): number {
    return this.port;
  }

  getPolicyEngine(): PolicyEngine {
    return this.policyEngine;
  }

  reloadPersona(): { ok: true; chars: number; hasExamples: boolean } {
    if (this.personaPath) {
      this.persona = loadPersonaFromFiles({
        personaPath: this.personaPath,
        examplesPath: this.personaExamplesPath,
      });
    }
    return {
      ok: true,
      chars: this.persona?.identity.length ?? 0,
      hasExamples: Boolean(this.persona?.examples && this.persona.examples.length > 0),
    };
  }

  private effectiveToolsForPanel(): TurnTool[] {
    if (this.panelPolicy === 'disabled') return [];
    const baseTools = this.getTools();
    if (this.panelPolicy === 'readonly') {
      return baseTools.map((t) => ({
        ...t,
        userPolicy: t.manifestPolicy === 'auto-allow' ? ('auto-allow' as ApprovalPolicy) : 'deny',
      }));
    }
    return baseTools;
  }

  private startPanelTurn(text: string): PanelTurnState {
    if (
      this.activeTurn &&
      (this.activeTurn.status === 'queued' ||
        this.activeTurn.status === 'running' ||
        this.activeTurn.status === 'waiting_approval')
    ) {
      throw new Error('another chat turn is already in progress');
    }

    const turn: PanelTurnState = {
      id: `turn_${this.turnSeq++}`,
      status: 'queued',
      userText: text,
      toolTraces: [],
      pendingApproval: null,
      startedAt: new Date().toISOString(),
    };
    this.activeTurn = turn;

    const mergeKey = this.sessionManager.resolveMergeKey('panel', 'local');
    void this.sessionManager.enqueue(mergeKey, async () => {
      const turnStart = Date.now();
      turn.status = 'running';
      try {
        // Optional EventBus interceptor check (handled: true prevents Brain double-reply)
        if (this.eventBus) {
          const pub = await this.eventBus.publish({
            eventId: `evt_${turn.id}`,
            type: 'channel.message.received',
            source: 'core.panel',
            timestamp: new Date().toISOString(),
            correlationId: this.sessionManager.getSessionId(),
            payload: {
              channelId: 'core.panel',
              conversationId: 'local',
              sender: { id: 'owner', displayName: 'Owner', isSelf: false },
              parts: [{ kind: 'text', text }],
              replyTo: null,
              platformMeta: {},
            },
          });
          if (pub.ok && pub.handled) {
            const totalMs = Date.now() - turnStart;
            turn.reply = '';
            turn.bubbles = [];
            turn.metrics = {
              totalMs,
              llmRttMs: 0,
              toolExecMs: 0,
              approvalWaitMs: 0,
              coreOverheadMs: totalMs,
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            };
            turn.status = 'done';
            turn.finishedAt = new Date().toISOString();
            return;
          }
        }

        const assembled = await this.contextAssembler.assemble({
          persona: this.persona,
          sources: this.getContextSources(),
          conversationId: this.sessionManager.getSessionId(),
        });

        const messages: ChatMessage[] = [];
        if (assembled.systemPrompt) {
          messages.push({ role: 'system', content: assembled.systemPrompt });
        }
        messages.push(...this.sessionManager.getMessages());
        messages.push({ role: 'user', content: text });

        const result = await runTurnLoop({
          router: this.router,
          policyEngine: this.policyEngine,
          messages,
          tools: this.effectiveToolsForPanel(),
          role: 'main',
          maxSteps: this.maxSteps,
          maxTokens: this.maxTokens,
        });

        const totalMs = Date.now() - turnStart;
        const coreOverheadMs = Math.max(
          0,
          totalMs - result.llmRttMs - result.toolExecMs - result.approvalWaitMs,
        );
        turn.toolTraces = result.toolTraces;
        turn.pendingApproval = null;
        turn.reply = result.reply;
        turn.bubbles = this.processReply(result.reply).bubbles;
        turn.metrics = {
          totalMs,
          llmRttMs: result.llmRttMs,
          toolExecMs: result.toolExecMs,
          approvalWaitMs: result.approvalWaitMs,
          coreOverheadMs,
          usage: result.usage,
        };
        this.sessionManager.appendMessages([
          { role: 'user', content: text },
          { role: 'assistant', content: result.reply },
        ]);
        turn.status = 'done';
        turn.finishedAt = new Date().toISOString();
      } catch (err) {
        const totalMs = Date.now() - turnStart;
        turn.error = err instanceof Error ? err.message : String(err);
        turn.metrics = {
          totalMs,
          llmRttMs: 0,
          toolExecMs: 0,
          approvalWaitMs: 0,
          coreOverheadMs: totalMs,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        };
        turn.status = 'error';
        turn.pendingApproval = null;
        turn.finishedAt = new Date().toISOString();
      }
    });

    return turn;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];

    if (method === 'GET' && path === '/health') {
      return sendJson(res, 200, {
        ok: true,
        engine: 'core',
        port: this.port,
        sessionId: this.sessionManager.getSessionId(),
        modelConfigured: Boolean(this.router.getRoute('main')),
        panelPolicy: this.panelPolicy,
      });
    }

    if (method === 'GET' && path === '/state') {
      return sendJson(res, 200, {
        ok: true,
        engine: 'core',
        sessionId: this.sessionManager.getSessionId(),
        messageCount: this.sessionManager.getMessages().length,
        panelPolicy: this.panelPolicy,
        activeTurn: this.activeTurn,
        pendingApprovals: this.policyEngine.listPendingApprovals(),
        personaLoaded: Boolean(this.persona?.identity),
      });
    }

    if (method === 'POST' && path === '/reload-persona') {
      return sendJson(res, 200, this.reloadPersona());
    }

    if (method === 'POST' && path === '/reset-session') {
      const body = await readJsonBody(req);
      const nextId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
      const sessionId = this.sessionManager.resetSession(nextId);
      this.activeTurn = null;
      return sendJson(res, 200, { ok: true, sessionId });
    }

    if (method === 'GET' && path === '/chat/state') {
      return sendJson(res, 200, {
        ok: true,
        sessionId: this.sessionManager.getSessionId(),
        policy: this.panelPolicy,
        activeTurn: this.activeTurn,
        pendingApprovals: this.policyEngine.listPendingApprovals(),
        messages: this.sessionManager.getMessages(),
      });
    }

    if (method === 'POST' && path === '/chat/send') {
      const body = await readJsonBody(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        return sendJson(res, 400, { ok: false, error: 'text is required' });
      }
      try {
        const turn = this.startPanelTurn(text);
        return sendJson(res, 200, { ok: true, turn });
      } catch (err) {
        return sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (method === 'POST' && path === '/chat/approve') {
      const body = await readJsonBody(req);
      const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
      const approved = Boolean(body.approved);
      const note = typeof body.note === 'string' ? body.note : undefined;
      if (!approvalId) {
        return sendJson(res, 400, { ok: false, error: 'approvalId is required' });
      }
      const resolved = this.policyEngine.resolveApproval(approvalId, approved, note);
      if (resolved && this.activeTurn && this.activeTurn.pendingApproval?.approvalId === approvalId) {
        this.activeTurn.pendingApproval = null;
        this.activeTurn.status = 'running';
      }
      return sendJson(res, resolved ? 200 : 404, { ok: resolved, approvalId, approved });
    }

    if (method === 'POST' && path === '/chat/policy') {
      const body = await readJsonBody(req);
      const policy = typeof body.policy === 'string' ? body.policy.trim() : '';
      if (!VALID_PANEL_POLICIES.has(policy)) {
        return sendJson(res, 400, {
          ok: false,
          error: 'policy must be one of: approve, readonly, disabled',
        });
      }
      this.panelPolicy = policy as PanelPolicy;
      return sendJson(res, 200, { ok: true, policy: this.panelPolicy });
    }

    if (method === 'POST' && path === '/chat/clear') {
      this.sessionManager.clearMessages();
      this.activeTurn = null;
      return sendJson(res, 200, { ok: true, sessionId: this.sessionManager.getSessionId() });
    }

    return sendJson(res, 404, { ok: false, error: 'not found' });
  }

  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.port);
    this.server = createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    });
    return new Promise((resolvePromise, rejectPromise) => {
      this.server!.listen(this.port, this.host, () => {
        const addr = this.server?.address();
        if (addr && typeof addr !== 'string') {
          this.port = addr.port;
        }
        resolvePromise(this.port);
      });
      // Safety reject if listen fails synchronously or asynchronously
      void rejectPromise;
    });
  }

  stop(): Promise<void> {
    if (!this.server) return Promise.resolve();
    const srv = this.server;
    this.server = null;
    return new Promise((resolvePromise) => {
      srv.close(() => resolvePromise());
    });
  }
}
