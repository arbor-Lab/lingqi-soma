import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateManifest, validateEvent } from '../../protocol/dist/index.js';
import { EventBus } from '../../core/dist/index.js';
import {
  normalizeOneBotEvent,
  parseConversationId,
  buildOneBotSegments,
} from '../src/onebot-client.mjs';
import { createRpcHandler } from '../src/main.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = join(__dirname, '..');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeServerTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function createMockOneBotServer({ expectedToken = null, forceHttpStatus = null, retcode = 0 } = {}) {
  const receivedRequests = [];
  const wsClients = new Set();
  const wsAuthHeaders = [];
  let onWsConnected = null;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        body = rawBody;
      }

      const auth = req.headers.authorization || null;
      receivedRequests.push({ method: req.method, url: req.url, auth, body });

      if (expectedToken && auth !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'failed', retcode: 1403, message: 'unauthorized' }));
        return;
      }

      if (forceHttpStatus) {
        res.writeHead(forceHttpStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'failed', retcode: forceHttpStatus, message: `http_${forceHttpStatus}` }));
        return;
      }

      if (req.url === '/get_status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { online: true, good: true } }));
        return;
      }

      if (req.url === '/send_private_msg' || req.url === '/send_group_msg') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (retcode !== 0) {
          res.end(JSON.stringify({ status: 'failed', retcode, message: 'mock_rejected' }));
          return;
        }
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 98765 } }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'failed', retcode: 404 }));
    });
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const auth = req.headers.authorization || null;
    wsAuthHeaders.push(auth);
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(String(key) + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    wsClients.add(socket);
    socket.on('close', () => wsClients.delete(socket));
    socket.on('error', () => wsClients.delete(socket));
    onWsConnected?.(socket);
  });

  return {
    receivedRequests,
    wsAuthHeaders,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      return {
        port: addr.port,
        httpBaseUrl: `http://127.0.0.1:${addr.port}`,
        wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
      };
    },
    waitForWsClient(timeoutMs = 2000) {
      if (wsClients.size > 0) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ws_client_timeout')), timeoutMs);
        onWsConnected = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    },
    pushEvent(obj) {
      const frame = encodeServerTextFrame(JSON.stringify(obj));
      for (const sock of wsClients) {
        sock.write(frame);
      }
    },
    async close() {
      for (const sock of wsClients) {
        try {
          sock.destroy();
        } catch {
          // Ignore.
        }
      }
      wsClients.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function waitForCondition(fn, timeoutMs = 2000, stepMs = 25) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() - start >= timeoutMs) return reject(new Error('wait_condition_timeout'));
      setTimeout(check, stepMs);
    };
    check();
  });
}

test('manifest.json passes validateManifest() and declares required channel fields', () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
  const res = validateManifest(manifest);
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.errors));
  assert.equal(manifest.id, 'official.channel-qq');
  assert.equal(manifest.category, 'channel');
  assert.equal(manifest.secretsDelivery, 'rpc');
  assert.deepEqual(manifest.managedProcesses, []);
  const sendFeature = manifest.features.find((f) => f.id === 'channel.send');
  assert.ok(sendFeature);
  assert.deepEqual(sendFeature.supportedParts, ['text', 'image']);
  assert.equal(sendFeature.supportsReplyTo, true);
});

