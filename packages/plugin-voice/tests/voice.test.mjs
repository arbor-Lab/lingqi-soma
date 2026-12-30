import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceEngine, inspectWavHeader } from '../src/voice-engine.mjs';
import { createRpcHandler } from '../src/main.mjs';

function buildSilentWav(sampleRate = 16000, durationMs = 100) {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * 2; // 16-bit mono
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe('official.voice VoiceEngine & RPC handler', () => {
  it('returns structured error and degraded health when backend is not configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-m2-voice-unconf-'));
    try {
      const handle = createRpcHandler();
      const pre = await handle({ jsonrpc: '2.0', id: 1, method: 'health', params: {} });
      assert.equal(pre.error?.code, -32002);

      const init = await handle({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { dataDir: dir, config: {} },
      });
      assert.equal(init.result.health, 'degraded');

      await handle({ jsonrpc: '2.0', id: 3, method: 'start', params: {} });

      const speakRes = await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'action.execute',
        params: { action: 'voice.speak', params: { text: '你好' } },
      });
      assert.equal(speakRes.result.status, 'failed');
      assert.equal(speakRes.result.errorCode, 'backend_not_configured');

      const healthRes = await handle({ jsonrpc: '2.0', id: 5, method: 'health', params: {} });
      assert.equal(healthRes.result.status, 'degraded');
      assert.ok(healthRes.result.detail.includes('not configured'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('degrades gracefully when backend is unreachable or times out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-m2-voice-down-'));
    // Reserve an unused port by listening then immediately closing
    const tempSrv = createServer();
    await new Promise((r) => tempSrv.listen(0, '127.0.0.1', r));
    const deadPort = tempSrv.address().port;
    await new Promise((r) => tempSrv.close(r));

    try {
      const engine = new VoiceEngine({
        dataDir: dir,
        config: {
          backend: {
            type: 'http',
            url: `http://127.0.0.1:${deadPort}/synth`,
            timeoutMs: 1000,
          },
        },
      });

      const speakRes = await engine.speak({ text: '不可达测试' });
      assert.equal(speakRes.ok, false);
      assert.equal(speakRes.errorCode, 'backend_unreachable');

      const h = await engine.checkHealth(500);
      assert.equal(h.status, 'degraded');
      assert.equal(h.reachable, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('synthesizes valid RIFF/WAVE audio file into dataDir via Mock HTTP TTS backend', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-m2-voice-ok-'));
    const wavBytes = buildSilentWav(16000, 100);
    const mockTts = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'audio/wav' });
        res.end(wavBytes);
      });
    });

    await new Promise((r) => mockTts.listen(0, '127.0.0.1', r));
    const port = mockTts.address().port;

    try {
      const handle = createRpcHandler();
      await handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          dataDir: dir,
          config: {
            backend: {
              type: 'http',
              url: `http://127.0.0.1:${port}/synth`,
              healthUrl: `http://127.0.0.1:${port}/health`,
            },
          },
        },
      });
      await handle({ jsonrpc: '2.0', id: 2, method: 'start', params: {} });

      const h = await handle({ jsonrpc: '2.0', id: 3, method: 'health', params: {} });
      assert.equal(h.result.status, 'ok');

      const speakRes = await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'action.execute',
        params: { action: 'voice.speak', params: { text: '测试语音合成', voice: 'demo-voice' } },
      });
      assert.equal(speakRes.result.status, 'succeeded');
      const outPath = speakRes.result.data.path;
      assert.ok(existsSync(outPath));
      assert.equal(speakRes.result.data.format, 'wav');
      assert.equal(speakRes.result.data.bytes, wavBytes.length);

      const onDisk = readFileSync(outPath);
      const wavMeta = inspectWavHeader(onDisk);
      assert.ok(wavMeta);
      assert.equal(wavMeta.riff, 'RIFF');
      assert.equal(wavMeta.wave, 'WAVE');
      assert.equal(wavMeta.sampleRate, 16000);
      assert.equal(wavMeta.channels, 1);
      assert.equal(wavMeta.bitsPerSample, 16);

      await handle({ jsonrpc: '2.0', id: 5, method: 'stop', params: {} });
    } finally {
      await new Promise((r) => mockTts.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
