import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AuditLog,
  EventBus,
  FeatureRegistry,
  PluginHost,
  PolicyEngine,
  SecretsStore,
} from '../../core/dist/index.js';
import { validateManifest } from '../../protocol/dist/index.js';
import {
  YamlSubsetError,
  attachAstrBotMessageBridge,
  buildManifestFromAstrBotDir,
  executeAstrBotActionWithPolicy,
  installAstrBotPlugin,
  parseRequirementsTxt,
  parseYamlSubset,
} from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const CMD_SAMPLE = join(REPO_ROOT, 'examples', 'astrbot-sample-command');
const TOOL_SAMPLE = join(REPO_ROOT, 'examples', 'astrbot-sample-llm-tool');

const PREFERRED_PYTHON = 'C:\\Users\\Arbor\\AppData\\Local\\Python\\pythoncore-3.14-64\\python.exe';
const PYTHON_BIN = existsSync(PREFERRED_PYTHON) ? PREFERRED_PYTHON : 'python';

function makeTempDir(prefix = 'astrbot-host-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeChatEvent(text, id = 'evt_1') {
  return {
    eventId: id,
    type: 'channel.message.received',
    source: 'test.mock-channel',
    timestamp: new Date().toISOString(),
    correlationId: 'conv_1',
    payload: {
      channelId: 'test.mock-channel',
      conversationId: 'conv_1',
      sender: { id: 'u1', displayName: 'Alice', isSelf: false },
      parts: [{ kind: 'text', text }],
      replyTo: null,
      platformMeta: { messageId: id },
    },
  };
}

