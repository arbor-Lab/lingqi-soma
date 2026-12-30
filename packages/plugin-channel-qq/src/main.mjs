#!/usr/bin/env node
/**
 * Native RFC-0001 v2 stdio JSON-RPC 2.0 entrypoint for official.channel-qq.
 * stdout carries strictly JSON-RPC 2.0 lines; diagnostics go only to stderr.
 *
 * IMPORTANT: Plugin->Core RPC responses (e.g. secrets.get) are resolved
 * immediately inside the readline listener so they never deadlock behind
 * serialized Core->Plugin requests like initialize or onConfigChanged.
 */

import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { OneBotClient, DEFAULT_TOKEN_SECRET_NAME } from './onebot-client.mjs';

export const FEATURES = ['channel.receive', 'channel.send'];

const ERR_NOT_INITIALIZED = -32002;
const ERR_METHOD_NOT_FOUND = -32601;

function logStderr(msg) {
  process.stderr.write(`[official.channel-qq] ${msg}\n`);
}

export function createRpcHandler({ log = logStderr, emitEvent = () => {}, callCore = null } = {}) {
  let initialized = false;
  let started = false;
  let client = null;
  let currentTokenSecretName = DEFAULT_TOKEN_SECRET_NAME;

  async function fetchTokenSafely(secretName) {
    if (typeof callCore !== 'function' || !secretName) return null;
    try {
      const res = await callCore('secrets.get', { name: secretName });
      if (res && typeof res.value === 'string' && res.value.length > 0) {
        return res.value;
      }
      return null;
    } catch (err) {
      // Safe fallback on SECRET_DENIED (-32004), timeout, or unavailable secrets store.
      const code = typeof err?.code === 'number' ? ` code=${err.code}` : '';
      log(`secrets.get unavailable for "${secretName}"${code}`);
      return null;
    }
  }

  async function handleMessage(msg) {
    const id = msg?.id ?? null;
    const method = msg?.method;
    const params = msg?.params && typeof msg.params === 'object' ? msg.params : {};

    if (method === 'initialize') {
      const cfg = params.config && typeof params.config === 'object' ? params.config : {};
      client = new OneBotClient({
        config: cfg,
        onEvent: (envelope) => emitEvent(envelope),
        log,
      });
      currentTokenSecretName = client.tokenSecretName;
      const token = await fetchTokenSafely(currentTokenSecretName);
      client.setToken(token);
      initialized = true;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          features: FEATURES,
          health: client.isConfigured() ? 'ok' : 'degraded',
        },
      };
    }

    if (!initialized || !client) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: ERR_NOT_INITIALIZED, message: 'not_initialized' },
      };
    }

    if (method === 'start') {
      started = true;
      await client.start();
      return { jsonrpc: '2.0', id, result: { started: true } };
    }

    if (method === 'stop') {
      started = false;
      await client.stop();
      return { jsonrpc: '2.0', id, result: { stopped: true } };
    }

    if (method === 'health') {
      const h = await client.checkHealth();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          status: h.status,
          detail: started ? h.detail : `idle (${h.detail})`,
        },
      };
    }

    if (method === 'onConfigChanged') {
      const cfg = params.config && typeof params.config === 'object' ? params.config : {};
      const nextSecretName =
        typeof cfg.tokenSecretName === 'string' && cfg.tokenSecretName.trim()
          ? cfg.tokenSecretName.trim()
          : DEFAULT_TOKEN_SECRET_NAME;
      const token = await fetchTokenSafely(nextSecretName);
      currentTokenSecretName = nextSecretName;
      client.setToken(token);
      await client.updateConfig(cfg);
      return { jsonrpc: '2.0', id, result: { applied: true, restartRequired: false } };
    }

    if (method === 'action.execute') {
      const action = String(params.action || params.feature || '');
      const actionParams =
        params.params && typeof params.params === 'object' ? params.params : params;

      if (action === 'channel.send') {
        const res = await client.sendMessage({
          target: params.target ?? actionParams.target,
          parts: params.parts ?? actionParams.parts,
          replyTo: params.replyTo ?? actionParams.replyTo ?? null,
        });
        return { jsonrpc: '2.0', id, result: res };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: { status: 'rejected', error: `unsupported_action: ${action}` },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: ERR_METHOD_NOT_FOUND, message: `unknown_method: ${method}` },
    };
  }

  handleMessage.shutdown = async () => {
    started = false;
    if (client) {
      await client.stop();
    }
  };

  return handleMessage;
}

function runStdioServer() {
  let nextCoreRpcId = 1;
  const pendingCore = new Map();

  function writeJson(obj) {
    try {
      process.stdout.write(JSON.stringify(obj) + '\n');
    } catch {
      // Ignore closed stdout during shutdown.
    }
  }

  function callCore(method, params, timeoutMs = 2000) {
    const id = `plugin-${nextCoreRpcId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingCore.delete(id);
        const err = new Error(`core_rpc_timeout: ${method}`);
        err.code = -32006;
        reject(err);
      }, timeoutMs);
      timer.unref?.();

      pendingCore.set(id, { resolve, reject, timer });
      writeJson({ jsonrpc: '2.0', id, method, params });
    });
  }

  function emitEvent(envelope) {
    writeJson({ jsonrpc: '2.0', method: 'event.emit', params: envelope });
  }

  const handle = createRpcHandler({ log: logStderr, emitEvent, callCore });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      writeJson({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'parse_error' },
      });
      return;
    }

    // CRITICAL: Resolve plugin -> core responses immediately, outside the request chain,
    // to prevent deadlock when initialize / onConfigChanged awaits secrets.get.
    const isResponse =
      msg &&
      typeof msg === 'object' &&
      msg.method === undefined &&
      msg.id !== undefined &&
      (Object.prototype.hasOwnProperty.call(msg, 'result') ||
        Object.prototype.hasOwnProperty.call(msg, 'error'));

    if (isResponse) {
      const pending = pendingCore.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingCore.delete(msg.id);
      if (msg.error && typeof msg.error === 'object') {
        const err = new Error(String(msg.error.message || 'core_rpc_error'));
        if (typeof msg.error.code === 'number') err.code = msg.error.code;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    chain = chain
      .then(async () => {
        const resp = await handle(msg);
        if (resp && msg.id !== undefined) {
          writeJson(resp);
        }
      })
      .catch((err) => {
        logStderr(`rpc handler error: ${err?.message || err}`);
        if (msg && msg.id !== undefined) {
          writeJson({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'internal_error' },
          });
        }
      });
  });

  rl.on('close', () => {
    for (const [id, pending] of pendingCore.entries()) {
      clearTimeout(pending.timer);
      pendingCore.delete(id);
      pending.reject(new Error('stdin_closed'));
    }
    void handle.shutdown();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStdioServer();
}
