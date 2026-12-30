import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_API_VERSION,
  CORE_TO_PLUGIN_METHODS,
  PLUGIN_TO_CORE_METHODS,
  validateEvent,
  validateManifest,
} from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// dist/tests -> dist -> protocol -> packages -> repo root
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const EXAMPLE_MANIFEST_PATH = resolve(REPO_ROOT, 'examples', 'channel-stdio', 'manifest.json');

function loadExampleManifest(): Record<string, unknown> {
  return JSON.parse(readFileSync(EXAMPLE_MANIFEST_PATH, 'utf8')) as Record<string, unknown>;
}

describe('manifest validation', () => {
  it('accepts examples/channel-stdio/manifest.json', () => {
    const manifest = loadExampleManifest();
    const res = validateManifest(manifest, CORE_API_VERSION);
    assert.equal(res.ok, true, `expected valid manifest, got: ${JSON.stringify(res)}`);
    if (res.ok) {
      assert.equal(res.value.id, 'example.channel-stdio');
      assert.equal(res.value.apiVersion, '1.0');
    }
  });

  it('rejects invalid feature kind with structured error', () => {
    const bad = structuredClone(loadExampleManifest()) as Record<string, unknown>;
    const features = bad.features as Array<Record<string, unknown>>;
    features[0].kind = 'invalid-kind';

    const res = validateManifest(bad, CORE_API_VERSION);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.path === '$.features[0].kind'));
    }
  });

  it('rejects apiVersion "1.9" (plugin minor > core minor)', () => {
    const bad = structuredClone(loadExampleManifest()) as Record<string, unknown>;
    bad.apiVersion = '1.9';

    const res = validateManifest(bad, CORE_API_VERSION);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(
        res.errors.some((e) => e.path === '$.apiVersion' && e.message.includes('exceeds core')),
      );
    }
  });

  it('rejects apiVersion "2.0" (major mismatch) and non-stdio transport', () => {
    const bad = structuredClone(loadExampleManifest()) as Record<string, unknown>;
    bad.apiVersion = '2.0';
    (bad.entry as Record<string, unknown>).transport = 'http';

    const res = validateManifest(bad, CORE_API_VERSION);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.path === '$.apiVersion'));
      assert.ok(res.errors.some((e) => e.path === '$.entry.transport'));
    }
  });

  it('enforces conditional fields for channel.send and context-provider', () => {
    const bad = structuredClone(loadExampleManifest()) as Record<string, unknown>;
    const features = bad.features as Array<Record<string, unknown>>;
    delete features[1].supportedParts;
    delete features[2].priority;

    const res = validateManifest(bad, CORE_API_VERSION);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.path === '$.features[1].supportedParts'));
      assert.ok(res.errors.some((e) => e.path === '$.features[2].priority'));
    }
  });
});

describe('event validation & rpc constants', () => {
  it('validates channel.message.received and preserves forward-compat unknown fields', () => {
    const res = validateEvent({
      eventId: 'evt_test001',
      type: 'channel.message.received',
      source: 'example.channel-stdio',
      timestamp: '2026-12-29T19:50:00+08:00',
      correlationId: 'conv_local',
      futureField: 'ignored-by-receiver',
      payload: {
        channelId: 'example.channel-stdio',
        conversationId: 'local',
        sender: { id: 'u1', displayName: 'Tester', isSelf: false },
        parts: [{ kind: 'text', text: 'hello' }],
        replyTo: null,
        platformMeta: {},
      },
    });
    assert.equal(res.ok, true);
  });

  it('rejects invalid part kind in channel.message.received', () => {
    const res = validateEvent({
      eventId: 'evt_test002',
      type: 'channel.message.received',
      source: 'example.channel-stdio',
      timestamp: '2026-12-29T19:50:00+08:00',
      payload: {
        channelId: 'example.channel-stdio',
        conversationId: 'local',
        sender: { id: 'u1', displayName: 'Tester', isSelf: false },
        parts: [{ kind: 'hologram' }],
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.path === '$.payload.parts[0].kind'));
    }
  });

  it('freezes all 9 RPC methods', () => {
    assert.equal(CORE_TO_PLUGIN_METHODS.length, 7);
    assert.equal(PLUGIN_TO_CORE_METHODS.length, 2);
  });
});
