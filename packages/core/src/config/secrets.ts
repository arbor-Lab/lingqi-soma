/**
 * Secure secrets.json storage with atomic writes, restrictive file permissions,
 * and log/error redaction so secret values never leak (RFC-0001 v2 Sections 8 & 12).
 */

import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

const SAFE_KEY_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export function redactSecrets(text: string, secretValues: Iterable<string>): string {
  const values = Array.from(secretValues)
    .filter((v) => typeof v === 'string' && v.length >= 4)
    .sort((a, b) => b.length - a.length);
  let out = String(text);
  for (const secret of values) {
    if (out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export function createRedactingLogger(
  sink: (level: 'info' | 'warn' | 'error', line: string) => void,
  getSecrets: () => Iterable<string>,
): Logger {
  const emit = (level: 'info' | 'warn' | 'error', raw: string): void => {
    sink(level, redactSecrets(raw, getSecrets()));
  };
  return {
    info: (message) => emit('info', message),
    warn: (message) => emit('warn', message),
    error: (message, err) => {
      const detail = err instanceof Error ? err.message : err !== undefined ? String(err) : '';
      emit('error', detail ? `${message}: ${detail}` : message);
    },
  };
}

export class SecretsStore {
  private readonly filePath: string;
  private cache: Record<string, string>;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.cache = this.loadFromDisk();
  }

  private loadFromDisk(): Record<string, string> {
    if (!existsSync(this.filePath)) {
      return {};
    }
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '');
    } catch {
      throw new Error('Failed to read secrets store');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Secrets store contains invalid JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Secrets store must be a JSON object');
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length > 0) {
        out[k] = v;
      }
    }
    return out;
  }

  private saveToDisk(): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const body = JSON.stringify(this.cache, null, 2) + '\n';
    try {
      writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // Best-effort on Windows filesystems without POSIX mode bits.
      }
      renameSync(tmp, this.filePath);
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort on Windows.
      }
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure.
      }
      throw new Error('Failed to write secrets store atomically');
    }
  }

  reload(): void {
    this.cache = this.loadFromDisk();
  }

  get(key: string): string | undefined {
    return this.cache[key];
  }

  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.cache, key);
  }

  listKeys(): string[] {
    return Object.keys(this.cache).sort();
  }

  set(key: string, value: string): void {
    if (!SAFE_KEY_RE.test(key)) {
      throw new Error(`Invalid secret key format: "${key}"`);
    }
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`Secret value for key "${key}" must be a non-empty string`);
    }
    this.cache[key] = value;
    this.saveToDisk();
  }

  delete(key: string): boolean {
    if (!this.has(key)) return false;
    delete this.cache[key];
    this.saveToDisk();
    return true;
  }

  /** Returns current secret values strictly for log/error redaction. */
  valuesForRedaction(): string[] {
    return Object.values(this.cache);
  }
}
