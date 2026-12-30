/**
 * Read-only Stardew Valley state reader for official.stardew.
 * Pure Node stdlib (node:fs, node:http, node:https, node:path), zero dependencies.
 * Supports either a local JSON snapshot file (stateFile) or an HTTP/HTTPS JSON endpoint (stateUrl).
 */

import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isAbsolute, join } from 'node:path';

export const ALLOWED_SECTIONS = ['all', 'player', 'farm', 'crops', 'quests'];

export const DEFAULT_CONFIG = {
  stateFile: '',
  stateUrl: '',
  timeoutMs: 2000,
  maxChars: 600,
};

const MAX_RESPONSE_BYTES = 1024 * 1024; // 1 MiB safety cap

export function resolveConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const rawTimeout = Number(src.timeoutMs ?? DEFAULT_CONFIG.timeoutMs);
  const rawMaxChars = Number(src.maxChars ?? DEFAULT_CONFIG.maxChars);
  return {
    stateFile: typeof src.stateFile === 'string' ? src.stateFile.trim() : '',
    stateUrl: typeof src.stateUrl === 'string' ? src.stateUrl.trim() : '',
    timeoutMs: Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.floor(rawTimeout) : DEFAULT_CONFIG.timeoutMs,
    maxChars: Number.isFinite(rawMaxChars) && rawMaxChars >= 1 ? Math.floor(rawMaxChars) : DEFAULT_CONFIG.maxChars,
  };
}

function truncateCleanly(text, maxChars) {
  const limit = Math.max(1, Math.floor(Number(maxChars) || DEFAULT_CONFIG.maxChars));
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  let cut = limit - 3;
  // Avoid splitting a UTF-16 surrogate pair
  const lastCode = text.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return text.slice(0, cut).trimEnd() + '...';
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function fetchJsonHttp(urlStr, timeoutMs) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve({ ok: false, errorCode: 'invalid_url', error: `Invalid stateUrl: ${urlStr}` });
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolve({
        ok: false,
        errorCode: 'invalid_url',
        error: `Unsupported stateUrl protocol: ${parsed.protocol}`,
      });
      return;
    }

    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const chunks = [];
        let totalBytes = 0;
        let overflowed = false;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            overflowed = true;
            req.destroy();
            finish({
              ok: false,
              errorCode: 'response_too_large',
              error: `Response exceeded ${MAX_RESPONSE_BYTES} bytes`,
            });
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (overflowed) return;
          if (statusCode < 200 || statusCode >= 300) {
            finish({
              ok: false,
              errorCode: 'http_error',
              error: `HTTP ${statusCode} from stateUrl`,
            });
            return;
          }
          const body = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
          let data;
          try {
            data = JSON.parse(body);
          } catch (err) {
            finish({
              ok: false,
              errorCode: 'invalid_json',
              error: `Malformed JSON from stateUrl: ${err?.message || err}`,
            });
            return;
          }
          if (!isPlainObject(data)) {
            finish({
              ok: false,
              errorCode: 'invalid_state_format',
              error: 'State snapshot JSON must be an object',
            });
            return;
          }
          finish({ ok: true, source: 'http', data });
        });

        res.on('error', (err) => {
          finish({
            ok: false,
            errorCode: 'http_unreachable',
            error: `HTTP response error: ${err?.message || err}`,
          });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish({
        ok: false,
        errorCode: 'http_timeout',
        error: `Request to stateUrl timed out after ${timeoutMs}ms`,
      });
    });

    req.on('error', (err) => {
      finish({
        ok: false,
        errorCode: 'http_unreachable',
        error: `Failed to reach stateUrl: ${err?.message || err}`,
      });
    });

    req.end();
  });
}

function formatDatePart(state) {
  const date = isPlainObject(state.date) ? state.date : state;
  const parts = [];
  const season = date.season ?? state.season;
  const day = date.day ?? state.day;
  const year = date.year ?? state.year;
  const time = date.time ?? state.time;

  if (season) parts.push(String(season));
  if (day !== undefined && day !== null && day !== '') parts.push(`Day ${day}`);
  if (year !== undefined && year !== null && year !== '') parts.push(`Y${year}`);
  let out = parts.join(' ');
  if (time) out = out ? `${out} ${time}` : String(time);
  return out;
}

