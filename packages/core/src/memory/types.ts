/**
 * Backend-agnostic Memory interface (RFC-0001 v2 Section 12.2).
 *
 * Intentionally exposes NO SQLite rowids, FTS table names, or SQL fragments so the
 * storage backend can be swapped (e.g. future Markdown Vault backend with .md files
 * as source of truth + SQLite as secondary index).
 */

export const MAX_CORRECTED_TEXT_LEN = 500;

/**
 * Compatible with CompanionBot memory-graph annotations (control/memory_annotations.py):
 * confirmed / correctedText / updatedAt.
 */
export interface MemoryAnnotation {
  confirmed?: boolean;
  correctedText?: string;
  updatedAt: number;
}

export interface MemoryEntry {
  id: string;
  content: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  tags: string[];
  metadata?: Record<string, unknown>;
  annotation?: MemoryAnnotation;
}

export interface MemoryWriteInput {
  id?: string;
  content: string;
  source: string;
  createdAt?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  annotation?: MemoryAnnotation;
}

export interface MemoryAnnotateInput {
  confirmed?: boolean;
  correctedText?: string;
  updatedAt?: number;
}

export interface MemorySearchOptions {
  limit?: number;
  source?: string;
  tag?: string;
  since?: string;
  until?: string;
}

export interface MemorySearchHit {
  entry: MemoryEntry;
  score?: number;
  matchMode: 'fts' | 'substring' | 'filter';
}

export interface MemoryStore {
  write(input: MemoryWriteInput): MemoryEntry;
  search(query: string, options?: MemorySearchOptions): MemorySearchHit[];
  get(id: string): MemoryEntry | null;
  delete(id: string): boolean;
  annotate(id: string, patch: MemoryAnnotateInput): MemoryEntry | null;
  close?(): void;
}
