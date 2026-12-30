import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RPC_ERROR_CODES, type EventEnvelope } from '@companionbot/protocol';
import {
  EventBus,
  FeatureRegistry,
  ManifestLoadError,
  PluginHost,
  RpcCallError,
  SecretsStore,
  type PluginState,
} from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// dist/tests -> dist -> core -> packages -> repo root
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const EXAMPLE_STDIO_DIR = resolve(REPO_ROOT, 'examples', 'channel-stdio');

function resolvePythonBin(): string {
  if (process.env.COMPANIONBOT_TEST_PYTHON && existsSync(process.env.COMPANIONBOT_TEST_PYTHON)) {
    return process.env.COMPANIONBOT_TEST_PYTHON;
  }
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const py314 = join(localAppData, 'Python', 'pythoncore-3.14-64', 'python.exe');
  if (localAppData && existsSync(py314)) {
    return py314;
  }
  return 'python';
}

function waitUntil(predicate: () => boolean, timeoutMs = 4000, intervalMs = 25): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolvePromise, rejectPromise) => {
    const tick = () => {
      if (predicate()) {
        resolvePromise();
        return;
      }
      if (Date.now() >= deadline) {
        rejectPromise(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

describe('PluginHost & FeatureRegistry (B2 integration)', () => {
  it('runs full closed loop with examples/channel-stdio/src/main.py', async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'cb-b2-stdio-'));
    const eventBus = new EventBus();
    const registry = new FeatureRegistry();
    const host = new PluginHost({
      dataRoot,
      eventBus,
      registry,
      commandOverrides: { python: resolvePythonBin() },
    });

    try {
      const receivedEvents: EventEnvelope[] = [];
      eventBus.subscribe('channel.message.received', (evt) => {
        receivedEvents.push(evt);
      });

      const plugin = host.loadFromDir(EXAMPLE_STDIO_DIR);
      const boot = await plugin.start();
      assert.equal(boot.init.health, 'ok');
      assert.equal(boot.start.started, true);
      assert.equal(plugin.getState(), 'running');

      // Registry has all 3 features by kind
      assert.equal(registry.listByKind('event-source').length, 1);
      assert.equal(registry.listByKind('action').length, 1);
      assert.equal(registry.listContextProviders().length, 1);

      // Inject plain text line -> plugin emits channel.message.received -> EventBus receives it
      plugin.sendRawLine('你好，这是B2集成测试消息');
      await waitUntil(() => receivedEvents.length === 1, 3000);
      const evt = receivedEvents[0];
      assert.equal(evt.type, 'channel.message.received');
      const parts = evt.payload.parts as Array<{ kind: string; text?: string }>;
      assert.equal(parts[0].text, '你好，这是B2集成测试消息');

      // context.get via registry
      const ctxProvider = registry.listContextProviders()[0];
      const ctxRes = await ctxProvider.handlers.getContext({ feature: ctxProvider.feature.id });
      assert.ok(ctxRes.text.includes('本地终端'));

      // action.execute(channel.send) via registry
      const sendRes = await registry.invokeAction('channel.send', {
        target: { channelId: 'example.channel-stdio', conversationId: 'local' },
        parts: [{ kind: 'text', text: '收到B2测试回复！' }],
        replyTo: null,
      });
      assert.equal(sendRes.status, 'succeeded');
      console.log('[B2-E2E] received event:', JSON.stringify({ type: evt.type, text: parts[0].text }));
      console.log('[B2-E2E] context.get:', JSON.stringify(ctxRes));
      console.log('[B2-E2E] channel.send result:', JSON.stringify(sendRes));

      // health ok
      const healthRes = await plugin.health();
      assert.equal(healthRes.status, 'ok');

      // stop cleans up and unregisters features
      const stopRes = await plugin.stop();
      assert.equal(stopRes.stopped, true);
      assert.equal(plugin.getState(), 'stopped');
      assert.equal(registry.listAll().length, 0);
    } finally {
      await host.stopAll();
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it('rejects invalid manifest without spawning a process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b2-badmanifest-'));
    const host = new PluginHost({
      dataRoot: join(dir, 'data'),
      eventBus: new EventBus(),
      registry: new FeatureRegistry(),
    });
    try {
      const pluginDir = join(dir, 'bad-plugin');
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'test.bad',
          name: 'Bad',
          version: '0.1.0',
          apiVersion: '1.0',
          entry: { command: ['node', 'main.mjs'], transport: 'http' },
          features: [{ id: 'f1', kind: 'action' }],
          permissions: [],
          platforms: ['windows'],
        }),
        { encoding: 'utf8' },
      );
      assert.throws(() => host.loadFromDir(dir), (err) => err instanceof ManifestLoadError);
      assert.equal(host.listPlugins().length, 0);
      assert.equal(existsSync(pluginDir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('restarts crashing plugin with backoff and disables after max consecutive crashes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b2-crash-'));
    const eventBus = new EventBus();
    const registry = new FeatureRegistry();
    const host = new PluginHost({
      dataRoot: join(dir, 'data'),
      eventBus,
      registry,
      commandOverrides: { node: process.execPath },
    });

    try {
      const pluginDir = join(dir, 'crasher');
      writeFileSync(
        join(dir, 'crasher.mjs'),
        [
          "import readline from 'node:readline';",
          'const rl = readline.createInterface({ input: process.stdin });',
          "rl.on('line', (line) => {",
          '  const msg = JSON.parse(line);',
          "  if (msg.method === 'initialize') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { features: ['test.ping'], health: 'ok' } }));",
          "  } else if (msg.method === 'start') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { started: true } }));",
          '    setTimeout(() => process.exit(1), 30);',
          '  }',
          '});',
        ].join('\n'),
        { encoding: 'utf8' },
      );
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'test.crasher',
          name: 'Crasher',
          version: '0.1.0',
          apiVersion: '1.0',
          entry: { command: ['node', 'crasher.mjs'], transport: 'stdio' },
          features: [{ id: 'test.ping', kind: 'action' }],
          permissions: [],
          platforms: ['windows', 'macos', 'linux'],
        }),
        { encoding: 'utf8' },
      );

      const states: PluginState[] = [];
      const plugin = host.loadFromDir(dir, {
        maxConsecutiveCrashes: 3,
        backoffBaseMs: 40,
        stableWindowMs: 5000,
        onStateChange: (s) => states.push(s),
      });

      await plugin.start();
      await waitUntil(() => plugin.getState() === 'disabled', 4000);

      const stats = plugin.getStats();
      assert.equal(stats.state, 'disabled');
      assert.equal(stats.consecutiveCrashes, 3);
      assert.equal(stats.totalRestarts, 2);
      assert.ok(states.includes('restarting'));
      assert.ok(states.includes('disabled'));
      assert.equal(registry.listAll().length, 0);
      assert.equal(existsSync(pluginDir), false);
    } finally {
      await host.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces secrets.get ownership: allows own secret and denies cross-plugin secret', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b2-secrets-'));
    const secretsStore = new SecretsStore(join(dir, 'data', 'secrets.json'));
    const ownSecret = 'sk-fake-own-secret-1111';
    const otherSecret = 'sk-fake-other-secret-2222';
    secretsStore.set('PLUGIN_A_TOKEN', ownSecret);
    secretsStore.set('PLUGIN_B_TOKEN', otherSecret);

    const host = new PluginHost({
      dataRoot: join(dir, 'data'),
      eventBus: new EventBus(),
      registry: new FeatureRegistry(),
      secretsStore,
      commandOverrides: { node: process.execPath },
    });

    try {
      writeFileSync(
        join(dir, 'secret-tester.mjs'),
        [
          "import readline from 'node:readline';",
          'const rl = readline.createInterface({ input: process.stdin });',
          'let nextId = 100;',
          'const pending = new Map();',
          'function askSecret(name) {',
          '  const id = nextId++;',
          '  return new Promise((res) => {',
          '    pending.set(id, res);',
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id, method: 'secrets.get', params: { name } }));",
          '  });',
          '}',
          "rl.on('line', async (line) => {",
          '  const msg = JSON.parse(line);',
          '  if (pending.has(msg.id)) {',
          '    const fn = pending.get(msg.id);',
          '    pending.delete(msg.id);',
          '    fn(msg);',
          '    return;',
          '  }',
          "  if (msg.method === 'initialize') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { features: ['test.probe'], health: 'ok' } }));",
          "  } else if (msg.method === 'start') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { started: true } }));",
          "  } else if (msg.method === 'stop') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopped: true } }));",
          "  } else if (msg.method === 'action.execute') {",
          "    const own = await askSecret('PLUGIN_A_TOKEN');",
          "    const other = await askSecret('PLUGIN_B_TOKEN');",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { status: 'succeeded', data: { own, other } } }));",
          '  }',
          '});',
        ].join('\n'),
        { encoding: 'utf8' },
      );
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'test.secrets',
          name: 'Secret Tester',
          version: '0.1.0',
          apiVersion: '1.0',
          entry: { command: ['node', 'secret-tester.mjs'], transport: 'stdio' },
          features: [{ id: 'test.probe', kind: 'action' }],
          permissions: [],
          secretsDelivery: 'rpc',
          platforms: ['windows', 'macos', 'linux'],
        }),
        { encoding: 'utf8' },
      );

      const plugin = host.loadFromDir(dir, { ownedSecrets: ['PLUGIN_A_TOKEN'] });
      await plugin.start();
      const res = await plugin.executeAction({ feature: 'test.probe' });
      assert.equal(res.status, 'succeeded');

      const data = res.data as {
        own: { result?: { name: string; value: string } };
        other: { error?: { code: number; message: string } };
      };
      assert.equal(data.own.result?.name, 'PLUGIN_A_TOKEN');
      assert.equal(data.own.result?.value, ownSecret);
      assert.equal(data.other.error?.code, RPC_ERROR_CODES.SECRET_DENIED);
      assert.equal(data.other.error?.message.includes(otherSecret), false);
    } finally {
      await host.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('times out hanging RPC calls and tears down managedProcesses on stop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b2-timeout-managed-'));
    const host = new PluginHost({
      dataRoot: join(dir, 'data'),
      eventBus: new EventBus(),
      registry: new FeatureRegistry(),
      commandOverrides: { node: process.execPath },
    });

    try {
      writeFileSync(
        join(dir, 'sleeper.mjs'),
        'setInterval(() => {}, 10000);\n',
        { encoding: 'utf8' },
      );
      writeFileSync(
        join(dir, 'hanger.mjs'),
        [
          "import readline from 'node:readline';",
          'const rl = readline.createInterface({ input: process.stdin });',
          "rl.on('line', (line) => {",
          '  const msg = JSON.parse(line);',
          "  if (msg.method === 'initialize') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { features: ['test.hang'], health: 'ok' } }));",
          "  } else if (msg.method === 'start') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { started: true } }));",
          "  } else if (msg.method === 'stop') {",
          "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopped: true } }));",
          '  }',
          '  // Intentionally ignore health() to trigger timeout',
          '});',
        ].join('\n'),
        { encoding: 'utf8' },
      );
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'test.hanger',
          name: 'Hanger',
          version: '0.1.0',
          apiVersion: '1.0',
          entry: { command: ['node', 'hanger.mjs'], transport: 'stdio' },
          features: [{ id: 'test.hang', kind: 'action' }],
          permissions: [],
          managedProcesses: [
            { id: 'bg_worker', name: 'BG Worker', command: ['node', 'sleeper.mjs'] },
          ],
          platforms: ['windows', 'macos', 'linux'],
        }),
        { encoding: 'utf8' },
      );

      const plugin = host.loadFromDir(dir, { rpcTimeoutMs: 120 });
      await plugin.start();

      const runningStats = plugin.getStats();
      assert.equal(runningStats.managedProcesses.length, 1);
      assert.equal(runningStats.managedProcesses[0].running, true);
      assert.ok((runningStats.managedProcesses[0].pid ?? 0) > 0);

      await assert.rejects(
        () => plugin.health(),
        (err) => err instanceof RpcCallError && err.code === RPC_ERROR_CODES.TIMEOUT,
      );

      await plugin.stop();
      assert.equal(plugin.getStats().managedProcesses.length, 0);
    } finally {
      await host.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
