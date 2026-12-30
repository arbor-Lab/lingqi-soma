/**
 * Obsidian-compatible Markdown Vault MemoryStore (M1 B4.5).
 *
 * Architecture:
 *   - Source of truth: one `.md` file per memory under `vaultDir` (YAML frontmatter + [[wikilink]] body).
 *   - Disposable index: SQLite + FTS5 trigram (`<vaultDir>/.index/memory-index.db` by default),
 *     reusing the B4 Chinese search strategy (FTS5 trigram + LIKE substring fallback).
 *   - External edits/additions/deletions are reconciled via `sync()` (stat-based scan),
 *     and deleting the SQLite index file triggers automatic full rebuild from `.md` files.
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  extractWikilinks,
  makeSafeMarkdownFilename,
  parseMemoryMarkdown,
  serializeMemoryMarkdown,
} from './markdown-codec.js';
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

export interface MarkdownVaultOptions {
  /** Root directory containing `.md` memory files. */
  vaultDir: string;
  /** Optional custom path for the rebuildable SQLite index file. */
  indexDbPath?: string;
}

export interface VaultSyncReport {
  scanned: number;
  added: number;
  updated: number;
  removed: number;
}

export interface NeighborResult {
  center: MemoryEntry;
  outgoing: MemoryEntry[];
  incoming: MemoryEntry[];
  unresolvedOutgoing: string[];
}

