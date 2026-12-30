import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  RelationshipState,
  floorOf,
  levelOf,
} from '../src/relationship-state.mjs';
import { createRpcHandler } from '../src/main.mjs';

const DAY = 86400000;

function makeFixture(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cb-m2-rel-'));
  let clock = new Date('2026-12-20T12:00:00+08:00').getTime();
  const rel = new RelationshipState({
    dataDir: dir,
    config,
    now: () => new Date(clock),
  });
  return {
    dir,
    rel,
    advance: (ms) => {
      clock += ms;
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('RelationshipState evolution rules', () => {
  it('maps 0-100 score to L1-L5 with thresholds 25/45/70/90', () => {
    assert.equal(levelOf(0), 1);
    assert.equal(levelOf(24), 1);
    assert.equal(levelOf(25), 2);
    assert.equal(levelOf(44.9), 2);
    assert.equal(levelOf(45), 3);
    assert.equal(levelOf(70), 4);
    assert.equal(levelOf(90), 5);
    assert.equal(levelOf(100), 5);
    assert.deepEqual(
      [1, 2, 3, 4, 5].map((l) => floorOf(l)),
      [0, 25, 45, 70, 90],
    );
  });

  it('starts at 40 and awards +1 every 30 explicit onTurn() calls', () => {
    const f = makeFixture();
    try {
      assert.equal(f.rel.score, DEFAULT_CONFIG.defaultScore);
      for (let i = 0; i < 29; i += 1) {
        const r = f.rel.onTurn();
        assert.equal(r.gained, 0);
      }
      assert.equal(f.rel.score, 40);
      const t30 = f.rel.onTurn();
      assert.equal(t30.gained, 1);
      assert.equal(t30.score, 41);
      assert.equal(t30.turnsTotal, 30);
    } finally {
      f.close();
    }
  });

  it('awards +2 per shared experience capped at 100', () => {
    const f = makeFixture({ defaultScore: 99 });
    try {
      const r1 = f.rel.addExperience('第一次虚拟探险');
      assert.equal(r1.gained, 1);
      assert.equal(r1.score, 100);
      assert.equal(r1.experiences, 1);
      assert.equal(f.rel.addExperience('第二次').gained, 0);
    } finally {
      f.close();
    }
  });

  it('clamps adjust to +/-5, requires reason, triggers sulking, and clears on forgive (+3)', () => {
    const f = makeFixture({ defaultScore: 60 });
    try {
      assert.equal(f.rel.adjust(3, '').ok, false);
      assert.equal(f.rel.adjust(0, '无变化').ok, false);

      const up = f.rel.adjust(99, '认真倾听');
      assert.equal(up.ok, true);
      assert.equal(up.appliedDelta, 5);
      assert.equal(up.score, 65);
      assert.equal(up.mood, 'calm');

      const drop = f.rel.adjust(-9, '忘记约定');
      assert.equal(drop.ok, true);
      assert.equal(drop.appliedDelta, -5);
      assert.equal(drop.score, 60);
      assert.equal(drop.mood, 'sulking');
      assert.ok(f.rel.render().includes('生闷气'));

      const forgiven = f.rel.forgive('诚恳道歉');
      assert.equal(forgiven.ok, true);
      assert.equal(forgiven.mood, 'calm');
      assert.equal(forgiven.score, 63);
    } finally {
      f.close();
    }
  });

  it('decays 1 per idle day, capped at 3 days, floor 5, at most once per day', () => {
    const f = makeFixture({ defaultScore: 50 });
    try {
      f.rel.onTurn();
      f.advance(5 * DAY);
      assert.equal(f.rel.applyDecay(), true);
      assert.equal(f.rel.score, 47);
      // Same day second call does nothing
      assert.equal(f.rel.applyDecay(), false);
      assert.equal(f.rel.score, 47);

      // Floor at 5
      f.rel.data.score = 6;
      f.advance(4 * DAY);
      assert.equal(f.rel.applyDecay(), true);
      assert.equal(f.rel.score, 5);
    } finally {
      f.close();
    }
  });

  it('renders neutral defaults without address when empty, and honours custom profile', () => {
    const f = makeFixture({ defaultScore: 50 });
    try {
      const defText = f.rel.render();
      assert.ok(defText.includes('L3'));
      assert.ok(defText.includes('50/100'));
      assert.equal(defText.includes('称呼方式'), false);

      f.rel.updateConfig({
        profile: {
          levelName: { 3: '测试档名' },
          address: { 3: '测试称呼' },
          guide: { 3: '测试互动指引' },
        },
      });
      const customText = f.rel.render();
      assert.ok(customText.includes('测试档名'));
      assert.ok(customText.includes('称呼方式：测试称呼'));
      assert.ok(customText.includes('测试互动指引'));
    } finally {
      f.close();
    }
  });
});

describe('official.relationship JSON-RPC handler', () => {
  it('enforces NOT_INITIALIZED, runs full lifecycle, and persists only inside dataDir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-m2-rpc-'));
    try {
      const handle = createRpcHandler();

      // Before initialize -> -32002
      const pre = handle({ jsonrpc: '2.0', id: 1, method: 'health', params: {} });
      assert.equal(pre.error?.code, -32002);

      // initialize -> start -> context.get -> action.execute -> health -> stop
      const init = handle({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { dataDir: dir, config: {} },
      });
      assert.equal(init.result.health, 'ok');
      assert.ok(init.result.features.includes('relationship.context'));

      assert.equal(handle({ jsonrpc: '2.0', id: 3, method: 'start', params: {} }).result.started, true);

      const ctx1 = handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'context.get',
        params: { feature: 'relationship.context' },
      });
      assert.ok(ctx1.result.text.includes('40/100'));
      assert.ok(ctx1.result.text.length <= 600);

      const act = handle({
        jsonrpc: '2.0',
        id: 5,
        method: 'action.execute',
        params: { action: 'relationship.experience', params: { label: '一起看日落' } },
      });
      assert.equal(act.result.status, 'succeeded');
      assert.equal(act.result.data.score, 42);

      const ctx2 = handle({
        jsonrpc: '2.0',
        id: 6,
        method: 'context.get',
        params: { feature: 'relationship.context' },
      });
      assert.ok(ctx2.result.text.includes('42/100'));

      const health = handle({ jsonrpc: '2.0', id: 7, method: 'health', params: {} });
      assert.equal(health.result.status, 'ok');

      const unknown = handle({ jsonrpc: '2.0', id: 8, method: 'no.such.method', params: {} });
      assert.equal(unknown.error?.code, -32601);

      const stop = handle({ jsonrpc: '2.0', id: 9, method: 'stop', params: {} });
      assert.equal(stop.result.stopped, true);

      const persisted = JSON.parse(readFileSync(join(dir, 'relationship.json'), 'utf8'));
      assert.equal(persisted.score, 42);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
