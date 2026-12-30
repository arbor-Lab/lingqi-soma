#!/usr/bin/env node
/**
 * M1 B6 20-Turn Real Model API E2E Acceptance Runner.
 *
 * Security & isolation guarantees:
 *   - Reads model.json & secrets.json (MODEL_API_KEY) read-only in memory; NEVER logs or writes keys.
 *   - Uses a temporary sandbox directory for fictional persona, temp MarkdownVaultMemoryStore,
 *     temp SessionManager, and temp audit.jsonl; cleans up temp dir on exit.
 *   - Binds shadow ControlBridgeServer strictly to 127.0.0.1:6711; releases port on exit.
 *   - Does NOT touch 8123 / 6710, real user persona/memory, or any real external channel.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AuditLog,
  BrainRouter,
  ContextAssembler,
  ControlBridgeServer,
  EventBus,
  FeatureRegistry,
  MarkdownVaultMemoryStore,
  PluginHost,
  PolicyEngine,
  SecretsStore,
  SessionManager,
  readRuntimeEngine,
  sourcesFromRegistry,
} from '../dist/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const EXAMPLE_STDIO_DIR = resolve(REPO_ROOT, 'examples', 'channel-stdio');
const OUT_JSON = resolve(REPO_ROOT, 'docs', 'rfc', 'm1-b6-turns.json');

function resolvePythonBin() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const py314 = join(localAppData, 'Python', 'pythoncore-3.14-64', 'python.exe');
  if (localAppData && existsSync(py314)) return py314;
  return 'python';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function waitUntil(predicate, timeoutMs = 15000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((res, rej) => {
    const tick = () => {
      if (predicate()) return res();
      if (Date.now() >= deadline) return rej(new Error(`Timeout after ${timeoutMs}ms`));
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

async function run() {
  const configDir = process.env.COMPANIONBOT_DATA || join(process.env.APPDATA || '', 'CompanionBot');
  const modelPath = join(configDir, 'model.json');
  const secretsPath = join(configDir, 'secrets.json');
  const runtimeEngine = readRuntimeEngine(join(configDir, 'config.json'));

  const modelCfg = JSON.parse(readFileSync(modelPath, 'utf8').replace(/^\uFEFF/, ''));
  const secrets = new SecretsStore(secretsPath);
  const apiKey = secrets.get('MODEL_API_KEY');
  if (!modelCfg?.baseUrl || !modelCfg?.model || !apiKey) {
    throw new Error('Model configuration or MODEL_API_KEY missing in read-only config dir');
  }

  const sandbox = mkdtempSync(join(tmpdir(), 'cb-b6-real-'));
  const personaPath = join(sandbox, 'persona.txt');
  const vaultDir = join(sandbox, 'vault');
  const auditPath = join(sandbox, 'audit.jsonl');

  writeFileSync(
    personaPath,
    '你是一个虚构的本地测试助手「小测」。请始终用简体中文简短自然回复（每轮尽量不超过30字）。当用户要求记住、回忆或发送便签时，优先调用对应工具。',
    'utf8',
  );

  const memoryStore = new MarkdownVaultMemoryStore({ vaultDir });
  const sessionManager = new SessionManager({ dataDir: sandbox });
  const eventBus = new EventBus();
  const registry = new FeatureRegistry();
  const auditLog = new AuditLog(auditPath, { getSecrets: () => [apiKey] });

  let latestPendingApproval = null;
  let bridge = null;
  const policyEngine = new PolicyEngine({
    auditLog,
    onApprovalRequired: (pending) => {
      latestPendingApproval = pending;
    },
  });

  const router = new BrainRouter({
    routes: [
      {
        role: 'main',
        baseUrl: modelCfg.baseUrl,
        model: modelCfg.model,
        apiKey,
        stream: false,
        timeoutMs: 25000,
      },
    ],
  });

  const host = new PluginHost({
    dataRoot: sandbox,
    eventBus,
    registry,
    commandOverrides: { python: resolvePythonBin() },
  });

  const sentNotes = [];
  const tools = [
    {
      name: 'memory_write',
      description: '保存一条长期记忆到本地记忆库。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '要记住的内容' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签列表' },
        },
        required: ['content'],
      },
      pluginId: 'core.memory',
      permissionId: 'memory.write',
      manifestPolicy: 'auto-allow',
      execute: async (args) => {
        const entry = memoryStore.write({
          content: String(args.content || ''),
          source: 'b6-real-test',
          tags: Array.isArray(args.tags) ? args.tags.map(String) : ['测试'],
        });
        return { ok: true, id: entry.id, content: entry.content };
      },
    },
    {
      name: 'memory_search',
      description: '按关键词检索本地长期记忆库。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词' },
        },
        required: ['query'],
      },
      pluginId: 'core.memory',
      permissionId: 'memory.read',
      manifestPolicy: 'auto-allow',
      execute: async (args) => {
        const hits = memoryStore.search(String(args.query || ''), { limit: 5 });
        return { ok: true, count: hits.length, items: hits.map((h) => h.entry.content) };
      },
    },
    {
      name: 'send_note',
      description: '发送一条虚拟便签（需要主人审批确认）。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '便签内容' },
        },
        required: ['text'],
      },
      pluginId: 'test.note',
      permissionId: 'identity.send-as-user',
      manifestPolicy: 'ask-on-call',
      execute: async (args) => {
        const note = String(args.text || '');
        sentNotes.push(note);
        return { ok: true, sent: true, text: note };
      },
    },
  ];

  const receivedStdioEvents = [];
  eventBus.subscribe('channel.message.received', (evt) => {
    if (evt.source === 'example.channel-stdio') {
      receivedStdioEvents.push(evt);
    }
  });

  bridge = new ControlBridgeServer({
    port: 6711,
    router,
    sessionManager,
    policyEngine,
    contextAssembler: new ContextAssembler(),
    contextSources: () => sourcesFromRegistry(registry),
    eventBus,
    personaPath,
    tools: () => tools,
    maxSteps: 4,
    maxTokens: 96,
  });

  const base = 'http://127.0.0.1:6711';
  const records = [];
  let uncaughtCrashes = 0;

  async function runPanelTurn(turnNo, category, text, opts = {}) {
    latestPendingApproval = null;
    const reqStart = Date.now();
    try {
      const sendRes = await (
        await fetch(`${base}/chat/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        })
      ).json();
      if (!sendRes.ok) {
        throw new Error(`chat/send failed: ${sendRes.error}`);
      }

      let approvalHandled = false;
      let finalTurn = null;
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const cs = await (await fetch(`${base}/chat/state`)).json();
        const active = cs.activeTurn;
        if (!approvalHandled && latestPendingApproval && opts.approvalAction) {
          const apId = latestPendingApproval.approvalId;
          const approved = opts.approvalAction === 'approve';
          await fetch(`${base}/chat/approve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              approvalId: apId,
              approved,
              note: approved ? 'B6验收批准' : 'B6验收拒绝',
            }),
          });
          approvalHandled = true;
          latestPendingApproval = null;
        }
        if (active && (active.status === 'done' || active.status === 'error')) {
          finalTurn = active;
          break;
        }
        await sleep(30);
      }

      if (!finalTurn) {
        throw new Error('Turn polling timed out (30s)');
      }
      const wallMs = Date.now() - reqStart;
      const ok = finalTurn.status === 'done' && !finalTurn.error;
      const rec = {
        turn: turnNo,
        category,
        ok,
        error: finalTurn.error || null,
        wallMs,
        totalMs: finalTurn.metrics?.totalMs ?? wallMs,
        llmRttMs: finalTurn.metrics?.llmRttMs ?? 0,
        toolExecMs: finalTurn.metrics?.toolExecMs ?? 0,
        approvalWaitMs: finalTurn.metrics?.approvalWaitMs ?? 0,
        coreOverheadMs: finalTurn.metrics?.coreOverheadMs ?? 0,
        usage: finalTurn.metrics?.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        toolsCalled: (finalTurn.toolTraces || []).map((t) => `${t.name}:${t.status}`),
        approvalHandled,
        replyPreview: String(finalTurn.reply || '').replace(/\s+/g, ' ').slice(0, 80),
      };
      records.push(rec);
      console.log(
        `[Turn ${String(turnNo).padStart(2, '0')}] ${category} | ok=${ok} | wall=${rec.wallMs}ms | llm=${rec.llmRttMs}ms | core=${rec.coreOverheadMs}ms | tools=${rec.toolsCalled.join(',') || '-'} | reply=${rec.replyPreview}`,
      );
      return rec;
    } catch (err) {
      uncaughtCrashes += 1;
      const rec = {
        turn: turnNo,
        category,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        wallMs: Date.now() - reqStart,
        totalMs: Date.now() - reqStart,
        llmRttMs: 0,
        toolExecMs: 0,
        approvalWaitMs: 0,
        coreOverheadMs: 0,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        toolsCalled: [],
        approvalHandled: false,
        replyPreview: '',
      };
      records.push(rec);
      console.log(`[Turn ${String(turnNo).padStart(2, '0')}] ${category} | FAILED: ${rec.error}`);
      return rec;
    }
  }

  try {
    await bridge.start();
    const stdioPlugin = host.loadFromDir(EXAMPLE_STDIO_DIR);
    await stdioPlugin.start();

    // Turns 1-5: Multi-turn coherent conversation
    await runPanelTurn(1, 'chat-coherent', '你好，我叫阿明，今天刚认识你。');
    await runPanelTurn(2, 'chat-coherent', '我最喜欢喝抹茶拿铁，周末喜欢玩星露谷。');
    await runPanelTurn(3, 'chat-coherent', '顺便说一下，我养了一只叫「糯米」的虚拟小狗。');
    await runPanelTurn(4, 'chat-coherent', '考考你：我叫什么名字、喜欢喝什么、小狗叫什么？');
    await runPanelTurn(5, 'chat-coherent', '用一句话祝我今天开心。');

    // Turns 6-8: Memory write & search (temp MarkdownVaultMemoryStore)
    await runPanelTurn(6, 'memory-write', '请调用 memory_write 工具记住：周五晚上八点一起去虚拟海边看星星。');
    await runPanelTurn(7, 'memory-search', '请调用 memory_search 工具查一下「海边」或「星星」的记忆并告诉我。');
    await runPanelTurn(8, 'memory-search', '请调用 memory_search 工具查一下「周五」相关的记忆。');

    // Turns 9-11: Tool approval (ask-on-call approve / readonly deny / ask-on-call reject)
    await runPanelTurn(9, 'tool-approve', '请调用 send_note 工具发送一条内容为「明天记得带伞」的便签。', {
      approvalAction: 'approve',
    });

    await fetch(`${base}/chat/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ policy: 'readonly' }),
    });
    await runPanelTurn(10, 'tool-policy-readonly', '请调用 send_note 工具发送一条内容为「只读模式测试」的便签。');

    await fetch(`${base}/chat/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ policy: 'approve' }),
    });
    await runPanelTurn(11, 'tool-reject', '请调用 send_note 工具发送一条内容为「测试拒绝审批」的便签。', {
      approvalAction: 'reject',
    });

    // Turns 12-14: Fictional persona hot-reload
    writeFileSync(
      personaPath,
      '你是一个虚构的猫娘测试助手「小橘」，每句话末尾必须带一个「喵」字，回复不超过25字。',
      'utf8',
    );
    await fetch(`${base}/reload-persona`, { method: 'POST' });
    await runPanelTurn(12, 'persona-reload', '重新自我介绍一下吧。');
    await runPanelTurn(13, 'persona-reload', '今天天气怎么样？随便聊聊。');
    await runPanelTurn(14, 'persona-reload', '用一句话夸夸我。');

    // Turns 15-16: Session reset
    const beforeResetState = await (await fetch(`${base}/state`)).json();
    const resetRes = await (await fetch(`${base}/reset-session`, { method: 'POST', body: '{}' })).json();
    await runPanelTurn(15, 'session-reset', '你还记得我之前说过我叫什么名字、养的虚拟小狗叫什么吗？不知道就直接说不记得。');
    await runPanelTurn(16, 'session-reset', '好的，那我们聊个新话题：推荐一种水果。');

    // Turns 17-18: examples/channel-stdio plugin channel + channel.send action
    for (const [turnNo, promptText] of [
      [17, '来自终端渠道的测试消息：请简短回我一句晚上好。'],
      [18, '来自终端渠道的第二条消息：说一句晚安。'],
    ]) {
      const beforeCount = receivedStdioEvents.length;
      stdioPlugin.sendRawLine(promptText);
      await waitUntil(() => receivedStdioEvents.length > beforeCount, 5000);
      const evt = receivedStdioEvents[receivedStdioEvents.length - 1];
      const textPart = evt.payload.parts[0].text;
      const rec = await runPanelTurn(turnNo, 'channel-stdio', textPart);
      const sendRes = await registry.invokeAction('channel.send', {
        target: { channelId: 'example.channel-stdio', conversationId: 'local' },
        parts: [{ kind: 'text', text: rec.replyPreview || 'ok' }],
        replyTo: null,
      });
      rec.channelSendStatus = sendRes.status;
    }

    // Turns 19-20: Stability & closing turns
    await runPanelTurn(19, 'stability', '用两句短话描述秋天的公园。');
    await runPanelTurn(20, 'stability', '测试快结束了，说一声再见吧。');

    const healthEnd = await (await fetch(`${base}/health`)).json();
    const stateEnd = await (await fetch(`${base}/state`)).json();
    const auditLines = existsSync(auditPath)
      ? readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).length
      : 0;

    const overheads = records.map((r) => r.coreOverheadMs);
    const avgOverhead = Math.round((overheads.reduce((a, b) => a + b, 0) / overheads.length) * 100) / 100;
    const maxOverhead = Math.max(...overheads);
    const totalTokens = records.reduce((s, r) => s + (r.usage?.totalTokens || 0), 0);
    const promptTokens = records.reduce((s, r) => s + (r.usage?.promptTokens || 0), 0);
    const completionTokens = records.reduce((s, r) => s + (r.usage?.completionTokens || 0), 0);

    const summary = {
      timestamp: new Date().toISOString(),
      model: modelCfg.model,
      runtimeEngineSwitchDefault: runtimeEngine,
      totalTurns: records.length,
      succeededTurns: records.filter((r) => r.ok).length,
      failedTurns: records.filter((r) => !r.ok).length,
      uncaughtCrashes,
      coreOverheadMs: { avg: avgOverhead, max: maxOverhead, threshold: 150, passed: maxOverhead < 150 },
      usageTotal: { promptTokens, completionTokens, totalTokens },
      sessionResetChanged: beforeResetState.sessionId !== resetRes.sessionId,
      vaultEntriesAfterTest: memoryStore.search('').length,
      sentNotesCount: sentNotes.length,
      auditEntriesCount: auditLines,
      finalHealthOk: Boolean(healthEnd.ok),
      finalStateSessionId: stateEnd.sessionId,
      turns: records,
    };

    writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2) + '\n', 'utf8');
    console.log('\n=== B6 SUMMARY ===');
    console.log(
      JSON.stringify(
        {
          model: summary.model,
          succeededTurns: summary.succeededTurns,
          totalTurns: summary.totalTurns,
          uncaughtCrashes: summary.uncaughtCrashes,
          coreOverheadMs: summary.coreOverheadMs,
          usageTotal: summary.usageTotal,
          auditEntriesCount: summary.auditEntriesCount,
          outFile: OUT_JSON,
        },
        null,
        2,
      ),
    );
  } finally {
    await bridge.stop();
    await host.stopAll();
    memoryStore.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('B6 runner fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
