/**
 * Read-only runtimeEngine switch helper (M1 Plan Section 5.2).
 * Defaults to "dsh" so existing user paths are never altered unless explicitly opted in.
 */

import { existsSync, readFileSync } from 'node:fs';

export type RuntimeEngine = 'dsh' | 'core';
export const DEFAULT_RUNTIME_ENGINE: RuntimeEngine = 'dsh';

export function readRuntimeEngine(configPath: string): RuntimeEngine {
  if (!existsSync(configPath)) return DEFAULT_RUNTIME_ENGINE;
  try {
    const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as { runtimeEngine?: unknown };
    return parsed?.runtimeEngine === 'core' ? 'core' : DEFAULT_RUNTIME_ENGINE;
  } catch {
    return DEFAULT_RUNTIME_ENGINE;
  }
}