function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function escapeFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function normKey(s: string): string {
  return s.trim().toLowerCase();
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

function writeFileAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: 'utf8' });
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export class MarkdownVaultMemoryStore implements MemoryStore {
  readonly vaultDir: string;
  readonly indexDbPath: string;
  private db: DatabaseSync;

  constructor(options: MarkdownVaultOptions) {
    this.vaultDir = options.vaultDir;
    this.indexDbPath = options.indexDbPath ?? join(this.vaultDir, '.index', 'memory-index.db');
    mkdirSync(this.vaultDir, { recursive: true });
    mkdirSync(dirname(this.indexDbPath), { recursive: true });
    this.db = new DatabaseSync(this.indexDbPath);
    this.initSchema();
    this.sync();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_files (
        file_name TEXT PRIMARY KEY,
        mem_id TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        stem TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL
      );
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
      CREATE INDEX IF NOT EXISTS idx_vault_mem_created ON memories(created_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        mem_id UNINDEXED,
        title,
        content,
        corrected_text,
        tags,
        tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS memory_links (
        from_id TEXT NOT NULL,
        target_raw TEXT NOT NULL,
        target_norm TEXT NOT NULL,
        PRIMARY KEY (from_id, target_norm)
      );
      CREATE INDEX IF NOT EXISTS idx_links_target ON memory_links(target_norm);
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
      (row.confirmed !== null && row.confirmed !== undefined) ||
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

  private indexEntryInTx(
    fileName: string,
    stem: string,
    title: string,
    mtimeMs: number,
    size: number,
    entry: MemoryEntry,
    wikilinks: string[],
  ): void {
    // Remove any previous mapping for this fileName or mem_id
    const oldByFile = this.db
      .prepare('SELECT mem_id FROM vault_files WHERE file_name = ?')
      .get(fileName) as { mem_id?: string } | undefined;
    if (oldByFile?.mem_id && oldByFile.mem_id !== entry.id) {
      this.removeMemFromIndexInTx(oldByFile.mem_id);
    }

    this.db
      .prepare(
        `INSERT INTO vault_files (file_name, mem_id, title, stem, mtime_ms, size)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_name) DO UPDATE SET
           mem_id = excluded.mem_id,
           title = excluded.title,
           stem = excluded.stem,
           mtime_ms = excluded.mtime_ms,
           size = excluded.size`,
      )
      .run(fileName, entry.id, title, stem, mtimeMs, size);

    this.db
      .prepare(
        `INSERT INTO memories (
           id, content, source, created_at, updated_at, tags_json, metadata_json,
           confirmed, corrected_text, annotated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           source = excluded.source,
           created_at = excluded.created_at,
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

    this.db.prepare('DELETE FROM memories_fts WHERE mem_id = ?').run(entry.id);
    this.db
      .prepare(
        'INSERT INTO memories_fts (mem_id, title, content, corrected_text, tags) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        entry.id,
        title,
        entry.content,
        entry.annotation?.correctedText ?? '',
        entry.tags.join(' '),
      );

    this.db.prepare('DELETE FROM memory_links WHERE from_id = ?').run(entry.id);
    const insertLink = this.db.prepare(
      'INSERT OR IGNORE INTO memory_links (from_id, target_raw, target_norm) VALUES (?, ?, ?)',
    );
    for (const target of wikilinks) {
      insertLink.run(entry.id, target, normKey(target));
    }
  }

  private removeMemFromIndexInTx(memId: string): void {
    this.db.prepare('DELETE FROM vault_files WHERE mem_id = ?').run(memId);
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(memId);
    this.db.prepare('DELETE FROM memories_fts WHERE mem_id = ?').run(memId);
    this.db.prepare('DELETE FROM memory_links WHERE from_id = ?').run(memId);
  }

  /**
   * Scans `vaultDir` and reconciles added, modified, and deleted `.md` files
   * against the SQLite index.
   */
  sync(): VaultSyncReport {
    const report: VaultSyncReport = { scanned: 0, added: 0, updated: 0, removed: 0 };
    if (!existsSync(this.vaultDir)) return report;

    const existingRows = this.db
      .prepare('SELECT file_name, mem_id, mtime_ms, size FROM vault_files')
      .all() as Array<{ file_name: string; mem_id: string; mtime_ms: number; size: number }>;
    const indexedByFile = new Map(existingRows.map((r) => [r.file_name, r]));

    const diskFiles = new Set<string>();
    for (const name of readdirSync(this.vaultDir)) {
      const lower = name.toLowerCase();
      if (name.startsWith('.') || !lower.endsWith('.md') || lower === 'readme.md') continue;
      const fullPath = join(this.vaultDir, name);
      const st = statSync(fullPath);
      if (!st.isFile()) continue;
      diskFiles.add(name);
      report.scanned += 1;

      const prev = indexedByFile.get(name);
      if (prev && prev.mtime_ms === st.mtimeMs && prev.size === st.size) {
        continue;
      }

      const stem = name.slice(0, -3);
      const raw = readFileSync(fullPath, 'utf8');
      const parsed = parseMemoryMarkdown(raw, {
        stem,
        mtimeIso: new Date(st.mtimeMs).toISOString(),
      });

      this.db.exec('BEGIN');
      try {
        this.indexEntryInTx(
          name,
          stem,
          parsed.title,
          st.mtimeMs,
          st.size,
          parsed.entry,
          parsed.wikilinks,
        );
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }

      if (prev) report.updated += 1;
      else report.added += 1;
    }

    // Remove entries whose `.md` file was deleted externally
    for (const [fileName, row] of indexedByFile.entries()) {
      if (!diskFiles.has(fileName)) {
        this.db.exec('BEGIN');
        try {
          this.removeMemFromIndexInTx(row.mem_id);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
        report.removed += 1;
      }
    }

    return report;
  }

  /**
   * Rebuilds the SQLite index completely from `.md` files in `vaultDir`.
   * Safe to call even if the index DB file was deleted externally.
   */
  rebuildIndex(): VaultSyncReport {
    try {
      this.db.close();
    } catch {
      // Ignore if already closed
    }
    if (existsSync(this.indexDbPath)) {
      unlinkSync(this.indexDbPath);
    }
    mkdirSync(dirname(this.indexDbPath), { recursive: true });
    this.db = new DatabaseSync(this.indexDbPath);
    this.initSchema();
    return this.sync();
  }

  getFilePath(id: string): string | null {
    const row = this.db
      .prepare('SELECT file_name FROM vault_files WHERE mem_id = ?')
      .get(id) as { file_name?: string } | undefined;
    return row?.file_name ? join(this.vaultDir, row.file_name) : null;
  }

  write(input: MemoryWriteInput): MemoryEntry {
    const content = String(input.content ?? '').trim();
    if (!content) {
      throw new Error('memory content must be non-empty');
    }
    const source = String(input.source ?? '').trim() || 'unknown';
    const id = input.id?.trim() || `mem_${randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const existing = this.get(id);
    const createdAt = input.createdAt || existing?.createdAt || now;
    const tags = normalizeTags(input.tags);
    const annotation = input.annotation ?? existing?.annotation;
    if (annotation) validateAnnotationPatch(annotation);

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

    const existingFileRow = this.db
      .prepare('SELECT file_name, stem, title FROM vault_files WHERE mem_id = ?')
      .get(id) as { file_name?: string; stem?: string; title?: string } | undefined;

    const preferredTitle =
      (typeof entry.metadata?.title === 'string' && entry.metadata.title.trim()) ||
      existingFileRow?.title ||
      content.split(/\r?\n/)[0].slice(0, 32);

    let fileName: string;
    if (existingFileRow?.file_name) {
      fileName = existingFileRow.file_name;
    } else {
      const occupied = new Set(
        readdirSync(this.vaultDir)
          .filter((n) => n.toLowerCase().endsWith('.md'))
          .map((n) => n.toLowerCase()),
      );
      fileName = makeSafeMarkdownFilename(preferredTitle, id, occupied);
    }

    const fullPath = join(this.vaultDir, fileName);
    const mdText = serializeMemoryMarkdown(entry, preferredTitle);
    writeFileAtomic(fullPath, mdText);

    const st = statSync(fullPath);
    const stem = fileName.slice(0, -3);
    const wikilinks = extractWikilinks(
      entry.annotation?.correctedText
        ? `${entry.content}\n${entry.annotation.correctedText}`
        : entry.content,
    );

    this.db.exec('BEGIN');
    try {
      this.indexEntryInTx(fileName, stem, preferredTitle, st.mtimeMs, st.size, entry, wikilinks);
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
    const fileRow = this.db
      .prepare('SELECT file_name FROM vault_files WHERE mem_id = ?')
      .get(id) as { file_name?: string } | undefined;
    if (!fileRow?.file_name) return false;

    const fullPath = join(this.vaultDir, fileRow.file_name);
    if (existsSync(fullPath)) {
      unlinkSync(fullPath);
    }

    this.db.exec('BEGIN');
    try {
      this.removeMemFromIndexInTx(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return true;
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

    return this.write({
      id: existing.id,
      content: existing.content,
      source: existing.source,
      createdAt: existing.createdAt,
      tags: existing.tags,
      metadata: existing.metadata,
      annotation: merged,
    });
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
        // Fall back to LIKE substring search
      }
    }

    const whereClauses: string[] = [];
    const params: unknown[] = [];
    for (const term of terms) {
      const pattern = `%${escapeLike(term)}%`;
      whereClauses.push(
        "(m.content LIKE ? ESCAPE '\\' OR COALESCE(m.corrected_text, '') LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\' OR vf.title LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern);
    }
    params.push(limit * 3);

    const likeRows = this.db
      .prepare(
        `SELECT m.* FROM memories m
         JOIN vault_files vf ON vf.mem_id = m.id
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY m.created_at DESC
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

  /**
   * 1-hop wikilink neighbor expansion: returns outgoing linked memories and
   * incoming backlinked memories for a given memory id, title, or filename stem.
   */
  getNeighbors(idOrTitle: string): NeighborResult | null {
    const key = normKey(idOrTitle);
    const allFiles = this.db
      .prepare('SELECT mem_id, title, stem FROM vault_files')
      .all() as Array<{ mem_id: string; title: string; stem: string }>;

    const byKey = new Map<string, string>();
    for (const f of allFiles) {
      byKey.set(normKey(f.mem_id), f.mem_id);
      byKey.set(normKey(f.stem), f.mem_id);
      byKey.set(normKey(f.title), f.mem_id);
    }

    const centerId = byKey.get(key);
    if (!centerId) return null;
    const center = this.get(centerId);
    if (!center) return null;

    const centerFile = allFiles.find((f) => f.mem_id === centerId);
    const centerAliases = new Set<string>([normKey(centerId)]);
    if (centerFile) {
      centerAliases.add(normKey(centerFile.stem));
      centerAliases.add(normKey(centerFile.title));
    }

    // Outgoing links from center
    const outRows = this.db
      .prepare('SELECT target_raw, target_norm FROM memory_links WHERE from_id = ?')
      .all(centerId) as Array<{ target_raw: string; target_norm: string }>;
    const outgoing: MemoryEntry[] = [];
    const seenOut = new Set<string>([centerId]);
    const unresolvedOutgoing: string[] = [];

    for (const row of outRows) {
      const targetId = byKey.get(row.target_norm);
      if (!targetId) {
        unresolvedOutgoing.push(row.target_raw);
        continue;
      }
      if (seenOut.has(targetId)) continue;
      const entry = this.get(targetId);
      if (entry) {
        seenOut.add(targetId);
        outgoing.push(entry);
      }
    }

    // Incoming backlinks pointing to any alias of center (id / stem / title)
    const allLinks = this.db
      .prepare('SELECT from_id, target_norm FROM memory_links')
      .all() as Array<{ from_id: string; target_norm: string }>;
    const incoming: MemoryEntry[] = [];
    const seenIn = new Set<string>([centerId]);

    for (const row of allLinks) {
      if (!centerAliases.has(row.target_norm) || seenIn.has(row.from_id)) continue;
      const entry = this.get(row.from_id);
      if (entry) {
        seenIn.add(row.from_id);
        incoming.push(entry);
      }
    }

    return { center, outgoing, incoming, unresolvedOutgoing };
  }

  close(): void {
    this.db.close();
  }
}
