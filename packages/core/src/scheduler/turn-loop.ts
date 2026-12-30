/**
 * Multi-step tool-calling turn loop (RFC-0001 v2 Section 9.6).
 * Brain proposes tool calls -> PolicyEngine checks permissions/scope/quota/approval ->
 * tool executes -> result is fed back as a 'tool' message -> repeat until final answer
 * or maxSteps/timeout limit.
 */

import type { ApprovalPolicy, PermissionId, ProviderRole } from '@companionbot/protocol';
import type { BrainRouter } from '../brain/router.js';
import type { ChatMessage, ToolDefinition } from '../brain/openai-client.js';
import type { PermissionScope, PolicyEngine } from '../policy/policy-engine.js';

export interface TurnTool {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  pluginId: string;
  permissionId: PermissionId;
  manifestPolicy?: ApprovalPolicy;
  userPolicy?: ApprovalPolicy;
  scope?: PermissionScope;
  dailyQuota?: number;
  extractTarget?: (args: Record<string, unknown>) => string | undefined;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface TurnToolTrace {
  step: number;
  callId: string;
  name: string;
  status: 'succeeded' | 'failed' | 'rejected';
  output: string;
  durationMs: number;
}

export interface RunTurnOptions {
  router: BrainRouter;
  policyEngine: PolicyEngine;
  messages: ChatMessage[];
  tools?: TurnTool[];
  role?: ProviderRole;
  stream?: boolean;
  maxTokens?: number;
  maxSteps?: number;
  totalTimeoutMs?: number;
  onDelta?: (deltaText: string) => void;
}

export interface RunTurnResult {
  status: 'completed' | 'max_steps_exceeded' | 'timeout';
  reply: string;
  steps: number;
  toolTraces: TurnToolTrace[];
  messages: ChatMessage[];
  llmRttMs: number;
  toolExecMs: number;
  approvalWaitMs: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export async function runTurnLoop(options: RunTurnOptions): Promise<RunTurnResult> {
  const role = options.role ?? 'main';
  const maxSteps = Math.max(1, options.maxSteps ?? 6);
  const totalTimeoutMs = options.totalTimeoutMs ?? 30000;
  const deadline = Date.now() + totalTimeoutMs;

  const toolMap = new Map<string, TurnTool>();
  const toolDefs: ToolDefinition[] = [];
  for (const t of options.tools ?? []) {
    toolMap.set(t.name, t);
    toolDefs.push({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    });
  }

  const history: ChatMessage[] = [...options.messages];
  const toolTraces: TurnToolTrace[] = [];
  let llmRttMs = 0;
  let toolExecMs = 0;
  let approvalWaitMs = 0;
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  for (let step = 1; step <= maxSteps; step++) {
    if (Date.now() > deadline) {
      return {
        status: 'timeout',
        reply: '',
        steps: step - 1,
        toolTraces,
        messages: history,
        llmRttMs,
        toolExecMs,
        approvalWaitMs,
        usage,
      };
    }

    const llmStart = Date.now();
    const response = await options.router.complete(
      role,
      {
        messages: history,
        tools: toolDefs.length > 0 ? toolDefs : undefined,
        stream: options.stream,
        ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
      },
      options.onDelta,
    );
    llmRttMs += response.llmRttMs ?? Date.now() - llmStart;
    if (response.usage) {
      usage.promptTokens += response.usage.promptTokens ?? 0;
      usage.completionTokens += response.usage.completionTokens ?? 0;
      usage.totalTokens += response.usage.totalTokens ?? 0;
    }

    if (response.toolCalls.length === 0) {
      history.push({ role: 'assistant', content: response.content });
      return {
        status: 'completed',
        reply: response.content,
        steps: step,
        toolTraces,
        messages: history,
        llmRttMs,
        toolExecMs,
        approvalWaitMs,
        usage,
      };
    }

    history.push({
      role: 'assistant',
      content: response.content || null,
      tool_calls: response.toolCalls,
    });

    for (const tc of response.toolCalls) {
      const started = Date.now();
      const tool = toolMap.get(tc.function.name);
      if (!tool) {
        const out = JSON.stringify({ status: 'rejected', error: `unknown tool "${tc.function.name}"` });
        toolTraces.push({
          step,
          callId: tc.id,
          name: tc.function.name,
          status: 'rejected',
          output: out,
          durationMs: Date.now() - started,
        });
        history.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: out });
        continue;
      }

      let parsedArgs: Record<string, unknown> = {};
      try {
        const raw = JSON.parse(tc.function.arguments || '{}') as unknown;
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
          parsedArgs = raw as Record<string, unknown>;
        }
      } catch {
        const out = JSON.stringify({ status: 'failed', error: 'invalid JSON tool arguments' });
        toolTraces.push({
          step,
          callId: tc.id,
          name: tc.function.name,
          status: 'failed',
          output: out,
          durationMs: Date.now() - started,
        });
        history.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: out });
        continue;
      }

      const evalStart = Date.now();
      const decision = await options.policyEngine.evaluate({
        pluginId: tool.pluginId,
        feature: tool.name,
        permissionId: tool.permissionId,
        reason: `brain requested tool "${tool.name}"`,
        target: tool.extractTarget ? tool.extractTarget(parsedArgs) : undefined,
        paramsSummary: tc.function.arguments || '{}',
        manifestPolicy: tool.manifestPolicy,
        userPolicy: tool.userPolicy,
        scope: tool.scope,
        dailyQuota: tool.dailyQuota,
      });
      if (decision.allowed && decision.approvalId) {
        approvalWaitMs += Date.now() - evalStart;
      }

      if (!decision.allowed) {
        const out = JSON.stringify({
          status: 'rejected',
          code: decision.code,
          reason: decision.reason,
        });
        toolTraces.push({
          step,
          callId: tc.id,
          name: tc.function.name,
          status: 'rejected',
          output: out,
          durationMs: Date.now() - started,
        });
        history.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: out });
        continue;
      }

      const execStart = Date.now();
      try {
        const result = await tool.execute(parsedArgs);
        toolExecMs += Date.now() - execStart;
        const serialized = typeof result === 'string' ? result : JSON.stringify(result);
        toolTraces.push({
          step,
          callId: tc.id,
          name: tc.function.name,
          status: 'succeeded',
          output: serialized,
          durationMs: Date.now() - started,
        });
        history.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.function.name,
          content: serialized,
        });
      } catch (err) {
        toolExecMs += Date.now() - execStart;
        const out = JSON.stringify({
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
        toolTraces.push({
          step,
          callId: tc.id,
          name: tc.function.name,
          status: 'failed',
          output: out,
          durationMs: Date.now() - started,
        });
        history.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: out });
      }
    }
  }

  return {
    status: 'max_steps_exceeded',
    reply: '',
    steps: maxSteps,
    toolTraces,
    messages: history,
    llmRttMs,
    toolExecMs,
    approvalWaitMs,
    usage,
  };
}