test('normalizeOneBotEvent handles private/group, segments, CQ strings, image, reply, handled, and ignores meta events', () => {
  // Meta event ignored
  assert.equal(
    normalizeOneBotEvent({ post_type: 'meta_event', meta_event_type: 'heartbeat', time: 1700000000 }),
    null,
  );

  // Private CQ string with reply + image + text
  const priv = normalizeOneBotEvent({
    post_type: 'message',
    message_type: 'private',
    message_id: 101,
    user_id: 123456,
    self_id: 999999,
    time: 1700000001,
    message: '[CQ:reply,id=55]你好 [CQ:image,file=a.png,url=https://example.com/a.png]',
    sender: { nickname: 'Alice' },
  });
  assert.ok(priv);
  assert.equal(validateEvent(priv).ok, true);
  assert.equal(priv.payload.conversationId, 'qq:private:123456');
  assert.equal(priv.payload.sender.displayName, 'Alice');
  assert.equal(priv.payload.sender.isSelf, false);
  assert.equal(priv.payload.replyTo, '55');
  assert.equal(priv.payload.parts.length, 2);
  assert.deepEqual(priv.payload.parts[0], { kind: 'text', text: '你好 ' });
  assert.deepEqual(priv.payload.parts[1], {
    kind: 'image',
    uri: 'https://example.com/a.png',
    filename: 'a.png',
  });
  assert.equal(priv.payload.platformMeta.handled, false);
  assert.equal(priv.handled, undefined);

  // Group segment array with handled: true
  const grp = normalizeOneBotEvent({
    post_type: 'message',
    message_type: 'group',
    message_id: 202,
    user_id: 999999,
    group_id: 88888,
    self_id: 999999,
    time: 1700000002,
    handled: true,
    sender: { card: 'BotCard', nickname: 'Bot' },
    message: [
      { type: 'reply', data: { id: 77 } },
      { type: 'text', data: { text: 'hello group' } },
      { type: 'image', data: { file: 'b.jpg', url: 'https://example.com/b.jpg' } },
    ],
  });
  assert.ok(grp);
  assert.equal(validateEvent(grp).ok, true);
  assert.equal(grp.payload.conversationId, 'qq:group:88888');
  assert.equal(grp.payload.sender.displayName, 'BotCard');
  assert.equal(grp.payload.sender.isSelf, true);
  assert.equal(grp.payload.replyTo, '77');
  assert.equal(grp.payload.platformMeta.handled, true);
  assert.equal(grp.handled, true);

  assert.deepEqual(parseConversationId('qq:private:42'), { type: 'private', id: '42' });
  assert.deepEqual(parseConversationId('qq:group:99'), { type: 'group', id: '99' });
  assert.equal(parseConversationId('discord:123'), null);
  assert.equal(buildOneBotSegments({ parts: [{ kind: 'video', uri: 'https://x/v.mp4' }] }).errorCode, 'unsupported_part');
});

