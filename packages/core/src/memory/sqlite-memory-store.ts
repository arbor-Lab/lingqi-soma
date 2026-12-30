/**
 * Official SQLite + FTS5 MemoryStore implementation using Node's built-in node:sqlite
 * (zero runtime dependencies).
 *
 * Chinese search strategy (verified empirically on Node v24.12.0 node:sqlite):
 *   - Primary index: FTS5 with `tokenize='trigram'` (handles 3+ char Chinese words
 *     and arbitrary substrings with BM25 ranking; `unicode61` does not segment CJK).
 *   - Fallback: parameterized SQL `LIKE` substring search for short queries (< 3 chars,
 *     such as 2-char Chinese words like "草莓") or when FTS5 returns fewer hits than limit.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_CORRECTED_TEXT_LEN,
  type MemoryAnnotateInput,
  type MemoryAnnotation,
  type MemoryEntry,
  type MemorySearchHit,
  type MemorySearchOptions,
  type MemoryStore,
  type MemoryWriteInput,
} from './types.js';

function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function escapeFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = String(raw ?? '').trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function validateAnnotationPatch(patch: MemoryAnnotateInput): void {
  if (patch.confirmed !== undefined && typeof patch.confirmed !== 'boolean') {
    throw new Error('annotation.confirmed must be a boolean');
  }
  if (patch.correctedText !== undefined) {
    if (typeof patch.correctedText !== 'string') {
      throw new Error('annotation.correctedText must be a string');
    }
    if (patch.correctedText.length > MAX_CORRECTED_TEXT_LEN) {
      throw new Error(`annotation.correctedText exceeds max length ${MAX_CORRECTED_TEXT_LEN}`);
    }
  }
  if (
    patch.updatedAt !== undefined &&
    (typeof patch.updatedAt !== 'number' || !Number.isFinite(patch.updatedAt))
  ) {
    throw new Error('annotation.updatedAt must be a finite number');
  }
}

export class SqliteMemoryStore implements MemoryStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        metadata_json TEXT,
        confirmed INTEGER,
        corrected_text TEXT,
        annotated_at REAL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_created_at ON memories(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source);
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        mem_id UNINDEXED,
        content,
        corrected_text,
        tags,
        tokenize='trigram'
      );
    `);
  }

  private rowToEntry(row: Record<string, unknown>): MemoryEntry {
    const tags = JSON.parse(String(row.tags_json ?? '[]')) as string[];
    const metadata =
      typeof row.metadata_json === 'string' && row.metadata_json.length > 0
        ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
        : undefined;

    let annotation: MemoryAnnotation | undefined;
    if (
      row.confirmed !== null && row.confirmed !== undefined ||
      typeof row.corrected_text === 'string' ||
      typeof row.annotated_at === 'number'
    ) {
      annotation = {
        ...(row.confirmed !== null && row.confirmed !== undefined
          ? { confirmed: Boolean(row.confirmed) }
          : {}),
        ...(typeof row.corrected_text === 'string' ? { correctedText: row.corrected_text } : {}),
        updatedAt: typeof row.annotated_at === 'number' ? row.annotated_at : Date.now(),
      };
    }

    return {
      id: String(row.id),
      content: String(row.content),
      source: String(row.source),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      tags,
      ...(metadata ? { metadata } : {}),
      ...(annotation ? { annotation } : {}),
    };
  }

  private syncFts(entry: MemoryEntry): void {
    this.db.prepare('DELETE FROM memories_fts WHERE mem_id = ?').run(entry.id);
    this.db
      .prepare('INSERT INTO memories_fts (mem_id, content, corrected_text, tags) VALUES (?, ?, ?, ?)')
      .run(
        entry.id,
        entry.content,
        entry.annotation?.correctedText ?? '',
        entry.tags.join(' '),
      );
  }

  write(input: MemoryWriteInput): MemoryEntry {
    const content = String(input.content ?? '').trim();
    if (!content) {
      throw new Error('memory content must be non-empty');
    }
    const source = String(input.source ?? '').trim() || 'unknown';
    const id = input.id?.trim() || `mem_${randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const createdAt = input.createdAt || now;
    const tags = normalizeTags(input.tags);
    const annotation = input.annotation;
    if (annotation) {
      validateAnnotationPatch(annotation);
    }

    const entry: MemoryEntry = {
      id,
      content,
      source,
      createdAt,
      updatedAt: now,
      tags,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(annotation ? { annotation } : {}),
    };

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO memories (
             id, content, source, created_at, updated_at, tags_json, metadata_json,
             confirmed, corrected_text, annotated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             content = excluded.content,
             source = excluded.source,
             updated_at = excluded.updated_at,
             tags_json = excluded.tags_json,
             metadata_json = excluded.metadata_json,
             confirmed = excluded.confirmed,
             corrected_text = excluded.corrected_text,
             annotated_at = excluded.annotated_at`,
        )
        .run(
          entry.id,
          entry.content,
          entry.source,
          entry.createdAt,
          entry.updatedAt,
          JSON.stringify(entry.tags),
          entry.metadata ? JSON.stringify(entry.metadata) : null,
          entry.annotation?.confirmed === undefined ? null : entry.annotation.confirmed ? 1 : 0,
          entry.annotation?.correctedText ?? null,
          entry.annotation?.updatedAt ?? null,
        );
      this.syncFts(entry);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return entry;
  }

  get(id: string): MemoryEntry | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    return row ? this.rowToEntry(row) : null;
  }

  delete(id: string): boolean {
    this.db.exec('BEGIN');
    try {
      const res = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM memories_fts WHERE mem_id = ?').run(id);
      this.db.exec('COMMIT');
      return res.changes > 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  annotate(id: string, patch: MemoryAnnotateInput): MemoryEntry | null {
    validateAnnotationPatch(patch);
    const existing = this.get(id);
    if (!existing) return null;

    const merged: MemoryAnnotation = {
      ...(existing.annotation ?? {}),
      ...(patch.confirmed !== undefined ? { confirmed: patch.confirmed } : {}),
      ...(patch.correctedText !== undefined ? { correctedText: patch.correctedText } : {}),
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    const updatedAt = new Date().toISOString();

    const updated: MemoryEntry = {
      ...existing,
      updatedAt,
      annotation: merged,
    };

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE memories
           SET updated_at = ?, confirmed = ?, corrected_text = ?, annotated_at = ?
           WHERE id = ?`,
        )
        .run(
          updatedAt,
          merged.confirmed === undefined ? null : merged.confirmed ? 1 : 0,
          merged.correctedText ?? null,
          merged.updatedAt,
          id,
        );
      this.syncFts(updated);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return updated;
  }

  private matchesFilters(entry: MemoryEntry, options?: MemorySearchOptions): boolean {
    if (!options) return true;
    if (options.source && entry.source !== options.source) return false;
    if (options.tag && !entry.tags.includes(options.tag)) return false;
    if (options.since && entry.createdAt < options.since) return false;
    if (options.until && entry.createdAt > options.until) return false;
    return true;
  }

  search(query: string, options?: MemorySearchOptions): MemorySearchHit[] {
    const limit = Math.max(1, options?.limit ?? 10);
    const trimmed = String(query ?? '').trim();

    if (!trimmed) {
      const rows = this.db
        .prepare('SELECT * FROM memories ORDER BY created_at DESC LIMIT ?')
        .all(limit * 3);
      const hits: MemorySearchHit[] = [];
      for (const row of rows) {
        const entry = this.rowToEntry(row);
        if (!this.matchesFilters(entry, options)) continue;
        hits.push({ entry, matchMode: 'filter' });
        if (hits.length >= limit) break;
      }
      return hits;
    }

    const terms = trimmed.split(/\s+/).filter(Boolean);
    const seen = new Set<string>();
    const results: MemorySearchHit[] = [];

    // 1. Primary path: FTS5 trigram when every term has >= 3 characters
    if (terms.length > 0 && terms.every((t) => t.length >= 3)) {
      const matchExpr = terms.map(escapeFtsPhrase).join(' AND ');
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT m.*, bm25(memories_fts) AS rank
             FROM memories_fts
             JOIN memories m ON m.id = memories_fts.mem_id
             WHERE memories_fts MATCH ?
             ORDER BY rank ASC, m.created_at DESC
             LIMIT ?`,
          )
          .all(matchExpr, limit * 3);
        for (const row of ftsRows) {
          const entry = this.rowToEntry(row);
          if (seen.has(entry.id) || !this.matchesFilters(entry, options)) continue;
          seen.add(entry.id);
          results.push({
            entry,
            score: typeof row.rank === 'number' ? -row.rank : undefined,
            matchMode: 'fts',
          });
          if (results.length >= limit) return results;
        }
      } catch {
        // Fall through to LIKE substring fallback on unusual punctuation queries.
      }
    }

    // 2. Substring LIKE fallback (handles 1–2 char Chinese terms like "草莓" and supplements FTS)
    const whereClauses: string[] = [];
    const params: unknown[] = [];
    for (const term of terms) {
      const pattern = `%${escapeLike(term)}%`;
      whereClauses.push(
        "(content LIKE ? ESCAPE '\\' OR COALESCE(corrected_text, '') LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern);
    }
    params.push(limit * 3);

    const likeRows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(...params);

    for (const row of likeRows) {
      const entry = this.rowToEntry(row);
      if (seen.has(entry.id) || !this.matchesFilters(entry, options)) continue;
      seen.add(entry.id);
      results.push({ entry, matchMode: 'substring' });
      if (results.length >= limit) break;
    }

    return results;
  }

  close(): void {
    this.db.close();
  }
}
