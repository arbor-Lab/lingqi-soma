/**
 * Ported verbatim in semantics from dsh-plugins/dsh-pet/tests/splitlines.test.mjs
 * (8/8 test cases preserved without weakening any assertion).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, sampleShape, normalizeProfile } from '../pipeline/split-lines.js';

function legacyReference(text: string, maxChars = 42, maxLines = 3): string[] {
  const clean = String(text ?? '')
    .replace(/\r/g, '')
    .trim();
  if (!clean) return [];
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

function lcg(seed = 42): () => number {
  let state = seed >>> 0;
  return function rng() {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const corpus = [
  '',
  '嗯。',
  '笑死我了',
  '你好。今天有点累。晚点聊。',
  '我刚到杭州，先去找个地方吃饭。',
  '好吧，那我现在过去找你，大概十分钟到，你在门口等我一下。',
  '第一句。第二句！第三句？第四句；第五句…最后一句。',
  'hello\nworld\nthis is a test',
  '一'.repeat(150),
  '前面没有标点的一段很长的文字'.repeat(8),
  '好的。\n记住这个\n还有这个',
];

describe('splitLines (ported from dsh-pet/tests/splitlines.test.mjs)', () => {
  it('legacy positional call is byte-identical to the old implementation', () => {
    const legacyCases = [...corpus, '好的。\n- 记住这个\n- 还有这个', '- 第一行\n* 第二行'];
    for (const text of legacyCases) {
      assert.deepEqual(splitLines(text, 42, 3), legacyReference(text, 42, 3), JSON.stringify(text));
    }
    const rng = lcg(7);
    const marks = ['。', '！', '？', '，', '、', ' ', '\n', 'a', '好'];
    for (let round = 0; round < 200; round += 1) {
      let text = '';
      const len = Math.floor(rng() * 90);
      for (let i = 0; i < len; i += 1) text += marks[Math.floor(rng() * marks.length)];
      assert.deepEqual(splitLines(text, 42, 3), legacyReference(text, 42, 3), JSON.stringify(text));
    }
  });

  it('a four-character reply stays one bubble for every sampled shape', () => {
    const rng = lcg(11);
    for (let i = 0; i < 500; i += 1) {
      const out = splitLines('笑死我了', { rng, hardMaxChars: 60, hardMaxLines: 5 });
      assert.equal(out.length, 1);
    }
  });

  it('the new path never drops words', () => {
    const rng = lcg(3);
    const strip = (s: string) => String(s).replace(/\s+/g, '');
    for (const text of corpus) {
      if (!text.trim()) continue;
      for (let i = 0; i < 60; i += 1) {
        const out = splitLines(text, { rng, hardMaxChars: 60, hardMaxLines: 5 });
        assert.ok(out.length > 0);
        assert.equal(strip(out.join('')), strip(text), JSON.stringify(text));
      }
    }
  });

  it('hard wall: no bubble exceeds hardMaxChars', () => {
    const rng = lcg(19);
    for (let i = 0; i < 100; i += 1) {
      const out = splitLines(corpus[9], { rng, hardMaxChars: 60, hardMaxLines: 5 });
      for (const line of out) assert.ok(line.length <= 60, `${line.length}: ${line}`);
    }
    const edge = '一'.repeat(60) + '，' + '二'.repeat(30);
    for (let i = 0; i < 50; i += 1) {
      const out = splitLines(edge, { rng, hardMaxChars: 60, hardMaxLines: 5 });
      for (const line of out) assert.ok(line.length <= 60, `${line.length}: ${line}`);
    }
  });

  it('a long reply stays within hardMaxLines', () => {
    const rng = lcg(23);
    const text =
      '今天下午我去了一趟超市，买了点水果和牛奶，回来的时候雨下得很大，衣服都湿了一半，晚上可能不出门了。';
    for (let i = 0; i < 100; i += 1) {
      const out = splitLines(text, { rng, hardMaxChars: 60, hardMaxLines: 5 });
      assert.ok(out.length <= 5, `${out.length} bubbles`);
    }
  });

  it('empty or whitespace-only input produces no bubbles', () => {
    assert.deepEqual(splitLines('', { hardMaxChars: 60, hardMaxLines: 5 }), []);
    assert.deepEqual(splitLines('   \n  ', { hardMaxChars: 60, hardMaxLines: 5 }), []);
    assert.deepEqual(splitLines('', 42, 3), []);
  });

  it('sampleShape honours configured weights within 3%', () => {
    const profile = [
      { w: 1, lines: 1, chars: [[1, 3]] },
      { w: 3, lines: 2, chars: [[2, 5]] },
    ];
    const rng = lcg(5);
    const counts = [0, 0];
    const rounds = 40000;
    for (let i = 0; i < rounds; i += 1) {
      const shape = sampleShape(rng, profile);
      counts[shape.lines === 1 ? 0 : 1] += 1;
    }
    assert.ok(Math.abs(counts[0] / rounds - 0.25) < 0.03, String(counts[0] / rounds));
  });

  it('normalizeProfile ignores malformed entries and keeps good ones', () => {
    const profile = normalizeProfile([
      { w: 2, lines: 1, chars: [[1, 4]] },
      { w: 1, lines: 3, chars: 'nope' },
      null,
      { w: 0, lines: 0, chars: [[5, 2]] },
    ]);
    assert.ok(profile);
    assert.equal(profile.length, 2);
    assert.deepEqual(profile[1].chars[0], [5, 5]);
    assert.equal(normalizeProfile([]), null);
    assert.equal(normalizeProfile('bad'), null);
  });
});