test('Mock OneBot HTTP+WS round-trip with secrets.get Bearer token and EventBus handled prevention', async () => {
  const SECRET = 'super-secret-onebot-token-xyz';
  const mock = createMockOneBotServer({ expectedToken: SECRET });
  const { httpBaseUrl, wsUrl } = await mock.listen();
  const emitted = [];
  const logs = [];

  const handle = createRpcHandler({
    log: (m) => logs.push(m),
    emitEvent: (env) => emitted.push(env),
    callCore: async (method, params) => {
      if (method === 'secrets.get' && params.name === 'qq.onebot.token') {
        return { name: params.name, value: SECRET };
      }
      const err = new Error('secret denied');
      err.code = -32004;
      throw err;
    },
  });

  try {
    const initResp = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { config: { httpBaseUrl, wsUrl, tokenSecretName: 'qq.onebot.token' } },
    });
    assert.equal(initResp.result.health, 'ok');

    await handle({ jsonrpc: '2.0', id: 2, method: 'start', params: {} });
    await mock.waitForWsClient();

    // Token sent on WS upgrade
    assert.equal(mock.wsAuthHeaders[0], `Bearer ${SECRET}`);

    // Inbound WS event
    mock.pushEvent({
      post_type: 'message',
      message_type: 'group',
      group_id: 555666,
      user_id: 111222,
      message_id: 333,
      time: 1700000100,
      sender: { nickname: 'Bob' },
      message: [{ type: 'text', data: { text: 'ping!' } }],
    });

    await waitForCondition(() => emitted.length === 1);
    assert.equal(validateEvent(emitted[0]).ok, true);
    assert.equal(emitted[0].payload.conversationId, 'qq:group:555666');

    // EventBus { handled: true } prevents default consumer double-reply
    const bus = new EventBus();
    let defaultCalled = 0;
    bus.subscribe(
      'channel.message.received',
      () => ({ handled: true }),
      { priority: 100, id: 'qq-interceptor' },
    );
    bus.subscribe(
      'channel.message.received',
      () => {
        defaultCalled += 1;
      },
      { priority: 0, isDefault: true, id: 'default-brain' },
    );
    const pub = await bus.publish(emitted[0]);
    assert.equal(pub.ok, true);
    assert.equal(pub.handled, true);
    assert.equal(pub.skippedDefaultCount, 1);
    assert.equal(defaultCalled, 0);

    // Health check passes with Bearer token
    const healthResp = await handle({ jsonrpc: '2.0', id: 3, method: 'health', params: {} });
    assert.equal(healthResp.result.status, 'ok');
    assert.equal(logs.join('\n').includes(SECRET), false);

    // Outbound private message
    const sendPriv = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'action.execute',
      params: {
        action: 'channel.send',
        target: { channelId: 'official.channel-qq', conversationId: 'qq:private:111222' },
        parts: [{ kind: 'text', text: 'hi' }, { kind: 'image', uri: 'https://example.com/pic.png' }],
        replyTo: '333',
      },
    });
    assert.equal(sendPriv.result.status, 'succeeded');
    assert.equal(sendPriv.result.messageId, '98765');

    const lastReq = mock.receivedRequests.at(-1);
    assert.equal(lastReq.url, '/send_private_msg');
    assert.equal(lastReq.auth, `Bearer ${SECRET}`);
    assert.equal(lastReq.body.user_id, 111222);
    assert.equal(lastReq.body.message[0].type, 'reply');
    assert.equal(lastReq.body.message[1].type, 'text');
    assert.equal(lastReq.body.message[2].type, 'image');

    // Unsupported part returns unsupported_part
    const sendVideo = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'action.execute',
      params: {
        action: 'channel.send',
        target: { channelId: 'official.channel-qq', conversationId: 'qq:group:555666' },
        parts: [{ kind: 'video', uri: 'https://example.com/v.mp4' }],
      },
    });
    assert.equal(sendVideo.result.status, 'failed');
    assert.equal(sendVideo.result.errorCode, 'unsupported_part');

    // Ensure token never leaked anywhere
    assert.equal(JSON.stringify(healthResp).includes(SECRET), false);
    assert.equal(JSON.stringify(sendPriv).includes(SECRET), false);
  } finally {
    await handle({ jsonrpc: '2.0', id: 99, method: 'stop', params: {} });
    await mock.close();
  }
});

