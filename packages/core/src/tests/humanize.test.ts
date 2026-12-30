/**
 * Ported verbatim in semantics from dsh-plugins/dsh-pet/tests/humanize.test.mjs
 * (9/9 test cases preserved without weakening any assertion).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHumanizer, type HumanizerOptions } from '../pipeline/humanize.js';

const off = (): HumanizerOptions => ({
  enabled: false,
  periodStrip: 0,
  repeatHead: 0,
  dropOneChar: 0,
  cutTail: 0,
});

const quiet = (extra: HumanizerOptions = {}): HumanizerOptions => ({
  periodStrip: 0,
  repeatHead: 0,
  dropOneChar: 0,
  cutTail: 0,
  rng: () => 0.99,
  ...extra,
});

describe('humanize (ported from dsh-pet/tests/humanize.test.mjs)', () => {
  it('disabled passes the array through untouched', () => {
    const humanize = createHumanizer(off);
    const lines = ['我在。', '好的。'];
    assert.deepEqual(humanize(lines), lines);
  });

  it('short bubbles lose a trailing period when asked', () => {
    const humanize = createHumanizer(() => quiet({ periodStrip: 1, rng: () => 0 }));
    assert.deepEqual(humanize(['我在。']), ['我在']);
    assert.deepEqual(humanize(['嗯？']), ['嗯？']);
  });

  it('long sentences are never touched', () => {
    const humanize = createHumanizer(() => ({
      periodStrip: 1,
      repeatHead: 1,
      dropOneChar: 1,
      cutTail: 0,
      rng: () => 0,
    }));
    const long = '今天下午我去了一趟超市，买了很多东西，回来的时候雨下得很大，衣服都湿了一半。';
    assert.deepEqual(humanize([long]), [long]);
  });

  it('interjections are doubled and other short lines repeat their head', () => {
    const humanize = createHumanizer(() => quiet({ repeatHead: 1, rng: () => 0 }));
    assert.deepEqual(humanize(['嗯']), ['嗯嗯']);
    assert.deepEqual(humanize(['我在']), ['我在我在']);
  });

  it('one rule per bubble: a period strip blocks the other rules', () => {
    const humanize = createHumanizer(() => ({
      periodStrip: 1,
      repeatHead: 1,
      dropOneChar: 1,
      cutTail: 1,
      rng: () => 0,
    }));
    assert.deepEqual(humanize(['好的。']), ['好的']);
  });

  it('a single character can be dropped from a longer bubble', () => {
    const humanize = createHumanizer(() => quiet({ dropOneChar: 1, rng: () => 0 }));
    const out = humanize(['我在图书馆等']);
    assert.equal(out.length, 1);
    assert.equal(out[0].length, 5);
    assert.equal(out[0], '我图书馆等');
  });

  it('cutTail drops the trailing clause of an already-long bubble', () => {
    const humanize = createHumanizer(() => quiet({ cutTail: 1, rng: () => 0 }));
    const raw = '我今天下午去了超市买了很多东西，然后晚上回家吃饭';
    const out = humanize([raw]);
    assert.equal(out.length, 1);
    assert.ok(out[0].length < raw.length);
    assert.ok(out[0].startsWith('我今天下午去了超市'));
  });

  it('the same filler marker two rounds in a row is stripped as a whole', () => {
    const humanize = createHumanizer(() => quiet());
    const out = humanize(['说实话我觉得这个不错', '说实话我也这么想']);
    assert.equal(out[1], '我也这么想');
  });

  it('empty input and blank lines fall back safely', () => {
    const humanize = createHumanizer(() => quiet());
    assert.deepEqual(humanize([]), []);
    assert.deepEqual(humanize(['   ']), ['   ']);
  });
});
