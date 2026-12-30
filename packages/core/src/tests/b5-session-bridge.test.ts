import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BrainRouter,
  ControlBridgeServer,
  EventBus,
  MessageDebouncer,
  ProactiveGate,
  SessionManager,
  type ChatMessage,
  type TurnTool,
} from '../index.js';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolvePromise) => {
    const chunks: string[] = [];
    req.on('data', (c) => {
      chunks.push(typeof c === 'string' ? c : new TextDecoder().decode(c));
    });
    req.on('end', () => resolvePromise(chunks.join('')));
  });
}

function listenRandom(server: Server): Promise<number> {
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      resolvePromise(addr.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe('SessionManager, 1200ms Debounce, ProactiveGate & ControlBridge :6711 (B5)', () => {
  it('debounces rapid messages over a 1200ms window and executes queued turns serially', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b5-debounce-'));
    const session = new SessionManager({ dataDir: dir });
    const flushed: Array<{ key: string; items: string[]; elapsedMs: number }> = [];
    const startedAt = Date.now();

    const debouncer = new MessageDebouncer<string>({
      debounceMs: 1200,
      onFlush: (batch) => {
        flushed.push({ ...batch, elapsedMs: Date.now() - startedAt });
      },
    });

    try {
      // Push 3 messages within ~80ms -> must merge into 1 batch after ~1200ms from last push
      debouncer.push('persona:default', '第一句');
      await sleep(40);
      debouncer.push('persona:default', '第二句');
      await sleep(40);
      debouncer.push('persona:default', '第三句');

      assert.equal(flushed.length, 0);
      await sleep(1350);
      assert.equal(flushed.length, 1);
      assert.deepEqual(flushed[0].items, ['第一句', '第二句', '第三句']);
      assert.ok(flushed[0].elapsedMs >= 1150);

      // Serial queue verification: two overlapping async tasks must not interleave
      const trace: string[] = [];
      const key = session.resolveMergeKey('qq', 'u1');
      assert.equal(key, session.resolveMergeKey('douyin', 'u2')); // cross-channel merge default

      const p1 = session.enqueue(key, async () => {
        trace.push('t1-start');
        await sleep(50);
        trace.push('t1-end');
      });
      const p2 = session.enqueue(key, async () => {
        trace.push('t2-start');
        trace.push('t2-end');
      });
      await Promise.all([p1, p2]);
      assert.deepEqual(trace, ['t1-start', 't1-end', 't2-start', 't2-end']);

      // Model switch auto-rotates session
      const s0 = session.getSessionId();
      session.alignModel('openai-compatible', 'mock-a');
      session.appendMessages([{ role: 'user', content: 'hi' }]);
      const rotated = session.alignModel('openai-compatible', 'mock-b');
      assert.equal(rotated.rotated, true);
      assert.notEqual(rotated.sessionId, s0);
    } finally {
      debouncer.cancelAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ProactiveGate enforces cooldown, daily quota, and quiet hours without real sends', () => {
    let fakeTime = new Date('2026-12-29T10:00:00+08:00').getTime();
    const gate = new ProactiveGate({
      cooldownMs: 600_000,
      dailyQuota: 2,
      quietHours: { startHour: 23, endHour: 8 },
      now: () => new Date(fakeTime),
    });

    const d1 = gate.checkAndConsume('game.proactive', 'new_day');
    assert.equal(d1.allowed, true);

    // Immediate second call blocked by cooldown
    const d2 = gate.checkAndConsume('game.proactive', 'low_hp');
    assert.equal(d2.allowed, false);
    if (!d2.allowed) assert.equal(d2.code, 'cooldown');

    // Advance 11 minutes -> 2nd allowed
    fakeTime += 11 * 60_000;
    const d3 = gate.checkAndConsume('game.proactive', 'festival');
    assert.equal(d3.allowed, true);

    // Advance another 11 minutes -> blocked by dailyQuota=2
    fakeTime += 11 * 60_000;
    const d4 = gate.checkAndConsume('game.proactive', 'rain');
    assert.equal(d4.allowed, false);
    if (!d4.allowed) assert.equal(d4.code, 'daily_quota');

    // Quiet hours check at 01:00 local time
    const quietTime = new Date(2026, 11, 30, 1, 0, 0);
    fakeTime = quietTime.getTime();
    const d5 = gate.checkAndConsume('game.proactive', 'midnight');
    assert.equal(d5.allowed, false);
    if (!d5.allowed) assert.equal(d5.code, 'quiet_hours');
  });

  it('ControlBridgeServer on 127.0.0.1:6711 runs full /health /state /reload-persona /reset-session /chat/* flow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b5-bridge-'));
    const personaPath = join(dir, 'persona.txt');
    writeFileSync(personaPath, '虚构初始人格：小测试。', { encoding: 'utf8' });

    let brainStep = 0;
    let lastSystemPrompt = '';
    const mockOpenAi = createServer(async (req, res) => {
      brainStep += 1;
      const body = JSON.parse(await readBody(req)) as { messages: ChatMessage[] };
      const sys = body.messages.find((m) => m.role === 'system');
      if (sys && typeof sys.content === 'string') lastSystemPrompt = sys.content;
      res.writeHead(200, { 'content-type': 'application/json' });

      if (brainStep === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_panel_1',
                      type: 'function',
                      function: { name: 'demo_action', arguments: '{"note":"hi"}' },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }

      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: '审批通过，动作已执行完毕！' },
            },
          ],
        }),
      );
    });

    const mockPort = await listenRandom(mockOpenAi);
    const router = new BrainRouter({
      routes: [
        { role: 'main', baseUrl: `http://127.0.0.1:${mockPort}/v1`, model: 'mock-bridge-model' },
      ],
    });
    const sessionManager = new SessionManager({ dataDir: dir });
    const eventBus = new EventBus();
    let toolExecuted = false;
    const tools: TurnTool[] = [
      {
        name: 'demo_action',
        description: 'Demo action requiring approval',
        parameters: { type: 'object', properties: { note: { type: 'string' } } },
        pluginId: 'test.demo',
        permissionId: 'identity.send-as-user',
        manifestPolicy: 'ask-on-call',
        execute: async () => {
          toolExecuted = true;
          return { ok: true };
        },
      },
    ];

    const bridge = new ControlBridgeServer({
      port: 6711,
      router,
      sessionManager,
      eventBus,
      personaPath,
      tools: () => tools,
    });

    const base = 'http://127.0.0.1:6711';
    try {
      const boundPort = await bridge.start();
      assert.equal(boundPort, 6711);

      // 1. GET /health
      const health = (await (await fetch(`${base}/health`)).json()) as {
        ok: boolean;
        port: number;
        engine: string;
      };
      assert.equal(health.ok, true);
      assert.equal(health.port, 6711);
      assert.equal(health.engine, 'core');

      // 2. GET /state
      const st = (await (await fetch(`${base}/state`)).json()) as {
        ok: boolean;
        personaLoaded: boolean;
        sessionId: string;
      };
      assert.equal(st.ok, true);
      assert.equal(st.personaLoaded, true);

      // 3. POST /reload-persona
      writeFileSync(personaPath, '虚构重载人格：小新核心。', { encoding: 'utf8' });
      const reloadRes = (await (
        await fetch(`${base}/reload-persona`, { method: 'POST' })
      ).json()) as { ok: boolean; chars: number };
      assert.equal(reloadRes.ok, true);
      assert.ok(reloadRes.chars > 0);

      // 4. POST /chat/policy
      const pol1 = (await (
        await fetch(`${base}/chat/policy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ policy: 'readonly' }),
        })
      ).json()) as { ok: boolean; policy: string };
      assert.equal(pol1.policy, 'readonly');

      const pol2 = (await (
        await fetch(`${base}/chat/policy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ policy: 'approve' }),
        })
      ).json()) as { ok: boolean; policy: string };
      assert.equal(pol2.policy, 'approve');

      // 5. POST /chat/send -> poll GET /chat/state -> POST /chat/approve -> done
      const sendRes = (await (
        await fetch(`${base}/chat/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '帮我执行演示动作' }),
        })
      ).json()) as { ok: boolean; turn: { id: string } };
      assert.equal(sendRes.ok, true);

      let approvalId = '';
      for (let i = 0; i < 40; i++) {
        const cs = (await (await fetch(`${base}/chat/state`)).json()) as {
          activeTurn: { status: string; pendingApproval: { approvalId: string } | null } | null;
        };
        if (cs.activeTurn?.status === 'waiting_approval' && cs.activeTurn.pendingApproval) {
          approvalId = cs.activeTurn.pendingApproval.approvalId;
          break;
        }
        await sleep(25);
      }
      assert.ok(approvalId, 'expected turn to pause at waiting_approval');

      const approveRes = (await (
        await fetch(`${base}/chat/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approvalId, approved: true, note: '允许' }),
        })
      ).json()) as { ok: boolean };
      assert.equal(approveRes.ok, true);

      let finalReply = '';
      for (let i = 0; i < 40; i++) {
        const cs = (await (await fetch(`${base}/chat/state`)).json()) as {
          activeTurn: { status: string; reply?: string } | null;
        };
        if (cs.activeTurn?.status === 'done') {
          finalReply = cs.activeTurn.reply ?? '';
          break;
        }
        await sleep(25);
      }
      assert.equal(toolExecuted, true);
      assert.equal(finalReply, '审批通过，动作已执行完毕！');
      assert.ok(lastSystemPrompt.includes('小新核心'));

      // 6. POST /reset-session
      const resetRes = (await (
        await fetch(`${base}/reset-session`, { method: 'POST', body: '{}' })
      ).json()) as { ok: boolean; sessionId: string };
      assert.equal(resetRes.ok, true);
      assert.notEqual(resetRes.sessionId, st.sessionId);

      const csAfter = (await (await fetch(`${base}/chat/state`)).json()) as {
        messages: ChatMessage[];
      };
      assert.equal(csAfter.messages.length, 0);
    } finally {
      await bridge.stop();
      await closeServer(mockOpenAi);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
