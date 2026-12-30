/**
 * Atomic JSON configuration file store (strips UTF-8 BOM on read).
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class JsonConfigStore<T extends Record<string, unknown> = Record<string, unknown>> {
  private readonly filePath: string;
  private readonly defaults: T;

  constructor(filePath: string, defaults: T) {
    this.filePath = filePath;
    this.defaults = defaults;
  }

  read(): T {
    if (!existsSync(this.filePath)) {
      return structuredClone(this.defaults);
    }
    const raw = readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Config file must contain a JSON object: ${this.filePath}`);
    }
    return { ...structuredClone(this.defaults), ...(parsed as Partial<T>) };
  }

  write(data: T): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const body = JSON.stringify(data, null, 2) + '\n';
    try {
      writeFileSync(tmp, body, { encoding: 'utf8' });
      renameSync(tmp, this.filePath);
    } catch (err) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure.
      }
      throw err;
    }
  }
}
