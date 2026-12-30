import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ContextAssembler,
  SqliteMemoryStore,
  loadPersonaFromFiles,
  migrateFishMemoryJson,
  type ContextSource,
} from '../index.js';

describe('SqliteMemoryStore & fish-memory migration (B4)', () => {
  it('supports write, get, search (Chinese FTS5 trigram + 2-char substring), annotate, and delete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b4-mem-'));
    const dbPath = join(dir, 'memory.db');
    const store = new SqliteMemoryStore(dbPath);

    try {
      const m1 = store.write({
        id: 'mem_001',
        content: '周末在星露谷种了草莓，还一起去矿洞挖铜矿。',
        source: 'chat',
        tags: ['星露谷', '游戏'],
      });
      const m2 = store.write({
        id: 'mem_002',
        content: '学习了 TypeScript 编译器配置和本地优先架构。',
        source: 'notes',
        tags: ['技术'],
      });

      // get() returns backend-agnostic MemoryEntry (no rowid/SQL fields)
      const fetched = store.get('mem_001');
      assert.ok(fetched);
      assert.equal(fetched.id, m1.id);
      assert.equal(fetched.content, m1.content);
      assert.equal('rowid' in (fetched as unknown as Record<string, unknown>), false);

      // Chinese 3+ char word -> FTS5 trigram hit
      const wordHits = store.search('星露谷');
      assert.equal(wordHits.length, 1);
      assert.equal(wordHits[0].entry.id, 'mem_001');
      assert.equal(wordHits[0].matchMode, 'fts');

      // Chinese arbitrary 3+ char substring -> FTS5 trigram hit
      const sub3Hits = store.search('露谷种');
      assert.equal(sub3Hits.length, 1);
      assert.equal(sub3Hits[0].entry.id, 'mem_001');
      assert.equal(sub3Hits[0].matchMode, 'fts');

      // Chinese 2-char word -> LIKE substring fallback hit
      const sub2Hits = store.search('草莓');
      assert.equal(sub2Hits.length, 1);
      assert.equal(sub2Hits[0].entry.id, 'mem_001');
      assert.equal(sub2Hits[0].matchMode, 'substring');

      // English keyword -> FTS5 hit
      const enHits = store.search('TypeScript');
      assert.equal(enHits.length, 1);
      assert.equal(enHits[0].entry.id, m2.id);

      // annotate() with confirmed / correctedText / updatedAt and re-index search
      const annotated = store.annotate('mem_001', {
        confirmed: true,
        correctedText: '后来改种了蓝莓并卖掉了收成',
        updatedAt: 1767000000000,
      });
      assert.ok(annotated);
      assert.equal(annotated.annotation?.confirmed, true);
      assert.equal(annotated.annotation?.correctedText, '后来改种了蓝莓并卖掉了收成');
      assert.equal(annotated.annotation?.updatedAt, 1767000000000);

      // Search hits updated correctedText
      const correctedHits = store.search('蓝莓');
      assert.equal(correctedHits.length, 1);
      assert.equal(correctedHits[0].entry.id, 'mem_001');

      // delete() removes both primary row and FTS index
      assert.equal(store.delete('mem_001'), true);
      assert.equal(store.get('mem_001'), null);
      assert.equal(store.search('星露谷').length, 0);
      assert.equal(store.search('草莓').length, 0);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates fictional fish-memory JSON fixtures and makes every entry searchable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b4-migrate-'));
    const fixtureDir = join(dir, 'fish-sample');
    const dbPath = join(dir, 'memory.db');
    const store = new SqliteMemoryStore(dbPath);

    try {
      // Create two fictional fish-memory JSON files (object-wrapped + bare array)
      writeFileSync(
        join(dir, 'sample-a.json'),
        JSON.stringify({
          workspace: 'demo',
          memories: [
            {
              id: 'fish_1',
              content: '虚构记忆一：喜欢在雨天喝热红茶听轻音乐。',
              tags: ['偏好', '饮品'],
              createdAt: '2026-12-01T10:00:00+08:00',
              importance: 0.8,
            },
            {
              id: 'fish_2',
              text: '虚构记忆二：约好周五晚上一起联机钓鱼。',
              keywords: ['约定', '钓鱼'],
              timestamp: 1764650000000,
            },
          ],
        }),
        { encoding: 'utf8' },
      );
      writeFileSync(
        join(dir, 'sample-b.json'),
        JSON.stringify([
          {
            id: 'fish_3',
            summary: '虚构记忆三：养了一只叫团子的橘猫。',
            tags: ['宠物'],
          },
          {
            id: 'fish_4',
            content: '虚构记忆四：偏爱简约深色界面风格。',
            tags: ['界面'],
          },
        ]),
        { encoding: 'utf8' },
      );

      const report = migrateFishMemoryJson(
        [join(dir, 'sample-a.json'), join(dir, 'sample-b.json')],
        store,
      );
      assert.equal(report.filesScanned, 2);
      assert.equal(report.imported, 4);
      assert.equal(report.errors.length, 0);

      // Every imported entry is searchable
      assert.equal(store.search('热红茶')[0]?.entry.id, 'fish_1');
      assert.equal(store.search('联机钓鱼')[0]?.entry.id, 'fish_2');
      assert.equal(store.search('团子')[0]?.entry.id, 'fish_3');
      assert.equal(store.search('深色界面')[0]?.entry.id, 'fish_4');
      assert.equal(fixtureDir.length > 0, true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Persona & ContextAssembler (B4)', () => {
  it('merges context-providers in descending numeric priority order with fictional persona', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b4-persona-'));
    try {
      const personaPath = join(dir, 'persona.txt');
      const examplesPath = join(dir, 'persona_examples.txt');
      writeFileSync(personaPath, '\uFEFF你是一个虚构的本地测试助手，名叫小星。', { encoding: 'utf8' });
      writeFileSync(examplesPath, '# 注释行\n早安呀！\n今天也要加油。\n', { encoding: 'utf8' });

      const persona = loadPersonaFromFiles({ personaPath, examplesPath, name: '小星' });
      const sources: ContextSource[] = [
        {
          pluginId: 'p.low',
          featureId: 'low.ctx',
          priority: 10,
          maxChars: 100,
          fetch: async () => ({ feature: 'low.ctx', text: '[LOW-10]' }),
        },
        {
          pluginId: 'p.high',
          featureId: 'high.ctx',
          priority: 100,
          maxChars: 100,
          fetch: async () => ({ feature: 'high.ctx', text: '[HIGH-100]' }),
        },
        {
          pluginId: 'p.mid',
          featureId: 'mid.ctx',
          priority: 50,
          maxChars: 100,
          fetch: async () => ({ feature: 'mid.ctx', text: '[MID-50]' }),
        },
      ];

      const assembler = new ContextAssembler();
      const res = await assembler.assemble({ persona, sources });

      assert.deepEqual(
        res.sections.map((s) => s.priority),
        [100, 50, 10],
      );
      const idxPersona = res.systemPrompt.indexOf('小星');
      const idxHigh = res.systemPrompt.indexOf('[HIGH-100]');
      const idxMid = res.systemPrompt.indexOf('[MID-50]');
      const idxLow = res.systemPrompt.indexOf('[LOW-10]');
      assert.ok(idxPersona >= 0 && idxPersona < idxHigh && idxHigh < idxMid && idxMid < idxLow);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('truncates snippets exceeding maxChars and records a warning', async () => {
    const assembler = new ContextAssembler();
    const res = await assembler.assemble({
      sources: [
        {
          pluginId: 'p.verbose',
          featureId: 'verbose.ctx',
          priority: 80,
          maxChars: 10,
          fetch: async () => ({
            feature: 'verbose.ctx',
            text: '一二三四五六七八九十超过长度的部分会被截断',
          }),
        },
      ],
    });

    assert.equal(res.sections.length, 1);
    assert.equal(res.sections[0].text, '一二三四五六七八九十');
    assert.equal(res.sections[0].text.length, 10);
    assert.equal(res.sections[0].truncated, true);
    assert.ok(res.warnings.some((w) => w.includes('truncated')));
  });

  it('skips timed-out providers without blocking fast providers', async () => {
    const assembler = new ContextAssembler();
    const started = Date.now();
    const res = await assembler.assemble({
      providerTimeoutMs: 80,
      sources: [
        {
          pluginId: 'p.slow',
          featureId: 'slow.ctx',
          priority: 90,
          maxChars: 100,
          fetch: () =>
            new Promise((resolvePromise) => {
              const t = setTimeout(
                () => resolvePromise({ feature: 'slow.ctx', text: 'never' }),
                5000,
              );
              t.unref?.();
            }),
        },
        {
          pluginId: 'p.fast',
          featureId: 'fast.ctx',
          priority: 20,
          maxChars: 100,
          fetch: async () => ({ feature: 'fast.ctx', text: '快速上下文已到达' }),
        },
      ],
    });
    const elapsed = Date.now() - started;

    assert.ok(elapsed < 1000, `expected non-blocking assembly, took ${elapsed}ms`);
    assert.equal(res.sections.length, 1);
    assert.equal(res.sections[0].featureId, 'fast.ctx');
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].featureId, 'slow.ctx');
    assert.equal(res.skipped[0].reason, 'timeout');
  });
});
