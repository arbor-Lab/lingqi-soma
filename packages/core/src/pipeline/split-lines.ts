/**
 * Shaped reply bubble splitter ported from dsh-plugins/dsh-pet/lib/util.js.
 * Preserves both legacy positional call semantics `splitLines(text, maxChars, maxLines)`
 * and weighted shape-profile packing `splitLines(text, opts)`.
 */

export interface ShapeSpec {
  w: number;
  lines: number;
  chars: Array<[number, number]>;
}

export interface SplitLinesOptions {
  rng?: () => number;
  hardMaxChars?: number;
  hardMaxLines?: number;
  profile?: unknown;
  shape?: ShapeSpec;
}

const SHAPES: ShapeSpec[] = [
  { w: 10, lines: 1, chars: [[1, 6]] },
  { w: 40, lines: 1, chars: [[3, 16]] },
  { w: 28, lines: 2, chars: [[4, 14], [3, 12]] },
  { w: 11, lines: 3, chars: [[2, 8], [2, 8], [6, 18]] },
  { w: 10, lines: 4, chars: [[2, 8], [2, 8], [3, 10], [4, 14]] },
  { w: 3, lines: 1, chars: [[25, 60]] },
];

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

export function normalizeProfile(raw: unknown): ShapeSpec[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: ShapeSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { w?: unknown; lines?: unknown; chars?: unknown };
    if (!Array.isArray(rec.chars) || !rec.chars.length) continue;
    const chars: Array<[number, number]> = rec.chars.map((range) => {
      const pair = Array.isArray(range) ? range : [range, range];
      const lo = clampInt(pair[0], 1, 200, 1);
      const hi = clampInt(pair[1], lo, 200, lo);
      return [lo, hi];
    });
    out.push({
      w: Math.max(1, Number(rec.w) || 1),
      lines: clampInt(rec.lines, 1, 8, chars.length),
      chars,
    });
  }
  return out.length ? out : null;
}

export function sampleShape(rng: () => number = Math.random, profile: unknown = null): ShapeSpec {
  const pool = normalizeProfile(profile) || SHAPES;
  const total = pool.reduce((sum, shape) => sum + (Number(shape.w) || 1), 0);
  let pick = rng() * total;
  for (const shape of pool) {
    pick -= Number(shape.w) || 1;
    if (pick <= 0) return shape;
  }
  return pool[pool.length - 1];
}

function clauses(text: string): string[] {
  return String(text || '')
    .split(/\n+|(?<=[。！？…；])/u)
    .map((s) => s.replace(/^[-—*·\s]+/, '').trim())
    .filter(Boolean);
}

function needsSpace(left: string, right: string): boolean {
  return /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right);
}

function joinClauses(left: string, right: string): string {
  return left + (needsSpace(left, right) ? ' ' : '') + right;
}

function splitAtClause(seg: string, want: number): [string, string] | null {
  const target = Math.max(2, want);
  let best: [string, string] | null = null;
  for (const mark of ['，', '、', ' ']) {
    const cut = seg.lastIndexOf(mark, Math.min(seg.length - 2, target + 6));
    if (cut < 2 || cut > seg.length - 2) continue;
    const head = seg.slice(0, cut + 1).trim();
    const tail = seg.slice(cut + 1).trim();
    if (head.length < 2 || tail.length < 2) continue;
    if (!best || Math.abs(head.length - target) < Math.abs(best[0].length - target)) {
      best = [head, tail];
    }
  }
  return best;
}

function hardSplit(seg: string, max: number): string[] {
  const out: string[] = [];
  let rest = seg;
  while (rest.length > max) {
    const win = rest.slice(0, max + 1);
    let cut = -1;
    for (const mark of ['。', '！', '？', '…', '；', '，', '、', ' ']) {
      cut = Math.max(cut, win.lastIndexOf(mark));
    }
    let take = cut > Math.floor(max * 0.5) ? Math.min(max, cut + 1) : max;
    const code = rest.charCodeAt(take - 1);
    if (code >= 0xd800 && code <= 0xdbff) take -= 1;
    out.push(rest.slice(0, take).trim());
    rest = rest.slice(take).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

function legacySplit(clean: string, maxChars: number, maxLines: number): string[] {
  const chunks = clean
    .split(/\n+/)
    .map((s) => s.replace(/^[-—*·\s]+/, '').trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const chunk of chunks) {
    let rest = chunk;
    while (rest.length > maxChars) {
      const win = rest.slice(0, maxChars + 1);
      let cut = -1;
      for (const mark of ['。', '！', '？', '…', '；', '，', '、', ' ']) {
        cut = Math.max(cut, win.lastIndexOf(mark));
      }
      const take = cut > Math.floor(maxChars * 0.4) ? cut + 1 : maxChars;
      out.push(rest.slice(0, take).trim());
      rest = rest.slice(take).trim();
    }
    if (rest) out.push(rest);
  }
  return out.filter(Boolean).slice(0, maxLines);
}

export function splitLines(
  text: string,
  optsOrMaxChars: SplitLinesOptions | number = {},
  legacyMaxLines = 3,
): string[] {
  const clean = String(text ?? '')
    .replace(/\r/g, '')
    .trim();
  if (!clean) return [];

  if (typeof optsOrMaxChars === 'number') {
    return legacySplit(clean, optsOrMaxChars, legacyMaxLines);
  }

  const o = optsOrMaxChars || {};
  const rng = typeof o.rng === 'function' ? o.rng : Math.random;
  const hardMaxChars = clampInt(o.hardMaxChars, 20, 200, 60);
  const hardMaxLines = clampInt(o.hardMaxLines, 1, 8, 5);
  const shape = o.shape || sampleShape(rng, o.profile);
  const target = Math.max(1, Math.min(hardMaxLines, clampInt(shape.lines, 1, 8, 1)));
  const budget = Array.isArray(shape.chars)
    ? shape.chars.map(([lo, hi]) => Math.round(lo + rng() * Math.max(0, hi - lo)))
    : [];

  let pieces = clauses(clean).flatMap((s) =>
    s.length > hardMaxChars ? hardSplit(s, hardMaxChars) : [s],
  );
  if (!pieces.length) return [];

  while (pieces.length > target) {
    let best = -1;
    let bestLen = Infinity;
    let safe = -1;
    let safeLen = Infinity;
    for (let i = 0; i < pieces.length - 1; i += 1) {
      const joined = joinClauses(pieces[i], pieces[i + 1]);
      if (joined.length < safeLen && joined.length <= hardMaxChars) {
        safe = i;
        safeLen = joined.length;
      }
      if (joined.length < bestLen) {
        best = i;
        bestLen = joined.length;
      }
    }
    const pick = safe >= 0 ? safe : best;
    pieces.splice(pick, 2, joinClauses(pieces[pick], pieces[pick + 1]));
  }

  let guard = 0;
  while (pieces.length < target && guard < 8) {
    guard += 1;
    const order = pieces.map((s, i) => ({ s, i })).sort((a, b) => b.s.length - a.s.length);
    let didSplit = false;
    for (const { s, i } of order) {
      if (s.length < 8) continue;
      const want = budget[pieces.length] ?? Math.max(2, Math.round(s.length / 2));
      const pair = splitAtClause(s, want);
      if (pair) {
        pieces.splice(i, 1, ...pair);
        didSplit = true;
        break;
      }
    }
    if (!didSplit) break;
  }

  pieces = pieces.flatMap((s) => (s.length > hardMaxChars ? hardSplit(s, hardMaxChars) : [s]));
  return pieces.filter(Boolean);
}
