/**
 * Pure relationship state evolution engine (ported from dsh-plugins/dsh-relationship).
 * Zero external dependencies; neutral default texts without any real-person data.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const MAX_LEVEL = 5;

export const DEFAULT_CONFIG = {
  thresholds: [25, 45, 70, 90],
  defaultScore: 40,
  decayPerDay: 1,
  maxDecayDays: 3,
  decayFloor: 5,
  maxStep: 5,
  sulkDrop: 5,
  sulkScoreThreshold: 40,
  sulkMinutes: 120,
  forgivePoints: 3,
  turnsPerPoint: 30,
  experiencePoints: 2,
  longAbsenceDays: 14,
  maxChars: 600,
};

export const DEFAULT_PROFILE = {
  levelName: {
    1: '初识',
    2: '熟人',
    3: '亲近',
    4: '默契搭档',
    5: '挚友',
  },
  address: { 1: '', 2: '', 3: '', 4: '', 5: '' },
  guide: {
    1: '刚认识不久：礼貌自然、有分寸，回复简洁。',
    2: '熟人阶段：可以自然分享日常，互动更轻松。',
    3: '亲近阶段：记得对方提过的小事，交流温暖自然。',
    4: '默契阶段：理解对方语境与习惯，主动配合。',
    5: '高度信任：交流坦诚放松，彼此照顾节奏。',
  },
};

export function resolveConfig(rawConfig) {
  const cfg = { ...DEFAULT_CONFIG, ...(rawConfig || {}) };
  const thresholds = Array.isArray(cfg.thresholds)
    ? cfg.thresholds.map(Number).filter(Number.isFinite)
    : [];
  cfg.thresholds = thresholds.length === 4 ? thresholds : [...DEFAULT_CONFIG.thresholds];
  return cfg;
}

export function resolveProfile(rawProfile) {
  const src = rawProfile && typeof rawProfile === 'object' ? rawProfile : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_PROFILE)) {
    const table = src[key] && typeof src[key] === 'object' ? src[key] : {};
    out[key] = {};
    for (let lv = 1; lv <= MAX_LEVEL; lv += 1) {
      const custom = table[lv] ?? table[String(lv)];
      out[key][lv] = typeof custom === 'string' ? custom : DEFAULT_PROFILE[key][lv];
    }
  }
  return out;
}

export function levelOf(score, config = DEFAULT_CONFIG) {
  const value = Number(score) || 0;
  let level = 1;
  for (let i = 0; i < config.thresholds.length; i += 1) {
    if (value >= config.thresholds[i]) level = i + 2;
  }
  return level;
}

export function floorOf(level, config = DEFAULT_CONFIG) {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Number(level) || 1));
  return lv <= 1 ? 0 : config.thresholds[lv - 2];
}

function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function normalizeState(raw, config = DEFAULT_CONFIG, now = new Date()) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const score = Number.isFinite(Number(src.score))
    ? Math.max(0, Math.min(100, Number(src.score)))
    : config.defaultScore;
  const count = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0);
  return {
    score,
    mood: src.mood === 'sulking' ? 'sulking' : 'calm',
    moodUntil: typeof src.moodUntil === 'string' ? src.moodUntil : null,
    lastInteraction: typeof src.lastInteraction === 'string' ? src.lastInteraction : null,
    lastDecayDay: typeof src.lastDecayDay === 'string' ? src.lastDecayDay : todayKey(now),
    reasons: Array.isArray(src.reasons) ? src.reasons.slice(-10) : [],
    turnsTotal: count(src.turnsTotal),
    turnsSincePoint: count(src.turnsSincePoint),
    experiences: count(src.experiences),
    lastExperience:
      src.lastExperience && typeof src.lastExperience === 'object' ? src.lastExperience : null,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : now.toISOString(),
  };
}

export class RelationshipState {
  constructor({ dataDir = '', config = {}, now = () => new Date(), log = () => {} } = {}) {
    this.config = resolveConfig(config);
    this.profile = resolveProfile(config?.profile);
    this.now = now;
    this.log = log;
    this.dataDir = typeof dataDir === 'string' ? dataDir.trim() : '';
    this.statePath = this.dataDir ? join(this.dataDir, 'relationship.json') : '';
    this.memoryOnly = !this.statePath;
    this.storageWarning = this.memoryOnly ? 'dataDir not provided; running in memory-only mode' : '';

    const loaded = this.readStateFromDisk();
    this.data = normalizeState(loaded, this.config, this.now());
    this.save();
  }

  readStateFromDisk() {
    if (!this.statePath || !existsSync(this.statePath)) return null;
    try {
      const raw = readFileSync(this.statePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  save() {
    this.data.updatedAt = this.now().toISOString();
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
      renameSync(tmp, this.statePath);
      this.memoryOnly = false;
      this.storageWarning = '';
    } catch (err) {
      this.memoryOnly = true;
      this.storageWarning = `dataDir unwritable; degraded to memory-only (${err?.message || err})`;
      this.log(this.storageWarning);
    }
  }

  updateConfig(rawConfig) {
    this.config = resolveConfig(rawConfig);
    this.profile = resolveProfile(rawConfig?.profile);
  }

  get score() {
    return Math.round(this.data.score);
  }

  get level() {
    return levelOf(this.data.score, this.config);
  }

  texts() {
    const lv = this.level;
    return {
      levelName: this.profile.levelName[lv],
      address: this.profile.address[lv],
      guide: this.profile.guide[lv],
    };
  }

  currentMood() {
    if (this.data.mood === 'sulking' && this.data.moodUntil) {
      if (this.now().getTime() > new Date(this.data.moodUntil).getTime()) {
        this.data.mood = 'calm';
        this.data.moodUntil = null;
        this.save();
      }
    }
    return this.data.mood;
  }

  applyDecay() {
    const now = this.now();
    const key = todayKey(now);
    if (this.data.lastDecayDay === key) return false;
    const last = this.data.lastInteraction ? new Date(this.data.lastInteraction).getTime() : NaN;
    const days = Number.isFinite(last) ? Math.floor((now.getTime() - last) / 86400000) : 0;
    const owed = Math.min(Math.max(0, days), this.config.maxDecayDays);
    let changed = false;
    if (owed > 0 && this.data.score > this.config.decayFloor) {
      this.data.score = Math.max(
        this.config.decayFloor,
        this.data.score - owed * this.config.decayPerDay,
      );
      changed = true;
    }
    this.data.lastDecayDay = key;
    this.save();
    return changed;
  }

  onTurn() {
    this.data.turnsTotal += 1;
    this.data.turnsSincePoint += 1;
    this.data.lastInteraction = this.now().toISOString();
    let gained = 0;
    if (this.data.turnsSincePoint >= this.config.turnsPerPoint) {
      this.data.turnsSincePoint -= this.config.turnsPerPoint;
      gained = Math.max(0, Math.min(100 - this.data.score, 1));
      this.data.score += gained;
    }
    this.save();
    return { ...this.snapshot(), gained };
  }

  addExperience(label = '') {
    const clean = String(label || '').trim();
    this.data.experiences += 1;
    if (clean) {
      this.data.lastExperience = { label: clean, at: this.now().toISOString() };
    }
    this.data.lastInteraction = this.now().toISOString();
    const gained = Math.max(0, Math.min(100 - this.data.score, this.config.experiencePoints));
    this.data.score += gained;
    this.save();
    return { ...this.snapshot(), gained };
  }

  /**
   * Adjusts score within [-maxStep, +maxStep] (+/-5).
   * Clamps out-of-range delta; requires non-zero delta and non-empty reason.
   */
  adjust(delta, reason) {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      return { ok: false, error: 'reason is required' };
    }
    const raw = Math.round(Number(delta) || 0);
    const d = Math.max(-this.config.maxStep, Math.min(this.config.maxStep, raw));
    if (!d) {
      return { ok: false, error: 'delta must be non-zero' };
    }
    this.data.score = Math.max(0, Math.min(100, this.data.score + d));
    this.data.lastInteraction = this.now().toISOString();
    this.pushReason(d, cleanReason);
    if (d <= -this.config.sulkDrop || this.data.score < this.config.sulkScoreThreshold) {
      this.sulk();
    }
    this.save();
    return { ok: true, appliedDelta: d, ...this.snapshot() };
  }

  forgive(reason = '') {
    this.data.mood = 'calm';
    this.data.moodUntil = null;
    this.data.score = Math.min(100, this.data.score + this.config.forgivePoints);
    this.data.lastInteraction = this.now().toISOString();
    const text = String(reason || '').trim();
    this.pushReason(this.config.forgivePoints, text ? `消气：${text}` : '消气');
    this.save();
    return { ok: true, ...this.snapshot() };
  }

  pushReason(delta, reason) {
    this.data.reasons.push({ at: this.now().toISOString(), delta, reason: String(reason || '') });
    this.data.reasons = this.data.reasons.slice(-10);
  }

  sulk() {
    this.data.mood = 'sulking';
    this.data.moodUntil = new Date(
      this.now().getTime() + this.config.sulkMinutes * 60000,
    ).toISOString();
  }

  snapshot() {
    const texts = this.texts();
    return {
      score: this.score,
      level: this.level,
      levelName: texts.levelName,
      address: texts.address,
      mood: this.currentMood(),
      turnsTotal: this.data.turnsTotal,
      turnsUntilPoint: Math.max(0, this.config.turnsPerPoint - this.data.turnsSincePoint),
      experiences: this.data.experiences,
      lastExperience: this.data.lastExperience,
      lastInteraction: this.data.lastInteraction,
      reasons: this.data.reasons.slice(-3),
      updatedAt: this.data.updatedAt,
    };
  }

  render(maxChars = this.config.maxChars) {
    const snap = this.snapshot();
    const { levelName, address, guide } = this.texts();
    const moodText = snap.mood === 'sulking' ? '生闷气' : '平静';
    const lines = [
      `关系状态：L${snap.level}（${levelName}），好感度 ${snap.score}/100，心情：${moodText}，累计对话 ${snap.turnsTotal} 轮，共同经历 ${snap.experiences} 件。`,
    ];
    if (address) {
      lines.push(`称呼方式：${address}。`);
    }
    if (guide) {
      lines.push(`互动指引：${guide}`);
    }
    if (snap.mood === 'sulking') {
      lines.push('当前处于生闷气状态，尚未完全消气。');
    }
    const recent = this.data.reasons.slice(-2).filter((r) => r && String(r.reason || '').trim());
    if (recent.length > 0) {
      const items = recent.map((r) => `${r.delta > 0 ? '+' : ''}${r.delta}(${r.reason})`).join('；');
      lines.push(`最近变化：${items}`);
    }
    const full = lines.join('\n');
    return full.length > maxChars ? full.slice(0, maxChars) : full;
  }
}
