#!/usr/bin/env node
/**
 * Native RFC-0001 v2 stdio JSON-RPC 2.0 entrypoint for official.relationship.
 * stdout carries strictly JSON-RPC 2.0 lines; diagnostics go only to stderr.
 */

import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { RelationshipState } from './relationship-state.mjs';

export const FEATURES = [
  'relationship.context',
  'relationship.adjust',
  'relationship.experience',
  'relationship.forgive',
  'relationship.on-turn',
];

const ERR_NOT_INITIALIZED = -32002;
const ERR_METHOD_NOT_FOUND = -32601;

function logStderr(msg) {
  process.stderr.write(`[official.relationship] ${msg}\n`);
}

export function createRpcHandler({ now = () => new Date(), log = logStderr } = {}) {
  let initialized = false;
  let started = false;
  let state = null;
  let decayTimer = null;

  function ensureDecayTimer() {
    if (decayTimer) return;
    decayTimer = setInterval(() => {
      try {
        state?.applyDecay();
      } catch (err) {
        log(`decay tick error: ${err?.message || err}`);
      }
    }, 30 * 60 * 1000);
    if (decayTimer.unref) decayTimer.unref();
  }

  function clearDecayTimer() {
    if (decayTimer) {
      clearInterval(decayTimer);
      decayTimer = null;
    }
  }

  return function handleMessage(msg) {
    const id = msg?.id ?? null;
    const method = msg?.method;
    const params = msg?.params && typeof msg.params === 'object' ? msg.params : {};

    if (method === 'initialize') {
      state = new RelationshipState({
        dataDir: typeof params.dataDir === 'string' ? params.dataDir : '',
        config: params.config && typeof params.config === 'object' ? params.config : {},
        now,
        log,
      });
      state.applyDecay();
      initialized = true;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          features: FEATURES,
          health: state.memoryOnly ? 'degraded' : 'ok',
        },
      };
    }

    if (!initialized || !state) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: ERR_NOT_INITIALIZED, message: 'not_initialized' },
      };
    }

    if (method === 'start') {
      started = true;
      ensureDecayTimer();
      return { jsonrpc: '2.0', id, result: { started: true } };
    }

    if (method === 'stop') {
      started = false;
      clearDecayTimer();
      state.save();
      return { jsonrpc: '2.0', id, result: { stopped: true } };
    }

    if (method === 'health') {
      const status = state.memoryOnly ? 'degraded' : 'ok';
      const detail = state.memoryOnly
        ? state.storageWarning
        : started
          ? `running (score=${state.score}, level=L${state.level})`
          : 'initialized';
      return { jsonrpc: '2.0', id, result: { status, detail } };
    }

    if (method === 'onConfigChanged') {
      const cfg = params.config && typeof params.config === 'object' ? params.config : {};
      state.updateConfig(cfg);
      return { jsonrpc: '2.0', id, result: { applied: true, restartRequired: false } };
    }

    if (method === 'context.get') {
      const feature = String(params.feature || 'relationship.context');
      if (feature !== 'relationship.context') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: ERR_METHOD_NOT_FOUND, message: `unknown context feature: ${feature}` },
        };
      }
      state.applyDecay();
      const text = state.render(600);
      return {
        jsonrpc: '2.0',
        id,
        result: { feature: 'relationship.context', text, ttlMs: 60000 },
      };
    }

    if (method === 'action.execute') {
      const action = String(params.action || params.feature || '');
      const actionParams =
        params.params && typeof params.params === 'object' ? params.params : params;

      if (action === 'relationship.adjust') {
        const res = state.adjust(actionParams.delta, actionParams.reason);
        return {
          jsonrpc: '2.0',
          id,
          result: res.ok
            ? { status: 'succeeded', data: res }
            : { status: 'rejected', error: res.error },
        };
      }

      if (action === 'relationship.experience') {
        const res = state.addExperience(actionParams.label || '');
        return { jsonrpc: '2.0', id, result: { status: 'succeeded', data: res } };
      }

      if (action === 'relationship.forgive') {
        const res = state.forgive(actionParams.reason || '');
        return { jsonrpc: '2.0', id, result: { status: 'succeeded', data: res } };
      }

      if (action === 'relationship.on-turn') {
        const res = state.onTurn();
        return { jsonrpc: '2.0', id, result: { status: 'succeeded', data: res } };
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
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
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
    const resp = handle(msg);
    if (resp && msg.id !== undefined) {
      process.stdout.write(JSON.stringify(resp) + '\n');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStdioServer();
}