function formatCropsBrief(crops) {
  if (!Array.isArray(crops) || crops.length === 0) return '';
  const items = crops
    .map((c) => {
      if (typeof c === 'string') return c;
      if (!isPlainObject(c)) return '';
      const name = c.name || c.crop || 'crop';
      const qty = c.count ?? c.quantity;
      const status = c.ready ? 'ready' : c.daysToHarvest !== undefined ? `${c.daysToHarvest}d` : c.stage || '';
      const pieces = [qty !== undefined ? `${name} x${qty}` : String(name)];
      if (status) pieces.push(`(${status})`);
      return pieces.join(' ');
    })
    .filter(Boolean);
  return items.join(', ');
}

function formatQuestsBrief(quests) {
  if (!Array.isArray(quests) || quests.length === 0) return '';
  const items = quests
    .map((q) => {
      if (typeof q === 'string') return q;
      if (!isPlainObject(q)) return '';
      const title = q.title || q.name || '';
      if (!title) return '';
      if (q.progress) return `${title} [${q.progress}]`;
      return String(title);
    })
    .filter(Boolean);
  return items.join('; ');
}

/**
 * Formats a concise readable summary of a Stardew Valley state snapshot,
 * strictly bounded to <= maxChars.
 */
export function formatStateSummary(state, maxChars = DEFAULT_CONFIG.maxChars) {
  if (!isPlainObject(state)) return '';
  const farm = isPlainObject(state.farm) ? state.farm : {};
  const player = isPlainObject(state.player) ? state.player : {};
  const lines = [];

  const farmName = farm.name ?? state.farmName;
  const dateStr = formatDatePart(state);
  const weather = state.weather ?? farm.weather;
  const headerParts = [];
  if (farmName) headerParts.push(`Farm: ${farmName}`);
  if (dateStr) headerParts.push(dateStr);
  if (weather) headerParts.push(`Weather: ${weather}`);
  if (headerParts.length > 0) {
    lines.push(`[Stardew] ${headerParts.join(' | ')}`);
  } else {
    lines.push('[Stardew] Snapshot loaded');
  }

  const location = player.location ?? state.location;
  const energy = player.energy ?? state.energy;
  const maxEnergy = player.maxEnergy ?? state.maxEnergy;
  const gold = player.gold ?? state.gold;
  const playerParts = [];
  if (location) playerParts.push(`Location: ${location}`);
  if (energy !== undefined && energy !== null) {
    playerParts.push(
      maxEnergy !== undefined && maxEnergy !== null
        ? `Energy: ${energy}/${maxEnergy}`
        : `Energy: ${energy}`,
    );
  }
  if (gold !== undefined && gold !== null) playerParts.push(`Gold: ${gold}g`);
  if (playerParts.length > 0) lines.push(playerParts.join(' | '));

  const crops = state.crops ?? farm.crops;
  const cropsBrief = formatCropsBrief(crops);
  if (cropsBrief) lines.push(`Crops: ${cropsBrief}`);

  const quests = state.quests ?? state.activeQuests;
  const questsBrief = formatQuestsBrief(quests);
  if (questsBrief) lines.push(`Quests: ${questsBrief}`);

  return truncateCleanly(lines.join('\n'), maxChars);
}

/**
 * Extracts a requested read-only section from the full game state snapshot.
 */
export function extractSection(state, section = 'all') {
  const key = String(section || 'all').trim().toLowerCase() || 'all';
  if (!ALLOWED_SECTIONS.includes(key)) {
    return {
      ok: false,
      errorCode: 'invalid_section',
      error: `Invalid section "${section}"; expected one of: ${ALLOWED_SECTIONS.join(', ')}`,
    };
  }
  if (!isPlainObject(state)) {
    return {
      ok: false,
      errorCode: 'invalid_state_format',
      error: 'State snapshot JSON must be an object',
    };
  }

  if (key === 'all') {
    return { ok: true, section: 'all', data: state };
  }
  if (key === 'player') {
    const player = isPlainObject(state.player)
      ? state.player
      : {
          location: state.location ?? null,
          energy: state.energy ?? null,
          maxEnergy: state.maxEnergy ?? null,
          gold: state.gold ?? null,
        };
    return { ok: true, section: 'player', data: player };
  }
  if (key === 'farm') {
    const farm = isPlainObject(state.farm)
      ? state.farm
      : {
          name: state.farmName ?? null,
          season: state.season ?? state.date?.season ?? null,
          day: state.day ?? state.date?.day ?? null,
          year: state.year ?? state.date?.year ?? null,
          time: state.time ?? state.date?.time ?? null,
          weather: state.weather ?? null,
        };
    return { ok: true, section: 'farm', data: farm };
  }
  if (key === 'crops') {
    const crops = Array.isArray(state.crops)
      ? state.crops
      : Array.isArray(state.farm?.crops)
        ? state.farm.crops
        : [];
    return { ok: true, section: 'crops', data: crops };
  }
  const quests = Array.isArray(state.quests)
    ? state.quests
    : Array.isArray(state.activeQuests)
      ? state.activeQuests
      : [];
  return { ok: true, section: 'quests', data: quests };
}

