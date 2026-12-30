/**
 * One-shot read-only migration helper from legacy fish-memory JSON files
 * into any backend-agnostic MemoryStore implementation (RFC-0001 v2 Section 15).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryStore } from './types.js';

export interface MigrationReport {
  filesScanned: number;
  imported: number;
  skipped: number;
  errors: Array<{ file: string; message: string }>;
}

function extractItems(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) {
    return raw.filter(
      (x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x),
    );
  }
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    for (const key of ['memories', 'items', 'entries', 'records']) {
      if (Array.isArray(obj[key])) {
        return extractItems(obj[key]);
      }
    }
  }
  return [];
}

function toIso(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  return undefined;
}

export function migrateFishMemoryJson(
  sourcePathOrFiles: string | string[],
  store: MemoryStore,
): MigrationReport {
  const files: string[] = [];
  if (Array.isArray(sourcePathOrFiles)) {
    files.push(...sourcePathOrFiles);
  } else {
    const st = statSync(sourcePathOrFiles);
    if (st.isDirectory()) {
      for (const name of readdirSync(sourcePathOrFiles).sort()) {
        if (name.toLowerCase().endsWith('.json')) {
          files.push(join(sourcePathOrFiles, name));
        }
      }
    } else if (st.isFile()) {
      files.push(sourcePathOrFiles);
    }
  }

  const report: MigrationReport = {
    filesScanned: files.length,
    imported: 0,
    skipped: 0,
    errors: [],
  };

  for (const file of files) {
    let parsed: unknown;
    try {
      const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      parsed = JSON.parse(text);
    } catch (err) {
      report.errors.push({
        file,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const items = extractItems(parsed);
    for (const item of items) {
      const content = String(item.content ?? item.text ?? item.summary ?? '').trim();
      if (!content) {
        report.skipped += 1;
        continue;
      }
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : undefined;
      const source =
        typeof item.source === 'string' && item.source.trim()
          ? item.source.trim()
          : 'fish-memory-migrated';
      const rawTags = Array.isArray(item.tags)
        ? item.tags
        : Array.isArray(item.keywords)
          ? item.keywords
          : [];
      const tags = rawTags.map((t) => String(t ?? '').trim()).filter(Boolean);
      const createdAt = toIso(item.createdAt ?? item.timestamp ?? item.at);

      const metadata: Record<string, unknown> = {};
      for (const extraKey of ['importance', 'emotion', 'category', 'workspace']) {
        if (item[extraKey] !== undefined) metadata[extraKey] = item[extraKey];
      }

      store.write({
        id,
        content,
        source,
        createdAt,
        tags,
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      });
      report.imported += 1;
    }
  }

  return report;
}
