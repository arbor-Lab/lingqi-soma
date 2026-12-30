/**
 * Conservative private-reply humanizer ported from dsh-plugins/dsh-pet/lib/humanize.js.
 * Preserves exact behavioral semantics: <=20 chars only, at most one rule per bubble,
 * long sentences untouched except low-probability cutTail, consecutive filler deduplication.
 */

const MARKERS = ['说实话', '其实', '就是', '然后', '所以', '总之'];
const SHORT_MAX = 20;

export interface HumanizerOptions {
  enabled?: boolean;
  periodStrip?: number;
  repeatHead?: number;
  dropOneChar?: number;
  cutTail?: number;
  rng?: () => number;
}

function stripPeriod(seg: string, p: number, rng: () => number): string {
  if (seg.length > SHORT_MAX) return seg;
  if (!/。[”"』）)]?$/.test(seg)) return seg;
  if (rng() >= p) return seg;
  return seg.replace(/。[”"』）)]?$/, '');
}

function repeatHead(seg: string, p: number, rng: () => number): string {
  if (!seg.length || seg.length > SHORT_MAX) return seg;
  if (rng() >= p) return seg;
  if (/^[嗯哦对好哈啊]/.test(seg)) return seg[0] + seg;
  if (seg.length < 2) return seg;
  return seg.slice(0, 2) + seg;
}

function dropOneChar(seg: string, p: number, rng: () => number): string {
  if (seg.length < 6 || seg.length > SHORT_MAX) return seg;
  if (rng() >= p) return seg;
  const at = 1 + Math.floor(rng() * (seg.length - 2));
  if (!/[^\s，。！？、,.!?]/.test(seg[at])) return seg;
  return seg.slice(0, at) + seg.slice(at + 1);
}

function cutTail(seg: string, p: number, rng: () => number): string {
  if (seg.length <= 18) return seg;
  if (rng() >= p) return seg;
  for (const mark of ['，', '、', ' ']) {
    const cut = seg.lastIndexOf(mark, seg.length - 4);
    if (cut >= 8) return seg.slice(0, cut);
  }
  return seg;
}

export function createHumanizer(optsFn?: () => HumanizerOptions): (lines: string[]) => string[] {
  const recent: string[] = [];
  return function humanize(lines: string[]): string[] {
    const o = (optsFn && optsFn()) || {};
    if (o.enabled === false) return lines;
    const rng = typeof o.rng === 'function' ? o.rng : Math.random;
    const out: string[] = [];
    for (const raw of lines) {
      const rawText = String(raw || '').trim();
      if (!rawText) continue;
      let seg = rawText;
      seg = stripPeriod(seg, Number(o.periodStrip ?? 0.6), rng);
      if (seg === rawText) seg = repeatHead(seg, Number(o.repeatHead ?? 0.03), rng);
      if (seg === rawText) seg = dropOneChar(seg, Number(o.dropOneChar ?? 0.02), rng);
      if (seg === rawText) seg = cutTail(seg, Number(o.cutTail ?? 0.05), rng);

      const head = seg.slice(0, 2);
      if (recent.length && recent[recent.length - 1] === head && seg.length >= 6) {
        const marker = MARKERS.find((m) => seg.startsWith(m));
        if (marker && seg.length > marker.length + 2) {
          seg = seg.slice(marker.length).trim();
        }
      }
      if (!seg) continue;
      recent.push(seg.slice(0, 2));
      if (recent.length > 8) recent.shift();
      out.push(seg);
    }
    return out.length ? out : lines;
  };
}
