/**
 * Exclusive local model VRAM arbiter (ported from dsh-local-router/lib/models.mjs).
 * Serializes Ollama model switches and unloads conflicting resident models
 * (keep_alive: 0) before loading the requested target model.
 */

import type { Logger } from '../config/secrets.js';

export interface ResidentModel {
  name: string;
  vramMiB: number | null;
}

export interface ArbiterStats {
  switches: number;
  unloads: number;
  lastTarget: string | null;
  lastSwitchAt: string | null;
  failures: number;
}

function normalizeModelName(name: string): string {
  const s = name.trim();
  if (!s) return '';
  return s.includes(':') ? s : `${s}:latest`;
}

export class ModelArbiter {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly logger?: Logger;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly stats: ArbiterStats = {
    switches: 0,
    unloads: 0,
    lastTarget: null,
    lastSwitchAt: null,
    failures: 0,
  };

  constructor(options: { baseUrl?: string; timeoutMs?: number; logger?: Logger } = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.logger = options.logger;
  }

  getStats(): ArbiterStats {
    return { ...this.stats };
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async request(
    path: string,
    options: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? this.timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Ollama ${path} HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async resident(): Promise<ResidentModel[]> {
    try {
      const data = (await this.request('/api/ps', { timeoutMs: 5000 })) as {
        models?: Array<{ name?: string; model?: string; size_vram?: number }>;
      };
      const models = Array.isArray(data?.models) ? data.models : [];
      return models.map((m) => ({
        name: String(m.name || m.model || ''),
        vramMiB: typeof m.size_vram === 'number' ? Math.round(m.size_vram / (1024 * 1024)) : null,
      }));
    } catch {
      return [];
    }
  }

  async unload(model: string): Promise<boolean> {
    if (!model) return false;
    try {
      await this.request('/api/generate', {
        method: 'POST',
        body: { model, keep_alive: 0 },
        timeoutMs: this.timeoutMs,
      });
      this.stats.unloads += 1;
      return true;
    } catch (err) {
      this.stats.failures += 1;
      this.logger?.error(`Failed to unload local model "${model}"`, err);
      return false;
    }
  }

  /**
   * Ensures only `target` remains resident in VRAM by unloading any conflicting
   * models first, then optionally runs `onReady` while holding the arbitration queue.
   */
  async ensureExclusive(
    target: string,
    onReady?: () => Promise<void>,
  ): Promise<{ model: string; unloaded: string[] }> {
    const want = target.trim();
    if (!want) throw new Error('Target local model name is required');

    return this.serialize(async () => {
      const keep = normalizeModelName(want);
      const models = await this.resident();
      const unloaded: string[] = [];
      for (const m of models) {
        if (!m.name || normalizeModelName(m.name) === keep) continue;
        if (await this.unload(m.name)) {
          unloaded.push(m.name);
        }
      }
      if (unloaded.length > 0) {
        this.stats.switches += 1;
        this.stats.lastSwitchAt = new Date().toISOString();
      }
      this.stats.lastTarget = want;
      if (onReady) {
        await onReady();
      }
      return { model: want, unloaded };
    });
  }
}
