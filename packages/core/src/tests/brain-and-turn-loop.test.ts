import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import {
  BrainRouter,
  ModelArbiter,
  PolicyEngine,
  runTurnLoop,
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

describe('Brain OpenAI-compatible client, TurnLoop & ModelArbiter (B3)', () => {
  it('handles non-streaming chat completion against Mock OpenAI Server', async () => {
    let seenAuth = '';
    const server = createServer(async (req, res) => {
      seenAuth = String(req.headers.authorization ?? '');
      const raw = JSON.parse(await readBody(req)) as { model: string; messages: ChatMessage[] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock-1',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: `收到(${raw.model}): ${raw.messages[0].content}` },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
        }),
      );
    });

    const port = await listenRandom(server);
    try {
      const router = new BrainRouter({
        routes: [
          {
            role: 'main',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: 'mock-gpt-4o',
            apiKey: 'sk-fake-brain-key-0001',
          },
        ],
      });
      const res = await router.complete('main', {
        messages: [{ role: 'user', content: '你好' }],
        stream: false,
      });
      assert.equal(seenAuth, 'Bearer sk-fake-brain-key-0001');
      assert.equal(res.content, '收到(mock-gpt-4o): 你好');
      assert.equal(res.toolCalls.length, 0);
      assert.equal(res.usage?.totalTokens, 18);
    } finally {
      await closeServer(server);
    }
  });

  it('parses SSE streaming chat completion against Mock OpenAI Server', async () => {
    const server = createServer(async (req, res) => {
      await readBody(req);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      const chunks = ['今天', '天气', '不错！'];
      for (const piece of chunks) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
          })}\n\n`,
        );
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const port = await listenRandom(server);
    try {
      const router = new BrainRouter({
        routes: [
          {
            role: 'main',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: 'mock-stream',
            stream: true,
          },
        ],
      });
      const deltas: string[] = [];
      const res = await router.complete(
        'main',
        { messages: [{ role: 'user', content: '流式测试' }] },
        (d) => deltas.push(d),
      );
      assert.deepEqual(deltas, ['今天', '天气', '不错！']);
      assert.equal(res.content, '今天天气不错！');
      assert.equal(res.finishReason, 'stop');
    } finally {
      await closeServer(server);
    }
  });

  it('completes a 2-step Tool Calling loop and returns final answer', async () => {
    let callCount = 0;
    const server = createServer(async (req, res) => {
      callCount += 1;
      const body = JSON.parse(await readBody(req)) as { messages: ChatMessage[] };
      res.writeHead(200, { 'content-type': 'application/json' });

      if (callCount === 1) {
        // Step 1: Brain requests first tool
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
                      id: 'call_step_1',
                      type: 'function',
                      function: { name: 'get_weather', arguments: '{"city":"Shanghai"}' },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }

      if (callCount === 2) {
        // Step 2: Brain inspects first tool output and calls second tool
        const toolMsg = body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_step_1');
        assert.ok(toolMsg && toolMsg.content?.includes('22C'));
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
                      id: 'call_step_2',
                      type: 'function',
                      function: { name: 'pick_outfit', arguments: '{"tempC":22}' },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }

      // Step 3: Brain sees second tool result and produces final answer
      const toolMsg2 = body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_step_2');
      assert.ok(toolMsg2 && toolMsg2.content?.includes('薄外套'));
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: '上海22C，建议穿薄外套出门。' },
            },
          ],
        }),
      );
    });

    const port = await listenRandom(server);
    try {
      const router = new BrainRouter({
        routes: [{ role: 'main', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-tools' }],
      });
      const policyEngine = new PolicyEngine();
      const tools: TurnTool[] = [
        {
          name: 'get_weather',
          description: 'Get city weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
          pluginId: 'test.weather',
          permissionId: 'network.outbound',
          manifestPolicy: 'auto-allow',
          execute: async (args) => ({ city: args.city, temp: '22C', sky: 'sunny' }),
        },
        {
          name: 'pick_outfit',
          description: 'Suggest outfit for temperature',
          parameters: { type: 'object', properties: { tempC: { type: 'number' } } },
          pluginId: 'test.outfit',
          permissionId: 'persona.read',
          manifestPolicy: 'auto-allow',
          execute: async () => ({ outfit: '薄外套' }),
        },
      ];

      const result = await runTurnLoop({
        router,
        policyEngine,
        messages: [{ role: 'user', content: '上海今天穿什么？' }],
        tools,
        maxSteps: 5,
      });

      assert.equal(result.status, 'completed');
      assert.equal(result.steps, 3);
      assert.equal(result.toolTraces.length, 2);
      assert.equal(result.toolTraces[0].name, 'get_weather');
      assert.equal(result.toolTraces[0].status, 'succeeded');
      assert.equal(result.toolTraces[1].name, 'pick_outfit');
      assert.equal(result.toolTraces[1].status, 'succeeded');
      assert.equal(result.reply, '上海22C，建议穿薄外套出门。');
    } finally {
      await closeServer(server);
    }
  });

  it('ModelArbiter unloads conflicting resident model before loading target model (Mock Ollama)', async () => {
    const events: string[] = [];
    let residentModels = [{ name: 'qwen3:8b', size_vram: 5 * 1024 * 1024 * 1024 }];

    const server = createServer(async (req, res) => {
      const url = req.url ?? '/';
      const rawBody = await readBody(req);
      res.writeHead(200, { 'content-type': 'application/json' });

      if (req.method === 'GET' && url === '/api/ps') {
        events.push('GET /api/ps');
        res.end(JSON.stringify({ models: residentModels }));
        return;
      }
      if (req.method === 'POST' && url === '/api/generate') {
        const body = JSON.parse(rawBody) as { model: string; keep_alive?: number };
        events.push(`UNLOAD ${body.model} keep_alive=${body.keep_alive}`);
        if (body.keep_alive === 0) {
          residentModels = residentModels.filter((m) => m.name !== body.model);
        }
        res.end(JSON.stringify({ done: true }));
        return;
      }
      if (req.method === 'POST' && url === '/v1/chat/completions') {
        const body = JSON.parse(rawBody) as { model: string };
        events.push(`LOAD_AND_COMPLETE ${body.model}`);
        residentModels = [{ name: body.model, size_vram: 4 * 1024 * 1024 * 1024 }];
        res.end(
          JSON.stringify({
            choices: [
              { finish_reason: 'stop', message: { role: 'assistant', content: '画面是一只猫' } },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });

    const port = await listenRandom(server);
    try {
      const arbiter = new ModelArbiter({ baseUrl: `http://127.0.0.1:${port}` });
      const router = new BrainRouter({
        arbiter,
        routes: [
          {
            role: 'vision',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: 'qwen2.5vl:7b',
            local: true,
          },
        ],
      });

      const res = await router.complete('vision', {
        messages: [{ role: 'user', content: '描述画面' }],
      });
      assert.equal(res.content, '画面是一只猫');
      assert.deepEqual(events, [
        'GET /api/ps',
        'UNLOAD qwen3:8b keep_alive=0',
        'LOAD_AND_COMPLETE qwen2.5vl:7b',
      ]);
      assert.equal(arbiter.getStats().unloads, 1);
      assert.equal(arbiter.getStats().switches, 1);
      assert.equal(arbiter.getStats().lastTarget, 'qwen2.5vl:7b');
    } finally {
      await closeServer(server);
    }
  });
});
