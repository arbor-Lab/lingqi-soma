/**
 * Pure TTS delegation engine for official.voice (zero external dependencies).
 * Contains NO models, NO voice weights, NO binaries, and NO audio playback.
 * Delegates synthesis to a user-configured external HTTP TTS backend (with a
 * reserved config slot for external command backends).
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_VOICE_CONFIG = {
  backend: {
    type: 'http', // 'http' (implemented) | 'command' (config slot reserved)
    url: '',
    healthUrl: '',
    command: [],
    timeoutMs: 8000,
  },
  defaultVoice: '',
  defaultFormat: 'wav',
};

export function resolveVoiceConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const rawBackend = src.backend && typeof src.backend === 'object' ? src.backend : {};
  const url = String(rawBackend.url ?? src.synthUrl ?? '').trim();
  let healthUrl = String(rawBackend.healthUrl ?? '').trim();
  if (!healthUrl && url) {
    try {
      const parsed = new URL(url);
      healthUrl = `${parsed.origin}/health`;
    } catch {
      healthUrl = '';
    }
  }
  const timeoutMs = Number(rawBackend.timeoutMs ?? src.timeoutMs ?? DEFAULT_VOICE_CONFIG.backend.timeoutMs);
  return {
    backend: {
      type: String(rawBackend.type || 'http').trim().toLowerCase(),
      url,
      healthUrl,
      command: Array.isArray(rawBackend.command) ? rawBackend.command.map(String) : [],
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 8000,
    },
    defaultVoice: String(src.defaultVoice ?? src.voiceId ?? '').trim(),
    defaultFormat: String(src.defaultFormat ?? 'wav').trim().toLowerCase() || 'wav',
  };
}

/** Parses basic metadata from a standard RIFF/WAVE header if present. */
export function inspectWavHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  const riff = buf.toString('ascii', 0, 4);
  const wave = buf.toString('ascii', 8, 12);
  const fmt = buf.toString('ascii', 12, 16);
  if (riff !== 'RIFF' || wave !== 'WAVE' || fmt !== 'fmt ') return null;
  const audioFormat = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  return { riff, wave, audioFormat, channels, sampleRate, bitsPerSample };
}

