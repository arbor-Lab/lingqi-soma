/**
 * Zero-dependency Markdown + YAML frontmatter + [[wikilink]] codec
 * for Obsidian-compatible memory vault files (M1 B4.5).
 */

import type { MemoryAnnotation, MemoryEntry } from './types.js';

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
const ILLEGAL_FILENAME_RE = /[<>:"/\\|?*\x00-\x1F]/g;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export interface ParsedVaultMarkdown {
  entry: MemoryEntry;
  title: string;
  wikilinks: string[];
}

export function extractWikilinks(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  WIKILINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKILINK_RE.exec(text)) !== null) {
    const target = match[1].trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

export function sanitizeFilenameStem(raw: string, fallback = 'memory'): string {
  let stem = String(raw ?? '')
    .replace(ILLEGAL_FILENAME_RE, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 60)
    .trim();
  if (!stem || WINDOWS_RESERVED_RE.test(stem)) {
    stem = fallback;
  }
  return stem;
}

export function makeSafeMarkdownFilename(
  preferredTitle: string,
  id: string,
  occupiedLower: ReadonlySet<string>,
): string {
  const baseStem = sanitizeFilenameStem(preferredTitle, sanitizeFilenameStem(id, 'memory'));
  const candidate = `${baseStem}.md`;
  if (!occupiedLower.has(candidate.toLowerCase())) {
    return candidate;
  }
  const shortId = sanitizeFilenameStem(id, 'id').slice(-8);
  const withId = `${baseStem}--${shortId}.md`;
  if (!occupiedLower.has(withId.toLowerCase())) {
    return withId;
  }
  let n = 2;
  while (occupiedLower.has(`${baseStem}--${shortId}-${n}.md`.toLowerCase())) {
    n += 1;
  }
  return `${baseStem}--${shortId}-${n}.md`;
}

function formatYamlScalar(value: string): string {
  if (
    value === '' ||
    /^\s|\s$/.test(value) ||
    /[\r\n:#"'\[\]{},&*?|>!%@`\\]/.test(value) ||
    /^(?:true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function serializeMemoryMarkdown(entry: MemoryEntry, title?: string): string {
  const lines: string[] = ['---'];
  lines.push(`id: ${formatYamlScalar(entry.id)}`);
  const effectiveTitle = title?.trim() || (typeof entry.metadata?.title === 'string' ? entry.metadata.title.trim() : '');
  if (effectiveTitle) {
    lines.push(`title: ${formatYamlScalar(effectiveTitle)}`);
  }
  lines.push(`source: ${formatYamlScalar(entry.source)}`);
  lines.push(`createdAt: ${formatYamlScalar(entry.createdAt)}`);
  lines.push(`updatedAt: ${formatYamlScalar(entry.updatedAt)}`);

  if (entry.tags.length > 0) {
    lines.push('tags:');
    for (const tag of entry.tags) {
      lines.push(`  - ${formatYamlScalar(tag)}`);
    }
  } else {
    lines.push('tags: []');
  }

  if (entry.annotation) {
    if (entry.annotation.confirmed !== undefined) {
      lines.push(`confirmed: ${entry.annotation.confirmed ? 'true' : 'false'}`);
    }
    if (entry.annotation.correctedText !== undefined) {
      lines.push(`correctedText: ${formatYamlScalar(entry.annotation.correctedText)}`);
    }
    lines.push(`annotatedAt: ${entry.annotation.updatedAt}`);
  }

  if (entry.metadata && Object.keys(entry.metadata).length > 0) {
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry.metadata)) {
      if (k !== 'title') rest[k] = v;
    }
    if (Object.keys(rest).length > 0) {
      lines.push(`metadataJson: ${JSON.stringify(JSON.stringify(rest))}`);
    }
  }

  lines.push('---', '', entry.content.trim(), '');
  return lines.join('\n');
}

export function parseMemoryMarkdown(
  rawText: string,
  fallback: { stem: string; mtimeIso: string },
): ParsedVaultMarkdown {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const meta: Record<string, unknown> = {};
  let body = text;

  if (text.startsWith('---\n')) {
    const endIdx = text.indexOf('\n---\n', 4);
    const endAtEof = endIdx === -1 && text.endsWith('\n---') ? text.length - 4 : -1;
    const closeIdx = endIdx !== -1 ? endIdx : endAtEof;
    if (closeIdx !== -1) {
      const fmBlock = text.slice(4, closeIdx);
      body = endIdx !== -1 ? text.slice(closeIdx + 5) : '';
      const fmLines = fmBlock.split('\n');
      let currentListKey: string | null = null;

      for (const line of fmLines) {
        const listMatch = /^\s*-\s+(.*)$/.exec(line);
        if (listMatch && currentListKey) {
          const arr = (meta[currentListKey] as string[]) ?? [];
          arr.push(parseYamlScalar(listMatch[1]));
          meta[currentListKey] = arr;
          continue;
        }
        currentListKey = null;
        const kvMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
        if (!kvMatch) continue;
        const key = kvMatch[1];
        const val = kvMatch[2].trim();
        if (val === '') {
          meta[key] = [];
          currentListKey = key;
        } else if (val === '[]') {
          meta[key] = [];
        } else if (val.startsWith('[') && val.endsWith(']')) {
          const inner = val.slice(1, -1).trim();
          meta[key] = inner
            ? inner.split(',').map((s) => parseYamlScalar(s)).filter(Boolean)
            : [];
        } else {
          meta[key] = parseYamlScalar(val);
        }
      }
    }
  }

  const content = body.trim();
  const id =
    typeof meta.id === 'string' && meta.id.trim()
      ? meta.id.trim()
      : `vault_${sanitizeFilenameStem(fallback.stem, 'note')}`;
  const title =
    typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : fallback.stem;
  const source =
    typeof meta.source === 'string' && meta.source.trim() ? meta.source.trim() : 'vault';
  const createdAt =
    typeof meta.createdAt === 'string' && meta.createdAt.trim()
      ? meta.createdAt.trim()
      : fallback.mtimeIso;
  const updatedAt =
    typeof meta.updatedAt === 'string' && meta.updatedAt.trim()
      ? meta.updatedAt.trim()
      : fallback.mtimeIso;

  const tags: string[] = Array.isArray(meta.tags)
    ? Array.from(new Set(meta.tags.map((t) => String(t ?? '').trim()).filter(Boolean)))
    : [];

  let annotation: MemoryAnnotation | undefined;
  const hasConfirmed = meta.confirmed === 'true' || meta.confirmed === 'false';
  const hasCorrected = typeof meta.correctedText === 'string';
  const hasAnnotatedAt =
    typeof meta.annotatedAt === 'string' &&
    meta.annotatedAt.length > 0 &&
    Number.isFinite(Number(meta.annotatedAt));

  if (hasConfirmed || hasCorrected || hasAnnotatedAt) {
    annotation = {
      ...(hasConfirmed ? { confirmed: meta.confirmed === 'true' } : {}),
      ...(hasCorrected ? { correctedText: String(meta.correctedText) } : {}),
      updatedAt: hasAnnotatedAt ? Number(meta.annotatedAt) : Date.now(),
    };
  }

  let metadata: Record<string, unknown> | undefined;
  if (typeof meta.metadataJson === 'string' && meta.metadataJson) {
    try {
      const parsed = JSON.parse(meta.metadataJson) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed optional metadataJson
    }
  }
  if (title && title !== fallback.stem) {
    metadata = { ...(metadata ?? {}), title };
  }

  const wikilinks = extractWikilinks(
    annotation?.correctedText ? `${content}\n${annotation.correctedText}` : content,
  );

  return {
    entry: {
      id,
      content,
      source,
      createdAt,
      updatedAt,
      tags,
      ...(metadata ? { metadata } : {}),
      ...(annotation ? { annotation } : {}),
    },
    title,
    wikilinks,
  };
}