test('HTTP 401/429/retcode errors map cleanly and never leak token', async () => {
  const SECRET = 'do-not-leak-token-abc';
  const mock401 = createMockOneBotServer({ expectedToken: SECRET });
  const { httpBaseUrl: url401 } = await mock401.listen();
  const handle401 = createRpcHandler({
    callCore: async () => ({ name: 'qq.onebot.token', value: 'wrong-token' }),
  });
  try {
    await handle401({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { config: { httpBaseUrl: url401 } } });
    const res = await handle401({
      jsonrpc: '2.0',
      id: 2,
      method: 'action.execute',
      params: {
        action: 'channel.send',
        target: { channelId: 'official.channel-qq', conversationId: 'qq:private:1' },
        parts: [{ kind: 'text', text: 'test' }],
      },
    });
    assert.equal(res.result.status, 'failed');
    assert.equal(res.result.errorCode, 'unauthorized');
    assert.equal(JSON.stringify(res).includes(SECRET), false);
  } finally {
    await handle401({ jsonrpc: '2.0', id: 3, method: 'stop', params: {} });
    await mock401.close();
  }

  const mock429 = createMockOneBotServer({ forceHttpStatus: 429 });
  const { httpBaseUrl: url429 } = await mock429.listen();
  const handle429 = createRpcHandler();
  try {
    await handle429({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { config: { httpBaseUrl: url429 } } });
    const res = await handle429({
      jsonrpc: '2.0',
      id: 2,
      method: 'action.execute',
      params: {
        action: 'channel.send',
        target: { channelId: 'official.channel-qq', conversationId: 'qq:group:1' },
        parts: [{ kind: 'text', text: 'test' }],
      },
    });
    assert.equal(res.result.status, 'failed');
    assert.equal(res.result.errorCode, 'rate_limited');
  } finally {
    await handle429({ jsonrpc: '2.0', id: 3, method: 'stop', params: {} });
    await mock429.close();
  }

  const mockRet = createMockOneBotServer({ retcode: 100 });
  const { httpBaseUrl: urlRet } = await mockRet.listen();
  const handleRet = createRpcHandler();
  try {
    await handleRet({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { config: { httpBaseUrl: urlRet } } });
    const res = await handleRet({
      jsonrpc: '2.0',
      id: 2,
      method: 'action.execute',
      params: {
        action: 'channel.send',
        target: { channelId: 'official.channel-qq', conversationId: 'qq:private:2' },
        parts: [{ kind: 'text', text: 'test' }],
      },
    });
    assert.equal(res.result.status, 'failed');
    assert.equal(res.result.errorCode, 'platform_rejected');
  } finally {
    await handleRet({ jsonrpc: '2.0', id: 3, method: 'stop', params: {} });
    await mockRet.close();
  }
});

test('unconfigured and unreachable endpoints degrade gracefully without crashing', async () => {
  // Unconfigured
  const uncfg = createRpcHandler();
  const initRes = await uncfg({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { config: {} } });
  assert.equal(initRes.result.health, 'degraded');
  await uncfg({ jsonrpc: '2.0', id: 2, method: 'start', params: {} });
  const h1 = await uncfg({ jsonrpc: '2.0', id: 3, method: 'health', params: {} });
  assert.equal(h1.result.status, 'degraded');
  assert.match(h1.result.detail, /unconfigured/i);
  const s1 = await uncfg({
    jsonrpc: '2.0',
    id: 4,
    method: 'action.execute',
    params: {
      action: 'channel.send',
      target: { channelId: 'official.channel-qq', conversationId: 'qq:private:1' },
      parts: [{ kind: 'text', text: 'hi' }],
    },
  });
  assert.equal(s1.result.status, 'failed');
  assert.equal(s1.result.errorCode, 'network_error');
  assert.equal(s1.result.error, 'onebot_not_configured');
  await uncfg({ jsonrpc: '2.0', id: 5, method: 'stop', params: {} });

  // Unreachable port
  const tmp = http.createServer();
  await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
  const deadPort = tmp.address().port;
  await new Promise((r) => tmp.close(r));

  const dead = createRpcHandler();
  await dead({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { config: { httpBaseUrl: `http://127.0.0.1:${deadPort}`, timeoutMs: 300 } },
  });
  await dead({ jsonrpc: '2.0', id: 2, method: 'start', params: {} });
  const h2 = await dead({ jsonrpc: '2.0', id: 3, method: 'health', params: {} });
  assert.equal(h2.result.status, 'degraded');
  const s2 = await dead({
    jsonrpc: '2.0',
    id: 4,
    method: 'action.execute',
    params: {
      action: 'channel.send',
      target: { channelId: 'official.channel-qq', conversationId: 'qq:private:1' },
      parts: [{ kind: 'text', text: 'hi' }],
    },
  });
  assert.equal(s2.result.status, 'failed');
  assert.equal(s2.result.errorCode, 'network_error');
  await dead({ jsonrpc: '2.0', id: 5, method: 'stop', params: {} });
});