function writeBufferAtomic(filePath, buf) {
  mkdirSync(join(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, filePath);
}

export class VoiceEngine {
  constructor({ dataDir = '', config = {}, log = () => {} } = {}) {
    this.dataDir = typeof dataDir === 'string' ? dataDir.trim() : '';
    this.config = resolveVoiceConfig(config);
    this.log = log;
    this.lastSynthAt = null;
    this.lastError = null;
  }

  updateConfig(rawConfig) {
    this.config = resolveVoiceConfig(rawConfig);
  }

  isConfigured() {
    if (this.config.backend.type === 'http') {
      return Boolean(this.config.backend.url);
    }
    if (this.config.backend.type === 'command') {
      return this.config.backend.command.length > 0;
    }
    return false;
  }

  async checkHealth(timeoutMs = 2000) {
    if (!this.isConfigured()) {
      return {
        status: 'degraded',
        configured: false,
        reachable: false,
        backendType: this.config.backend.type,
        lastSynthAt: this.lastSynthAt,
        lastError: this.lastError,
        detail: 'TTS backend not configured',
      };
    }

    if (this.config.backend.type !== 'http') {
      return {
        status: 'degraded',
        configured: true,
        reachable: false,
        backendType: this.config.backend.type,
        lastSynthAt: this.lastSynthAt,
        lastError: this.lastError,
        detail: `backend type "${this.config.backend.type}" is reserved (only "http" implemented in v0.1)`,
      };
    }

    const probeUrl = this.config.backend.healthUrl || this.config.backend.url;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, this.config.backend.timeoutMs));
    if (timer.unref) timer.unref();

    try {
      const res = await fetch(probeUrl, { method: 'GET', signal: controller.signal });
      if (!res.ok) {
        return {
          status: 'degraded',
          configured: true,
          reachable: false,
          backendType: 'http',
          lastSynthAt: this.lastSynthAt,
          lastError: `health probe HTTP ${res.status}`,
          detail: `TTS backend returned HTTP ${res.status}`,
        };
      }
      return {
        status: 'ok',
        configured: true,
        reachable: true,
        backendType: 'http',
        lastSynthAt: this.lastSynthAt,
        lastError: this.lastError,
        detail: 'TTS backend reachable',
      };
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : String(err?.message || err);
      return {
        status: 'degraded',
        configured: true,
        reachable: false,
        backendType: 'http',
        lastSynthAt: this.lastSynthAt,
        lastError: reason,
        detail: `TTS backend unreachable: ${reason}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async speak({ text, voice, speed, format, instructions } = {}) {
    const cleanText = String(text ?? '').trim();
    if (!cleanText) {
      return { ok: false, errorCode: 'invalid_params', error: 'text is required' };
    }

    if (!this.isConfigured()) {
      this.lastError = 'backend_not_configured';
      return {
        ok: false,
        errorCode: 'backend_not_configured',
        error: 'TTS backend is not configured (set config.backend.url)',
      };
    }

    if (this.config.backend.type !== 'http') {
      this.lastError = `unsupported_backend_type:${this.config.backend.type}`;
      return {
        ok: false,
        errorCode: 'unsupported_backend_type',
        error: `backend type "${this.config.backend.type}" is reserved; configure backend.type="http"`,
      };
    }

    if (!this.dataDir) {
      this.lastError = 'data_dir_missing';
      return {
        ok: false,
        errorCode: 'data_dir_missing',
        error: 'plugin dataDir is required to persist synthesized audio',
      };
    }

    const reqFormat = String(format || this.config.defaultFormat || 'wav').toLowerCase();
    const payload = {
      text: cleanText,
      voice: voice !== undefined ? String(voice) : this.config.defaultVoice || undefined,
      speed: speed !== undefined ? Number(speed) : undefined,
      response_format: reqFormat,
      instructions: instructions !== undefined ? String(instructions) : undefined,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.backend.timeoutMs);
    if (timer.unref) timer.unref();

    try {
      const res = await fetch(this.config.backend.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const msg = `TTS backend HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`;
        this.lastError = msg;
        return { ok: false, errorCode: 'backend_http_error', error: msg };
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      let audioBuf = null;
      let ext = reqFormat.replace(/[^a-z0-9]/g, '') || 'wav';

      if (contentType.includes('application/json')) {
        const data = await res.json();
        if (typeof data?.audioBase64 === 'string' && data.audioBase64) {
          audioBuf = Buffer.from(data.audioBase64, 'base64');
          if (typeof data.format === 'string' && data.format.trim()) {
            ext = data.format.trim().toLowerCase().replace(/[^a-z0-9]/g, '') || ext;
          }
        } else if (typeof data?.path === 'string' && existsSync(data.path)) {
          audioBuf = readFileSync(data.path);
        } else {
          this.lastError = 'invalid_backend_response';
          return {
            ok: false,
            errorCode: 'invalid_backend_response',
            error: 'TTS JSON response missing audioBase64 or readable path',
          };
        }
      } else {
        const arrBuf = await res.arrayBuffer();
        audioBuf = Buffer.from(arrBuf);
      }

      if (!audioBuf || audioBuf.length === 0) {
        this.lastError = 'empty_audio';
        return { ok: false, errorCode: 'empty_audio', error: 'TTS backend returned empty audio' };
      }

      const audioDir = join(this.dataDir, 'audio');
      mkdirSync(audioDir, { recursive: true });
      const fileName = `tts-${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`;
      const outPath = join(audioDir, fileName);
      writeBufferAtomic(outPath, audioBuf);

      const wavInfo = ext === 'wav' ? inspectWavHeader(audioBuf) : null;
      this.lastSynthAt = new Date().toISOString();
      this.lastError = null;

      return {
        ok: true,
        path: outPath,
        format: ext,
        bytes: audioBuf.length,
        ...(wavInfo ? { sampleRate: wavInfo.sampleRate, channels: wavInfo.channels } : {}),
        ...(payload.voice ? { voice: payload.voice } : {}),
      };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      const errorCode = isTimeout ? 'backend_timeout' : 'backend_unreachable';
      const message = isTimeout
        ? `TTS backend timed out after ${this.config.backend.timeoutMs}ms`
        : `TTS backend unreachable: ${err?.message || err}`;
      this.lastError = message;
      this.log(message);
      return { ok: false, errorCode, error: message };
    } finally {
      clearTimeout(timer);
    }
  }
}
