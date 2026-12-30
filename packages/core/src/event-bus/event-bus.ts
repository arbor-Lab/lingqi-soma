/**
 * In-memory event bus (RFC-0001 v2 Section 5.2 #2; no persistent replay).
 * Supports priority ordering (higher priority runs first) and interceptor
 * `{ handled: true }` to block subsequent default consumers (preventing
 * double-replies with command plugins).
 */

import {
  validateEvent,
  type EventEnvelope,
  type ValidationError,
} from '@companionbot/protocol';
import type { Logger } from '../config/secrets.js';

export interface HandlerOutcome {
  handled?: boolean;
}

export type EventHandler = (
  event: EventEnvelope,
) => void | HandlerOutcome | Promise<void | HandlerOutcome>;

export interface SubscribeOptions {
  /** Higher numeric priority runs earlier (default: 0). */
  priority?: number;
  /** Default consumers (e.g. Brain) are skipped if an earlier handler returned `{ handled: true }`. */
  isDefault?: boolean;
  /** Optional label for diagnostics. */
  id?: string;
}

interface Subscription {
  seq: number;
  pattern: string;
  priority: number;
  isDefault: boolean;
  id?: string;
  handler: EventHandler;
}

export type PublishResult =
  | {
      ok: true;
      eventId: string;
      handled: boolean;
      deliveredCount: number;
      skippedDefaultCount: number;
      handlerErrors: Array<{ subscriberId: string; message: string }>;
    }
  | {
      ok: false;
      errors: ValidationError[];
    };

function matchesPattern(pattern: string, eventType: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1); // keep trailing dot
    return eventType.startsWith(prefix);
  }
  return pattern === eventType;
}

export class EventBus {
  private subscriptions: Subscription[] = [];
  private nextSeq = 1;
  private readonly logger?: Logger;

  constructor(options?: { logger?: Logger }) {
    this.logger = options?.logger;
  }

  subscribe(pattern: string, handler: EventHandler, options?: SubscribeOptions): () => void {
    const sub: Subscription = {
      seq: this.nextSeq++,
      pattern,
      priority: options?.priority ?? 0,
      isDefault: options?.isDefault ?? false,
      id: options?.id,
      handler,
    };
    this.subscriptions.push(sub);
    this.subscriptions.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.seq - b.seq;
    });

    return () => {
      this.subscriptions = this.subscriptions.filter((item) => item.seq !== sub.seq);
    };
  }

  async publish(rawEvent: unknown): Promise<PublishResult> {
    const validated = validateEvent(rawEvent);
    if (!validated.ok) {
      return { ok: false, errors: validated.errors };
    }

    const event = validated.value;
    // Snapshot subscriptions so unsubscribe during dispatch is safe.
    const targets = this.subscriptions.filter((s) => matchesPattern(s.pattern, event.type));

    let handled = false;
    let deliveredCount = 0;
    let skippedDefaultCount = 0;
    const handlerErrors: Array<{ subscriberId: string; message: string }> = [];

    for (const sub of targets) {
      if (handled && sub.isDefault) {
        skippedDefaultCount += 1;
        continue;
      }
      try {
        const result = await sub.handler(event);
        deliveredCount += 1;
        if (result && typeof result === 'object' && result.handled === true) {
          handled = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const label = sub.id ?? `sub#${sub.seq}`;
        handlerErrors.push({ subscriberId: label, message: msg });
        this.logger?.error(`EventBus handler "${label}" failed for ${event.type}`, err);
      }
    }

    return {
      ok: true,
      eventId: event.eventId,
      handled,
      deliveredCount,
      skippedDefaultCount,
      handlerErrors,
    };
  }
}
