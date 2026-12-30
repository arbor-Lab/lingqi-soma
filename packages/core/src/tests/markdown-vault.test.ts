import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarkdownVaultMemoryStore, extractWikilinks, sanitizeFilenameStem } from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const EXAMPLE_VAULT_DIR = resolve(REPO_ROOT, 'examples', 'memory-vault');

describe('MarkdownVaultMemoryStore (B4.5)', () => {
  it('writes .md files with frontmatter, wikilinks, safe filenames, and supports Chinese search', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b45-vault-'));
    const store = new MarkdownVaultMemoryStore({ vaultDir: dir });

    try {
      const m1 = store.write({
        id: 'v_001',
        content: '周末在星露谷种了草莓，还打算去[[矿洞探险|下矿]]。',
        source: 'chat',
        tags: ['星露谷', '游戏'],
        metadata: { title: '星露谷:种草莓?*测试' },
      });
      // Duplicate title collision should get a distinct safe filename
      const m2 = store.write({
        id: 'v_002',
        content: '另一条同名笔记，提到[[星露谷:种草莓?*测试]]。',
        source: 'chat',
        tags: ['测试'],
        metadata: { title: '星露谷:种草莓?*测试' },
      });

      const file1 = store.getFilePath(m1.id);
      const file2 = store.getFilePath(m2.id);
      assert.ok(file1 && existsSync(file1));
      assert.ok(file2 && existsSync(file2));
      assert.notEqual(file1, file2);

      const md1 = readFileSync(file1, 'utf8');
      assert.ok(md1.startsWith('---\n'));
      assert.ok(md1.includes('id: v_001'));
      assert.ok(md1.includes('  - 星露谷'));
      assert.ok(md1.includes('[[矿洞探险|下矿]]'));
      assert.deepEqual(extractWikilinks(md1), ['矿洞探险']);
      assert.equal(sanitizeFilenameStem('CON'), 'memory');

      // Chinese search: 3-char word, 3-char substring, 2-char word
      const hit3 = store.search('星露谷');
      assert.equal(hit3.some((h) => h.entry.id === 'v_001' && h.matchMode === 'fts'), true);

      const hitSub3 = store.search('露谷种');
      assert.equal(hitSub3.length, 1);
      assert.equal(hitSub3[0].entry.id, 'v_001');
      assert.equal(hitSub3[0].matchMode, 'fts');

      const hit2 = store.search('草莓');
      assert.equal(hit2.some((h) => h.entry.id === 'v_001' && h.matchMode === 'substring'), true);
      assert.equal(hit2.some((h) => h.entry.id === 'v_002' && h.matchMode === 'substring'), true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rebuilds index identically after deleting SQLite index DB', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b45-rebuild-'));
    let store = new MarkdownVaultMemoryStore({ vaultDir: dir });

    try {
      store.write({
        id: 'r_1',
        content: '秋天在农场收割了南瓜，记录进[[收获日记]]。',
        source: 'chat',
        tags: ['农场'],
        metadata: { title: '南瓜收割' },
      });
      store.write({
        id: 'r_2',
        content: '今年的收获日记总结了[[南瓜收割]]的经验。',
        source: 'notes',
        tags: ['总结'],
        metadata: { title: '收获日记' },
      });

      const beforeIds = store.search('南瓜').map((h) => h.entry.id);
      const indexPath = store.indexDbPath;
      store.close();

      // Delete the disposable SQLite index completely
      assert.equal(existsSync(indexPath), true);
      unlinkSync(indexPath);
      assert.equal(existsSync(indexPath), false);

      // Reopen store -> automatically rebuilds index from .md source of truth
      store = new MarkdownVaultMemoryStore({ vaultDir: dir });
      const afterIds = store.search('南瓜').map((h) => h.entry.id);
      assert.deepEqual(afterIds, beforeIds);
      assert.equal(store.search('收割了').length, 1);

      const rebuildReport = store.rebuildIndex();
      assert.equal(rebuildReport.scanned, 2);
      assert.equal(rebuildReport.added, 2);
      assert.deepEqual(
        store.search('南瓜').map((h) => h.entry.id),
        beforeIds,
      );
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('syncs external file edits, additions, and deletions into the index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b45-sync-'));
    const store = new MarkdownVaultMemoryStore({ vaultDir: dir });

    try {
      store.write({
        id: 's_1',
        content: '初始内容：今天喝了绿茶。',
        source: 'chat',
        tags: ['饮品'],
        metadata: { title: '喝茶记录' },
      });
      const filePath = store.getFilePath('s_1');
      assert.ok(filePath);

      // External edit (simulating user editing in Obsidian)
      const edited = readFileSync(filePath, 'utf8').replace('绿茶', '乌龙茶');
      writeFileSync(filePath, edited + '\n补充：还配了桂花糕。\n', { encoding: 'utf8' });

      // External new file without frontmatter
      const extPath = join(dir, '外部新增笔记.md');
      writeFileSync(extPath, '这是在 Obsidian 里手工新建的咖啡心得。', { encoding: 'utf8' });

      const sync1 = store.sync();
      assert.equal(sync1.updated, 1);
      assert.equal(sync1.added, 1);
      assert.equal(store.search('乌龙茶')[0]?.entry.id, 's_1');
      assert.equal(store.search('桂花糕')[0]?.entry.id, 's_1');
      assert.equal(store.search('咖啡心得').length, 1);
      assert.equal(store.search('绿茶').length, 0);

      // External delete
      unlinkSync(filePath);
      const sync2 = store.sync();
      assert.equal(sync2.removed, 1);
      assert.equal(store.get('s_1'), null);
      assert.equal(store.search('乌龙茶').length, 0);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('expands 1-hop neighbors (outgoing links + incoming backlinks) and persists annotate()', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b45-graph-'));
    const store = new MarkdownVaultMemoryStore({ vaultDir: dir });

    try {
      store.write({
        id: 'n_a',
        content: '节点A引用了[[节点B]]和[[不存在的目标]]。',
        source: 'chat',
        tags: ['图谱'],
        metadata: { title: '节点A' },
      });
      store.write({
        id: 'n_b',
        content: '节点B引用了[[节点C]]。',
        source: 'chat',
        tags: ['图谱'],
        metadata: { title: '节点B' },
      });
      store.write({
        id: 'n_c',
        content: '节点C是终点笔记。',
        source: 'chat',
        tags: ['图谱'],
        metadata: { title: '节点C' },
      });

      const neighborsB = store.getNeighbors('n_b');
      assert.ok(neighborsB);
      assert.deepEqual(
        neighborsB.outgoing.map((e) => e.id),
        ['n_c'],
      );
      assert.deepEqual(
        neighborsB.incoming.map((e) => e.id),
        ['n_a'],
      );

      const neighborsA = store.getNeighbors('节点A');
      assert.ok(neighborsA);
      assert.deepEqual(
        neighborsA.outgoing.map((e) => e.id),
        ['n_b'],
      );
      assert.deepEqual(neighborsA.unresolvedOutgoing, ['不存在的目标']);

      // annotate() persists to .md frontmatter, updates search, and survives rebuildIndex()
      const annotated = store.annotate('n_b', {
        confirmed: true,
        correctedText: '更正说明：节点B还关联了蓝莓计划',
        updatedAt: 1767000123000,
      });
      assert.ok(annotated);
      assert.equal(annotated.annotation?.confirmed, true);
      assert.equal(annotated.annotation?.correctedText, '更正说明：节点B还关联了蓝莓计划');
      assert.equal(annotated.annotation?.updatedAt, 1767000123000);

      const bPath = store.getFilePath('n_b');
      assert.ok(bPath);
      const bMd = readFileSync(bPath, 'utf8');
      assert.ok(bMd.includes('confirmed: true'));
      assert.ok(bMd.includes('蓝莓计划'));
      assert.equal(store.search('蓝莓计划')[0]?.entry.id, 'n_b');

      store.rebuildIndex();
      const afterRebuild = store.get('n_b');
      assert.equal(afterRebuild?.annotation?.confirmed, true);
      assert.equal(afterRebuild?.annotation?.correctedText, '更正说明：节点B还关联了蓝莓计划');
      assert.equal(afterRebuild?.annotation?.updatedAt, 1767000123000);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads examples/memory-vault cleanly using an isolated temp index', () => {
    const tmpIndexDir = mkdtempSync(join(tmpdir(), 'cb-b45-example-idx-'));
    const store = new MarkdownVaultMemoryStore({
      vaultDir: EXAMPLE_VAULT_DIR,
      indexDbPath: join(tmpIndexDir, 'example.db'),
    });

    try {
      assert.equal(store.search('星露谷').length >= 1, true);
      assert.equal(store.search('红茶').length >= 1, true);
      const neighbors = store.getNeighbors('demo_strawberry');
      assert.ok(neighbors);
      assert.equal(neighbors.outgoing.length, 2);
      assert.equal(neighbors.incoming.length, 2);
    } finally {
      store.close();
      rmSync(tmpIndexDir, { recursive: true, force: true });
    }
  });
});