export class StardewStateReader {
  constructor({ dataDir = '', config = {}, log = () => {} } = {}) {
    this.dataDir = typeof dataDir === 'string' ? dataDir.trim() : '';
    this.config = resolveConfig(config);
    this.log = log;
    this.lastError = null;
  }

  updateConfig(rawConfig) {
    this.config = resolveConfig(rawConfig);
    this.lastError = null;
  }

  getSourceMode() {
    if (this.config.stateFile) return 'file';
    if (this.config.stateUrl) return 'http';
    return 'none';
  }

  isConfigured() {
    return this.getSourceMode() !== 'none';
  }

  _resolveStateFilePath() {
    const raw = this.config.stateFile;
    if (!raw) return '';
    if (isAbsolute(raw)) return raw;
    return this.dataDir ? join(this.dataDir, raw) : raw;
  }

  async readState() {
    const mode = this.getSourceMode();
    if (mode === 'none') {
      const err = {
        ok: false,
        errorCode: 'not_configured',
        error: 'Neither stateFile nor stateUrl is configured',
      };
      this.lastError = err.error;
      return err;
    }

    if (mode === 'file') {
      const filePath = this._resolveStateFilePath();
      if (!existsSync(filePath)) {
        const err = {
          ok: false,
          errorCode: 'file_not_found',
          error: `State file not found: ${filePath}`,
        };
        this.lastError = err.error;
        return err;
      }
      let raw;
      try {
        raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      } catch (readErr) {
        const err = {
          ok: false,
          errorCode: 'file_read_error',
          error: `Failed to read state file: ${readErr?.message || readErr}`,
        };
        this.lastError = err.error;
        return err;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch (parseErr) {
        const err = {
          ok: false,
          errorCode: 'invalid_json',
          error: `Malformed JSON in state file: ${parseErr?.message || parseErr}`,
        };
        this.lastError = err.error;
        return err;
      }
      if (!isPlainObject(data)) {
        const err = {
          ok: false,
          errorCode: 'invalid_state_format',
          error: 'State snapshot JSON must be an object',
        };
        this.lastError = err.error;
        return err;
      }
      this.lastError = null;
      return { ok: true, source: 'file', data };
    }

    // mode === 'http'
    const res = await fetchJsonHttp(this.config.stateUrl, this.config.timeoutMs);
    this.lastError = res.ok ? null : res.error;
    return res;
  }

  async getSummary(maxChars = this.config.maxChars) {
    const res = await this.readState();
    if (!res.ok) return res;
    const text = formatStateSummary(res.data, maxChars);
    return { ok: true, source: res.source, text };
  }

  async querySection(section = 'all') {
    const key = String(section || 'all').trim().toLowerCase() || 'all';
    if (!ALLOWED_SECTIONS.includes(key)) {
      return {
        ok: false,
        errorCode: 'invalid_section',
        error: `Invalid section "${section}"; expected one of: ${ALLOWED_SECTIONS.join(', ')}`,
      };
    }
    const res = await this.readState();
    if (!res.ok) return res;
    const extracted = extractSection(res.data, key);
    if (!extracted.ok) return extracted;
    return { ok: true, source: res.source, section: extracted.section, data: extracted.data };
  }

  async checkHealth() {
    if (!this.isConfigured()) {
      return {
        status: 'degraded',
        detail: 'unconfigured: set config.stateFile or config.stateUrl',
      };
    }
    const res = await this.readState();
    if (!res.ok) {
      return {
        status: 'degraded',
        detail: `${res.errorCode}: ${res.error}`,
      };
    }
    const farmName = res.data.farm?.name ?? res.data.farmName ?? 'unknown';
    return {
      status: 'ok',
      detail: `source=${res.source} farm=${farmName}`,
    };
  }
}
