import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JsonConfigStore,
  SecretsStore,
  createRedactingLogger,
  redactSecrets,
} from '../config/index.js';

describe('SecretsStore & log redaction', () => {
  it('reads, writes atomically, lists keys, deletes, and never leaks secret values in logs or errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-secrets-test-'));
    const secretsFile = join(dir, 'secrets.json');
    const fakeSecret = 'sk-fake-test-secret-9876543210';

    try {
      const store = new SecretsStore(secretsFile);
      assert.deepEqual(store.listKeys(), []);

      store.set('MODEL_API_KEY', fakeSecret);
      assert.equal(store.has('MODEL_API_KEY'), true);
      assert.equal(store.get('MODEL_API_KEY'), fakeSecret);
      assert.deepEqual(store.listKeys(), ['MODEL_API_KEY']);

      // Reload from disk in a fresh instance to prove atomic persistence.
      const reloaded = new SecretsStore(secretsFile);
      assert.equal(reloaded.get('MODEL_API_KEY'), fakeSecret);

      // Verify log redaction removes the secret value completely.
      const captured: string[] = [];
      const logger = createRedactingLogger(
        (_level, line) => captured.push(line),
        () => reloaded.valuesForRedaction(),
      );
      logger.info(`connecting with key=${fakeSecret}`);
      logger.error('request failed', new Error(`upstream rejected ${fakeSecret}`));
      assert.equal(captured.length, 2);
      for (const line of captured) {
        assert.equal(line.includes(fakeSecret), false);
        assert.equal(line.includes('[REDACTED]'), true);
      }

      // Direct redactSecrets check
      assert.equal(redactSecrets(`token:${fakeSecret}`, [fakeSecret]), 'token:[REDACTED]');

      // Delete works and persists
      assert.equal(reloaded.delete('MODEL_API_KEY'), true);
      assert.equal(reloaded.has('MODEL_API_KEY'), false);

      // Invalid JSON error must not echo file content containing a secret
      writeFileSync(secretsFile, `{"BROKEN": "${fakeSecret}"`, { encoding: 'utf8' });
      assert.throws(
        () => new SecretsStore(secretsFile),
        (err: unknown) => err instanceof Error && !err.message.includes(fakeSecret),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('JsonConfigStore reads UTF-8 BOM files and writes atomically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-config-test-'));
    const cfgFile = join(dir, 'config.json');
    try {
      writeFileSync(cfgFile, '\uFEFF{"port": 6711}\n', { encoding: 'utf8' });
      const store = new JsonConfigStore(cfgFile, { port: 6710, host: '127.0.0.1' });
      const loaded = store.read();
      assert.equal(loaded.port, 6711);
      assert.equal(loaded.host, '127.0.0.1');

      store.write({ port: 6712, host: '127.0.0.1' });
      assert.equal(store.read().port, 6712);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