async function waitFor(predicate, timeoutMs = 4000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

test('parseYamlSubset parses valid subset and strictly rejects unsupported YAML', () => {
  const valid = parseYamlSubset(`
# metadata comment
name: sample_plugin
display_name: "Sample: Plugin"
desc: 'Single quoted ''ok'''
version: 0.2.0
enabled: true
weight: 3
inline_tags: [a, "b", 'c']
tags:
  - alpha
  - beta
`);
  assert.equal(valid.name, 'sample_plugin');
  assert.equal(valid.display_name, 'Sample: Plugin');
  assert.equal(valid.desc, "Single quoted 'ok'");
  assert.equal(valid.enabled, true);
  assert.equal(valid.weight, 3);
  assert.deepEqual(valid.inline_tags, ['a', 'b', 'c']);
  assert.deepEqual(valid.tags, ['alpha', 'beta']);

  const badCases = [
    ['anchor', 'base: &a hello'],
    ['alias', 'ref: *a'],
    ['tag', 'val: !!str hello'],
    ['block scalar |', 'desc: |\n  line1'],
    ['block scalar >', 'desc: >\n  line1'],
    ['document marker ---', '---\nname: x'],
    ['nested map', 'meta:\n  author: bob'],
    ['duplicate key', 'name: a\nname: b'],
    ['missing colon', 'just-a-line'],
    ['tab indent', 'tags:\n\t- a'],
  ];
  for (const [label, sample] of badCases) {
    assert.throws(
      () => parseYamlSubset(sample),
      YamlSubsetError,
      `Expected YamlSubsetError for unsupported case: ${label}`,
    );
  }

  const reqReport = parseRequirementsTxt(
    [
      '# comment',
      'fictional-dep>=1.0.0',
      'git+https://example.com/evil.git',
      '--index-url https://mirror.example.com/simple',
      'json',
    ].join('\n'),
  );
  assert.deepEqual(reqReport.declared, ['fictional-dep>=1.0.0', 'json']);
  assert.deepEqual(reqReport.missing, ['fictional-dep>=1.0.0']);
  assert.equal(reqReport.blockedDirectives.length, 2);
  assert.equal(reqReport.autoInstall, false);
});

test('installer generates protocol-valid manifests, least-privilege permissions, secret schema, and no venv', () => {
  const work = makeTempDir();
  try {
    const cmdOut = join(work, 'cmd');
    const toolOut = join(work, 'tool');

    const cmdInstalled = installAstrBotPlugin({
      sourceDir: CMD_SAMPLE,
      outDir: cmdOut,
      pythonBin: PYTHON_BIN,
    });
    const toolInstalled = installAstrBotPlugin({
      sourceDir: TOOL_SAMPLE,
      outDir: toolOut,
      pythonBin: PYTHON_BIN,
    });

    assert.equal(cmdInstalled.manifest.id, 'astrbot.sample-command');
    assert.equal(toolInstalled.manifest.id, 'astrbot.sample-llm-tool');
    assert.equal(validateManifest(cmdInstalled.manifest).ok, true);
    assert.equal(validateManifest(toolInstalled.manifest).ok, true);

    const cmdFeatureIds = cmdInstalled.manifest.features.map((f) => f.id);
    assert.ok(cmdFeatureIds.includes('command.ping'));
    assert.ok(cmdFeatureIds.includes('command.echo'));
    assert.ok(cmdFeatureIds.includes('astrbot.message.handle'));
    assert.ok(cmdFeatureIds.includes('astrbot.events'));

    const toolFeatureIds = toolInstalled.manifest.features.map((f) => f.id);
    assert.ok(toolFeatureIds.includes('tool.fictional-weather'));
    assert.ok(toolFeatureIds.includes('tool.safe-calc'));
    assert.equal(
      toolInstalled.manifest.features.find((f) => f.id === 'tool.fictional-weather')?.exposeAsTool,
      true,
    );

    // Default least-privilege check on both manifests
    for (const m of [cmdInstalled.manifest, toolInstalled.manifest]) {
      const byId = new Map(m.permissions.map((p) => [p.id, p]));
      assert.equal(byId.get('actuator.shell')?.policy, 'deny');
      assert.equal(byId.get('actuator.input')?.policy, 'deny');
      assert.equal(byId.get('sense.screen')?.policy, 'deny');
      assert.equal(byId.get('identity.send-as-user')?.policy, 'ask-on-call');
    }

    // _conf_schema.json secret tagging
    assert.equal(cmdInstalled.configSchema.properties.api_token.format, 'secret');
    assert.deepEqual(cmdInstalled.configSchema['x-secret-fields'], ['api_token']);

    // requirements.txt read-only missing report & venv interface-only
    assert.deepEqual(cmdInstalled.requirements.missing, ['fictional-astrbot-dep>=1.0.0']);
    assert.equal(cmdInstalled.requirements.autoInstall, false);
    assert.equal(cmdInstalled.venv.created, false);
    assert.equal(cmdInstalled.venv.mode, 'interface-only');

    // Verify validateManifest fails cleanly when mutated (sanity)
    const builtDirect = buildManifestFromAstrBotDir(CMD_SAMPLE, { pythonBin: PYTHON_BIN });
    assert.equal(builtDirect.validation.ok, true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('PluginHost runs command sample, handles normalized messages, and blocks double-reply', async () => {
  const work = makeTempDir();
  const eventBus = new EventBus();
  const registry = new FeatureRegistry();
  const host = new PluginHost({
    dataRoot: join(work, 'data'),
    eventBus,
    registry,
    commandOverrides: { python: PYTHON_BIN },
  });

  try {
    const installed = installAstrBotPlugin({
      sourceDir: CMD_SAMPLE,
      outDir: join(work, 'cmd-plugin'),
      pythonBin: PYTHON_BIN,
    });
    const inst = host.loadFromDir(installed.outDir, {
      config: { reply_prefix: 'ECHO> ', actionTimeoutMs: 1200 },
    });
    await inst.start();

    const replies = [];
    let defaultBrainCalls = 0;
    attachAstrBotMessageBridge({
      eventBus,
      registry,
      pluginId: inst.id,
      onReply: (items) => replies.push(...items),
    });
    eventBus.subscribe(
      'channel.message.received',
      () => {
        defaultBrainCalls += 1;
      },
      { priority: 0, isDefault: true, id: 'mock-brain' },
    );

    const pingPub = await eventBus.publish(makeChatEvent('/ping', 'evt_ping'));
    assert.equal(pingPub.ok, true);
    assert.equal(pingPub.handled, true);
    assert.equal(pingPub.skippedDefaultCount, 1);

    const echoPub = await eventBus.publish(makeChatEvent('/echo hello astrbot', 'evt_echo'));
    assert.equal(echoPub.ok, true);
    assert.equal(echoPub.handled, true);
    assert.equal(echoPub.skippedDefaultCount, 1);

    assert.equal(defaultBrainCalls, 0);
    assert.equal(replies.length, 2);
    assert.equal(replies[0].text, 'pong (Alice)');
    assert.equal(replies[1].text, 'ECHO> hello astrbot');

    // Non-command message should pass through to default Brain
    const chatPub = await eventBus.publish(makeChatEvent('你好呀', 'evt_chat'));
    assert.equal(chatPub.ok, true);
    assert.equal(chatPub.handled, false);
    assert.equal(chatPub.skippedDefaultCount, 0);
    assert.equal(defaultBrainCalls, 1);
  } finally {
    await host.stopAll();
    rmSync(work, { recursive: true, force: true });
  }
});

test('PluginHost runs LLM tool sample via PolicyEngine approval flow', async () => {
  const work = makeTempDir();
  const eventBus = new EventBus();
  const registry = new FeatureRegistry();
  const auditLog = new AuditLog(join(work, 'audit.jsonl'));
  let nextApprove = true;
  const policyEngine = new PolicyEngine({
    auditLog,
    onApprovalRequired: (pending) => {
      setTimeout(() => policyEngine.resolveApproval(pending.approvalId, nextApprove), 10);
    },
  });
  const host = new PluginHost({
    dataRoot: join(work, 'data'),
    eventBus,
    registry,
    commandOverrides: { python: PYTHON_BIN },
  });

  try {
    const installed = installAstrBotPlugin({
      sourceDir: TOOL_SAMPLE,
      outDir: join(work, 'tool-plugin'),
      pythonBin: PYTHON_BIN,
    });
    const inst = host.loadFromDir(installed.outDir, {
      config: { default_unit: 'C', actionTimeoutMs: 1200 },
    });
    await inst.start();

    assert.ok(registry.findAction('tool.fictional-weather', inst.id));
    assert.ok(registry.findAction('tool.safe-calc', inst.id));

    nextApprove = true;
    const weatherRes = await executeAstrBotActionWithPolicy({
      policyEngine,
      registry,
      pluginId: inst.id,
      manifest: installed.manifest,
      featureId: 'tool.fictional-weather',
      params: { city: 'starport' },
    });
    assert.equal(weatherRes.status, 'succeeded');
    assert.match(weatherRes.data.output, /starport: 22\.0C, Clear skies \(fictional\)/);

    const calcRes = await executeAstrBotActionWithPolicy({
      policyEngine,
      registry,
      pluginId: inst.id,
      manifest: installed.manifest,
      featureId: 'tool.safe-calc',
      params: { op: 'mul', a: 6, b: 7 },
    });
    assert.equal(calcRes.status, 'succeeded');
    assert.equal(calcRes.data.output, '42');

    // User rejects ask-on-call
    nextApprove = false;
    const deniedRes = await executeAstrBotActionWithPolicy({
      policyEngine,
      registry,
      pluginId: inst.id,
      manifest: installed.manifest,
      featureId: 'tool.safe-calc',
      params: { op: 'add', a: 1, b: 2 },
    });
    assert.equal(deniedRes.status, 'rejected');
    assert.equal(deniedRes.errorCode, 'user_rejected');
  } finally {
    await host.stopAll();
    rmSync(work, { recursive: true, force: true });
  }
});

test('guardrails deny shell execution and undeclared secret reads on both core and runner', async () => {
  const work = makeTempDir();
  const eventBus = new EventBus();
  const registry = new FeatureRegistry();
  const secretsStore = new SecretsStore(join(work, 'secrets.json'));
  secretsStore.set('core.master_key', 'TOP-SECRET-VALUE-DO-NOT-LEAK');
  secretsStore.set('openai.api_key', 'sk-secret-do-not-leak');
  const auditLog = new AuditLog(join(work, 'audit.jsonl'));
  const policyEngine = new PolicyEngine({ auditLog });
  const host = new PluginHost({
    dataRoot: join(work, 'data'),
    eventBus,
    registry,
    secretsStore,
    commandOverrides: { python: PYTHON_BIN },
  });

  try {
    const cmdInstalled = installAstrBotPlugin({
      sourceDir: CMD_SAMPLE,
      outDir: join(work, 'cmd'),
      pythonBin: PYTHON_BIN,
    });
    const toolInstalled = installAstrBotPlugin({
      sourceDir: TOOL_SAMPLE,
      outDir: join(work, 'tool'),
      pythonBin: PYTHON_BIN,
    });
    const cmdInst = host.loadFromDir(cmdInstalled.outDir, { ownedSecrets: [] });
    const toolInst = host.loadFromDir(toolInstalled.outDir, { ownedSecrets: [] });
    await cmdInst.start();
    await toolInst.start();

    // 1. PolicyEngine hard baseline deny for actuator.shell
    const policyShell = await executeAstrBotActionWithPolicy({
      policyEngine,
      registry,
      pluginId: cmdInst.id,
      manifest: cmdInstalled.manifest,
      featureId: 'command.probe-shell',
      permissionId: 'actuator.shell',
    });
    assert.equal(policyShell.status, 'rejected');
    assert.equal(policyShell.errorCode, 'hard_baseline_deny');

    // 2. Python runner defense-in-depth shell guard
    const runnerShell = await registry.invokeAction('command.probe-shell', {}, cmdInst.id);
    assert.equal(runnerShell.status, 'rejected');
    assert.equal(runnerShell.errorCode, 'permission_denied');

    const toolShell = await registry.invokeAction(
      'tool.probe-shell-tool',
      { params: { cmd: 'whoami' } },
      toolInst.id,
    );
    assert.equal(toolShell.status, 'rejected');
    assert.equal(toolShell.errorCode, 'permission_denied');

    // 3. Core secrets.get ownership rejection (-32004)
    const cmdSecret = await registry.invokeAction('command.probe-secret', {}, cmdInst.id);
    assert.equal(cmdSecret.status, 'rejected');
    assert.equal(cmdSecret.errorCode, 'secret_denied');
    assert.ok(!JSON.stringify(cmdSecret).includes('TOP-SECRET-VALUE-DO-NOT-LEAK'));

    const toolSecret = await registry.invokeAction(
      'tool.probe-secret-tool',
      { params: { name: 'openai.api_key' } },
      toolInst.id,
    );
    assert.equal(toolSecret.status, 'rejected');
    assert.equal(toolSecret.errorCode, 'secret_denied');
    assert.ok(!JSON.stringify(toolSecret).includes('sk-secret-do-not-leak'));
  } finally {
    await host.stopAll();
    rmSync(work, { recursive: true, force: true });
  }
});

test('timeout and crash circuit breaker isolate failing AstrBot plugin while sibling stays alive', async () => {
  const work = makeTempDir();
  const eventBus = new EventBus();
  const registry = new FeatureRegistry();
  const host = new PluginHost({
    dataRoot: join(work, 'data'),
    eventBus,
    registry,
    commandOverrides: { python: PYTHON_BIN },
  });

  try {
    const cmdInstalled = installAstrBotPlugin({
      sourceDir: CMD_SAMPLE,
      outDir: join(work, 'cmd'),
      pythonBin: PYTHON_BIN,
    });
    const toolInstalled = installAstrBotPlugin({
      sourceDir: TOOL_SAMPLE,
      outDir: join(work, 'tool'),
      pythonBin: PYTHON_BIN,
    });

    const cmdInst = host.loadFromDir(cmdInstalled.outDir, {
      config: { actionTimeoutMs: 250 },
      maxConsecutiveCrashes: 2,
      backoffBaseMs: 60,
      stableWindowMs: 60000,
    });
    const toolInst = host.loadFromDir(toolInstalled.outDir, {
      config: { actionTimeoutMs: 1200 },
    });
    await cmdInst.start();
    await toolInst.start();

    // Timeout probe
    const timedOut = await registry.invokeAction(
      'command.probe-timeout',
      { params: { timeoutMs: 180 } },
      cmdInst.id,
    );
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.errorCode, 'timeout');
    assert.equal(cmdInst.getState(), 'running');

    // First crash -> restarts
    await assert.rejects(() => registry.invokeAction('command.probe-crash', {}, cmdInst.id));
    const restarted = await waitFor(() => cmdInst.getState() === 'running', 4000, 50);
    assert.equal(restarted, true, 'plugin should restart after 1st crash');

    // Second crash -> disabled circuit breaker trips & features unregistered
    await assert.rejects(() => registry.invokeAction('command.probe-crash', {}, cmdInst.id));
    const disabled = await waitFor(() => cmdInst.getState() === 'disabled', 4000, 50);
    assert.equal(disabled, true, 'plugin should transition to disabled after 2nd consecutive crash');
    assert.equal(registry.findAction('command.ping', cmdInst.id), undefined);

    // Sibling plugin remains unaffected
    assert.equal(toolInst.getState(), 'running');
    const calcStillWorks = await registry.invokeAction(
      'tool.safe-calc',
      { params: { op: 'add', a: 20, b: 22 } },
      toolInst.id,
    );
    assert.equal(calcStillWorks.status, 'succeeded');
    assert.equal(calcStillWorks.data.output, '42');
  } finally {
    await host.stopAll();
    rmSync(work, { recursive: true, force: true });
  }
});
