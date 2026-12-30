import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../../protocol/dist/index.js';
import { StardewStateReader, formatStateSummary } from '../src/state-reader.mjs';
import { createRpcHandler } from '../src/main.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(__dirname, '..', 'manifest.json');
const FIXTURE_PATH = resolve(__dirname, 'fixtures', 'sample-state.json');

async function startMockServer(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}/state`,
    close: () => new Promise((r) => server.close(r)),
  };
}

describe('official.stardew manifest', () => {
  it('passes validateManifest with priority 60 and maxChars 600', () => {
    const raw = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
    const res = validateManifest(raw);
    assert.equal(res.ok, true, JSON.stringify(res.errors ?? []));
    assert.equal(res.value.id, 'official.stardew');
    assert.equal(res.value.category, 'extension');
    assert.deepEqual(res.value.managedProcesses, []);

    const ctx = res.value.features.find((f) => f.id === 'stardew.context');
    assert.ok(ctx);
    assert.equal(ctx.kind, 'context-provider');
    assert.equal(ctx.priority, 60);
    assert.equal(ctx.maxChars, 600);

    const act = res.value.features.find((f) => f.id === 'stardew.state.get');
    assert.ok(act);
    assert.equal(act.kind, 'action');
    assert.equal(act.exposeAsTool, true);
  });
});

describe('StardewStateReader local file mode', () => {
  it('reads fictional fixture, renders summary <= maxChars, and supports sections', async () => {
    const reader = new StardewStateReader({
      config: { stateFile: FIXTURE_PATH, maxChars: 600 },
    });

    const health = await reader.checkHealth();
    assert.equal(health.status, 'ok');
    assert.ok(health.detail.includes('Starlight Farm'));

    const summary = await reader.getSummary();
    assert.equal(summary.ok, true);
    assert.equal(summary.source, 'file');
    assert.ok(summary.text.length <= 600);
    assert.ok(summary.text.includes('Starlight Farm'));
    assert.ok(summary.text.includes('Spring Day 14 Y1 10:30'));
    assert.ok(summary.text.includes('Sunny'));
    assert.ok(summary.text.includes('Pelican Town Square'));
    assert.ok(summary.text.includes('210/270'));
    assert.ok(summary.text.includes('1450g'));
    assert.ok(summary.text.includes('Parsnip x12 (ready)'));
    assert.ok(summary.text.includes('Introductions'));

    const allSec = await reader.querySection('all');
    assert.equal(allSec.ok, true);
    assert.equal(allSec.section, 'all');
    assert.equal(allSec.data.farm.name, 'Starlight Farm');

    const playerSec = await reader.querySection('player');
    assert.equal(playerSec.ok, true);
    assert.equal(playerSec.data.gold, 1450);

    const farmSec = await reader.querySection('farm');
    assert.equal(farmSec.ok, true);
    assert.equal(farmSec.data.name, 'Starlight Farm');

    const cropsSec = await reader.querySection('crops');
    assert.equal(cropsSec.ok, true);
    assert.equal(cropsSec.data.length, 3);

    const questsSec = await reader.querySection('quests');
    assert.equal(questsSec.ok, true);
    assert.equal(questsSec.data.length, 2);

    const badSec = await reader.querySection('inventory');
    assert.equal(badSec.ok, false);
    assert.equal(badSec.errorCode, 'invalid_section');
  });

  it('truncates long summaries cleanly within maxChars', () => {
    const sample = {
      farm: { name: 'Starlight Farm' },
      date: { season: 'Summer', day: 21, year: 2, time: '18:00' },
      weather: 'Rainy',
      player: { location: 'Mountain Lake Shore', energy: 95, maxEnergy: 270, gold: 9850 },
      crops: Array.from({ length: 20 }, (_, i) => ({
        name: `AncientCrop${i}`,
        count: i + 1,
        daysToHarvest: i % 5,
      })),
      quests: Array.from({ length: 8 }, (_, i) => ({
        title: `Community Request Number ${i + 1}`,
        progress: `${i}/10`,
      })),
    };
    const text = formatStateSummary(sample, 120);
    assert.ok(text.length <= 120, `expected <=120 chars, got ${text.length}`);
    assert.ok(text.endsWith('...'));
  });
});

describe('StardewStateReader HTTP mode & graceful degradation', () => {
  it('reads state from an ephemeral local HTTP server', async () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    const srv = await startMockServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...fixture, farm: { ...fixture.farm, name: 'Moonbeam HTTP Farm' } }));
    });
    try {
      const reader = new StardewStateReader({ config: { stateUrl: srv.url, timeoutMs: 2000 } });
      const health = await reader.checkHealth();
      assert.equal(health.status, 'ok');
      assert.ok(health.detail.includes('source=http'));

      const summary = await reader.getSummary();
      assert.equal(summary.ok, true);
      assert.equal(summary.source, 'http');
      assert.ok(summary.text.includes('Moonbeam HTTP Farm'));
    } finally {
      await srv.close();
    }
  });

  it('degrades gracefully on unconfigured, missing file, malformed JSON, non-object JSON, non-200, timeout, and unreachable HTTP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-m3-stardew-'));
    try {
      // Unconfigured
      const unconf = new StardewStateReader({ config: {} });
      assert.equal((await unconf.readState()).errorCode, 'not_configured');
      assert.equal((await unconf.checkHealth()).status, 'degraded');

      // Missing file
      const missing = new StardewStateReader({ config: { stateFile: join(dir, 'nope.json') } });
      assert.equal((await missing.readState()).errorCode, 'file_not_found');
      assert.equal((await missing.checkHealth()).status, 'degraded');

      // Malformed JSON
      const badJsonPath = join(dir, 'bad.json');
      writeFileSync(badJsonPath, '{not json', 'utf8');
      const badJson = new StardewStateReader({ config: { stateFile: badJsonPath } });
      assert.equal((await badJson.readState()).errorCode, 'invalid_json');
      assert.equal((await badJson.checkHealth()).status, 'degraded');

      // Non-object JSON
      const arrJsonPath = join(dir, 'arr.json');
      writeFileSync(arrJsonPath, '[1,2,3]', 'utf8');
      const arrJson = new StardewStateReader({ config: { stateFile: arrJsonPath } });
      assert.equal((await arrJson.readState()).errorCode, 'invalid_state_format');

      // HTTP 500
      const srv500 = await startMockServer((_req, res) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
      });
      try {
        const r500 = new StardewStateReader({ config: { stateUrl: srv500.url } });
        assert.equal((await r500.readState()).errorCode, 'http_error');
        assert.equal((await r500.checkHealth()).status, 'degraded');
      } finally {
        await srv500.close();
      }

      // HTTP timeout
      const srvSlow = await startMockServer(() => {
        // intentionally never respond
      });
      try {
        const rSlow = new StardewStateReader({ config: { stateUrl: srvSlow.url, timeoutMs: 80 } });
        assert.equal((await rSlow.readState()).errorCode, 'http_timeout');
        assert.equal((await rSlow.checkHealth()).status, 'degraded');
      } finally {
        srvSlow.closeAllConnections?.();
        await srvSlow.close();
      }

      // Unreachable HTTP port (bind then close)
      const closedSrv = await startMockServer((_req, res) => res.end('{}'));
      const deadUrl = closedSrv.url;
      await closedSrv.close();
      const rDead = new StardewStateReader({ config: { stateUrl: deadUrl, timeoutMs: 500 } });
      assert.equal((await rDead.readState()).errorCode, 'http_unreachable');
      assert.equal((await rDead.checkHealth()).status, 'degraded');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('official.stardew JSON-RPC handler', () => {
  it('enforces lifecycle, returns safe degraded context, and switches sources via onConfigChanged', async () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    const logs = [];
    const srv = await startMockServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...fixture, weather: 'Stormy' }));
    });
    try {
      const handle = createRpcHandler({ log: (m) => logs.push(m) });

      // Before initialize -> -32002
      const pre = await handle({ jsonrpc: '2.0', id: 1, method: 'health', params: {} });
      assert.equal(pre.error?.code, -32002);

      // Initialize unconfigured -> degraded but alive
      const init = await handle({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { dataDir: '', config: {} },
      });
      assert.equal(init.result.health, 'degraded');
      assert.deepEqual(init.result.features, ['stardew.context', 'stardew.state.get']);

      assert.equal((await handle({ jsonrpc: '2.0', id: 3, method: 'start', params: {} })).result.started, true);

      // Unconfigured context.get returns empty string safely
      const emptyCtx = await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'context.get',
        params: { feature: 'stardew.context' },
      });
      assert.equal(emptyCtx.result.feature, 'stardew.context');
      assert.equal(emptyCtx.result.text, '');

      // Unconfigured action.execute returns structured failed
      const failAct = await handle({
        jsonrpc: '2.0',
        id: 5,
        method: 'action.execute',
        params: { action: 'stardew.state.get', params: { section: 'farm' } },
      });
      assert.equal(failAct.result.status, 'failed');
      assert.equal(failAct.result.errorCode, 'not_configured');

      // Unknown action rejected
      const unkAct = await handle({
        jsonrpc: '2.0',
        id: 6,
        method: 'action.execute',
        params: { action: 'stardew.mutate', params: {} },
      });
      assert.equal(unkAct.result.status, 'rejected');

      // Switch to local fixture file via onConfigChanged
      const cfgFile = await handle({
        jsonrpc: '2.0',
        id: 7,
        method: 'onConfigChanged',
        params: { config: { stateFile: FIXTURE_PATH, maxChars: 600 } },
      });
      assert.equal(cfgFile.result.applied, true);
      assert.equal((await handle({ jsonrpc: '2.0', id: 8, method: 'health', params: {} })).result.status, 'ok');

      const fileCtx = await handle({
        jsonrpc: '2.0',
        id: 9,
        method: 'context.get',
        params: { feature: 'stardew.context' },
      });
      assert.ok(fileCtx.result.text.includes('Sunny'));

      // Switch to HTTP mock server via onConfigChanged
      await handle({
        jsonrpc: '2.0',
        id: 10,
        method: 'onConfigChanged',
        params: { config: { stateUrl: srv.url, timeoutMs: 2000 } },
      });
      const httpCtx = await handle({
        jsonrpc: '2.0',
        id: 11,
        method: 'context.get',
        params: { feature: 'stardew.context' },
      });
      assert.ok(httpCtx.result.text.includes('Stormy'));

      const httpAct = await handle({
        jsonrpc: '2.0',
        id: 12,
        method: 'action.execute',
        params: { action: 'stardew.state.get', params: { section: 'quests' } },
      });
      assert.equal(httpAct.result.status, 'succeeded');
      assert.equal(httpAct.result.data.source, 'http');
      assert.equal(httpAct.result.data.section, 'quests');
      assert.equal(httpAct.result.data.state.length, 2);

      // Unknown context feature / unknown RPC method
      const badCtx = await handle({
        jsonrpc: '2.0',
        id: 13,
        method: 'context.get',
        params: { feature: 'other.context' },
      });
      assert.equal(badCtx.error?.code, -32601);

      const badMethod = await handle({ jsonrpc: '2.0', id: 14, method: 'no.such', params: {} });
      assert.equal(badMethod.error?.code, -32601);

      const stop = await handle({ jsonrpc: '2.0', id: 15, method: 'stop', params: {} });
      assert.equal(stop.result.stopped, true);
    } finally {
      await srv.close();
    }
  });
});
