/**
 * Cross-channel session manager with serial turn queue and model-switch rotation
 * (RFC-0001 v2 Section 5.4; aligns with dsh-pet/lib/state.js & lib/model.js).
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ChatMessage } from '../brain/openai-client.js';

export interface ModelPin {
  provider: string;
  model: string;
  sessionId: string;
  at: string;
}

export interface SessionStateData {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  rotatedAt?: string;
  modelPin?: ModelPin;
}

export interface SessionManagerOptions {
  dataDir: string;
  maxMessages?: number;
  mergeAcrossChannels?: boolean;
}

function makeSessionId(): string {
  return `sess_${randomBytes(8).toString('hex')}`;
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8' });
  renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SessionManager {
  private readonly statePath: string;
  private readonly sessionsDir: string;
  private readonly maxMessages: number;
  private readonly mergeAcrossChannels: boolean;
  private state: SessionStateData;
  private messages: ChatMessage[];
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(options: SessionManagerOptions) {
    this.statePath = join(options.dataDir, 'core', 'state.json');
    this.sessionsDir = join(options.dataDir, 'core', 'sessions');
    this.maxMessages = Math.max(2, options.maxMessages ?? 60);
    this.mergeAcrossChannels = options.mergeAcrossChannels ?? true;

    const now = new Date().toISOString();
    const loaded = readJsonSafe<Partial<SessionStateData> | null>(this.statePath, null);
    this.state = {
      sessionId:
        typeof loaded?.sessionId === 'string' && loaded.sessionId.trim()
          ? loaded.sessionId.trim()
          : makeSessionId(),
      createdAt: typeof loaded?.createdAt === 'string' ? loaded.createdAt : now,
      updatedAt: typeof loaded?.updatedAt === 'string' ? loaded.updatedAt : now,
      ...(typeof loaded?.rotatedAt === 'string' ? { rotatedAt: loaded.rotatedAt } : {}),
      ...(loaded?.modelPin ? { modelPin: loaded.modelPin } : {}),
    };
    if (!existsSync(this.statePath)) {
      this.saveState();
    }
    this.messages = this.loadMessages(this.state.sessionId);
  }

  private sessionFile(sessionId: string): string {
    return join(this.sessionsDir, `${sessionId}.json`);
  }

  private saveState(): void {
    this.state.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.statePath, this.state);
  }

  private loadMessages(sessionId: string): ChatMessage[] {
    const raw = readJsonSafe<unknown>(this.sessionFile(sessionId), []);
    return Array.isArray(raw) ? (raw as ChatMessage[]) : [];
  }

  private saveMessages(): void {
    const trimmed =
      this.messages.length > this.maxMessages
        ? this.messages.slice(this.messages.length - this.maxMessages)
        : this.messages;
    this.messages = trimmed;
    writeJsonAtomic(this.sessionFile(this.state.sessionId), this.messages);
  }

  getSessionId(): string {
    return this.state.sessionId;
  }

  getState(): SessionStateData {
    return { ...this.state };
  }

  /**
   * Computes the merge key for routing incoming channel events:
   * default merges all channels for the same persona into one shared session.
   */
  resolveMergeKey(channelId: string, conversationId: string, personaId = 'default'): string {
    if (this.mergeAcrossChannels) {
      return `persona:${personaId}`;
    }
    return `persona:${personaId}::${channelId}::${conversationId}`;
  }

  /** Serializes async tasks for the same session key so turns never interleave. */
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);
    return run;
  }

  /** Rotates session if active provider/model changed since last turn. */
  alignModel(provider: string, model: string): { rotated: boolean; sessionId: string } {
    const pin = this.state.modelPin;
    const same = Boolean(pin && pin.provider === provider && pin.model === model);
    if (!same) {
      const rotated = Boolean(pin || this.messages.length > 0);
      if (rotated) {
        this.resetSession();
      }
      this.state.modelPin = {
        provider,
        model,
        sessionId: this.state.sessionId,
        at: new Date().toISOString(),
      };
      this.saveState();
      return { rotated, sessionId: this.state.sessionId };
    }
    return { rotated: false, sessionId: this.state.sessionId };
  }

  resetSession(nextId?: string): string {
    const trimmed = typeof nextId === 'string' ? nextId.trim() : '';
    this.state.sessionId = /^[A-Za-z0-9._-]{1,128}$/.test(trimmed) ? trimmed : makeSessionId();
    this.state.rotatedAt = new Date().toISOString();
    this.messages = [];
    this.saveState();
    this.saveMessages();
    return this.state.sessionId;
  }

  clearMessages(): void {
    this.messages = [];
    this.saveMessages();
  }

  appendMessages(msgs: ChatMessage[]): void {
    if (msgs.length === 0) return;
    this.messages.push(...msgs);
    this.saveMessages();
  }

  getMessages(limit?: number): ChatMessage[] {
    if (typeof limit === 'number' && limit > 0 && this.messages.length > limit) {
      return this.messages.slice(this.messages.length - limit);
    }
    return [...this.messages];
  }
}
