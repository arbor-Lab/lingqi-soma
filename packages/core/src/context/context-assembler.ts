/**
 * ContextAssembler (RFC-0001 v2 Section 5.2 #5 & Section 9.4).
 *
 * Rules:
 *   1. Merge context-provider snippets in descending numeric `priority` order
 *      (higher priority number comes first).
 *   2. Truncate any snippet exceeding its declared `maxChars` and record a warning.
 *   3. Skip timed-out or failing providers without blocking reasoning.
 *   4. When total character budget `totalMaxChars` is exceeded, drop lower-priority
 *      snippets first.
 */

import type { ContextGetResult } from '@companionbot/protocol';
import type { FeatureRegistry } from '../registry/feature-registry.js';
import { renderPersonaPrompt, type PersonaPack } from './persona.js';

export interface ContextSource {
  pluginId: string;
  featureId: string;
  priority: number;
  maxChars: number;
  fetch: (conversationId?: string) => Promise<ContextGetResult>;
}

export interface AssembledSection {
  pluginId: string;
  featureId: string;
  priority: number;
  text: string;
  truncated: boolean;
}

export interface SkippedProvider {
  pluginId: string;
  featureId: string;
  reason: 'timeout' | 'error' | 'empty' | 'budget_exceeded';
  detail?: string;
}

export interface AssembleContextOptions {
  persona?: PersonaPack;
  sources: ContextSource[];
  conversationId?: string;
  providerTimeoutMs?: number;
  totalMaxChars?: number;
}

export interface AssembledContext {
  systemPrompt: string;
  sections: AssembledSection[];
  warnings: string[];
  skipped: SkippedProvider[];
}

export function sourcesFromRegistry(registry: FeatureRegistry): ContextSource[] {
  return registry.listContextProviders().map((entry) => ({
    pluginId: entry.pluginId,
    featureId: entry.feature.id,
    priority: entry.feature.priority ?? 0,
    maxChars: entry.feature.maxChars ?? 500,
    fetch: (conversationId?: string) =>
      entry.handlers.getContext(
        conversationId !== undefined
          ? { feature: entry.feature.id, conversationId }
          : { feature: entry.feature.id },
      ),
  }));
}

async function fetchWithTimeout(
  source: ContextSource,
  conversationId: string | undefined,
  timeoutMs: number,
): Promise<
  | { ok: true; text: string }
  | { ok: false; reason: 'timeout' | 'error'; detail: string }
> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
    });
    const res = await Promise.race([source.fetch(conversationId), timeoutPromise]);
    return { ok: true, text: typeof res?.text === 'string' ? res.text.trim() : '' };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const reason = detail.startsWith('timeout after ') ? 'timeout' : 'error';
    return { ok: false, reason, detail };
  } finally {
    clearTimeout(timer);
  }
}

export class ContextAssembler {
  async assemble(options: AssembleContextOptions): Promise<AssembledContext> {
    const timeoutMs = options.providerTimeoutMs ?? 1500;
    const totalMaxChars = options.totalMaxChars ?? 8000;

    // Sort by descending numeric priority (higher number = higher priority; RFC Section 9.4)
    const ordered = options.sources
      .map((source, index) => ({ source, index }))
      .sort((a, b) => {
        if (b.source.priority !== a.source.priority) {
          return b.source.priority - a.source.priority;
        }
        return a.index - b.index;
      })
      .map((item) => item.source);

    // Fetch concurrently so a slow/timed-out provider does not serialize others
    const settled = await Promise.all(
      ordered.map(async (source) => ({
        source,
        outcome: await fetchWithTimeout(source, options.conversationId, timeoutMs),
      })),
    );

    const sections: AssembledSection[] = [];
    const warnings: string[] = [];
    const skipped: SkippedProvider[] = [];

    const personaText = options.persona ? renderPersonaPrompt(options.persona) : '';
    let usedChars = personaText.length;

    for (const { source, outcome } of settled) {
      if (!outcome.ok) {
        skipped.push({
          pluginId: source.pluginId,
          featureId: source.featureId,
          reason: outcome.reason,
          detail: outcome.detail,
        });
        warnings.push(
          `context-provider "${source.pluginId}/${source.featureId}" skipped (${outcome.reason}): ${outcome.detail}`,
        );
        continue;
      }

      if (!outcome.text) {
        skipped.push({
          pluginId: source.pluginId,
          featureId: source.featureId,
          reason: 'empty',
        });
        continue;
      }

      let text = outcome.text;
      let truncated = false;
      const limit = Math.max(1, source.maxChars);
      if (text.length > limit) {
        text = text.slice(0, limit);
        truncated = true;
        warnings.push(
          `context-provider "${source.pluginId}/${source.featureId}" truncated from ${outcome.text.length} to ${limit} chars`,
        );
      }

      if (usedChars + text.length > totalMaxChars) {
        skipped.push({
          pluginId: source.pluginId,
          featureId: source.featureId,
          reason: 'budget_exceeded',
          detail: `exceeds totalMaxChars (${totalMaxChars})`,
        });
        warnings.push(
          `context-provider "${source.pluginId}/${source.featureId}" dropped due to totalMaxChars budget`,
        );
        continue;
      }

      usedChars += text.length;
      sections.push({
        pluginId: source.pluginId,
        featureId: source.featureId,
        priority: source.priority,
        text,
        truncated,
      });
    }

    const promptParts: string[] = [];
    if (personaText) promptParts.push(personaText);
    for (const sec of sections) promptParts.push(sec.text);

    return {
      systemPrompt: promptParts.join('\n\n'),
      sections,
      warnings,
      skipped,
    };
  }
}
