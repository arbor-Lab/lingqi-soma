#!/usr/bin/env node
/**
 * Native RFC-0001 v2 stdio JSON-RPC 2.0 entrypoint for official.stardew.
 * stdout carries strictly JSON-RPC 2.0 lines; diagnostics go only to stderr.
 */

import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { StardewStateReader } from './state-reader.mjs';

export const FEATURES = ['stardew.context', 'stardew.state.get'];

const ERR_NOT_INITIALIZED = -32002;
const ERR_METHOD_NOT_FOUND = -32601;

function logStderr(msg) {
  process.stderr.write(`[official.stardew] ${msg}\n`);
}

export function createRpcHandler({ log = logStderr } = {}) {
  let initialized = false;
  let started = false;
  let reader = null;

  return async function handleMessage(msg) {
    const id = msg?.id ?? null;
    const method = msg?.method;
    const params = msg?.params && typeof msg.params === 'object' ? msg.params : {};

    if (method === 'initialize') {
      reader = new StardewStateReader({
        dataDir: typeof params.dataDir === 'string' ? params.dataDir : '',
        config: params.config && typeof params.config === 'object' ? params.config : {},
        log,
      });
      initialized = true;
      const healthStatus = reader.isConfigured() ? 'ok' : 'degraded';
      return {
        jsonrpc: '2.0',
        id,
        result: { features: FEATURES, health: healthStatus },
      };
    }

    if (!initialized || !reader) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: ERR_NOT_INITIALIZED, message: 'not_initialized' },
      };
    }

    if (method === 'start') {
      started = true;
      return { jsonrpc: '2.0', id, result: { started: true } };
    }

    if (method === 'stop') {
      started = false;
      return { jsonrpc: '2.0', id, result: { stopped: true } };
    }

    if (method === 'health') {
      const h = await reader.checkHealth();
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
      reader.updateConfig(cfg);
      return { jsonrpc: '2.0', id, result: { applied: true, restartRequired: false } };
    }

    if (method === 'context.get') {
      const feature = String(params.feature || 'stardew.context');
      if (feature !== 'stardew.context') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: ERR_METHOD_NOT_FOUND, message: `unknown context feature: ${feature}` },
        };
      }
      const res = await reader.getSummary();
      if (!res.ok) {
        log(`context unavailable (${res.errorCode}): ${res.error}`);
        return {
          jsonrpc: '2.0',
          id,
          result: { feature: 'stardew.context', text: '', ttlMs: 15000 },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { feature: 'stardew.context', text: res.text, ttlMs: 30000 },
      };
    }

    if (method === 'action.execute') {
      const action = String(params.action || params.feature || '');
      const actionParams =
        params.params && typeof params.params === 'object' ? params.params : params;

      if (action === 'stardew.state.get') {
        const res = await reader.querySection(actionParams.section ?? 'all');
        return {
          jsonrpc: '2.0',
          id,
          result: res.ok
            ? { status: 'succeeded', data: { source: res.source, section: res.section, state: res.data } }
            : { status: 'failed', errorCode: res.errorCode, error: res.error },
        };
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
  };
}

function runStdioServer() {
  const handle = createRpcHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'parse_error' },
          }) + '\n',
        );
        return;
      }
      try {
        const resp = await handle(msg);
        if (resp && msg.id !== undefined) {
          process.stdout.write(JSON.stringify(resp) + '\n');
        }
      } catch (err) {
        logStderr(`unhandled rpc error: ${err?.message || err}`);
        if (msg.id !== undefined) {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32603, message: 'internal_error' },
            }) + '\n',
          );
        }
      }
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStdioServer();
}
