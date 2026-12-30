/* CompanionBot — vanilla ES module, zero external dependencies. */
const TOKEN = document.querySelector('meta[name="control-token"]')?.content || '';
const $ = (sel, root = document) => (sel ? root.querySelector(sel) : null);
const $$ = (sel, root = document) => (sel ? Array.from(root.querySelectorAll(sel)) : []);

const PAGE_META = {
  overview: { title: '总览', tabs: [] },
  chat: { title: '对话', tabs: [] },
  persona: { title: '人格', tabs: [] },
  model: { title: '对话模型', tabs: [] },
  memory: { title: '记忆与会话', tabs: [] },
  extensions: { title: '扩展中心', tabs: [] },
  qq: { title: 'QQ 渠道', tabs: [], extId: 'ext-qq' },
  stardew: {
    title: '星露谷联机',
    extId: 'ext-stardew',
    tabs: [
      { id: 'console', label: '控制台' },
      { id: 'mods', label: 'Mods' },
      { id: 'saves', label: '存档' },
    ],
  },
  douyin: { title: '抖音渠道', tabs: [], extId: 'ext-douyin' },
  voice: { title: '语音合成', tabs: [], extId: 'ext-voice' },
  vision: { title: '视觉与本地算力', tabs: [], extId: 'ext-vision' },
  stickers: { title: '表情包管理', tabs: [], extId: 'ext-stickers' },
  relationship: { title: '好感与关系', tabs: [], extId: 'ext-relationship' },
};

const EXT_PAGE_MAP = {
  'ext-qq': 'qq',
  'ext-douyin': 'douyin',
  'ext-stardew': 'stardew',
  'ext-voice': 'voice',
  'ext-vision': 'vision',
  'ext-stickers': 'stickers',
  'ext-relationship': 'relationship',
};

const LEGACY_ROUTES = {
  'persona-voice': ['persona', ''],
  models: ['model', ''],
  system: ['extensions', ''],
  data: ['memory', ''],
};

const TERM_TABS = [
  { id: 'pet', label: '陪玩核心', source: 'pet_qq' },
  { id: 'thoughts', label: '内心想法', source: 'thoughts' },
  { id: 'breeze', label: 'Breeze', source: 'breeze' },
  { id: 'speaker', label: '发声桥', source: 'speaker' },
  { id: 'snowluma', label: 'SnowLuma', source: 'snowluma' },
  { id: 'mcp', label: '星露谷桥', source: 'mcp_bridge' },
  { id: 'smapi', label: 'SMAPI', source: 'stardew_smapi' },
  { id: 'guard', label: 'QQ 守卫', source: 'qq_guard' },
  { id: 'control', label: '控制台', source: 'control' },
  { id: 'backup', label: '存档备份', source: 'save_backup' },
];

const TERM_SOURCE_TAB = {
  pet_qq: 'pet',
  pet_host: 'pet',
  pet_host_err: 'pet',
  thoughts: 'thoughts',
  breeze: 'breeze',
  breeze_err: 'breeze',
  speaker: 'speaker',
  speaker_err: 'speaker',
  snowluma: 'snowluma',
  snowluma_err: 'snowluma',
  mcp_bridge: 'mcp',
  stardew_smapi: 'smapi',
  stardew_smapi_err: 'smapi',
  qq_guard: 'guard',
  control: 'control',
  save_backup: 'backup',
};

const SVC_TERMINAL = {
  breeze: 'breeze',
  speaker: 'speaker',
  pet: 'pet_qq',
  snowluma: 'snowluma',
  stardew_mcp: 'mcp_bridge',
  guard: 'qq_guard',
};

const JOB_LABELS = {
  'service.start': '启动服务',
  'service.stop': '停止服务',
  'service.restart': '重启服务',
  'core.start': '启动核心',
  'core.stop': '停止核心',
  'qq.preflight': 'QQ 预检',
  'qq.attach': 'QQ 挂接',
  'qq.unload': 'QQ 卸载',
  'qq.connect': '连接 QQ 通道',
  'qq.disconnect': '断开 QQ 通道',
  'stardew.launch': '启动游戏',
  'stardew.enter': '进入星露谷',
  'stardew.leave': '退出星露谷',
  'stardew.backup': '备份存档',
  'stardew.tool': '星露谷指令',
};

const state = {
  page: 'overview',
  tab: {
    stardew: 'console',
  },
  auto: true,
  drawer: null, // null | 'qq' | 'douyin'
  logOpen: false,
  logExpanded: false,
  logSourcesLoaded: false,
  overview: null,
  extensionsData: null,
  dashboard: null,
  dashboardEdit: false,
  extCat: 'all',
  voiceProviders: null,
  runtimeProviders: null,
  stickersData: null,
  stickerSrc: 'all',
  stickerSearch: '',
  stickerModalId: null,
  aliasModalExtId: null,
  relationshipData: null,
  memorySearch: '',
  memoryTab: 'sessions', // 'sessions' | 'memory' | 'backups'
  backupsData: null,
  backupKind: 'all',
  backupSelected: new Set(),
  backupsError: '',
  clearModal: null,
  backupModalBusy: false,
  restoreModal: null,
  backupNoteModal: null,
  gateway: null,
  persona: null,
  personasData: null,
  personaView: 'list', // 'list' | 'edit'
  personaEditingId: null, // null = creating new
  personaPreviewOpen: false,
  personaImportOpen: false,
  personaParsing: false,
  personaPreSplitSnapshot: null,
  dismissedAlerts: new Set(),
  coreWasUp: undefined,
  qq: null,
  stardew: null,
  vision: null,
  douyin: null,
  modelAccess: null,
  models: null,
  data: null,
  plugins: null,
  pluginConfigs: {},
  pluginConfigBroken: [],
  configModal: null,
  qqView: null,
  activeJobId: null,
  polled: new Set(),
  qqOutput: '还没有运行预检。',
  activitySeen: undefined,
  playModeSeen: undefined,
  douyinDesktopState: null,
  douyinDesktopActive: false,
  douyinDesktopLoggedIn: null,
  douyinUserClosed: false,
  douyinResizeObserver: null,
  returnPage: 'extensions',
  chat: null,
  chatSending: false,
  chatPollTimer: null,
  dirty: { persona: false, voice: false, qq: false, model: false, vision: false, douyin: false },
  busy: { core: false, qq: false, stardew: false, douyin: false, douyinBrowse: false, save: false },
  loading: { overview: false, chat: false, persona: false, gateway: false, qq: false, stardew: false, vision: false, douyin: false, logs: false, plugins: false, models: false, model: false, data: false, backups: false, extensions: false, stickers: false, relationship: false },
  fetchedAt: {},
  visitedPages: new Set(),
  scrollPos: {},
  chatScrollPos: { top: 0, atBottom: true },
  renderedPages: new Set(),
  navSeq: 0,
  pageChunksWarmed: new Set(),
  swrStalePages: new Set(),
  idlePreloadStarted: false,
  cmdPaletteIndex: 0,
  cmdPaletteItems: [],
};

/* ------------------------------------------------------------------- base */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: { 'X-Control-Token': TOKEN } };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json; charset=utf-8';
    init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (err) {
    throw new Error('控制台服务连不上：' + err.message);
  }
  let data = null;
  try { data = await response.json(); } catch { /* ignore */ }
  if (!response.ok) {
    const message = data?.error?.message || `HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function setHtml(el, html) {
  if (!el || el.__lastHtml === html) return;
  el.__lastHtml = html;
  el.innerHTML = html;
}

function setNotice(el, tone, text) {
  if (!el) return;
  if (!text) {
    el.className = 'notice hidden';
    el.textContent = '';
    return;
  }
  el.className = 'notice' + (tone ? ` ${tone}` : '');
  el.textContent = text;
}

function toast(message, tone = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + tone;
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', '关闭提示');
  close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>';
  close.addEventListener('click', () => el.remove());
  el.appendChild(close);
  $('#toasts')?.appendChild(el);
  if (tone !== 'bad') setTimeout(() => el.remove(), 4600);
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
}
function fmtNs(ns) {
  const n = Number(ns);
  if (!n) return '—';
  return new Date(n / 1e6).toLocaleString('zh-CN', { hour12: false });
}
function fmtAge(sec) {
  if (sec === null || sec === undefined) return '未知';
  const n = Math.max(0, Number(sec) || 0);
  if (n < 60) return `${Math.round(n)} 秒`;
  if (n < 3600) return `${Math.round(n / 60)} 分钟`;
  if (n < 86400) return `${(n / 3600).toFixed(1)} 小时`;
  return `${(n / 86400).toFixed(1)} 天`;
}
function fmtMB(mb) {
  const n = Number(mb) || 0;
  return n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`;
}
function fmtNumber(n) {
  return Number(n || 0).toLocaleString('zh-CN');
}
function stateTone(s) {
  return s === 'up' ? 'green' : s === 'degraded' ? 'warn' : s === 'down' ? 'bad' : 'grey';
}
function stateText(s) {
  return ({ up: '运行中', degraded: '异常', down: '已停止', starting: '启动中', stopping: '停止中' })[s] || s;
}
function chip(text, tone = '') {
  return `<span class="chip ${tone}">${esc(text)}</span>`;
}
function seasonName(season) {
  return ({ spring: '春', summer: '夏', fall: '秋', winter: '冬' })[season] || season || '?';
}
function weatherName(weather) {
  return ({ sunny: '晴', rainy: '雨', stormy: '暴风雨', snowy: '雪', windy: '风' })[weather] || weather || '?';
}
function masterSwitchHtml(action, label, on, busy = false, disabled = false) {
  const cls = `master-switch${on ? ' is-on' : ''}${busy ? ' is-busy' : ''}`;
  return `<button type="button" class="${cls}" data-top-action="${esc(action)}" role="switch" aria-checked="${on ? 'true' : 'false'}" ${disabled || busy ? 'disabled' : ''}>
    <span class="ms-track" aria-hidden="true"></span>
    <span>${esc(busy ? '处理中…' : label)}</span>
  </button>`;
}

/* ------------------------------------------------------------------ theme */
function ensureRoutePerfStyles() {
  if (document.getElementById('cb-route-perf-style')) return;
  const style = document.createElement('style');
  style.id = 'cb-route-perf-style';
  style.textContent = `
html, body {
  background-color: var(--bg, #f4f6f8);
}
[data-theme="dark"],
[data-theme="dark"] body {
  background-color: var(--bg, #101216);
}
.workspace-row,
.page-viewport,
.page {
  background-color: var(--surface, var(--bg, #f4f6f8));
}
[data-theme="dark"] .workspace-row,
[data-theme="dark"] .page-viewport,
[data-theme="dark"] .page {
  background-color: var(--surface, var(--bg, #1a1d23));
}
.page.active.is-keepalive {
  animation: none !important;
}
@keyframes cbRouteEnter {
  from { opacity: 0.94; }
  to { opacity: 1; }
}
.page.active.is-entering {
  animation: cbRouteEnter 0.08s ease-out !important;
}
@keyframes cbSkelShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
.cb-skel {
  display: block;
  border-radius: var(--radius-sm, var(--radius-s, 8px));
  background: linear-gradient(90deg, var(--card-2, var(--surface-2, #eef1f4)) 25%, var(--hover, var(--border, #e3e7ec)) 50%, var(--card-2, var(--surface-2, #eef1f4)) 75%);
  background-size: 200% 100%;
  animation: cbSkelShimmer 1.4s ease-in-out infinite;
}
.cb-skel-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  background: var(--card, var(--surface, #ffffff));
  border: 1px solid var(--border-soft, var(--border, #e3e7ec));
  border-radius: var(--radius, 16px);
  box-shadow: none;
  pointer-events: none;
}
.cb-skel-hero { min-height: 148px; justify-content: space-between; }
.cb-skel-widget { min-height: 148px; }
.cb-skel-services { min-height: 260px; }
.cb-skel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.cb-skel-bar { height: 12px; width: 100%; }
.cb-skel-bar.lg { height: 18px; }
.cb-skel-bar.sm { height: 10px; }
.cb-skel-bar.w30 { width: 30%; }
.cb-skel-bar.w45 { width: 45%; }
.cb-skel-bar.w60 { width: 60%; }
.cb-skel-bar.w75 { width: 75%; }
.cb-skel-bar.w85 { width: 85%; }
.cb-skel-chip { height: 22px; width: 64px; border-radius: 999px; flex-shrink: 0; }
.cb-skel-avatar { width: 48px; height: 48px; border-radius: 999px; flex-shrink: 0; }
.cb-skel-btn { height: 32px; width: 96px; border-radius: var(--radius-sm, var(--radius-s, 8px)); flex-shrink: 0; }
.cb-skel-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  min-height: 54px;
  border-bottom: 1px solid var(--border-soft, var(--border, #e3e7ec));
  pointer-events: none;
}
.cb-skel-row:last-child { border-bottom: 0; }
.cb-skel-icon { width: 30px; height: 30px; border-radius: var(--radius-sm, var(--radius-s, 8px)); flex-shrink: 0; }
.cb-skel-grow { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.cb-skel-persona { min-height: 166px; pointer-events: none; }
.cb-skel-ext { min-height: 168px; pointer-events: none; }
.cb-skel-sticker { min-height: 210px; padding: 0; overflow: hidden; pointer-events: none; }
.cb-skel-sticker-thumb { height: 128px; border-radius: 0; }
.cb-skel-sticker-meta { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.cb-skel-stat { min-height: 68px; display: flex; flex-direction: column; justify-content: center; gap: 8px; pointer-events: none; }
.cb-skel-chat-msg { pointer-events: none; }
.cb-skel-bubble { height: 46px; border-radius: 14px; }
.cb-skel-bubble.w260 { width: 260px; max-width: 78%; }
.cb-skel-bubble.w190 { width: 190px; max-width: 68%; }
.cb-skel-bubble.w320 { width: 320px; max-width: 82%; height: 64px; }
.cb-skel-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  pointer-events: none;
}
.cb-skel-banner {
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  pointer-events: none;
}
.cb-skel-action { height: 34px; border-radius: var(--radius-sm, var(--radius-s, 8px)); pointer-events: none; }
.cb-skel-runtime { min-height: 76px; display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: var(--radius-sm, var(--radius-s, 8px)); background: var(--card-2, var(--surface-2, #eef1f4)); pointer-events: none; }
.cb-form-loading { position: relative; }
.cb-form-loading .grid-2,
.cb-form-loading .grid-3,
.cb-form-loading .toggle-strip,
.cb-form-loading .advanced {
  opacity: 0.52;
  transition: opacity 0.14s ease;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .cb-skel, .page.active.is-entering { animation: none !important; }
}
`;
  document.head.appendChild(style);
}

function getSystemTheme() {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {}
  return 'light';
}

function applyThemeVisual(theme) {
  ensureRoutePerfStyles();
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  document.documentElement.style.colorScheme = next;
  document.documentElement.style.backgroundColor = '';
  const useEl = $('#theme-icon use');
  const labelEl = $('#theme-label');
  if (useEl) useEl.setAttribute('href', next === 'dark' ? '#i-sun' : '#i-moon');
  if (labelEl) labelEl.textContent = next === 'dark' ? '浅色模式' : '深色模式';
  window.companionbotDesktop?.window?.setTheme?.(next)?.catch?.(() => {});
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  try { localStorage.setItem('cb_theme', next); } catch {}
  applyThemeVisual(next);
}

let _systemThemeBound = false;
function initTheme() {
  let saved = null;
  try {
    const raw = localStorage.getItem('cb_theme');
    if (raw === 'dark' || raw === 'light') saved = raw;
  } catch {}
  applyThemeVisual(saved || getSystemTheme());
  if (!_systemThemeBound && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    _systemThemeBound = true;
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (e) => {
        let cached = null;
        try { cached = localStorage.getItem('cb_theme'); } catch {}
        if (cached !== 'dark' && cached !== 'light') {
          applyThemeVisual(e.matches ? 'dark' : 'light');
        }
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    } catch {}
  }
}
try { initTheme(); } catch {}

/* ----------------------------------------------------------- modal focus */
const modalOpeners = new Map();
function modalFocusIn(modal, opener) {
  modalOpeners.set(modal.id, opener || document.activeElement);
  const target = modal.querySelector('button:not(:disabled), input:not(:disabled), select, textarea, a[href], [tabindex="0"]');
  if (target) target.focus();
  syncDouyinViewport();
}
function modalFocusOut(modal) {
  const opener = modalOpeners.get(modal.id);
  modalOpeners.delete(modal.id);
  if (opener && document.contains(opener) && !opener.disabled) opener.focus();
  syncDouyinViewport();
}
const MODAL_SELECTORS = ['#confirm', '#cmd-palette-modal', '#job-modal', '#data-clear-modal', '#data-backup-modal', '#data-restore-modal', '#backup-note-modal', '#qq-admin-modal', '#provider-modal', '#sticker-modal', '#alias-modal', '#config-modal'];
function hasOpenModalOrMenu() {
  const modalOpen = MODAL_SELECTORS.some((sel) => {
    const el = $(sel);
    return el && !el.classList.contains('hidden');
  });
  const menuOpen = !$('#topbar-more-menu')?.classList.contains('hidden');
  return modalOpen || menuOpen;
}
function trapModalTab(event) {
  if (event.key !== 'Tab') return;
  const modal = MODAL_SELECTORS.map($).find((m) => m && !m.classList.contains('hidden'));
  if (!modal) return;
  const items = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select, textarea, a[href], [tabindex="0"]')]
    .filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const inside = modal.contains(document.activeElement);
  if (event.shiftKey && (document.activeElement === first || !inside)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !inside)) { event.preventDefault(); first.focus(); }
}

/* ---------------------------------------------------------------- confirm */
let confirmResolver = null;
function confirmDialog(opts) {
  return new Promise((resolve) => {
    if (confirmResolver) {
      const previous = confirmResolver;
      confirmResolver = null;
      previous({ ok: false, checked: false });
    }
    confirmResolver = resolve;
    $('#confirm-title').textContent = opts.title || '确认';
    $('#confirm-body').innerHTML = opts.body || '';
    $('#confirm-ok').textContent = opts.confirmText || '确认';
    $('#confirm-ok').className = opts.danger ? 'btn danger' : 'btn primary';
    const secondary = $('#confirm-secondary');
    if (opts.secondaryText) {
      secondary.textContent = opts.secondaryText;
      secondary.className = 'btn ' + (opts.secondaryDanger ? 'danger' : 'ghost');
      secondary.classList.remove('hidden');
    } else {
      secondary.classList.add('hidden');
    }
    const wrap = $('#confirm-check-wrap');
    const check = $('#confirm-check');
    if (opts.checkbox) {
      wrap.classList.remove('hidden');
      wrap.dataset.optional = opts.checkboxOptional ? '1' : '0';
      $('#confirm-check-text').textContent = opts.checkbox;
      check.checked = Boolean(opts.checkboxOptional && opts.checkboxDefault);
      $('#confirm-ok').disabled = !opts.checkboxOptional;
    } else {
      wrap.classList.add('hidden');
      wrap.dataset.optional = '0';
      check.checked = false;
      $('#confirm-ok').disabled = false;
    }
    $('#confirm').classList.remove('hidden');
    modalFocusIn($('#confirm'));
    $('#confirm-cancel').focus();
  });
}

function settleConfirm(ok, choice = 'primary') {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  const checked = $('#confirm-check').checked;
  $('#confirm').classList.add('hidden');
  modalFocusOut($('#confirm'));
  resolve({ ok, checked, choice });
}

/* ------------------------------------------------------------------- jobs */
function jobTitle(job) {
  const label = JOB_LABELS[job.action] || job.action;
  const target = job.target && !['qq', 'stardew', 'core'].includes(job.target) ? ` · ${job.target}` : '';
  return label + target;
}

function taskGlyph(kind) {
  const map = { qq: 'button[data-page="qq"] .real-icon', stardew: 'button[data-page="stardew"] .real-icon', core: '.brand-mark img' };
  const img = map[kind] ? document.querySelector(map[kind]) : null;
  if (img && img.src) return `<img class="task-img" src="${img.src}" alt="">`;
  const symbol = kind === 'qq' ? 'i-qq' : kind === 'stardew' ? 'i-sprout' : kind === 'douyin' ? 'i-douyin' : 'i-power';
  return `<svg class="task-svg"><use href="#${symbol}"></use></svg>`;
}

function taskFailure(job) {
  if (job.status === 'error') return job.error || '执行失败';
  const result = job.result || {};
  if (result && typeof result === 'object') {
    const errors = [];
    for (const [name, value] of Object.entries(result)) {
      if (value && typeof value === 'object' && value.error) errors.push(`${name}: ${value.error}`);
    }
    if (errors.length) return errors.join('；');
  }
  return '';
}

function taskWaveSvgHtml() {
  return `<svg class="task-wave" viewBox="0 0 120 12" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 6 Q 15 1 30 6 T 60 6 T 90 6 T 120 6 V 12 H 0 Z" fill="rgba(255,255,255,0.28)"/>
    <path d="M0 7 Q 15 3 30 7 T 60 7 T 90 7 T 120 7 V 12 H 0 Z" fill="rgba(255,255,255,0.16)"/>
  </svg>`;
}

function setTaskCardVisualProgress(card, pct, phaseText) {
  if (!card) return;
  const clamped = Math.max(6, Math.min(100, Math.round(pct)));
  card._visualPct = clamped;
  const fill = card.querySelector('.task-progress-fill');
  const track = card.querySelector('.task-progress-track');
  const pctEl = card.querySelector('.task-pct');
  const phaseEl = card.querySelector('.task-phase');
  if (fill) fill.style.setProperty('--pct', `${clamped}%`);
  if (track) track.setAttribute('aria-valuenow', String(clamped));
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (phaseEl && phaseText !== undefined) phaseEl.textContent = phaseText;
}

function updateTaskCard(card, job, task = {}) {
  if (!card || !job) return;
  card._jobData = job;
  const rawPct = Number(job.progress);
  if (Number.isFinite(rawPct) && rawPct > (card._backendPct || 0)) {
    card._backendPct = rawPct;
  }
  const targetPct = Math.max(card._visualPct || 6, card._backendPct || 6);
  const phase = job.phase || (task.label ? `${task.label}中…` : '处理中…');
  setTaskCardVisualProgress(card, targetPct, phase);
}

function createTaskCard(job, task) {
  const card = document.createElement('div');
  card.className = 'task-card running';
  card.dataset.job = job.id;
  card.tabIndex = 0;
  card.role = 'button';
  card.title = '点击查看实时日志';
  card._jobData = job;
  card._backendPct = Number(job.progress) || 8;
  card._visualPct = Math.max(8, card._backendPct);
  card.innerHTML = `<div class="task-main">
      <div class="task-face">${taskGlyph(task.kind || 'core')}</div>
      <div class="task-copy">
        <div class="task-head-row">
          <span class="task-label"></span>
          <span class="task-pct mono">${card._visualPct}%</span>
        </div>
        <span class="task-phase"></span>
        <span class="task-error"></span>
      </div>
    </div>
    <div class="task-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${card._visualPct}">
      <div class="task-progress-fill" style="--pct:${card._visualPct}%">${taskWaveSvgHtml()}</div>
    </div>`;
  card.querySelector('.task-label').textContent = task.label || jobTitle(job);
  card.querySelector('.task-phase').textContent = job.phase || '准备中…';

  const handleOpenOrDismiss = () => {
    if (card.classList.contains('error')) {
      card.remove();
      return;
    }
    const latest = card._jobData || job;
    state.activeJobId = latest.id;
    $('#job-modal').classList.remove('hidden');
    modalFocusIn($('#job-modal'), card);
    renderJob(latest);
  };
  card.addEventListener('click', handleOpenOrDismiss);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpenOrDismiss();
    }
  });
  card._crawlTimer = setInterval(() => {
    if (!card.isConnected || !card.classList.contains('running')) {
      clearInterval(card._crawlTimer);
      card._crawlTimer = null;
      return;
    }
    const ceiling = Math.min(92, (card._backendPct || 8) + 14);
    const cur = card._visualPct || 8;
    if (cur < ceiling) {
      const step = Math.max(0.6, (ceiling - cur) * 0.16);
      setTaskCardVisualProgress(card, Math.min(ceiling, cur + step));
    }
  }, 240);
  $('#task-stack')?.appendChild(card);
  return card;
}

function finishTaskCard(card, job, task) {
  if (card._crawlTimer) {
    clearInterval(card._crawlTimer);
    card._crawlTimer = null;
  }
  card._jobData = job;
  card.classList.remove('running');
  const error = taskFailure(job);
  if (error) {
    card.classList.add('error');
    card.title = '点击关闭错误提示';
    card.querySelector('.task-label').textContent = task.label || jobTitle(job);
    const phaseEl = card.querySelector('.task-phase');
    if (phaseEl) phaseEl.textContent = job.phase ? `${job.phase} · 失败` : '执行失败';
    card.querySelector('.task-error').textContent = error;
    return;
  }
  card.classList.add('success');
  setTaskCardVisualProgress(card, 100, '已完成');
  setTimeout(() => {
    card.classList.add('is-leaving');
    setTimeout(() => card.remove(), 220);
  }, 1500);
}

function renderJob(job) {
  $('#job-title').textContent = jobTitle(job);
  const status = $('#job-status');
  status.className = 'chip ' + (job.status === 'ok' ? 'green' : job.status === 'error' ? 'bad' : 'warn');
  status.textContent = job.status === 'ok' ? '完成' : job.status === 'error' ? '失败' : '运行中';
  let text = job.output || '';
  if (job.result && Object.keys(job.result).length && (job.action.startsWith('service.') || job.action.startsWith('core.'))) {
    text += '\n\n' + JSON.stringify(job.result, null, 2);
  }
  if (job.error) text += '\n\nERROR: ' + job.error;
  const pre = $('#job-output');
  pre.textContent = text || '等待输出…';
  pre.scrollTop = pre.scrollHeight;
}

async function openJob(job, opts = {}) {
  const taskCard = opts.task ? createTaskCard(job, opts.task) : null;
  if (!taskCard) {
    state.activeJobId = job.id;
    $('#job-modal').classList.remove('hidden');
    modalFocusIn($('#job-modal'), opts.opener);
    renderJob(job);
  }
  if (state.polled.has(job.id)) return;
  state.polled.add(job.id);
  let current = job;
  let failures = 0;
  while (true) {
    try {
      const res = await api(`/api/jobs/${job.id}`);
      current = res.job;
      failures = 0;
    } catch (err) {
      failures += 1;
      if (failures >= 5) {
        current = { ...current, status: 'error', error: err.message };
        break;
      }
    }
    if (taskCard) updateTaskCard(taskCard, current, opts.task);
    if (state.activeJobId === job.id) renderJob(current);
    if (current.status !== 'running') break;
    await sleep(taskCard ? 450 : 800);
  }
  state.polled.delete(job.id);
  if (current.output) {
    if (current.action.startsWith('qq.')) {
      state.qqOutput = current.output;
      const pre = $('#qq-output');
      if (pre) pre.textContent = current.output;
    }
    if (current.action === 'stardew.tool') {
      const pre = $('#sd-tool-result');
      if (pre) pre.textContent = current.output;
    }
  }
  if (taskCard) finishTaskCard(taskCard, current, opts.task);
  else {
    const ok = current.status === 'ok';
    toast(`${jobTitle(current)}：${ok ? '完成' : '失败' + (current.error ? '：' + current.error : '')}`, ok ? 'ok' : 'bad');
  }
  if (current.action === 'qq.connect' && current.status === 'error') {
    setNotice($('#qq-message'), 'bad', `${current.error || '挂接失败'} — 请先确认已手动登录小号 QQ，或点右上「⚙ 高级」查看预检日志。`);
  }
  if (opts.onDone) opts.onDone(current);
  await refreshAfterJob();
}

async function runAction(payload, opts = {}) {
  const trigger = opts.button || (document.activeElement instanceof HTMLButtonElement ? document.activeElement : null);
  if (trigger) { opts.opener = trigger; trigger.disabled = true; }
  try {
    const res = await api('/api/actions', { method: 'POST', body: payload });
    await openJob(res.job, opts);
    return res.job;
  } catch (err) {
    toast(err.message, 'bad');
    return null;
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

async function refreshAfterJob() {
  const tasks = [loadOverview(true)];
  if (state.page === 'qq') tasks.push(loadQQ(true));
  else if (state.page === 'stardew') tasks.push(loadStardew(true));
  else if (state.page === 'douyin') tasks.push(loadDouyin(true));
  else if (state.page === 'persona' && !state.dirty.persona) tasks.push(loadPersona(true));
  else if (state.page === 'voice') {
    if (!state.dirty.voice) tasks.push(loadGateway(true));
    tasks.push(loadVoiceProviders(true));
  } else if (state.page === 'model' && !state.dirty.model) tasks.push(loadModelAccess(true));
  else if (state.page === 'vision') tasks.push(loadLocalModels(true), loadRuntimeProviders(true));
  await Promise.allSettled(tasks);
  renderTopbarControls();
}

/* ----------------------------------------------------------- overflow text */
function enhanceOverflow(root = document) {
  const selector = ['.svc-sub', '.svc-detail', '.cap-detail', '.plugin-desc', '.kv > span:last-child'].join(',');
  for (const el of root.querySelectorAll(selector)) {
    if (el.dataset.overflowReady === '1') continue;
    if (el.querySelector('a,button,input,select,textarea,.overflow-text')) continue;
    const text = (el.textContent || '').trim();
    if (!text) continue;
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    el.dataset.overflowReady = '1';
    el.title = text;
  }
}
let overflowTimer = null;
function scheduleOverflow() {
  if (overflowTimer) return;
  overflowTimer = setTimeout(() => { overflowTimer = null; enhanceOverflow(document); }, 100);
}
new MutationObserver(() => scheduleOverflow()).observe(document.body, { childList: true, subtree: true });

/* --------------------------------------------------------------- drawers */
function openDrawer(kind) {
  if (!kind) { closeDrawer(); return; }
  if (state.drawer === kind) { closeDrawer(); return; }
  state.drawer = kind;
  const drawer = $('#config-drawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $$('.drawer-pane', drawer).forEach((p) => p.classList.add('hidden'));
  $(`#drawer-${kind}`)?.classList.remove('hidden');
  $('#drawer-title').textContent = kind === 'qq' ? 'QQ 高级配置' : '抖音通道参数';
  renderDrawerFoot();
  renderTopbarControls();
  setTimeout(syncDouyinViewport, 220);
}

function closeDrawer() {
  if (!state.drawer) return;
  state.drawer = null;
  const drawer = $('#config-drawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('#drawer-foot').innerHTML = '';
  renderTopbarControls();
  setTimeout(syncDouyinViewport, 220);
}

function renderDrawerFoot() {
  const foot = $('#drawer-foot');
  if (!foot) return;
  if (state.drawer === 'douyin') {
    foot.innerHTML = `
      <button type="button" class="btn ghost" data-drawer-action="douyin-restart">重启核心</button>
      <button type="button" class="btn primary${state.dirty.douyin ? ' is-dirty' : ''}" data-drawer-action="douyin-save">保存参数</button>
    `;
  } else {
    foot.innerHTML = '';
  }
}

async function openLogDrawer(source = null) {
  state.logOpen = true;
  const drawer = $('#log-drawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $('#log-drawer-toggle')?.classList.add('active');
  $('#log-drawer-toggle')?.setAttribute('aria-expanded', 'true');
  await loadLogSources();
  if (source) {
    const select = $('#log-source');
    if (select && [...select.options].some((opt) => opt.value === source)) {
      select.value = source;
    }
  }
  await loadLogs();
  setTimeout(syncDouyinViewport, 220);
}

function closeLogDrawer() {
  state.logOpen = false;
  const drawer = $('#log-drawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('#log-drawer-toggle')?.classList.remove('active');
  $('#log-drawer-toggle')?.setAttribute('aria-expanded', 'false');
  setTimeout(syncDouyinViewport, 220);
}

function toggleLogDrawer() {
  if (state.logOpen) closeLogDrawer();
  else openLogDrawer();
}

/* ----------------------------------------------------------- topbar & more */
function closeMoreMenu() {
  const menu = $('#topbar-more-menu');
  const btn = $('#topbar-more-btn');
  if (menu && !menu.classList.contains('hidden')) {
    menu.classList.add('hidden');
    btn?.setAttribute('aria-expanded', 'false');
    syncDouyinViewport();
  }
}

function renderTopbarTabs() {
  const meta = PAGE_META[state.page] || PAGE_META.overview;
  const container = $('#topbar-tabs');
  if (!meta.tabs || !meta.tabs.length) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }
  const activeTab = state.tab[state.page] || meta.tabs[0].id;
  container.classList.remove('hidden');
  setHtml(container, meta.tabs.map((t) => (
    `<button type="button" class="seg-tab${t.id === activeTab ? ' active' : ''}" role="tab" aria-selected="${t.id === activeTab}" data-tab="${esc(t.id)}">${esc(t.label)}</button>`
  )).join(''));
}

function dirtySaveBtn(action, label, dirty, busy = false) {
  const dot = dirty ? '<span class="dirty-dot" aria-hidden="true"></span>' : '';
  return `<button type="button" class="btn primary${dirty ? ' is-dirty' : ''}" data-top-action="${esc(action)}" ${busy ? 'disabled' : ''}>${dot}<span>${esc(busy ? '保存中…' : label)}</span></button>`;
}

function renderTitlebarCore() {
  const btn = $('#titlebar-core-btn');
  const dot = $('#titlebar-core-dot');
  const text = $('#titlebar-core-text');
  if (!btn || !dot || !text) return;
  const services = state.overview?.services || [];
  const managed = services.filter((s) => !s.external);
  const up = managed.filter((s) => s.state === 'up').length;
  const hasOverview = Boolean(state.overview);
  const busy = Boolean(state.busy.core);
  btn.disabled = busy;
  btn.classList.toggle('is-busy', busy);
  btn.classList.toggle('is-up', !busy && up > 0);
  if (busy) {
    dot.className = 'dot warn pulse';
    text.textContent = up > 0 ? '核心停止中…' : '核心启动中…';
    btn.title = '正在切换陪玩核心状态';
  } else if (!hasOverview) {
    dot.className = 'dot grey';
    text.textContent = '核心读取中';
    btn.title = '正在读取运行状态';
  } else if (up > 0) {
    dot.className = 'dot green pulse';
    text.textContent = '核心运行中';
    btn.title = `${up}/${managed.length} 服务运行中 · 点击停止核心`;
  } else {
    dot.className = 'dot grey';
    text.textContent = '核心已停止';
    btn.title = '陪玩核心已停止 · 点击一键启动';
  }
}

function renderTopbarControls() {
  renderTitlebarCore();
  const box = $('#topbar-controls');
  const moreWrap = $('#topbar-more-wrap');
  const moreMenu = $('#topbar-more-menu');
  if (!box || !moreWrap || !moreMenu) return;

  const page = state.page;
  const tab = state.tab[page];
  const backBtn = $('#topbar-back-btn');
  if (backBtn) {
    const isExt = Boolean(PAGE_META[page]?.extId);
    backBtn.classList.toggle('hidden', !isExt);
    if (isExt) {
      const backLabel = PAGE_META[state.returnPage]?.title || '扩展中心';
      backBtn.title = `返回${backLabel} (Alt+←)`;
    }
  }
  let html = '';
  let menuItems = [];

  if (page === 'overview') {
    html = [
      `<button type="button" class="btn ${state.dashboardEdit ? 'primary' : 'ghost'}" data-top-action="dashboard-edit"><svg class="icon" aria-hidden="true"><use href="#i-edit"></use></svg><span>${state.dashboardEdit ? '完成编辑' : '编辑总览'}</span></button>`,
    ].join('');
    menuItems = [
      { label: '打开陪玩 GUI', action: 'open-pet-gui' },
      { label: '重载连接器清单', action: 'connectors-reload' },
      { label: '恢复总览默认布局', action: 'dashboard-reset' },
    ];
  } else if (page === 'chat') {
    const hostUp = Boolean(state.chat?.hostUp ?? state.overview?.capabilities?.persona?.hostUp);
    const policy = state.chat?.policy || 'approve';
    html = [
      chip(hostUp ? '核心在线' : '核心离线', hostUp ? 'green' : 'grey'),
      `<label class="sr-only" for="chat-policy-select">工具权限模式</label><select id="chat-policy-select" class="select" title="内置对话工具调用安全策略">`,
      `<option value="approve"${policy === 'approve' ? ' selected' : ''}>标准审批（只读自动 / 外部确认）</option>`,
      `<option value="readonly"${policy === 'readonly' ? ' selected' : ''}>仅只读查询</option>`,
      `<option value="disabled"${policy === 'disabled' ? ' selected' : ''}>禁用全部工具</option>`,
      `</select>`,
      `<button type="button" class="btn ghost" data-top-action="chat-reset-session">开启新会话</button>`,
    ].join('');
    menuItems = [{ label: '清空对话记录', action: 'chat-clear-ui', danger: true }];
  } else if (page === 'qq') {
    const q = state.qq ? qqDataToStatus(state.qq) : (state.overview?.capabilities?.qq || {});
    const isOn = Boolean(q.attached);
    html = [
      masterSwitchHtml('qq-toggle', isOn ? 'QQ 已连接' : 'QQ 未连接', isOn, state.busy.qq),
      dirtySaveBtn('qq-save', '保存并应用', state.dirty.qq, state.busy.save),
      `<button type="button" class="btn ghost${state.drawer === 'qq' ? ' is-dirty' : ''}" data-top-action="drawer-qq"><svg class="icon" aria-hidden="true"><use href="#i-settings"></use></svg><span>高级</span></button>`,
    ].join('');
    const snowOn = Boolean(q.snowlumaUp);
    const guardOn = Boolean(q.guardRunning);
    menuItems = [
      { label: '撤销修改', action: 'qq-revert' },
      { type: 'sep' },
      { label: snowOn ? '停止 SnowLuma' : '启动 SnowLuma', action: snowOn ? 'qq-snow-stop' : 'qq-snow-start', danger: snowOn },
      { label: guardOn ? '停止 QQ 守卫' : '启动 QQ 守卫', action: guardOn ? 'qq-guard-stop' : 'qq-guard-start', danger: guardOn },
      { label: '打开 SnowLuma WebUI', action: 'open-snowluma' },
      { label: '打开 SnowLuma 目录', openTarget: 'snowluma' },
      ...backupMenuItems('gateway', state.qq?.backups || state.gateway?.backups || []),
    ];
  } else if (page === 'stardew') {
    const mode = state.overview?.activity?.mode || 'chat';
    const isOn = mode === 'stardew';
    const sd = state.stardew ? sdCapsFromData(state.stardew) : (state.overview?.capabilities?.stardew || {});
    html = masterSwitchHtml('sd-toggle', isOn ? '星露谷模式' : '未进入模式', isOn, state.busy.stardew);
    menuItems = [
      { label: sd.bridgeUp ? '停止 MCP 桥' : '启动 MCP 桥', action: sd.bridgeUp ? 'sd-bridge-stop' : 'sd-bridge-start', danger: sd.bridgeUp },
      { label: '查看 SMAPI 终端', action: 'sd-smapi-log' },
      { type: 'sep' },
      { label: '打开 Mods 目录', openTarget: 'stardew_mods' },
      { label: '打开禁用 Mods 目录', openTarget: 'stardew_mods_disabled' },
      { label: '打开存档备份目录', openTarget: 'saves' },
    ];
  } else if (page === 'douyin') {
    const d = state.douyin || {};
    const cfg = d.config || {};
    const health = d.health || {};
    const hasHealth = Boolean(d.health);
    const enabled = cfg.enabled !== false;
    const stopped = health.lastError === '已停止';
    const ready = Boolean(health.ready);
    const starting = Boolean(health.starting);
    const running = hasHealth && !stopped && (health.running !== undefined ? Boolean(health.running) : ready);
    const isOn = enabled && hasHealth && !stopped && (running || starting);
    const loggedIn = Boolean(health.loggedIn) || (hasHealth && !stopped && state.douyinDesktopLoggedIn === true);
    const browsing = Boolean(health.autonomy?.running || state.busy.douyinBrowse);
    const act = describeDouyinActivity(health, browsing);
    const statusText = !d.pluginPresent ? '未挂载'
      : !hasHealth ? '核心离线'
      : (!enabled || stopped) ? '已停用'
      : ready ? (browsing ? '巡航中' : (health.currentAction?.label || '已就绪'))
      : loggedIn ? (starting ? '连接中' : '待连接')
      : starting ? '连接中'
      : '待登录';
    const statusTone = !d.pluginPresent || !hasHealth || !enabled || stopped ? 'grey' : ready ? 'green' : 'warn';
    const dotTone = statusTone === 'green' ? 'green' : statusTone === 'warn' ? 'warn' : 'grey';
    const isActing = Boolean(browsing || (ready && health.currentAction?.label) || starting);
    const statusTip = ready ? `${statusText} · ${act.full}` : statusText;
    const desktop = window.companionbotDesktop?.douyin;
    const muted = state.douyinDesktopState ? state.douyinDesktopState.muted !== false : true;
    const viewShown = Boolean(state.douyinDesktopActive);
    html = [
      `<span class="douyin-status-pill ${statusTone}${isActing ? ' is-acting' : ''}" title="${esc(statusTip)}" role="status" aria-atomic="true"><span class="dot ${dotTone}"></span><span>${esc(statusText)}</span></span>`,
      masterSwitchHtml('douyin-toggle', '抖音通道', isOn, state.busy.douyin),
      desktop ? `<button type="button" class="btn ghost icon-btn" data-top-action="${viewShown ? 'douyin-view-hide' : 'douyin-view-show'}" title="${viewShown ? '隐藏内置浏览器画面（通道保持后台运行）' : '显示内置浏览器画面'}" aria-label="${viewShown ? '隐藏内置浏览器画面' : '显示内置浏览器画面'}"><svg class="icon" aria-hidden="true"><use href="#${viewShown ? 'i-eye' : 'i-eye-off'}"></use></svg></button>` : '',
      desktop ? `<button type="button" class="btn ghost icon-btn" data-top-action="douyin-mute" title="${muted ? '当前已静音，点击取消静音' : '当前有声，点击静音'}" aria-label="${muted ? '取消静音' : '静音'}"><svg class="icon" aria-hidden="true"><use href="#${muted ? 'i-mute' : 'i-volume'}"></use></svg></button>` : '',
      `<button type="button" class="btn ghost" data-top-action="douyin-browse" ${!ready || browsing ? 'disabled' : ''}>${browsing ? '巡航中…' : '浏览推荐'}</button>`,
      `<button type="button" class="btn ghost${state.drawer === 'douyin' ? ' is-dirty' : ''}" data-top-action="drawer-douyin"><svg class="icon" aria-hidden="true"><use href="#i-settings"></use></svg><span>参数</span></button>`,
    ].join('');
    menuItems = [
      ...(desktop ? [
        { label: '刷新内置页面', action: 'douyin-view-reload' },
        { label: '回到推荐首页', action: 'douyin-view-home' },
        { label: '销毁内置浏览器', action: 'douyin-view-close', danger: true },
        { type: 'sep' },
      ] : []),
      { label: '重启陪玩核心', action: 'douyin-restart' },
    ];
  } else if (page === 'persona') {
    const hostUp = Boolean(state.personasData?.health || state.persona?.health || state.overview?.capabilities?.persona?.hostUp);
    if (state.personaView === 'edit') {
      const editingItem = (state.personasData?.items || []).find((it) => it.id === state.personaEditingId);
      const isInactiveExisting = Boolean(editingItem && !editingItem.active);
      html = [
        chip(hostUp ? '核心在线' : '核心离线', hostUp ? 'green' : 'grey'),
        isInactiveExisting ? `<button type="button" class="btn ghost" data-top-action="persona-activate-editing">设为当前</button>` : '',
        `<button type="button" class="btn ghost" data-top-action="persona-revert">撤销</button>`,
        dirtySaveBtn('persona-save', editingItem?.active || !state.personasData?.activeId ? (hostUp ? '保存并应用' : '保存') : '保存卡片', state.dirty.persona, state.busy.save),
      ].join('');
    } else {
      html = [
        chip(hostUp ? '核心在线' : '核心离线', hostUp ? 'green' : 'grey'),
        `<button type="button" class="btn ghost" data-top-action="persona-import-new"><svg class="icon" aria-hidden="true"><use href="#i-sparkle"></use></svg><span>从提示词导入</span></button>`,
        `<button type="button" class="btn primary" data-top-action="persona-new"><svg class="icon" aria-hidden="true"><use href="#i-plus"></use></svg><span>新建人格</span></button>`,
      ].join('');
    }
    const backups = state.personasData?.backups || state.persona?.backups || [];
    menuItems = [
      { label: '从磁盘重载', action: 'persona-disk-reload' },
      { label: '热重载到核心', action: 'persona-hot-reload' },
      ...backupMenuItems('persona', backups),
    ];
  } else if (page === 'voice') {
    const voiceOn = state.gateway?.config
      ? state.gateway.config.voice_enabled !== false
      : (state.overview?.capabilities?.voice?.enabled !== false);
    html = [
      masterSwitchHtml('voice-toggle', voiceOn ? '语音开启' : '语音关闭', voiceOn, false),
      `<button type="button" class="btn ghost" data-top-action="voice-preview">试听</button>`,
      dirtySaveBtn('voice-save', '保存并应用', state.dirty.voice, state.busy.save),
    ].join('');
    menuItems = [
      { label: '撤销修改', action: 'voice-revert' },
      ...backupMenuItems('gateway', state.gateway?.backups || []),
    ];
  } else if (page === 'model') {
    html = [
      `<button type="button" class="btn ghost" data-top-action="model-test">测试连接</button>`,
      dirtySaveBtn('model-save', '保存并应用', state.dirty.model, state.busy.save),
    ].join('');
    menuItems = [{ label: '撤销修改', action: 'model-revert' }];
  } else if (page === 'vision') {
    const ollamaSvc = (state.overview?.services || []).find((s) => s.id === 'ollama');
    const ollamaUp = ollamaSvc?.state === 'up';
    html = [
      ollamaSvc ? `<button type="button" class="btn ghost" data-top-action="${ollamaUp ? 'ollama-stop' : 'ollama-start'}">${ollamaUp ? '停止 Ollama' : '启动 Ollama'}</button>` : '',
      `<button type="button" class="btn ghost" data-top-action="vision-test">测试视觉</button>`,
      dirtySaveBtn('vision-save', '保存并应用', state.dirty.vision, state.busy.save),
    ].join('');
    menuItems = [
      { label: '重新扫描本地模型', action: 'local-refresh' },
      { label: '撤销视觉修改', action: 'vision-revert' },
      { label: '打开 Ollama 目录', openTarget: 'ollama' },
    ];
  } else if (page === 'memory') {
    html = [
      `<button type="button" class="btn primary" data-top-action="data-backup"><svg class="icon" aria-hidden="true"><use href="#i-backup"></use></svg><span>备份</span></button>`,
      `<button type="button" class="btn danger-outline" data-top-action="data-clear"><svg class="icon" aria-hidden="true"><use href="#i-trash"></use></svg><span>清空</span></button>`,
    ].join('');
    menuItems = [
      { label: '打开记忆目录', openTarget: 'fish_memory' },
      { label: '打开 DSH 会话目录', openTarget: 'dsh_sessions' },
      { label: '打开 QQ 数据目录', openTarget: 'qq_data' },
      { label: '打开备份目录', openTarget: 'data_backup' },
    ];
  } else if (page === 'extensions') {
    html = `<button type="button" class="btn ghost" data-top-action="plugins-refresh">刷新扩展</button>`;
    menuItems = [{ label: '打开插件目录', openTarget: 'bot_plugins' }];
  } else if (page === 'stickers') {
    const s = state.stickersData || state.overview?.capabilities?.stickers || {};
    html = [
      chip(`${s.count ?? 0} 张 · ${s.tagsCount ?? (s.tags?.length || 0)} 标签`, 'green'),
      `<button type="button" class="btn primary" data-top-action="sticker-upload"><svg class="icon" aria-hidden="true"><use href="#i-upload"></use></svg><span>上传图片</span></button>`,
      `<button type="button" class="btn ghost" data-top-action="sticker-sync">同步 QQ 收藏</button>`,
      `<button type="button" class="btn ghost" data-top-action="sticker-rescan">重扫目录</button>`,
    ].join('');
    menuItems = [{ label: '打开表情包目录', openTarget: 'stickers' }];
  } else if (page === 'relationship') {
    html = `<button type="button" class="btn ghost" data-top-action="rel-refresh">刷新状态</button>`;
    menuItems = [];
  }

  const extId = PAGE_META[page]?.extId;
  if (extId) {
    const ext = (state.extensionsData?.extensions || state.overview?.extensions?.extensions || []).find((e) => e.id === extId);
    const isFav = Boolean(ext?.favorite);
    html += ` <button type="button" class="btn ghost icon-btn ext-star${isFav ? ' is-fav' : ''}" data-ext-fav="${esc(extId)}" title="${isFav ? '从左侧常用移除' : '置顶到左侧常用'}"><svg class="icon" aria-hidden="true"><use href="#${isFav ? 'i-star-fill' : 'i-star'}"></use></svg></button>`;
    html += ` <button type="button" class="btn ghost icon-btn" data-ext-alias="${esc(extId)}" title="设置左侧备注名"><svg class="icon" aria-hidden="true"><use href="#i-edit"></use></svg></button>`;
  }

  setHtml(box, html);
  state.currentMoreItems = menuItems;

  if (menuItems.length) {
    moreWrap.classList.remove('hidden');
    moreMenu.innerHTML = menuItems.map((item) => {
      if (item.type === 'sep') return '<div class="menu-sep"></div>';
      if (item.type === 'title') return `<div class="menu-group-title">${esc(item.label)}</div>`;
      if (item.openTarget) return `<button type="button" class="menu-item" role="menuitem" data-open-target="${esc(item.openTarget)}">${esc(item.label)}</button>`;
      if (item.restore) return `<button type="button" class="menu-item danger" role="menuitem" data-restore-backup="${esc(item.restore)}">${esc(item.label)}</button>`;
      return `<button type="button" class="menu-item${item.danger ? ' danger' : ''}" role="menuitem" data-top-action="${esc(item.action)}">${esc(item.label)}</button>`;
    }).join('');
  } else {
    moreWrap.classList.add('hidden');
    moreMenu.innerHTML = '';
    closeMoreMenu();
  }
}

function backupMenuItems(kind, backups) {
  if (!backups || !backups.length) return [];
  const list = backups.slice(0, 6).map((b) => ({
    label: `还原 · ${b.mtime || b.name}`,
    restore: `${kind}|${b.name}`,
  }));
  return [{ type: 'sep' }, { type: 'title', label: '从备份还原' }, ...list];
}

/* ----------------------------------------------------------- shell & nav */
function renderShell(data) {
  const services = data.services || [];
  const managed = services.filter((item) => !item.external);
  const up = managed.filter((item) => item.state === 'up').length;
  const isUpNow = up > 0;
  if (state.coreWasUp !== undefined && state.coreWasUp !== isUpNow) {
    state.dismissedAlerts.clear();
  }
  state.coreWasUp = isUpNow;

  const alerts = data.alerts || [];
  const critical = alerts.filter((item) => item.level === 'critical').length;
  const warnings = alerts.filter((item) => item.level === 'warn').length;
  const tone = critical ? 'bad' : warnings ? 'warn' : isUpNow ? 'green' : 'grey';
  const text = !isUpNow && !critical && !warnings
    ? '已待机'
    : `${up}/${managed.length} 运行` + (critical ? ` · ${critical} 异常` : warnings ? ` · ${warnings} 提醒` : '');

  const sideSum = $('#side-summary');
  if (sideSum) {
    sideSum.title = `${up}/${managed.length} 服务运行中 · 点击查看运行进程`;
    sideSum.innerHTML = `<span class="dot ${tone}"></span><span class="side-status-text">${esc(text)}</span>`;
  }
  const em = $('#nav-overview-em');
  if (em) {
    em.textContent = critical ? String(critical) : warnings ? String(warnings) : '';
    em.className = critical ? 'bad' : warnings ? 'warn' : '';
  }
  $('#log-alert-dot')?.classList.toggle('hidden', critical === 0);

  const mode = data.activity?.mode || 'chat';
  if (state.activitySeen !== undefined && state.activitySeen !== mode) {
    toast(data.activity?.declaration || '活动模式已切换', mode === 'stardew' ? 'warn' : 'ok');
  }
  state.activitySeen = mode;
  renderSidebarFavorites(data.extensions || state.extensionsData);
  renderTitlebarCore();
}

let favSuppressClick = false;

function renderSidebarFavorites(extData) {
  const nav = $('#nav-favorites');
  if (!nav) return;
  const exts = extData?.extensions || [];
  const prefs = extData?.prefs || { favorites: [], aliases: {} };
  const byId = new Map(exts.map((e) => [e.id, e]));
  const favs = (prefs.favorites || [])
    .map((id) => byId.get(id))
    .filter((e) => e && e.enabled !== false);
  if (!favs.length) {
    setHtml(nav, `<button type="button" class="nav-empty-hint" data-page="extensions" title="在扩展中心标星置顶">
      <svg class="icon" aria-hidden="true"><use href="#i-star"></use></svg>
      <span class="nav-label">点击扩展标星置顶</span>
    </button>`);
    return;
  }
  const activeExt = PAGE_META[state.page]?.extId || '';
  setHtml(nav, favs.map((ext) => {
    const label = prefs.aliases?.[ext.id] || ext.displayName || ext.title;
    const isActive = activeExt === ext.id;
    return `<button type="button" class="nav-item${isActive ? ' active' : ''}" data-open-ext="${esc(ext.id)}" data-fav-id="${esc(ext.id)}" title="${esc(label)}（长按拖动可排序 · Alt+↑/↓ 调整）">
      <svg class="icon" aria-hidden="true"><use href="#${esc(ext.icon || 'i-plug')}"></use></svg>
      <span class="nav-label">${esc(label)}</span>
    </button>`;
  }).join(''));
}

async function persistFavoriteOrder(newOrder, prevOrder, focusId = '') {
  const applyLocal = (order) => {
    for (const box of [state.extensionsData, state.overview?.extensions]) {
      if (!box) continue;
      box.prefs = { ...(box.prefs || { aliases: {} }), favorites: order.slice() };
    }
    renderSidebarFavorites(state.extensionsData || state.overview?.extensions);
    if (focusId) {
      const btn = $(`#nav-favorites [data-fav-id="${CSS.escape(focusId)}"]`);
      btn?.focus();
    }
  };
  applyLocal(newOrder);
  try {
    const prefs = await api('/api/ui-prefs', { method: 'PUT', body: { favorites: newOrder } });
    for (const box of [state.extensionsData, state.overview?.extensions]) {
      if (!box) continue;
      box.prefs = { favorites: prefs.favorites, aliases: prefs.aliases };
    }
    renderSidebarFavorites(state.extensionsData || state.overview?.extensions);
    if (focusId) $(`#nav-favorites [data-fav-id="${CSS.escape(focusId)}"]`)?.focus();
  } catch (err) {
    applyLocal(prevOrder);
    toast('保存常用排序失败：' + err.message, 'bad');
  }
}

function initFavoritesDragSort() {
  const nav = $('#nav-favorites');
  if (!nav) return;
  let holdTimer = null;
  let dragState = null;

  const clearIndicators = () => {
    $$('.nav-item', nav).forEach((el) => el.classList.remove('drop-before', 'drop-after', 'is-fav-dragging'));
    nav.classList.remove('is-reordering');
  };

  const cancelHold = () => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  };

  const finishDrag = async (commit) => {
    cancelHold();
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    if (!dragState) return;
    const { activeId, targetId, position } = dragState;
    dragState = null;
    clearIndicators();
    if (!commit || !targetId || targetId === activeId) return;
    const curPrefs = state.extensionsData?.prefs || state.overview?.extensions?.prefs || { favorites: [] };
    const prevOrder = (curPrefs.favorites || []).slice();
    const visibleIds = $$('[data-fav-id]', nav).map((el) => el.dataset.favId);
    const hiddenIds = prevOrder.filter((id) => !visibleIds.includes(id));
    const nextVisible = visibleIds.filter((id) => id !== activeId);
    let insertIdx = nextVisible.indexOf(targetId);
    if (insertIdx < 0) return;
    if (position === 'after') insertIdx += 1;
    nextVisible.splice(insertIdx, 0, activeId);
    const newOrder = [...nextVisible, ...hiddenIds];
    if (newOrder.join('|') !== prevOrder.join('|')) {
      await persistFavoriteOrder(newOrder, prevOrder);
      toast('已调整常用扩展顺序', 'ok');
    }
  };

  const onPointerMove = (e) => {
    if (!dragState) {
      if (holdTimer) {
        const dx = e.clientX - holdStart.x;
        const dy = e.clientY - holdStart.y;
        if (Math.hypot(dx, dy) > 8) {
          cancelHold();
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerUp);
          window.removeEventListener('pointercancel', onPointerCancel);
        }
      }
      return;
    }
    e.preventDefault();
    const items = $$('[data-fav-id]', nav);
    items.forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    let best = null;
    let bestPos = 'after';
    for (const el of items) {
      const rect = el.getBoundingClientRect();
      if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
        best = el;
        bestPos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        break;
      }
    }
    if (!best && items.length) {
      const firstRect = items[0].getBoundingClientRect();
      if (e.clientY < firstRect.top) { best = items[0]; bestPos = 'before'; }
      else { best = items[items.length - 1]; bestPos = 'after'; }
    }
    if (best && best.dataset.favId !== dragState.activeId) {
      dragState.targetId = best.dataset.favId;
      dragState.position = bestPos;
      best.classList.add(bestPos === 'before' ? 'drop-before' : 'drop-after');
    } else {
      dragState.targetId = null;
    }
  };

  const onPointerUp = () => finishDrag(true);
  const onPointerCancel = () => finishDrag(false);
  let holdStart = { x: 0, y: 0 };

  nav.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const item = e.target.closest('[data-fav-id]');
    if (!item) return;
    const items = $$('[data-fav-id]', nav);
    if (items.length < 2) return;
    cancelHold();
    holdStart = { x: e.clientX, y: e.clientY };
    const favId = item.dataset.favId;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    holdTimer = setTimeout(() => {
      holdTimer = null;
      favSuppressClick = true;
      setTimeout(() => { favSuppressClick = false; }, 350);
      dragState = { activeId: favId, targetId: null, position: 'after' };
      nav.classList.add('is-reordering');
      item.classList.add('is-fav-dragging');
    }, 260);
  });

  nav.addEventListener('keydown', async (e) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const item = e.target.closest('[data-fav-id]');
    if (!item) return;
    e.preventDefault();
    const favId = item.dataset.favId;
    const curPrefs = state.extensionsData?.prefs || state.overview?.extensions?.prefs || { favorites: [] };
    const prevOrder = (curPrefs.favorites || []).slice();
    const visibleIds = $$('[data-fav-id]', nav).map((el) => el.dataset.favId);
    const hiddenIds = prevOrder.filter((id) => !visibleIds.includes(id));
    const idx = visibleIds.indexOf(favId);
    const nextIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (idx < 0 || nextIdx < 0 || nextIdx >= visibleIds.length) return;
    const nextVisible = visibleIds.slice();
    [nextVisible[idx], nextVisible[nextIdx]] = [nextVisible[nextIdx], nextVisible[idx]];
    await persistFavoriteOrder([...nextVisible, ...hiddenIds], prevOrder, favId);
  });
}

/* --------------------------------------------------------------- overview */
function ovServiceTone(s) {
  return s === 'up' ? 'green' : s === 'degraded' ? 'bad' : (s === 'starting' || s === 'stopping') ? 'warn' : 'grey';
}

function ovServiceText(s) {
  return ({ up: '运行中', degraded: '异常', down: '未启动', starting: '启动中', stopping: '停止中' })[s] || s;
}

function buildOverviewHeroHtml(data) {
  const caps = data.capabilities || {};
  const model = caps.model || {};
  const persona = caps.persona || {};
  const services = data.services || [];
  const managed = services.filter((s) => !s.external);
  const up = managed.filter((s) => s.state === 'up').length;
  const coreUp = Boolean(persona.hostUp);
  const busy = Boolean(state.busy.core);
  const name = persona.activeName || '默认人格';
  const initial = Array.from(name)[0] || '伴';
  const modelReady = Boolean(model.configured && model.keySet);
  const modelLabel = modelReady ? model.model : '待配置';

  const statusBadge = busy
    ? chip(coreUp ? '停止中…' : '启动中…', 'warn')
    : coreUp
      ? chip('在线', 'green')
      : '<span class="chip grey ov-standby-chip"><span class="dot grey" aria-hidden="true"></span>待机</span>';

  const copy = busy
    ? (coreUp ? '正在温和停止核心服务…' : '正在唤醒核心与配套服务…')
    : coreUp
      ? '正在陪你'
      : '她在休息，启动核心后就能聊天了';

  const dotCls = busy ? 'warn pulse' : coreUp ? 'green' : 'grey';

  const actionsHtml = !coreUp
    ? `<button type="button" class="btn primary ov-hero-cta" id="overview-core-btn" data-ov-action="core-start" ${busy ? 'disabled aria-busy="true"' : ''}><svg class="icon" aria-hidden="true"><use href="#i-play"></use></svg><span>${busy ? '启动中…' : '启动核心'}</span></button>`
    : `<button type="button" class="btn primary ov-hero-cta" data-nav-target="chat"><svg class="icon" aria-hidden="true"><use href="#i-chat"></use></svg><span>开始对话</span></button>
       <button type="button" class="btn ov-hero-secondary" id="overview-core-btn" data-ov-action="core-stop" ${busy ? 'disabled aria-busy="true"' : ''}><span>${busy ? '停止中…' : '停止核心'}</span></button>`;

  return `
    <div class="ov-hero-main">
      <div class="ov-avatar" aria-hidden="true">
        <span>${esc(initial)}</span>
        <span class="ov-avatar-dot ${dotCls}"></span>
      </div>
      <div class="ov-hero-info">
        <div class="ov-hero-title-row">
          <h2 class="ov-hero-name">${esc(name)}</h2>
          ${statusBadge}
        </div>
        <p class="ov-hero-copy">${esc(copy)}</p>
        <div class="ov-hero-meta">
          <span>对话模型 <span class="ov-meta-val">${esc(modelLabel)}</span></span>
          <span>托管服务 <span class="ov-meta-val">${up}/${managed.length}</span></span>
          <button type="button" class="ov-hero-link" data-nav-target="persona">编辑人格</button>
          <button type="button" class="ov-hero-link" data-nav-target="model">模型设置</button>
        </div>
      </div>
    </div>
    <div class="ov-hero-actions">${actionsHtml}</div>`;
}

function buildWidgetInner(w, data) {
  const caps = data.capabilities || {};
  const model = caps.model || {};
  const persona = caps.persona || {};
  const voice = caps.voice || {};
  const vision = caps.vision || {};
  const stickers = caps.stickers || {};
  const sessions = caps.sessions || {};
  const qq = caps.qq || {};
  const sd = caps.stardew || {};
  const dy = caps.douyin || {};

  if (w.id === 'core-status') {
    const modelReady = Boolean(model.configured && model.keySet);
    const services = data.services || [];
    const managed = services.filter((s) => !s.external);
    const up = managed.filter((s) => s.state === 'up').length;
    return `
      <div class="card-head">
        <h2>核心与模型</h2>
        ${chip(persona.hostUp ? '在线' : '待机', persona.hostUp ? 'green' : 'grey')}
      </div>
      <div class="kv-list compact">
        <div class="kv"><span>对话模型</span><span>${esc(modelReady ? model.model : '待配置')}</span></div>
        <div class="kv"><span>当前人格</span><span>${esc(persona.activeName ? `${persona.activeName} · ${fmtNumber(persona.chars)} 字` : `${fmtNumber(persona.chars)} 字`)}</span></div>
        <div class="kv"><span>托管服务</span><span>${up}/${managed.length}</span></div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn ghost sm" data-nav-target="persona">编辑人格</button>
        <button type="button" class="btn ghost sm" data-nav-target="model">对话模型</button>
      </div>`;
  }
  if (w.id === 'vram-budget') {
    const effective = Boolean(data.playMode?.effective);
    return `
      <div class="card-head">
        <h2>显存预算</h2>
        <span class="chip ${effective ? 'warn' : 'grey'}" id="gpu-mode-chip">${effective ? '游玩模式' : '日常模式'}</span>
      </div>
      <div id="gpu-body" class="gpu-body muted">${gpuBodyHtml(data.gpu, data.playMode, data)}</div>`;
  }
  if (w.id === 'sessions-summary') {
    const c = sessions.counts || {};
    const dshCount = Number(c.dshSessions || 0);
    const memCount = Number(c.memories || 0);
    const memEnabled = Boolean(sessions.memoryPluginEnabled);
    const bodyHtml = memEnabled && memCount === 0 && dshCount === 0
      ? '<p class="ov-empty-copy">还没有记住任何事，聊起来后会慢慢记下</p>'
      : `<div class="ov-metric-rows">
          <div class="ov-metric-row"><span>长期记忆</span><span>${memEnabled ? (memCount > 0 ? `${fmtNumber(memCount)} 条` : '暂无记忆') : '未启用'}</span></div>
          <div class="ov-metric-row"><span>人格会话</span><span>${dshCount > 0 ? `${fmtNumber(dshCount)} 个` : '暂无会话'}</span></div>
        </div>`;
    const techIdHtml = sessions.activeId
      ? `<div class="ov-tech-id" title="当前会话 ID">会话 ${esc(sessions.activeId.slice(0, 12))}</div>`
      : '';
    return `
      <div class="card-head">
        <h2>记忆与会话</h2>
        ${chip(memEnabled ? '记忆已启用' : '仅会话', memEnabled ? 'green' : 'grey')}
      </div>
      <div class="ov-mem-body">${bodyHtml}${techIdHtml}</div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-nav-target="memory">管理会话与记忆</button></div>`;
  }
  if (w.id === 'processes') {
    const services = data.services || [];
    const managed = services.filter((s) => !s.external);
    const up = managed.filter((s) => s.state === 'up').length;
    const degraded = managed.filter((s) => s.state === 'degraded').length;
    const countLabel = degraded ? `${degraded} 项异常` : up > 0 ? `${up}/${managed.length} 运行` : `共 ${managed.length} 项`;
    const countTone = degraded ? 'bad' : up > 0 ? 'green' : 'grey';
    return `
      <div class="card-head">
        <h2>运行进程</h2>
        <div class="btn-row">
          <span class="chip ${countTone}" id="services-count">${esc(countLabel)}</span>
          <span class="muted small" id="services-updated">更新于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}</span>
        </div>
      </div>
      <div class="service-table" role="table" aria-label="服务进程">
        <div class="service-head" role="row">
          <span role="columnheader">服务</span><span role="columnheader">端口</span><span role="columnheader">状态</span><span role="columnheader" class="svc-col-detail">详情</span><span role="columnheader" class="svc-col-actions">操作</span>
        </div>
        <div class="service-list" id="services" role="rowgroup">${renderServicesHtml(services, data)}</div>
      </div>`;
  }
  if (w.id === 'ext-relationship:card') {
    const rel = state.relationshipData || {};
    const score = rel.score ?? persona.score;
    const level = rel.level ?? persona.level;
    const mood = rel.mood ?? persona.mood;
    const turns = rel.turnsTotal ?? persona.turnsTotal;
    const exps = Array.isArray(rel.experiences) ? rel.experiences.length : (persona.experiences ?? 0);
    const hasLevel = level != null || Boolean(rel.exists);
    const chipText = hasLevel ? `L${level ?? 1}${mood === 'sulking' ? ' · 生闷气' : ''}` : '初识';
    const chipTone = mood === 'sulking' ? 'warn' : (hasLevel ? 'green' : 'grey');
    const rawScore = Number(score);
    const hasScore = score != null && Number.isFinite(rawScore);
    const pct = hasScore ? Math.max(0, Math.min(100, rawScore)) : 0;
    const circumference = 169.65;
    const dashOffset = (circumference * (1 - pct / 100)).toFixed(2);
    const turnsNum = Number(turns || 0);
    const expsNum = Number(exps || 0);
    const facts = [];
    if (turnsNum > 0) facts.push(`累计对话 ${fmtNumber(turnsNum)} 轮`);
    if (expsNum > 0) facts.push(`共同经历 ${fmtNumber(expsNum)} 段`);
    const metaHtml = facts.length
      ? `<div class="ov-rel-facts">${facts.map((line) => `<span>${esc(line)}</span>`).join('')}${expsNum === 0 ? '<span>还没有共同经历</span>' : ''}</div>`
      : '<p class="ov-rel-empty">还没有共同经历，从第一句话开始</p>';
    return `
      <div class="card-head">
        <h2>关系状态</h2>
        <span class="chip ${chipTone}" id="rel-level-chip">${esc(chipText)}</span>
      </div>
      <div class="ov-rel-body">
        <div class="ov-ring" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="好感度 ${hasScore ? Math.round(pct) : 0} / 100">
          <svg width="68" height="68" viewBox="0 0 68 68" aria-hidden="true">
            <circle class="ov-ring-track" cx="34" cy="34" r="27"></circle>
            <circle class="ov-ring-bar" cx="34" cy="34" r="27" stroke-dasharray="${circumference}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 34 34)"></circle>
          </svg>
          <div class="ov-ring-label">
            <strong>${hasScore ? Math.round(pct) : '—'}</strong>
            <span>/100</span>
          </div>
        </div>
        <div class="ov-rel-meta">${metaHtml}</div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-relationship">查看好感详情</button></div>`;
  }
  if (w.id === 'ext-qq:card') {
    const qqTone = qq.mismatch ? 'bad' : qq.attached ? 'green' : qq.snowlumaUp ? 'warn' : 'grey';
    return `
      <div class="card-head"><h2>QQ 渠道</h2>${chip(qq.attached ? '已连接' : qq.snowlumaUp ? '待连接' : '未启动', qqTone)}</div>
      <div class="kv-list compact">
        <div class="kv"><span>账号</span><span>${esc(qq.attached ? (qq.onebotLogin?.nickname || qq.loadedUin || '已连接') : '未连接')}</span></div>
        <div class="kv"><span>小号守卫</span><span>${qq.guardRunning ? '保护中' : '未启动'}</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-qq">打开 QQ 渠道</button></div>`;
  }
  if (w.id === 'ext-douyin:card') {
    const dyAct = dy.ready ? describeDouyinActivity(dy.health || dy, Boolean(dy.browsing)) : null;
    return `
      <div class="card-head"><h2>抖音渠道</h2>${chip(dy.value || '待机', dy.tone || 'grey')}</div>
      <div class="kv-list compact">
        <div class="kv"><span>状态</span><span>${esc(dy.detail || dy.value || '未启动')}</span></div>
        <div class="kv"><span>最近动态</span><span>${esc(dyAct ? dyAct.short : (dy.enabled ? (dy.value || '待机') : '未启动'))}</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-douyin">打开抖音渠道</button></div>`;
  }
  if (w.id === 'ext-stardew:card') {
    return `
      <div class="card-head"><h2>星露谷联机</h2>${chip(sd.bridgeUp ? (sd.gameRunning ? '游戏中' : '桥在线') : '未启动', sd.bridgeUp ? 'green' : 'grey')}</div>
      <div class="kv-list compact">
        <div class="kv"><span>MCP 桥</span><span>${sd.bridgeUp ? `${sd.toolCount || 0} 工具` : '未启动'}</span></div>
        <div class="kv"><span>游戏进程</span><span>${sd.gameRunning ? '运行中' : '未启动'}</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-stardew">打开星露谷</button></div>`;
  }
  if (w.id === 'ext-voice:card') {
    return `
      <div class="card-head"><h2>语音合成</h2>${chip(voice.enabled ? '已启用' : '已关闭', voice.enabled ? 'green' : 'grey')}</div>
      <div class="kv-list compact">
        <div class="kv"><span>当前提供方</span><span>${esc(voice.activeProviderId || 'breeze-local')}</span></div>
        <div class="kv"><span>发声概率</span><span>${Math.round((Number(voice.chance) || 0) * 100)}%</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-voice">配置语音</button></div>`;
  }
  if (w.id === 'ext-vision:card') {
    return `
      <div class="card-head"><h2>视觉与本地算力</h2>${chip(vision.mode === 'off' ? '已关闭' : vision.mode === 'api' ? '云端 API' : '本地视觉', vision.mode === 'off' ? 'grey' : 'green')}</div>
      <div class="kv-list compact">
        <div class="kv"><span>视觉模型</span><span>${esc(vision.model || '未设置')}</span></div>
        <div class="kv"><span>Ollama 状态</span><span>${esc(ovServiceText(vision.ollamaState || 'down'))}</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-vision">配置视觉与算力</button></div>`;
  }
  if (w.id === 'ext-stickers:card') {
    const stickerCount = Number(stickers.count || 0);
    return `
      <div class="card-head"><h2>表情包库</h2>${chip(stickerCount > 0 ? `${stickerCount} 张` : '暂无表情包', stickerCount > 0 ? 'green' : 'grey')}</div>
      <div class="kv-list compact">
        <div class="kv"><span>已整理标签</span><span>${stickers.tagsCount ? `${stickers.tagsCount} 个` : '暂无标签'}</span></div>
        <div class="kv"><span>本地 / QQ / 偷图</span><span>${stickers.bySource?.file ?? 0} / ${stickers.bySource?.market ?? 0} / ${stickers.bySource?.stolen ?? 0}</span></div>
      </div>
      <div class="btn-row"><button type="button" class="btn ghost sm" data-open-ext="ext-stickers">管理表情包</button></div>`;
  }
  return `<div class="card-head"><h2>${esc(w.title || w.id)}</h2></div>`;
}

function renderOverview(data) {
  const alerts = (data.alerts || []).filter((item) => item.kind !== 'core_standby' && !state.dismissedAlerts.has(item.kind || item.title));
  setHtml($('#alerts'), alerts.map((item) => {
    const dot = item.level === 'critical' ? 'bad' : item.level === 'warn' ? 'warn' : 'info';
    const key = item.kind || item.title;
    const actionBtn = item.action && item.actionLabel
      ? `<button type="button" class="btn ghost sm" data-alert-action="${esc(item.action)}" ${state.busy.core ? 'disabled' : ''}>${esc(item.actionLabel)}</button>`
      : '';
    const dismissBtn = item.dismissible
      ? `<button type="button" class="btn ghost icon-btn sm" data-alert-dismiss="${esc(key)}" title="关闭提示" aria-label="关闭提示"><svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg></button>`
      : '';
    return `<div class="alert ${esc(item.level)}">
      <span class="dot ${dot}"></span>
      <div class="alert-body"><strong>${esc(item.title)}</strong>${item.detail ? `<div class="alert-detail">${esc(item.detail)}</div>` : ''}</div>
      ${(actionBtn || dismissBtn) ? `<div class="alert-actions">${actionBtn}${dismissBtn}</div>` : ''}
    </div>`;
  }).join(''));

  const hero = $('#overview-hero');
  if (hero) setHtml(hero, buildOverviewHeroHtml(data));

  const dash = state.dashboard || { widgets: [], available: [] };
  const widgets = (dash.widgets || []).filter((w) => w.id !== 'core-status');
  const available = (dash.available || []).filter((w) => w.id !== 'core-status');
  const addedSet = new Set(widgets.map((w) => w.id));

  const picker = $('#dashboard-picker');
  if (picker) picker.classList.toggle('hidden', !state.dashboardEdit);
  if (state.dashboardEdit) {
    setHtml($('#dashboard-picker-list'), available.map((w) => {
      const added = addedSet.has(w.id);
      return `<button type="button" class="widget-chip" data-widget-add="${esc(w.id)}" ${added ? 'disabled' : ''}>
        <svg class="icon" aria-hidden="true"><use href="#i-plus"></use></svg>
        <span>${esc(w.title)}</span>
        <span class="chip grey">${w.category === 'system' ? '系统' : '扩展'}</span>
      </button>`;
    }).join(''));
  }

  const grid = $('#dashboard-grid');
  if (grid) {
    setHtml(grid, widgets.map((w, idx) => {
      const isProc = w.id === 'processes';
      const editBar = state.dashboardEdit
        ? `<div class="widget-edit-bar">
            <span class="widget-drag-handle">⋮⋮ ${esc(w.title || w.id)}</span>
            <div class="btn-row">
              <button type="button" class="btn ghost icon-btn" data-widget-move="-1" data-widget-id="${esc(w.id)}" ${idx === 0 ? 'disabled' : ''} title="前移"><svg class="icon"><use href="#i-arrow-up"></use></svg></button>
              <button type="button" class="btn ghost icon-btn" data-widget-move="1" data-widget-id="${esc(w.id)}" ${idx === widgets.length - 1 ? 'disabled' : ''} title="后移"><svg class="icon"><use href="#i-arrow-down"></use></svg></button>
              <button type="button" class="btn ghost sm" data-widget-span="${esc(w.id)}" title="切换单列/双列宽度">${w.span === 2 ? '窄' : '宽'}</button>
              <button type="button" class="btn ghost icon-btn danger-text" data-widget-remove="${esc(w.id)}" title="移除小组件"><svg class="icon"><use href="#i-close"></use></svg></button>
            </div>
          </div>`
        : '';
      return `<section class="card widget-card${w.span === 2 || isProc ? ' widget-wide' : ''}${isProc ? ' ov-processes-card' : ''}${state.dashboardEdit ? ' is-editing' : ''}" data-widget-card="${esc(w.id)}" ${state.dashboardEdit ? 'draggable="true"' : ''}>
        ${editBar}
        ${buildWidgetInner(w, data)}
      </section>`;
    }).join('') || '<div class="plugin-empty">当前没有展示任何小组件，点击右上「编辑总览」添加。</div>');
  }

  const effective = Boolean(data.playMode?.effective);
  if (state.playModeSeen === undefined) state.playModeSeen = effective;
  else if (state.playModeSeen !== effective) {
    toast(data.playMode?.declaration || (effective ? '进入游玩模式' : '退出游玩模式'), effective ? 'warn' : 'ok');
    state.playModeSeen = effective;
  }
  $('#overview-error').classList.add('hidden');
}

function gpuBodyHtml(gpu, playMode, overview) {
  if (!gpu) return '<span class="muted small">未检测到 NVIDIA GPU 或 nvidia-smi 不可用。</span>';
  const total = Math.max(0, Number(gpu.totalMB) || 0);
  const used = Math.min(total, Math.max(0, Number(gpu.usedMB) || 0));
  const free = Math.max(0, total - used);
  const pct = total ? Math.round((used / total) * 100) : 0;
  const caps = overview?.capabilities || {};
  const gameRunning = Boolean(caps.stardew?.gameRunning);
  const breezeUp = Boolean(caps.voice?.breezeUp);
  const loadedModels = overview?.ollama?.loaded || [];
  const loadedMB = loadedModels.reduce((sum, item) => sum + (Number(item.sizeVRAM) || 0), 0) / 1048576;

  let remaining = used;
  const take = (val) => {
    const amt = Math.max(0, Math.min(Math.round(Number(val) || 0), remaining));
    remaining -= amt;
    return amt;
  };
  const model = take(loadedMB);
  const breeze = take(breezeUp ? 3700 : 0);
  const game = take(gameRunning ? 500 : 0);
  const other = Math.max(0, remaining);

  const segments = [
    { key: 'model', label: '本地模型', mb: model },
    { key: 'breeze', label: 'Breeze', mb: breeze },
    { key: 'game', label: '星露谷', mb: game },
    { key: 'other', label: '其他', mb: other },
    { key: 'free', label: '空闲', mb: free },
  ].filter((item) => item.mb > 0 || item.key === 'free');

  const stack = segments.map((item) => `<span class="vram-seg ${item.key}" style="width:${(total ? (item.mb / total) * 100 : 0).toFixed(2)}%" title="${esc(item.label)} ${fmtMB(item.mb)}"></span>`).join('');
  const legend = segments.map((item) => `<span class="vram-item"><i class="vram-dot ${item.key}"></i>${esc(item.label)} <span class="vram-val">${fmtMB(item.mb)}</span></span>`).join('');
  const util = gpu.utilization !== null && gpu.utilization !== undefined ? `${gpu.utilization}%` : '—';
  const temp = gpu.tempC !== null && gpu.tempC !== undefined ? `${Number(gpu.tempC).toFixed(0)}°C` : '—';
  return `
    <div class="gpu-top"><span class="gpu-number">${fmtMB(used)} / ${fmtMB(total)}</span><span class="muted small">${pct}% · 利用率 ${util} · ${temp}</span></div>
    <div class="vram-stack" role="img" aria-label="显存占用分布">${stack}</div>
    <div class="vram-legend">${legend}</div>
    <div class="vram-foot">
      <span class="muted small">${loadedModels.length ? `驻留：${esc(loadedModels.map((m) => m.name).join(' · '))}` : '无驻留本地模型'}</span>
      <span class="vram-target ${free >= 3072 ? 'ok' : 'warn'}">空闲 ${fmtMB(free)}</span>
    </div>`;
}

function renderServicesHtml(services, data) {
  const caps = data.capabilities || {};
  const qq = caps.qq || {};
  const sd = caps.stardew || {};
  return (services || []).map((svc) => {
    const tone = ovServiceTone(svc.state);
    const ports = (svc.ports || []).map((p) => `<span class="port${p.up ? ' is-up' : ''}">:${p.port}</span>`).join('');
    let detail = '';
    if (svc.id === 'pet') detail = qq.dryRun ? 'QQ 仅记录' : (svc.state === 'up' ? '已就绪' : '未启动');
    else if (svc.id === 'snowluma') detail = qq.attached ? `已连接 ${qq.loadedUin || ''}` : '未连接';
    else if (svc.id === 'stardew_mcp') detail = sd.bridgeUp ? `工具 ${sd.toolCount || '?'} · ${sd.gameRunning ? '游戏中' : '游戏未启动'}` : '未启动';
    else if (svc.id === 'guard') detail = svc.pid ? `PID ${svc.pid}` : '未启动';
    else if (svc.id === 'qq_client') {
      const mc = Number(svc.detail?.mainCount || 0);
      detail = mc > 0 ? `${mc} 个主进程` : '未启动';
    } else detail = svc.state === 'up' ? '已就绪' : '未启动';

    const termSrc = SVC_TERMINAL[svc.id];
    const termBtn = termSrc
      ? `<button type="button" class="btn ghost icon-btn ov-svc-icon" data-svc-terminal="${esc(termSrc)}" title="查看 ${esc(svc.name)} 日志" aria-label="查看 ${esc(svc.name)} 日志"><svg class="icon" aria-hidden="true"><use href="#i-terminal"></use></svg></button>`
      : (svc.external ? '' : '<span class="ov-svc-icon-placeholder" aria-hidden="true"></span>');
    const toggleBtn = svc.external
      ? '<span class="muted small ov-svc-readonly">只读</span>'
      : `<button type="button" class="btn ov-svc-toggle" data-svc-action="${svc.state === 'up' ? 'stop' : 'start'}" data-svc="${esc(svc.id)}">${svc.state === 'up' ? '停止' : '启动'}</button>
         <button type="button" class="btn ghost icon-btn ov-svc-icon" data-svc-action="restart" data-svc="${esc(svc.id)}" ${svc.state === 'down' ? 'disabled' : ''} title="重启 ${esc(svc.name)}" aria-label="重启 ${esc(svc.name)}"><svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg></button>`;
    const meta = [svc.pid ? `PID ${svc.pid}` : '', svc.memMB ? fmtMB(svc.memMB) : ''].filter(Boolean).join(' · ');

    return `<div class="service-row" role="row">
      <div class="svc-name" role="cell">
        <span class="dot ${tone}"></span>
        <div class="svc-copy"><h3>${esc(svc.name)}</h3><div class="svc-sub">${esc(svc.subtitle)}</div></div>
      </div>
      <div class="svc-ports" role="cell">${ports}</div>
      <div role="cell">${chip(ovServiceText(svc.state), tone)}</div>
      <div class="svc-info" role="cell"><div class="svc-detail">${esc(detail)}</div>${meta ? `<div class="svc-meta">${esc(meta)}</div>` : ''}</div>
      <div class="svc-actions" role="cell">${toggleBtn}${termBtn}</div>
    </div>`;
  }).join('');
}

async function saveDashboardLayout(widgets) {
  try {
    const dash = await api('/api/dashboard', { method: 'PUT', body: { widgets } });
    state.dashboard = dash;
    if (state.overview) renderOverview(state.overview);
  } catch (err) {
    toast('保存总览布局失败：' + err.message, 'bad');
  }
}

/* --------------------------------------------------------------------- QQ */
function qqDataToStatus(data) {
  const cfg = data.config || {};
  const loaded = data.snowluma?.loaded || [];
  const bots = (cfg.bot_uins || []).map(String);
  const botUin = bots[0] || '';
  const attached = loaded.find((item) => item.loggedIn && item.uin && item.uin === botUin);
  const mismatch = loaded.find((item) => item.loggedIn && item.uin && item.uin !== botUin);
  return {
    snowlumaUp: Boolean(data.snowluma?.up),
    onebotUp: Boolean(data.onebot?.up),
    onebotLogin: data.onebot?.login || null,
    qqClient: data.qqClient || {},
    channelUp: Boolean(data.channel?.ok),
    dryRun: data.channel?.dryRun ?? cfg.dry_run ?? true,
    masters: cfg.master_uins || [],
    botUin,
    loaded,
    loadedUin: attached?.uin || '',
    loadedPid: attached?.pid || null,
    attached: Boolean(attached),
    mismatch: Boolean(mismatch),
    mismatchUin: mismatch?.uin || '',
    guardRunning: Boolean(data.guard?.running),
    consistency: data.consistency || { warnings: [] },
  };
}

function renderQQStatus(q) {
  if (!q) return;
  q = q.config ? qqDataToStatus(q) : q;
  const known = state.qq ? qqDataToStatus(state.qq) : null;
  const attachedPid = q.loadedPid || known?.loadedPid || null;
  const client = q.qqClient || {};
  const chips = [
    chip(`QQ 客户端 ${client.mainCount ?? 0}`, client.mainCount === 1 ? 'green' : client.mainCount > 1 ? 'bad' : 'grey'),
    chip(q.snowlumaUp ? 'SnowLuma 在线' : 'SnowLuma 离线', q.snowlumaUp ? 'green' : 'grey'),
    chip(q.onebotUp ? 'OneBot 在线' : 'OneBot 离线', q.onebotUp ? 'green' : 'grey'),
    chip(q.guardRunning ? '守卫在线' : '守卫离线', q.guardRunning ? 'green' : 'grey'),
  ];
  setHtml($('#qq-chips'), chips.join(''));

  const nickname = q.onebotLogin?.nickname || '';
  const account = $('#qq-account');
  if (account) {
    if (q.mismatch) {
      account.innerHTML = `${chip('账号不匹配', 'bad')}<span>当前挂接 <b class="mono">${esc(q.mismatchUin)}</b>，配置小号为 <b class="mono">${esc(q.botUin)}</b>。</span>`;
    } else if (q.attached) {
      account.innerHTML = `${chip('已连接', 'green')}<span><b>${esc(nickname || '小号')}</b> · <span class="mono">${esc(q.loadedUin)}</span>${attachedPid ? ` · PID ${esc(attachedPid)}` : ''}</span>`;
    } else if (client.mainCount === 0) {
      account.innerHTML = `${chip('未检测到 QQ', 'warn')}<span>请先手动启动 QQ 并登录小号 <b class="mono">${esc(q.botUin || '（请先填写小号）')}</b>，再打开右上角「QQ 通道」开关。</span>`;
    } else {
      account.innerHTML = `${chip('待连接', 'grey')}<span>小号 <span class="mono">${esc(q.botUin || '—')}</span> · 打开右上角开关将自动串联 SnowLuma → 预检 → 挂接 → 守卫。</span>`;
    }
  }

  const warnings = q.consistency?.warnings || [];
  setNotice($('#qq-consistency-note'), warnings.length ? 'warn' : '', warnings.join('；'));
  const hostNote = $('#qq-host-note');
  if (hostNote) hostNote.textContent = q.channelUp ? '核心在线 · 保存即热重载' : '核心离线 · 保存后下次生效';
}

function fillQQConfig(cfg) {
  cfg = cfg || {};
  $('#qq-masters').value = (cfg.master_uins || []).join(', ');
  $('#qq-bots').value = (cfg.bot_uins || []).join(', ');
  $('#qq-onebot-api').value = cfg.onebot_api || '';
  $('#qq-onebot-token').value = cfg.onebot_token || '';
  $('#qq-group-keyword').value = cfg.group_keyword || '';
  $('#qq-line-gap').value = String(cfg.line_gap_sec ?? 0.9);
  $('#qq-dry-run').checked = cfg.dry_run !== false;
  $('#qq-silent').checked = Boolean(cfg.silent_strangers);
  $('#qq-quote').checked = cfg.quote_reply !== false;
}

async function loadQQ(force = false, opts = {}) {
  return dedupedLoad('qq', async () => {
    state.loading.qq = true;
    try {
      const data = await api('/api/qq');
      state.qq = data;
      state.fetchedAt.qq = Date.now();
      state.swrStalePages.delete('qq');
      swrWrite('qq', data);
      if (!state.dirty.qq) fillQQConfig(data.config);
      renderQQStatus(qqDataToStatus(data));
      const out = $('#qq-output');
      if (out) out.textContent = state.qqOutput;
      clearPageSkeleton('qq');
      state.renderedPages.add('qq');
      if (state.page === 'qq') renderTopbarControls();
    } catch (err) {
      if (!opts.quiet) toast('读取 QQ 状态失败：' + err.message, 'bad');
    } finally {
      state.loading.qq = false;
    }
  }, { force });
}

function splitUins(value) {
  return String(value || '').split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
}

function collectQQPatch() {
  return {
    master_uins: splitUins($('#qq-masters').value),
    bot_uins: splitUins($('#qq-bots').value),
    onebot_api: $('#qq-onebot-api').value.trim(),
    onebot_token: $('#qq-onebot-token').value,
    group_keyword: $('#qq-group-keyword').value.trim(),
    line_gap_sec: Number($('#qq-line-gap').value || 0.9),
    dry_run: $('#qq-dry-run').checked,
    silent_strangers: $('#qq-silent').checked,
    quote_reply: $('#qq-quote').checked,
  };
}

async function saveQQ() {
  state.busy.save = true;
  renderTopbarControls();
  renderDrawerFoot();
  try {
    const res = await api('/api/gateway', {
      method: 'PUT',
      body: { patch: collectQQPatch(), expectedMtimeNs: state.qq?.mtimeNs ?? state.gateway?.mtimeNs },
    });
    state.dirty.qq = false;
    const warnings = (res.warnings || []).slice();
    if (res.reloadError) warnings.push('热重载失败：' + res.reloadError);
    if (warnings.length) {
      setNotice($('#qq-message'), 'warn', '已保存：' + warnings.join('；'));
      toast('QQ 配置已保存（有提醒）', 'warn');
    } else if (res.reload) {
      setNotice($('#qq-message'), 'ok', '已保存并热重载。');
      toast('QQ 配置已生效', 'ok');
    } else {
      setNotice($('#qq-message'), 'warn', '已保存（核心离线，下次启动生效）。');
      toast('QQ 配置已保存', 'ok');
    }
    await loadQQ(true);
    await loadGateway(false);
    loadOverview(true).catch(() => {});
  } catch (err) {
    setNotice($('#qq-message'), 'bad', err.status === 409 ? '配置已被外部修改，请先撤销修改重新读取。' : '保存失败：' + err.message);
    toast('QQ 配置保存失败', 'bad');
  } finally {
    state.busy.save = false;
    renderTopbarControls();
    renderDrawerFoot();
  }
}

async function toggleQQConnection() {
  const q = state.qq ? qqDataToStatus(state.qq) : (state.overview?.capabilities?.qq || {});
  if (!q.attached) {
    setNotice($('#qq-message'), '', '');
    state.busy.qq = true;
    renderTopbarControls();
    try {
      await runAction(
        { action: 'qq.connect', target: 'qq', confirm: 'CONNECT' },
        { task: { kind: 'qq', label: '连接 QQ 通道' } },
      );
    } finally {
      state.busy.qq = false;
      renderTopbarControls();
    }
    return;
  }
  const res = await confirmDialog({
    title: '断开 QQ 通道',
    body: '将从 SnowLuma 卸载当前小号挂接（不会关闭 QQ 客户端）。',
    confirmText: '断开连接',
    danger: true,
  });
  if (!res.ok) return;
  state.busy.qq = true;
  renderTopbarControls();
  try {
    await runAction(
      { action: 'qq.disconnect', target: 'qq', confirm: 'DISCONNECT', params: { pid: q.loadedPid || 0 } },
      { task: { kind: 'qq', label: '断开 QQ 通道' } },
    );
  } finally {
    state.busy.qq = false;
    renderTopbarControls();
  }
}

/* ---------------------------------------------------------------- stardew */
function sdCapsFromData(data) {
  return {
    bridgeUp: Boolean(data.bridge?.up),
    toolCount: data.bridge?.toolCount,
    gameRunning: Boolean(data.game?.running),
    gameManaged: Boolean(data.game?.managed),
    dataAgeSec: data.data?.ageSec,
    canTool: Boolean(data.canTool),
    reason: data.reason,
  };
}

function renderSDCaps(sd) {
  if (!sd) return;
  const chips = [
    chip(sd.bridgeUp ? '桥在线' : '桥离线', sd.bridgeUp ? 'green' : 'grey'),
    chip(sd.gameRunning ? '游戏在线' : '游戏离线', sd.gameRunning ? 'green' : 'grey'),
    chip(sd.canTool ? '指令可用' : '指令禁用', sd.canTool ? 'green' : 'grey'),
  ];
  setHtml($('#sd-chips'), chips.join(''));
  $('#sd-data-age').textContent = sd.dataAgeSec === null || sd.dataAgeSec === undefined ? '暂无数据' : `${fmtAge(sd.dataAgeSec)}前更新`;
  $('#sd-reason').textContent = sd.canTool ? '' : (sd.reason || '');
  $('#sd-mode-apply').disabled = !sd.canTool;
  $('#sd-companion').disabled = !sd.canTool;
  $('#sd-mode').disabled = !sd.canTool;
  $$('#sd-actions button[data-tool]').forEach((btn) => { btn.disabled = !sd.canTool; });
}

function renderSDData(data) {
  const el = $('#sd-bridge');
  if (!el) return;
  if (!data || !data.present) {
    el.innerHTML = '<span class="muted small">游戏未运行或尚未写入 bridge_data.json。</span>';
    return;
  }
  const player = data.player || {};
  const multi = data.multiplayer || {};
  const companions = data.companions || [];
  const rows = [
    ['日期', `${seasonName(data.season)}季 · 第 ${data.day ?? '?'} 天 · ${data.clock || '?'}`],
    ['天气 / 地点', `${weatherName(data.weather)} · ${data.location || '?'}`],
    ['玩家', `${player.name || '?'} · 体力 ${player.stamina ?? '?'} / 血 ${player.health ?? '?'}`],
    ['金币', fmtNumber(player.money)],
    ['联机', `${multi.isServer ? '房主' : '客机'} · ${multi.farmhands ?? 0} 位好友${multi.inviteCode ? ` · ${multi.inviteCode}` : ''}`],
    ...companions.map((c) => [`同伴 ${c.name || '?'}`, `${c.mode || '?'} · ${c.status || ''}${c.autoCombat ? ' · 自动战斗' : ''}`]),
  ];
  setHtml(el, rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join(''));
}

function renderSDSave(save, backups) {
  const el = $('#sd-save');
  if (!el) return;
  if (!save) { el.innerHTML = '<span class="muted small">读取不到存档信息。</span>'; return; }
  const rows = [
    ['存档目录', save.path || '—'],
    ['主档大小', save.mainBytes ? `${(save.mainBytes / 1024 / 1024).toFixed(2)} MB` : '—'],
    ['SaveGameInfo', save.hasInfo ? '存在' : '缺失'],
    ['更新时间', save.mtime || '—'],
  ];
  setHtml(el, rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join(''));
  const list = backups || [];
  $('#sd-backups').textContent = list.length ? '最近备份：' + list.map((i) => `${i.name} (${i.sizeMB} MB)`).join('、') : '暂无存档备份。';
}

function renderSDActions(data) {
  const can = Boolean(data.canTool);
  const companion = $('#sd-companion').value || 'Companion1';
  const auto = (data.data?.companions || []).find((i) => i.name === companion)?.autoCombat;
  const actions = [
    { tool: 'stardew_follow', label: '跟随', icon: 'i-user' },
    { tool: 'stardew_stay', label: '停留', icon: 'i-stop' },
    { tool: 'stardew_farm', label: '自动农场', icon: 'i-gamepad' },
    { tool: 'stardew_mine', label: '挖矿', icon: 'i-gamepad' },
    { tool: 'stardew_fish', label: '钓鱼', icon: 'i-wave' },
    { tool: 'stardew_spawn', label: '召回同伴', icon: 'i-user' },
    { tool: 'stardew_harvest_all', label: '收获全部', icon: 'i-folder' },
    { tool: 'stardew_water_all', label: '浇水全部', icon: 'i-wave' },
    { tool: 'stardew_set_auto_combat', label: `自动战斗：${auto ? '关' : '开'}`, icon: 'i-shield', enabled: !auto },
    { tool: 'stardew_get_state', label: '查询状态', icon: 'i-grid' },
  ];
  setHtml($('#sd-actions'), actions.map((item) => {
    const enabledAttr = item.tool === 'stardew_set_auto_combat' ? ` data-enabled="${item.enabled}"` : '';
    return `<button type="button" class="action-btn" data-tool="${esc(item.tool)}"${enabledAttr} ${can ? '' : 'disabled'}>
      <svg class="icon" aria-hidden="true"><use href="#${item.icon}"></use></svg><span>${esc(item.label)}</span>
    </button>`;
  }).join(''));
}

function renderStardew(data) {
  renderSDCaps(sdCapsFromData(data));
  renderSDData(data.data);
  renderSDSave(data.save, data.backups);
  renderSDActions(data);
  const gpu = state.overview?.gpu;
  const breeze = state.overview?.capabilities?.voice?.breezeUp;
  $('#sd-gpu-note').textContent = gpu && breeze && gpu.percent >= 80 ? `显存 ${gpu.usedMB}/${gpu.totalMB} MB · 建议先停 Breeze` : '';
  if (state.page === 'stardew') renderTopbarControls();
}

async function loadStardew(force = false, opts = {}) {
  return dedupedLoad('stardew', async () => {
    state.loading.stardew = true;
    try {
      const data = await api('/api/stardew');
      state.stardew = data;
      state.fetchedAt.stardew = Date.now();
      state.swrStalePages.delete('stardew');
      swrWrite('stardew', data);
      renderStardew(data);
      clearPageSkeleton('stardew');
      state.renderedPages.add('stardew');
    } catch (err) {
      if (!opts.quiet) toast('读取星露谷状态失败：' + err.message, 'bad');
    } finally {
      state.loading.stardew = false;
    }
  }, { force });
}

async function toggleStardewMode() {
  const mode = state.overview?.activity?.mode || 'chat';
  if (mode !== 'stardew') {
    const pet = (state.overview?.services || []).find((s) => s.id === 'pet');
    if (pet && pet.state !== 'up') { toast('请先在总览启动核心，再进入星露谷模式', 'warn'); return; }
    state.busy.stardew = true;
    renderTopbarControls();
    try {
      await runAction({ action: 'stardew.enter', target: 'stardew', confirm: 'ENTER' }, { task: { kind: 'stardew', label: '进入星露谷模式' } });
    } finally {
      state.busy.stardew = false;
      renderTopbarControls();
    }
    return;
  }
  const res = await confirmDialog({
    title: '退出星露谷模式',
    body: '将关闭星露谷游戏和 MCP 桥，QQ 对话继续在线。',
    confirmText: '退出模式',
    danger: true,
  });
  if (!res.ok) return;
  state.busy.stardew = true;
  renderTopbarControls();
  try {
    await runAction({ action: 'stardew.leave', target: 'stardew', confirm: 'LEAVE' }, { task: { kind: 'stardew', label: '退出星露谷模式' } });
  } finally {
    state.busy.stardew = false;
    renderTopbarControls();
  }
}

/* ---------------------------------------------------------------- douyin */
const screenState = { ws: null, port: 0, retry: 0, meta: {} };

function pauseScreen() {
  clearTimeout(screenState.retry);
  if (screenState.ws) {
    try { screenState.ws.close(); } catch {}
    screenState.ws = null;
  }
}

async function syncDouyinViewport() {
  const desktop = window.companionbotDesktop?.douyin;
  const host = $('#douyin-stage-host');
  const empty = $('#douyin-stage-empty');
  const fallback = $('#douyin-screen-stage');
  if (!host) return;

  if (desktop) {
    fallback?.classList.add('hidden');
    const wantShow = state.page === 'douyin' && state.douyinDesktopActive && !hasOpenModalOrMenu();
    if (!wantShow) {
      empty?.classList.toggle('hidden', state.douyinDesktopActive && state.page === 'douyin');
      if (state.douyinDesktopState?.visible) {
        try { await desktop.toggle(false); } catch {}
      }
      return;
    }
    const r = host.getBoundingClientRect();
    if (r.width >= 120 && r.height >= 120) {
      empty?.classList.add('hidden');
      try {
        await desktop.setRect({ x: r.left, y: r.top, width: r.width, height: r.height });
        if (!state.douyinDesktopState?.visible) {
          state.douyinDesktopState = await desktop.toggle(true);
        }
      } catch {}
    }
    return;
  }

  // 非桌面端（浏览器直接访问 127.0.0.1:8123）降级走 CDP 投屏
  const port = Number(state.douyin?.health?.cdpPort) || 0;
  const want = state.page === 'douyin' && port > 0 && !hasOpenModalOrMenu();
  if (!want) {
    pauseScreen();
    fallback?.classList.add('hidden');
    empty?.classList.remove('hidden');
    return;
  }
  empty?.classList.add('hidden');
  fallback?.classList.remove('hidden');
  if (screenState.ws && screenState.port === port) return;
  pauseScreen();
  screenState.port = port;
  connectScreen(port);
}

async function connectScreen(port) {
  try {
    const res = await api(`/api/douyin/cdp-targets?port=${port}`);
    const tab = (Array.isArray(res?.targets) ? res.targets : []).find((t) => t.type === 'page' && /douyin\.com/.test(t.url || ''));
    if (!tab) throw new Error('no douyin tab');
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    screenState.ws = ws;
    let id = 0;
    ws.onopen = () => ws.send(JSON.stringify({ id: ++id, method: 'Page.startScreencast', params: { format: 'jpeg', quality: 65, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 } }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method !== 'Page.screencastFrame') return;
      screenState.meta = m.params.metadata || {};
      const img = $('#douyin-screen-img');
      if (img) img.src = 'data:image/jpeg;base64,' + m.params.data;
      ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: m.params.sessionId } }));
    };
    ws.onclose = () => { if (screenState.ws === ws) { screenState.ws = null; screenState.retry = setTimeout(syncDouyinViewport, 3000); } };
    ws.onerror = () => { try { ws.close(); } catch {} };
  } catch {
    screenState.retry = setTimeout(syncDouyinViewport, 3000);
  }
}

function wireScreenInput() {
  const stage = $('#douyin-screen-stage');
  const img = $('#douyin-screen-img');
  if (!stage || !img) return;
  let seq = 100000;
  let lastMove = 0;
  const send = (method, params) => {
    const ws = screenState.ws;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ id: ++seq, method, params }));
  };
  const point = (e) => {
    const dw = screenState.meta?.deviceWidth || img.naturalWidth || 0;
    const dh = screenState.meta?.deviceHeight || img.naturalHeight || 0;
    const r = img.getBoundingClientRect();
    if (!dw || !dh || !r.width || !r.height) return null;
    return { x: ((e.clientX - r.left) / r.width) * dw, y: ((e.clientY - r.top) / r.height) * dh };
  };
  img.addEventListener('click', (e) => {
    const p = point(e); if (!p) return;
    send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    stage.focus({ preventScroll: true });
  });
  img.addEventListener('mousemove', (e) => {
    const now = Date.now(); if (now - lastMove < 50) return; lastMove = now;
    const p = point(e); if (p) send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  });
  img.addEventListener('wheel', (e) => {
    const p = point(e); if (!p) return; e.preventDefault();
    send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: e.deltaX, deltaY: e.deltaY });
  }, { passive: false });
  stage.addEventListener('keydown', (e) => {
    if (!screenState.ws || e.ctrlKey || e.metaKey || e.altKey) return;
    const special = { Enter: 13, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, ' ': 32 };
    if (e.key.length === 1) { e.preventDefault(); send('Input.insertText', { text: e.key }); }
    else if (special[e.key] !== undefined) {
      e.preventDefault();
      const base = { key: e.key, code: e.code, windowsVirtualKeyCode: special[e.key], nativeVirtualKeyCode: special[e.key] };
      send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
      send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }
  });
}

function fmtClockHm(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function fmtRelTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  return fmtClockHm(iso);
}

function describeDouyinActivity(health, browsing = false) {
  const cur = health?.currentAction;
  const last = health?.lastAction;
  const nextRunAt = health?.autonomy?.nextRunAt || health?.nextRunAt;
  if (browsing || cur?.label) {
    const label = cur?.label || '自主巡航中';
    return { active: true, short: `正在：${label}`, full: `正在执行：${label}` };
  }
  if (last?.label) {
    const rel = fmtRelTime(last.at);
    const hm = fmtClockHm(last.at);
    return {
      active: false,
      short: `最近：${rel ? `${rel} · ` : ''}${last.label}`,
      full: `最近动作${hm ? `（${hm}）` : ''}：${last.label}`,
    };
  }
  const nextHm = fmtClockHm(nextRunAt);
  if (nextHm) {
    return {
      active: false,
      short: `待命 · 下次巡航 ${nextHm}`,
      full: `通道运行中，等待 ${nextHm} 自主巡航或对话触发`,
    };
  }
  return { active: false, short: '待命 · 暂无操作', full: '通道已就绪，尚无操作记录' };
}

function renderDouyin(data) {
  const cfg = data?.config || {};
  const health = data?.health || {};
  const hasHealth = Boolean(data?.health);
  const enabled = cfg.enabled !== false;
  const stopped = health.lastError === '已停止';
  const ready = Boolean(health.ready);
  const starting = Boolean(health.starting);
  const browsing = Boolean(health.autonomy?.running || state.busy.douyinBrowse);
  const act = describeDouyinActivity(health, browsing);
  const loggedIn = Boolean(health.loggedIn) || (hasHealth && !stopped && state.douyinDesktopLoggedIn === true);
  const rawError = health.lastError || '';
  const friendlyError = /has been closed|Browser has been closed/i.test(rawError) ? '浏览器已关闭' : rawError;
  const browserState = !data?.pluginPresent ? '未挂载插件'
    : !hasHealth ? '核心离线'
    : (!enabled || stopped) ? '已停用'
    : ready ? `已就绪${health.attachedTo === 'app' ? '（内置浏览器）' : health.attachedTo === 'edge' ? '（后台 Edge）' : ''}`
    : loggedIn ? (starting ? '已登录，连接会话中' : (friendlyError || '待连接'))
    : starting ? '连接中…'
    : (friendlyError || '待扫码登录');

  const statusEl = $('#douyin-status');
  if (statusEl) {
    const budget = health.budget;
    const budgetText = budget
      ? `分享 ${budget.counts?.share ?? 0}/${budget.limits?.maxDailyShares ?? 3} · 评论 ${budget.counts?.comment ?? 0}/${budget.limits?.maxDailyComments ?? 3} · 赞 ${budget.counts?.like ?? 0}/${budget.limits?.maxDailyLikes ?? 15}`
      : '—';
    const auto = health.autonomy;
    let autonomyText;
    if (auto) {
      if (auto.running) {
        autonomyText = '巡航中…';
      } else if (auto.enabled) {
        const nextHm = fmtClockHm(auto.nextRunAt);
        const lastHm = fmtClockHm(auto.lastRunAt);
        const lastCount = auto.lastSummary?.inspectedCount;
        autonomyText = `每 ${auto.intervalMin} 分钟`
          + (nextHm ? ` · 下次 ${nextHm}` : '')
          + (lastHm ? `（上次 ${lastHm}${Number.isFinite(lastCount) ? ` 刷 ${lastCount} 条` : ''}）` : '');
      } else {
        autonomyText = '已关闭';
      }
    } else {
      autonomyText = cfg.autonomyEnabled === false ? '已关闭' : `每 ${cfg.autonomyIntervalMin ?? 30} 分钟`;
    }
    const cli = data?.openCli || health.openCli || {};
    const cliStatusText = cli.authorized
      ? (cli.needsRefresh ? `可自动续期${cli.version ? ` (${cli.version})` : ''}` : `已授权${cli.version ? ` (${cli.version})` : ''}`)
      : cli.available ? '已安装未授权（浏览器兜底）' : '未安装（浏览器）';
    const cliChip = $('#douyin-open-cli-status');
    if (cliChip) {
      cliChip.className = 'chip ' + (cli.authorized ? 'green' : cli.available ? 'warn' : 'grey');
      cliChip.textContent = cli.authorized ? (cli.needsRefresh ? '可自动续期' : '已授权') : cli.available ? '未授权' : '未安装';
    }
    renderDouyinOpenCliControls(cli);
    const rows = [
      ['通道状态', browserState],
      ['最近动态', ready ? act.short : '—'],
      ['IM 旁路', health.imOnline ? '在线' : '离线'],
      ['CLI 增强', cliStatusText],
      ['自主巡航', autonomyText],
      ['今日配额', budgetText],
      ['收发计数', ready ? `收 ${health.received ?? 0} · 发 ${health.sent ?? 0} · 刷 ${health.browsed ?? 0}` : '—'],
    ];
    setHtml(statusEl, rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join(''));
  }

  if (data && !state.dirty.douyin) {
    $('#douyin-recipient').value = cfg.recipient || '';
    $('#douyin-poll').value = cfg.pollMs ?? 4000;
    $('#douyin-watch-mode').value = cfg.watchMode === 'vision' ? 'auto' : (cfg.watchMode || 'auto');
    $('#douyin-cdp').value = cfg.cdpUrl || '';
    $('#douyin-friend-uid').value = cfg.friendUid || '';
    $('#douyin-refresh-interval').value = cfg.refreshEveryMs ?? 45000;
    $('#douyin-watch-frames').value = cfg.watchFrames ?? 3;
    $('#douyin-watch-side').value = cfg.watchMaxSide ?? 640;
    $('#douyin-visibility').value = cfg.visibility || 'window';
    $('#douyin-cdp-port').value = cfg.cdpPort ?? 9555;
    $('#douyin-edge-cdp-port').value = cfg.edgeCdpPort ?? 9556;
    $('#douyin-autoreply').checked = cfg.autoReply !== false;
    $('#douyin-im-receive').checked = cfg.imReceive !== false;
    const elAuto = $('#douyin-autonomy-enabled');
    if (elAuto) elAuto.checked = cfg.autonomyEnabled !== false;
    const elThoughts = $('#douyin-autonomy-thoughts');
    if (elThoughts) elThoughts.checked = cfg.autonomyThoughts !== false;
    const elInt = $('#douyin-autonomy-interval');
    if (elInt) elInt.value = cfg.autonomyIntervalMin ?? 30;
    const elRnd = $('#douyin-autonomy-rounds');
    if (elRnd) elRnd.value = cfg.autonomyRounds ?? 6;
    const elShr = $('#douyin-max-shares');
    if (elShr) elShr.value = cfg.maxDailyShares ?? 3;
    const elCmt = $('#douyin-max-comments');
    if (elCmt) elCmt.value = cfg.maxDailyComments ?? 3;
    const elCliUse = $('#douyin-use-open-cli');
    if (elCliUse) elCliUse.checked = cfg.useOpenCli !== false;
    const elCliBin = $('#douyin-open-cli-bin');
    if (elCliBin) elCliBin.value = cfg.openCliBin || '';
  }

  const vision = data?.vision;
  const watchNote = $('#douyin-watch-note');
  if (watchNote) {
    watchNote.textContent = (cfg.watchMode || 'auto') === 'off'
      ? '不抽帧看画面'
      : !vision ? '跟随视觉配置'
      : vision.mode === 'api' ? `当前：API 视觉 (${vision.apiModel || '未设'})`
      : vision.mode === 'local' ? `当前：本地视觉 (${vision.localModel || '未设'})`
      : '视觉能力已关闭';
  }
  const logEl = $('#douyin-log');
  if (logEl) logEl.textContent = data?.logTail || '暂无抖音日志。';

  const stageTitle = $('#douyin-stage-title');
  const stageSub = $('#douyin-stage-sub');
  if (stageTitle && stageSub) {
    if (ready) {
      stageTitle.textContent = act.active ? '抖音通道运行中（正在执行操作）' : '抖音通道后台运行中';
      stageSub.textContent = `${act.full} · 收 ${health.received ?? 0} / 发 ${health.sent ?? 0} / 刷 ${health.browsed ?? 0}。点击下方按钮可随时展开实时画面。`;
    } else {
      stageTitle.textContent = '内置抖音浏览器未展开';
      stageSub.textContent = '打开右上角「抖音通道」开关即可启动并在应用内直接浏览、扫码与自动收发私信。';
    }
  }

  if (data && (!data.pluginPresent || (enabled && !hasHealth))) {
    setNotice($('#douyin-message'), 'warn', !data.pluginPresent ? '当前 profile 未挂载 dsh-connector-douyin。' : '陪玩核心离线，请先到总览启动核心。');
  } else {
    setNotice($('#douyin-message'), '', '');
  }

  if (state.page === 'douyin') {
    if (enabled && hasHealth && health.lastError !== '已停止' && window.companionbotDesktop?.douyin && !state.douyinUserHidden) {
      state.douyinDesktopActive = true;
    }
    renderTopbarControls();
    syncDouyinViewport();
  }
}

async function probeDouyinDesktopLogin() {
  const desktop = window.companionbotDesktop?.douyin;
  if (!desktop?.login || !state.douyinDesktopState?.created) return;
  try {
    const logged = await desktop.login();
    if (logged === true || logged === false) {
      if (state.douyinDesktopLoggedIn !== logged) {
        state.douyinDesktopLoggedIn = logged;
        if (state.page === 'douyin') renderTopbarControls();
      }
    }
  } catch {}
}

function syncDouyinFromOverview(cap) {
  if (!cap) return;
  if (!state.douyin) {
    loadDouyin(false);
    return;
  }
  const prevHealth = state.douyin.health || null;
  const nextHealth = cap.health || null;
  state.douyin = { ...state.douyin, health: nextHealth };
  const changed = JSON.stringify(prevHealth) !== JSON.stringify(nextHealth);
  if (changed) {
    renderDouyin(state.douyin);
  }
  probeDouyinDesktopLogin();
}

async function loadDouyin(force = false, opts = {}) {
  return dedupedLoad('douyin', async () => {
    state.loading.douyin = true;
    try {
      const data = await api('/api/douyin' + (force ? '?fresh=1' : ''));
      state.douyin = data;
      state.fetchedAt.douyin = Date.now();
      state.swrStalePages.delete('douyin');
      swrWrite('douyin', data);
      renderDouyin(data);
      clearPageSkeleton('douyin');
      state.renderedPages.add('douyin');
      if (!opts.quiet) probeDouyinDesktopLogin();
    } catch (err) {
      if (!opts.quiet) setNotice($('#douyin-message'), 'bad', '读取抖音状态失败：' + err.message);
    } finally {
      state.loading.douyin = false;
    }
  }, { force });
}

async function saveDouyin() {
  state.busy.save = true;
  renderDrawerFoot();
  try {
    const config = {
      enabled: state.douyin?.config?.enabled !== false,
      recipient: $('#douyin-recipient').value.trim(),
      pollMs: Number($('#douyin-poll').value || 4000),
      autoReply: $('#douyin-autoreply').checked,
      watchMode: $('#douyin-watch-mode').value === 'auto' ? 'auto' : 'off',
      watchFrames: Number($('#douyin-watch-frames').value || 3),
      watchMaxSide: Number($('#douyin-watch-side').value || 640),
      imReceive: $('#douyin-im-receive').checked,
      friendUid: $('#douyin-friend-uid').value.trim(),
      refreshEveryMs: Number($('#douyin-refresh-interval').value || 45000),
      visibility: $('#douyin-visibility').value || 'window',
      cdpPort: Number($('#douyin-cdp-port').value || 9555),
      edgeCdpPort: Number($('#douyin-edge-cdp-port').value || 9556),
      cdpUrl: $('#douyin-cdp').value.trim(),
      autonomyEnabled: $('#douyin-autonomy-enabled') ? $('#douyin-autonomy-enabled').checked : true,
      autonomyThoughts: $('#douyin-autonomy-thoughts') ? $('#douyin-autonomy-thoughts').checked : true,
      autonomyIntervalMin: Number($('#douyin-autonomy-interval')?.value || 30),
      autonomyRounds: Number($('#douyin-autonomy-rounds')?.value || 6),
      maxDailyShares: Number($('#douyin-max-shares')?.value ?? 3),
      maxDailyComments: Number($('#douyin-max-comments')?.value ?? 3),
      useOpenCli: $('#douyin-use-open-cli') ? $('#douyin-use-open-cli').checked : true,
      openCliBin: ($('#douyin-open-cli-bin')?.value || '').trim(),
    };
    const res = await api('/api/douyin', { method: 'PUT', body: { config, expectedMtimeNs: state.douyin?.mtimeNs } });
    state.dirty.douyin = false;
    state.douyin = { ...(state.douyin || {}), ...res, config: res.config };
    setNotice($('#douyin-message'), 'ok', '参数已保存，重启核心后生效。');
    toast('抖音参数已保存', 'ok');
    await loadDouyin(true);
  } catch (err) {
    setNotice($('#douyin-message'), 'bad', '保存失败：' + err.message);
    toast('保存失败', 'bad');
  } finally {
    state.busy.save = false;
    renderDrawerFoot();
  }
}

let douyinCliPollTimer = null;

function stopDouyinCliQrPolling(hideBox = false) {
  if (douyinCliPollTimer) {
    clearTimeout(douyinCliPollTimer);
    douyinCliPollTimer = null;
  }
  if (hideBox) {
    const box = $('#douyin-cli-qr-box');
    if (box) box.hidden = true;
    const img = $('#douyin-cli-qr-img');
    if (img) img.removeAttribute('src');
  }
}

function setDouyinCliMsg(tone, text) {
  const el = $('#douyin-cli-msg');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'open-cli-msg';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.className = 'open-cli-msg' + (tone === 'bad' ? ' is-err' : tone === 'ok' ? ' is-ok' : '');
}

function renderDouyinOpenCliControls(cli = {}) {
  const metaEl = $('#douyin-open-cli-meta');
  if (metaEl) {
    if (!cli.available) {
      metaEl.textContent = '未检测到本地 douyin-open-cli，点击下方「一键安装」可自动从官方源下载并配置。';
    } else if (cli.authorized && cli.needsRefresh) {
      metaEl.textContent = `${cli.version || '已安装'} · Access Token 已过期，调用接口时会自动续期；如需换号可重新扫码。`;
    } else if (cli.authorized) {
      metaEl.textContent = `${cli.version || '已安装'} · 已完成授权${cli.bin ? ` · ${cli.bin}` : ''}`;
    } else {
      metaEl.textContent = `${cli.version || '已安装'} · ${cli.error || '尚未扫码授权'}`;
    }
  }
  const busy = Boolean(state.busy.douyinCli);
  const btnInstall = $('#douyin-cli-install-btn');
  const btnLogin = $('#douyin-cli-login-btn');
  const btnCheck = $('#douyin-cli-check-btn');
  const btnLogout = $('#douyin-cli-logout-btn');
  if (btnInstall) {
    btnInstall.disabled = busy;
    btnInstall.textContent = busy && state.busy.douyinCli === 'install'
      ? '安装/更新中…'
      : cli.available ? '更新 CLI' : '一键安装 CLI';
  }
  if (btnLogin) {
    btnLogin.disabled = busy || !cli.available;
    btnLogin.textContent = busy && state.busy.douyinCli === 'login'
      ? '获取二维码…'
      : cli.authorized ? '重新扫码授权' : '扫码授权';
  }
  if (btnCheck) {
    btnCheck.disabled = busy || !cli.available;
    btnCheck.textContent = busy && state.busy.douyinCli === 'check' ? '检查中…' : '检查更新';
  }
  if (btnLogout) {
    btnLogout.hidden = !cli.available || !cli.authorized;
    btnLogout.disabled = busy;
  }
}

function currentDouyinCliBin() {
  return ($('#douyin-open-cli-bin')?.value || state.douyin?.config?.openCliBin || '').trim();
}

async function installDouyinOpenCli() {
  if (state.busy.douyinCli) return;
  stopDouyinCliQrPolling(true);
  state.busy.douyinCli = 'install';
  renderDouyinOpenCliControls(state.douyin?.openCli || {});
  setDouyinCliMsg('', '正在从官方源下载并安装 douyin-open-cli，请稍候…');
  try {
    const res = await api('/api/douyin/open-cli/install', {
      method: 'POST',
      body: { openCliBin: currentDouyinCliBin(), force: true },
    });
    if (res.douyin) {
      state.douyin = res.douyin;
      state.dirty.douyin = false;
      renderDouyin();
    } else {
      await loadDouyin(true);
    }
    setDouyinCliMsg('ok', res.message || 'douyin-open-cli 安装/更新完成');
    toast(res.message || 'CLI 安装完成', 'ok');
  } catch (err) {
    setDouyinCliMsg('bad', '安装失败：' + err.message);
    toast('安装失败：' + err.message, 'bad');
  } finally {
    state.busy.douyinCli = false;
    renderDouyinOpenCliControls(state.douyin?.openCli || {});
  }
}

async function checkDouyinOpenCliUpdate() {
  if (state.busy.douyinCli) return;
  state.busy.douyinCli = 'check';
  renderDouyinOpenCliControls(state.douyin?.openCli || {});
  try {
    const res = await api('/api/douyin/open-cli/check-update', {
      method: 'POST',
      body: { openCliBin: currentDouyinCliBin() },
    });
    if (res.updateAvailable) {
      setDouyinCliMsg('', `发现新版本：${res.currentVersion || '当前'} → ${res.latestVersion || '最新'}，可点击「更新 CLI」升级。`);
      toast(`发现新版本 ${res.latestVersion || ''}`, 'ok');
    } else {
      setDouyinCliMsg('ok', `已是最新版本（${res.currentVersion || res.latestVersion || '最新'}）。`);
      toast('已是最新版本', 'ok');
    }
  } catch (err) {
    setDouyinCliMsg('bad', '检查更新失败：' + err.message);
    toast('检查更新失败', 'bad');
  } finally {
    state.busy.douyinCli = false;
    renderDouyinOpenCliControls(state.douyin?.openCli || {});
  }
}

async function startDouyinOpenCliLogin(force = false) {
  if (state.busy.douyinCli) return;
  stopDouyinCliQrPolling(false);
  state.busy.douyinCli = 'login';
  renderDouyinOpenCliControls(state.douyin?.openCli || {});
  setDouyinCliMsg('', '正在向抖音开放平台申请登录二维码…');
  try {
    const res = await api('/api/douyin/open-cli/login/begin', {
      method: 'POST',
      body: { openCliBin: currentDouyinCliBin(), force: Boolean(force) },
    });
    if (res.status === 'success') {
      stopDouyinCliQrPolling(true);
      setDouyinCliMsg('ok', '已有有效授权，无需重复扫码。');
      toast('已完成授权', 'ok');
      await loadDouyin(true);
      return;
    }
    const box = $('#douyin-cli-qr-box');
    const img = $('#douyin-cli-qr-img');
    const meta = $('#douyin-cli-qr-meta');
    if (img && res.qrDataUrl) img.src = res.qrDataUrl;
    if (meta) {
      const exp = res.expiresAt ? `有效期至 ${fmtClockHm(res.expiresAt) || res.expiresAt}` : '请在有效期内扫码';
      meta.textContent = `${exp} · 扫码确认后会自动完成，也可点击下方按钮立即核对。`;
    }
    if (box) box.hidden = false;
    setDouyinCliMsg('', '二维码已生成，请使用抖音 App「扫一扫」确认登录。');
    const delayMs = Math.max(2500, Math.min(15000, (Number(res.retryAfterSeconds) || 3) * 1000));
    douyinCliPollTimer = setTimeout(() => completeDouyinOpenCliLogin(false), delayMs);
  } catch (err) {
    setDouyinCliMsg('bad', '获取二维码失败：' + err.message);
    toast('获取二维码失败', 'bad');
  } finally {
    state.busy.douyinCli = false;
    renderDouyinOpenCliControls(state.douyin?.openCli || {});
  }
}

async function completeDouyinOpenCliLogin(manual = false) {
  if (state.busy.douyinCliComplete) return;
  if (douyinCliPollTimer) {
    clearTimeout(douyinCliPollTimer);
    douyinCliPollTimer = null;
  }
  const box = $('#douyin-cli-qr-box');
  if (!manual && (!box || box.hidden || state.drawer !== 'douyin')) return;
  state.busy.douyinCliComplete = true;
  const confirmBtn = $('#douyin-cli-qr-confirm-btn');
  if (confirmBtn) confirmBtn.disabled = true;
  try {
    const res = await api('/api/douyin/open-cli/login/complete', {
      method: 'POST',
      body: { openCliBin: currentDouyinCliBin() },
    });
    if (res.status === 'success') {
      stopDouyinCliQrPolling(true);
      if (res.douyin) {
        state.douyin = res.douyin;
        renderDouyin();
      } else {
        await loadDouyin(true);
      }
      setDouyinCliMsg('ok', '扫码授权成功！');
      toast('douyin-open-cli 授权成功', 'ok');
      return;
    }
    if (res.status === 'pending') {
      if (manual) setDouyinCliMsg('', '尚未检测到确认，请先在抖音 App 里点击确认登录。');
      const delayMs = Math.max(2500, Math.min(15000, (Number(res.retryAfterSeconds) || 3) * 1000));
      if (box && !box.hidden && state.drawer === 'douyin') {
        douyinCliPollTimer = setTimeout(() => completeDouyinOpenCliLogin(false), delayMs);
      }
    }
  } catch (err) {
    stopDouyinCliQrPolling(false);
    setDouyinCliMsg('bad', '核对失败：' + err.message);
    if (manual) toast('核对失败：' + err.message, 'bad');
  } finally {
    state.busy.douyinCliComplete = false;
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

async function logoutDouyinOpenCli() {
  if (state.busy.douyinCli) return;
  stopDouyinCliQrPolling(true);
  state.busy.douyinCli = 'logout';
  renderDouyinOpenCliControls(state.douyin?.openCli || {});
  try {
    const res = await api('/api/douyin/open-cli/logout', {
      method: 'POST',
      body: { openCliBin: currentDouyinCliBin() },
    });
    if (res.douyin) {
      state.douyin = res.douyin;
      renderDouyin();
    } else {
      await loadDouyin(true);
    }
    setDouyinCliMsg('', '已退出 douyin-open-cli 本地登录态。');
    toast('已退出 CLI 登录', 'ok');
  } catch (err) {
    setDouyinCliMsg('bad', '退出失败：' + err.message);
    toast('退出失败', 'bad');
  } finally {
    state.busy.douyinCli = false;
    renderDouyinOpenCliControls(state.douyin?.openCli || {});
  }
}

async function toggleDouyinMode() {
  const cfg = state.douyin?.config || {};
  const health = state.douyin?.health;
  const stopped = health?.lastError === '已停止';
  const running = Boolean(health) && !stopped && (health.running !== undefined ? Boolean(health.running) : Boolean(health.ready));
  const starting = Boolean(health?.starting);
  const isOn = cfg.enabled !== false && Boolean(health) && !stopped && (running || starting);
  const next = !isOn;
  if (next && !health) {
    toast('陪玩核心未启动，请先回总览启动核心', 'warn');
    return;
  }
  state.busy.douyin = true;
  renderTopbarControls();
  try {
    const desktop = window.companionbotDesktop?.douyin;
    if (next && desktop) {
      state.douyinUserClosed = false;
      state.douyinUserHidden = false;
      state.douyinDesktopActive = true;
      await syncDouyinViewport();
      for (let i = 0; i < 10; i += 1) {
        await sleep(300);
        const st = await desktop.state?.().catch(() => null);
        if (st?.url && /douyin\.com/.test(st.url)) {
          state.douyinDesktopState = st;
          break;
        }
      }
    }
    const res = await api(next ? '/api/douyin/start' : '/api/douyin/stop', { method: 'POST', body: {} });
    state.douyin = { ...(state.douyin || {}), ...res };
    if (!next && desktop) {
      state.douyinDesktopActive = false;
      await syncDouyinViewport();
    }
    toast(next ? '抖音通道已开启' : '抖音通道已关闭', 'ok');
    await loadDouyin(true);
  } catch (err) {
    toast((next ? '开启' : '关闭') + '失败：' + err.message, 'bad');
  } finally {
    state.busy.douyin = false;
    renderTopbarControls();
  }
}

/* ----------------------------------------------------- persona & voice */
function mergeAddressIntoBackground(address, background) {
  const addr = (address || '').trim();
  const bg = (background || '').trim();
  if (!addr) return bg;
  if (!bg) return addr;
  if (bg.includes(addr)) return bg;
  return `${addr}\n\n${bg}`;
}

function normalizeExampleLines(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•·]\s*/, '').trim())
    .filter((line) => line && !line.startsWith('#'))
    .slice(0, 50);
}

function compilePersonaFields(fields) {
  const name = (fields.name || '').trim();
  const core = (fields.core || '').trim();
  const style = (fields.style || '').trim();
  const background = mergeAddressIntoBackground(fields.address || '', fields.background || '');
  const rules = (fields.rules || '').trim();
  if (fields.legacyRaw && !fields.address && !style && !background && !rules) {
    return core;
  }
  const parts = [];
  if (name && !core.slice(0, 80).includes(name)) parts.push(`我是${name}。`);
  if (core) parts.push(core);
  if (background) parts.push(background);
  if (style) parts.push(style);
  if (rules) parts.push(rules);
  return parts.join('\n\n').trim();
}

function readPersonaFormFields() {
  const existing = (state.personasData?.items || []).find((it) => it.id === state.personaEditingId);
  return {
    name: $('#pf-name')?.value || '',
    tagline: $('#pf-tagline')?.value || '',
    core: $('#pf-core')?.value || '',
    style: $('#pf-style')?.value || '',
    examples: $('#pf-examples')?.value || '',
    background: $('#pf-background')?.value || '',
    rules: $('#pf-rules')?.value || '',
    legacyRaw: Boolean(existing?.legacyRaw),
  };
}

function clearPersonaFieldErrors() {
  for (const [inputId, errId] of [['#pf-name', '#err-persona-name'], ['#pf-core', '#err-persona-core']]) {
    $(inputId)?.classList.remove('bad');
    const errEl = $(errId);
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
  }
}

function showPersonaFieldError(inputId, errId, msg) {
  $(inputId)?.classList.add('bad');
  const errEl = $(errId);
  if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
}

function clearPersonaImportError() {
  $('#persona-import-text')?.classList.remove('bad');
  const errEl = $('#err-persona-import');
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
}

function showPersonaImportError(msg) {
  $('#persona-import-text')?.classList.add('bad');
  const errEl = $('#err-persona-import');
  if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
}

function updatePersonaImportCount() {
  const text = $('#persona-import-text')?.value || '';
  const el = $('#persona-import-count');
  if (el) el.textContent = `${fmtNumber(text.trim().length)} 字`;
}

function togglePersonaImport(force) {
  state.personaImportOpen = typeof force === 'boolean' ? force : !state.personaImportOpen;
  $('#persona-import-box')?.classList.toggle('hidden', !state.personaImportOpen);
  const btn = $('#persona-import-toggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(state.personaImportOpen));
    const span = btn.querySelector('span');
    if (span) span.textContent = state.personaImportOpen ? '收起提示词划分' : '从提示词划分';
  }
  if (state.personaImportOpen) {
    updatePersonaImportCount();
    $('#persona-import-text')?.focus();
  }
}

function applyPersonaFieldsToForm(fields) {
  $('#pf-name').value = fields.name || '';
  $('#pf-tagline').value = fields.tagline || '';
  $('#pf-core').value = fields.core || '';
  $('#pf-background').value = mergeAddressIntoBackground(fields.address || '', fields.background || '');
  $('#pf-style').value = fields.style || '';
  $('#pf-rules').value = fields.rules || '';
  $('#pf-examples').value = fields.examples || '';
}

function fillImportFromCurrentForm() {
  const fields = readPersonaFormFields();
  const compiled = compilePersonaFields(fields);
  const examples = normalizeExampleLines(fields.examples);
  const chunks = [];
  if (compiled) chunks.push(compiled);
  if (examples.length) chunks.push(`说话样例：\n${examples.join('\n')}`);
  const combined = chunks.join('\n\n').trim();
  const area = $('#persona-import-text');
  if (!area) return;
  clearPersonaImportError();
  setNotice($('#persona-import-notice'), '', '');
  if (!combined) {
    showPersonaImportError('当前下方表单还没有内容可带入，请直接粘贴整段提示词。');
    area.focus();
    return;
  }
  area.value = combined;
  updatePersonaImportCount();
  area.focus();
}

async function runPersonaParse() {
  if (state.personaParsing) return;
  clearPersonaImportError();
  setNotice($('#persona-import-notice'), '', '');
  const rawText = $('#persona-import-text')?.value || '';
  if (!rawText.trim()) {
    showPersonaImportError('请先粘贴需要划分的人格提示词');
    $('#persona-import-text')?.focus();
    return;
  }
  if (rawText.trim().length > 20000) {
    showPersonaImportError(`当前输入 ${fmtNumber(rawText.trim().length)} 字，超过 20000 字上限`);
    $('#persona-import-text')?.focus();
    return;
  }

  const runBtn = $('#persona-import-run');
  const fromFormBtn = $('#persona-import-from-form');
  const undoBtn = $('#persona-import-undo');
  state.personaParsing = true;
  if (runBtn) {
    runBtn.disabled = true;
    runBtn.setAttribute('aria-busy', 'true');
    const span = runBtn.querySelector('span');
    if (span) span.textContent = '划分中…';
  }
  if (fromFormBtn) fromFormBtn.disabled = true;
  if (undoBtn) undoBtn.disabled = true;

  try {
    const res = await api('/api/personas/parse', { method: 'POST', body: { text: rawText } });
    state.personaPreSplitSnapshot = readPersonaFormFields();
    applyPersonaFieldsToForm(res.fields || {});
    clearPersonaFieldErrors();
    personaCount();
    state.dirty.persona = true;
    renderTopbarControls();
    undoBtn?.classList.remove('hidden');

    const warnings = Array.isArray(res.warnings) ? res.warnings : [];
    if (warnings.length) {
      setNotice(
        $('#persona-import-notice'),
        'warn',
        `已按 ${res.model || '当前模型'} 填入下方栏位（耗时 ${res.latencyMs || 0}ms）。请留意：${warnings.join('；')}`,
      );
    } else {
      setNotice(
        $('#persona-import-notice'),
        'ok',
        `已按 ${res.model || '当前模型'} 无损归类填入下方栏位（耗时 ${res.latencyMs || 0}ms），核对微调后点保存生效。`,
      );
    }
    toast('提示词已划分填入，请核对后保存', 'ok');
  } catch (err) {
    showPersonaImportError(err.message || '调用模型划分失败');
    toast('智能划分失败', 'bad');
  } finally {
    state.personaParsing = false;
    if (runBtn) {
      runBtn.disabled = false;
      runBtn.removeAttribute('aria-busy');
      const span = runBtn.querySelector('span');
      if (span) span.textContent = '智能划分填入';
    }
    if (fromFormBtn) fromFormBtn.disabled = false;
    if (undoBtn) undoBtn.disabled = false;
  }
}

function undoPersonaParse() {
  if (!state.personaPreSplitSnapshot) return;
  applyPersonaFieldsToForm(state.personaPreSplitSnapshot);
  state.personaPreSplitSnapshot = null;
  $('#persona-import-undo')?.classList.add('hidden');
  clearPersonaFieldErrors();
  personaCount();
  state.dirty.persona = true;
  renderTopbarControls();
  setNotice($('#persona-import-notice'), '', '');
  toast('已还原到划分前的内容', 'ok');
}

function personaCount() {
  const fields = readPersonaFormFields();
  const compiled = compilePersonaFields(fields);
  const exCount = normalizeExampleLines(fields.examples).length;
  const countEl = $('#persona-count');
  if (countEl) countEl.textContent = exCount ? `${fmtNumber(compiled.length)} 字 · ${exCount} 句样例` : `${fmtNumber(compiled.length)} 字`;
  const preEl = $('#persona-preview-text');
  if (preEl) preEl.textContent = compiled || '（填写名字和核心身份后将在此预览完整文本）';
}

function syncPersonaViewDOM() {
  const isEdit = state.personaView === 'edit';
  $('#persona-list-view')?.classList.toggle('hidden', isEdit);
  $('#persona-editor-view')?.classList.toggle('hidden', !isEdit);
  if (state.page === 'persona') renderTopbarControls();
}

function renderPersonaGrid() {
  const data = state.personasData;
  const grid = $('#persona-grid');
  if (!grid || !data) return;
  const items = data.items || [];
  const hostUp = Boolean(data.health || state.overview?.capabilities?.persona?.hostUp);
  const hostText = hostUp
    ? `核心在线 · 当前启用「${data.activeName || '未命名'}」（${fmtNumber(data.activeCompiledLength || 0)} 字）`
    : '核心离线 · 切换或保存卡片会写入 persona.txt，启动核心后生效';
  const hostEl = $('#persona-list-host');
  if (hostEl) hostEl.textContent = hostText;

  if (!items.length) {
    setHtml(grid, `<div class="card persona-empty-card">
      <h3>还没有人格卡片</h3>
      <p class="muted small">点击右上角「新建人格」，或「从提示词导入」把整段人设拆成卡片。</p>
      <div class="btn-row">
        <button type="button" class="btn ghost sm" data-top-action="persona-import-new">从提示词导入</button>
        <button type="button" class="btn primary sm" data-top-action="persona-new">立即新建人格</button>
      </div>
    </div>`);
    return;
  }

  const canDelete = items.length > 1;
  setHtml(grid, items.map((item) => {
    const isActive = Boolean(item.active);
    const updated = item.updatedAt ? item.updatedAt.replace('T', ' ').slice(0, 16) : '未记录';
    const exCount = Number(item.examplesCount || 0);
    return `<article class="persona-item-card${isActive ? ' is-active' : ''}" data-persona-card="${esc(item.id)}" tabindex="0" role="button" aria-label="查看或编辑人格 ${esc(item.name)}">
      <div class="persona-card-top">
        <h3 class="persona-card-title">${esc(item.name)}</h3>
        ${isActive ? chip('当前启用', 'green') : chip('备用', 'grey')}
      </div>
      <div class="persona-card-tagline">${esc(item.tagline || '点击进入查看与编辑人设详情')}</div>
      <div class="persona-card-meta">
        <span class="mono">${fmtNumber(item.compiledLength || 0)} 字${exCount ? ` · ${exCount} 句样例` : ''}</span>
        <span class="mono">${esc(updated)}</span>
      </div>
      <div class="persona-card-foot">
        <div class="btn-row">
          ${isActive ? '' : `<button type="button" class="btn primary sm" data-persona-activate="${esc(item.id)}">设为当前</button>`}
          <button type="button" class="btn ghost sm" data-persona-edit="${esc(item.id)}">编辑</button>
          <button type="button" class="btn ghost sm" data-persona-duplicate="${esc(item.id)}">复制</button>
        </div>
        ${!isActive && canDelete ? `<button type="button" class="btn ghost danger-text sm" data-persona-delete="${esc(item.id)}">删除</button>` : ''}
      </div>
    </article>`;
  }).join(''));
}

function openPersonaEditor(personaId = null, opts = {}) {
  const items = state.personasData?.items || [];
  const item = personaId ? items.find((it) => it.id === personaId) : null;
  state.personaEditingId = item ? item.id : null;
  state.personaView = 'edit';
  state.personaPreviewOpen = false;
  state.personaPreSplitSnapshot = null;
  $('#persona-preview-box')?.classList.add('hidden');
  $('#persona-preview-toggle')?.setAttribute('aria-expanded', 'false');
  if ($('#persona-preview-toggle')) $('#persona-preview-toggle').textContent = '预览完整文本';

  clearPersonaFieldErrors();
  clearPersonaImportError();
  setNotice($('#persona-import-notice'), '', '');
  $('#persona-import-undo')?.classList.add('hidden');
  if ($('#persona-import-text') && !opts.keepImportText) $('#persona-import-text').value = '';
  updatePersonaImportCount();

  applyPersonaFieldsToForm(item || {});

  $('#persona-editor-title').textContent = item ? `编辑人格 · ${item.name}` : '新建人格卡片';
  $('#persona-active-badge')?.classList.toggle('hidden', !item?.active);
  const hostUp = Boolean(state.personasData?.health || state.overview?.capabilities?.persona?.hostUp);
  $('#persona-host').textContent = item?.active
    ? (hostUp ? '当前启用 · 保存即热重载到核心' : '当前启用 · 保存写盘，启动核心后生效')
    : '备用卡片 · 保存后不影响当前对话，需要时点击「设为当前」';
  $('#persona-saved').textContent = item?.updatedAt ? `更新于 ${item.updatedAt.replace('T', ' ').slice(0, 19)}` : '尚未保存';
  state.dirty.persona = false;
  setNotice($('#persona-message'), '', '');
  personaCount();
  syncPersonaViewDOM();
  togglePersonaImport(Boolean(opts.openImport));
  if (!opts.openImport) $('#pf-name')?.focus();
}

async function closePersonaEditor() {
  if (state.dirty.persona) {
    const r = await confirmDialog({
      title: '放弃未保存的修改？',
      body: '当前人格表单有尚未保存的改动，返回列表将丢失这些编辑。',
      confirmText: '放弃并返回',
      danger: true,
    });
    if (!r.ok) return;
  }
  state.dirty.persona = false;
  state.personaView = 'list';
  state.personaEditingId = null;
  setNotice($('#persona-message'), '', '');
  syncPersonaViewDOM();
  renderPersonaGrid();
}

async function loadPersona(force = false, opts = {}) {
  if (!force && state.dirty.persona) return;
  return dedupedLoad('persona', async () => {
    state.loading.persona = true;
    try {
      const data = await api('/api/personas');
      state.personasData = data;
      state.persona = data;
      state.fetchedAt.persona = Date.now();
      state.swrStalePages.delete('persona');
      swrWrite('persona', data);
      if (state.personaView === 'edit' && state.personaEditingId) {
        const match = (data.items || []).find((it) => it.id === state.personaEditingId);
        if (match) openPersonaEditor(match.id);
        else {
          state.personaView = 'list';
          state.personaEditingId = null;
        }
      }
      state.dirty.persona = false;
      setNotice($('#persona-message'), '', '');
      syncPersonaViewDOM();
      renderPersonaGrid();
      clearPageSkeleton('persona');
      state.renderedPages.add('persona');
    } catch (err) {
      if (!opts.quiet) setNotice($('#persona-message'), 'bad', '读取人格列表失败：' + err.message);
    } finally {
      state.loading.persona = false;
    }
  }, { force });
}

async function savePersona() {
  clearPersonaFieldErrors();
  const fields = readPersonaFormFields();
  let firstBad = null;
  if (!fields.name.trim()) {
    showPersonaFieldError('#pf-name', '#err-persona-name', '请填写人格名字（将作为卡片标题）');
    firstBad = firstBad || $('#pf-name');
  }
  if (!fields.core.trim()) {
    showPersonaFieldError('#pf-core', '#err-persona-core', '请填写核心人设与性格设定');
    firstBad = firstBad || $('#pf-core');
  }
  if (firstBad) {
    firstBad.focus();
    return;
  }
  const compiled = compilePersonaFields(fields);
  if (compiled.length > 20000) {
    showPersonaFieldError('#pf-core', '#err-persona-core', `编译后总字数 ${compiled.length} 字，超过 20000 字上限`);
    $('#pf-core').focus();
    return;
  }

  state.busy.save = true;
  renderTopbarControls();
  try {
    const isNew = !state.personaEditingId;
    const url = isNew ? '/api/personas' : `/api/personas/${encodeURIComponent(state.personaEditingId)}`;
    const method = isNew ? 'POST' : 'PUT';
    const res = await api(url, { method, body: fields });
    state.dirty.persona = false;
    state.personasData = res;
    state.persona = res;
    if (res.item?.id) state.personaEditingId = res.item.id;
    if (res.reloadError) {
      setNotice($('#persona-message'), 'warn', `已保存，但热重载失败：${res.reloadError}`);
      toast('已保存（热重载失败）', 'warn');
    } else if (res.reload) {
      setNotice($('#persona-message'), '', '');
      toast('人格已保存并热重载生效', 'ok');
    } else {
      setNotice($('#persona-message'), '', '');
      toast(res.isActive ? '人格已保存（核心离线）' : '人格卡片已保存', 'ok');
    }
    if (state.personaView === 'edit' && state.personaEditingId) {
      openPersonaEditor(state.personaEditingId);
    } else {
      renderPersonaGrid();
    }
    loadOverview(true);
  } catch (err) {
    setNotice($('#persona-message'), 'bad', '保存失败：' + err.message);
    toast('人格保存失败', 'bad');
  } finally {
    state.busy.save = false;
    renderTopbarControls();
  }
}

async function activatePersonaCard(personaId, triggerBtn = null) {
  const item = (state.personasData?.items || []).find((it) => it.id === personaId);
  if (!item) return;
  const r = await confirmDialog({
    title: `切换到人格「${item.name}」`,
    body: '将写入 persona.txt；若陪玩核心正在运行，会立即热重载生效。',
    checkbox: '同时开启新会话（清空当前对话上下文，保留长期记忆，避免串戏）',
    checkboxOptional: true,
    checkboxDefault: true,
    confirmText: '确认切换',
  });
  if (!r.ok) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await api(`/api/personas/${encodeURIComponent(personaId)}/activate`, {
      method: 'POST',
      body: { resetSession: r.checked },
    });
    state.personasData = res;
    state.persona = res;
    if (res.reloadError) toast(`已切换人格，但热重载失败：${res.reloadError}`, 'warn');
    else toast(`已启用「${item.name}」${res.sessionReset ? '并开启新会话' : ''}`, 'ok');
    if (state.personaView === 'edit' && state.personaEditingId) {
      openPersonaEditor(state.personaEditingId);
    }
    renderPersonaGrid();
    renderTopbarControls();
    loadOverview(true);
  } catch (err) {
    toast('切换人格失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function duplicatePersonaCard(personaId, triggerBtn = null) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await api(`/api/personas/${encodeURIComponent(personaId)}/duplicate`, { method: 'POST', body: {} });
    state.personasData = res;
    state.persona = res;
    renderPersonaGrid();
    toast(`已复制「${res.item?.name || '人格'}」`, 'ok');
  } catch (err) {
    toast('复制失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function deletePersonaCard(personaId, triggerBtn = null) {
  const item = (state.personasData?.items || []).find((it) => it.id === personaId);
  if (!item) return;
  const r = await confirmDialog({
    title: `删除人格「${item.name}」`,
    body: '删除后该人格卡片不可恢复（不影响现有记忆库）。确认删除？',
    confirmText: '确认删除',
    danger: true,
  });
  if (!r.ok) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await api(`/api/personas/${encodeURIComponent(personaId)}`, { method: 'DELETE' });
    state.personasData = res;
    state.persona = res;
    renderPersonaGrid();
    toast(`已删除「${item.name}」`, 'ok');
    loadOverview(true);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

function voicePercent() {
  $('#voice-chance-val').textContent = `${Math.round((Number($('#voice-chance').value) || 0) * 100)}%`;
}
function cfgScaleText() {
  $('#voice-cfgscale-val').textContent = (Number($('#voice-cfgscale').value) || 1).toFixed(2);
}

function renderVoice(data) {
  const cfg = data.config || {};
  const voices = data.voices || [];
  $('#voice-chance').value = String(Number(cfg.voice_chance ?? 0.65));
  voicePercent();
  $('#voice-maxchars').value = String(cfg.voice_max_chars ?? 40);
  $('#voice-cfgscale').value = String(Number(cfg.voice_cfg_scale ?? 1));
  cfgScaleText();
  $('#voice-hint').value = cfg.voice_hint || '';
  $('#voice-suppress').value = Array.isArray(cfg.suppress_voice_on_process) ? cfg.suppress_voice_on_process.join(', ') : '';
  $('#voice-tts').value = cfg.tts_synth || '';

  const current = cfg.voice_id || '';
  const list = voices.slice();
  if (current && !list.some((item) => item.id === current)) {
    list.unshift({ id: current, description: '当前配置' });
  }
  const select = $('#voice-id');
  select.innerHTML = list.map((item) => `<option value="${esc(item.id)}">${esc(item.id)}${item.description ? ` — ${esc(item.description)}` : ''}</option>`).join('');
  if (current) select.value = current;
  renderVoiceStatus(data);
  state.dirty.voice = false;
}

function renderVoiceStatus(data = state.gateway) {
  const ov = state.overview?.capabilities?.voice || {};
  const health = data?.petHealth;
  const effective = health?.voice;
  const breezeUp = ov.breezeUp;
  const speakerUp = ov.speakerUp;
  const hostUp = data ? data.hostUp : ov.hostUp;
  const chips = [
    chip(breezeUp ? 'Breeze 在线' : 'Breeze 离线', breezeUp ? 'green' : 'warn'),
    chip(speakerUp ? '发声桥在线' : '发声桥离线', speakerUp ? 'green' : 'warn'),
  ];
  if (effective?.envOverride) chips.push(chip('环境变量覆盖概率', 'warn'));
  if (effective?.lastSynthError) chips.push(chip('上次合成失败', 'bad'));
  setHtml($('#voice-status'), chips.join(''));
  const note = $('#voice-env-note');
  if (note) {
    note.textContent = [
      effective?.envOverride ? 'PET_VOICE_CHANCE 环境变量正在覆盖概率设置' : '',
      effective?.lastSynthError ? `上次合成错误：${effective.lastSynthError}` : '',
    ].filter(Boolean).join(' · ');
  }
}

async function loadGateway(force = false, opts = {}) {
  if (!force && state.dirty.voice) return;
  return dedupedLoad('gateway', async () => {
    state.loading.gateway = true;
    try {
      const data = await api('/api/gateway');
      state.gateway = data;
      state.fetchedAt.voice = Date.now();
      state.swrStalePages.delete('voice');
      swrWrite('gateway', data);
      if (!state.dirty.voice) renderVoice(data);
      clearPageSkeleton('voice');
      state.renderedPages.add('voice');
      if (state.page === 'voice') renderTopbarControls();
    } catch (err) {
      if (!opts.quiet) toast('读取语音配置失败：' + err.message, 'bad');
    } finally {
      state.loading.gateway = false;
    }
  }, { force });
}

function collectVoicePatch(enabledOverride = undefined) {
  const suppress = $('#voice-suppress').value.split(/[,，\s]+/).map((i) => i.trim()).filter(Boolean);
  const currentEnabled = state.gateway?.config?.voice_enabled !== false;
  return {
    voice_enabled: enabledOverride === undefined ? currentEnabled : enabledOverride,
    voice_chance: Number($('#voice-chance').value),
    voice_max_chars: Number($('#voice-maxchars').value),
    voice_id: $('#voice-id').value,
    voice_hint: $('#voice-hint').value,
    voice_cfg_scale: Number($('#voice-cfgscale').value),
    suppress_voice_on_process: suppress,
    tts_synth: $('#voice-tts').value.trim() || 'http://127.0.0.1:8090/synth',
  };
}

async function saveVoice(enabledOverride = undefined) {
  state.busy.save = true;
  renderTopbarControls();
  try {
    const res = await api('/api/gateway', {
      method: 'PUT',
      body: { patch: collectVoicePatch(enabledOverride), expectedMtimeNs: state.gateway?.mtimeNs },
    });
    state.dirty.voice = false;
    const warnings = (res.warnings || []).slice();
    if (res.reloadError) warnings.push('热重载失败：' + res.reloadError);
    setNotice($('#voice-message'), warnings.length ? 'warn' : '', warnings.join('；'));
    toast(res.reload ? '语音配置已生效' : '语音配置已保存', warnings.length ? 'warn' : 'ok');
    await loadGateway(true);
    loadOverview(true).catch(() => {});
  } catch (err) {
    setNotice($('#voice-message'), 'bad', err.status === 409 ? '配置已被外部修改，请先撤销修改。' : '保存失败：' + err.message);
    toast('语音配置保存失败', 'bad');
  } finally {
    state.busy.save = false;
    renderTopbarControls();
  }
}

async function previewVoice() {
  const text = $('#voice-preview-text').value.trim();
  if (!text) { toast('先填试听文本', 'warn'); return; }
  $('#voice-preview-result').textContent = '合成中…';
  try {
    const res = await api('/api/voice/preview', {
      method: 'POST',
      body: { text, voiceId: $('#voice-id').value, hint: $('#voice-hint').value, cfgScale: Number($('#voice-cfgscale').value) },
    });
    $('#voice-preview-result').textContent = `已播放 ${res.duration ?? '?'} 秒`;
    toast('试听完成', 'ok');
  } catch (err) {
    $('#voice-preview-result').textContent = '失败：' + err.message;
    toast('试听失败：' + err.message, 'bad');
  }
}

/* ------------------------------------------- voice & runtime providers */
const VOICE_PROTOCOLS = [
  { id: 'breeze', label: 'Breeze TTS 2 (本地)' },
  { id: 'openai-tts', label: 'OpenAI 兼容 (/v1/audio/speech)' },
  { id: 'gpt-sovits', label: 'GPT-SoVITS (/tts)' },
  { id: 'custom-http', label: '自定义 HTTP (JSON)' },
];

const RUNTIME_PROTOCOLS = [
  { id: 'ollama', label: 'Ollama (/api/chat)' },
  { id: 'openai-compatible', label: 'OpenAI 兼容 (/v1/chat/completions)' },
];

async function loadVoiceProviders(force = false) {
  return dedupedLoad('voiceProviders', async () => {
    try {
      const data = await api('/api/voice/providers');
      state.voiceProviders = data;
      swrWrite('voiceProviders', data);
      renderVoiceProviders();
      clearPageSkeleton('voice');
    } catch (err) {
      const box = $('#voice-provider-list');
      if (box) setHtml(box, `<div class="plugin-empty bad">读取语音提供方失败：${esc(err.message)}</div>`);
    }
  }, { force });
}

function renderVoiceProviders() {
  const box = $('#voice-provider-list');
  const data = state.voiceProviders;
  if (!box || !data) return;
  const activeId = data.activeId || '';
  const items = data.providers || [];
  setHtml(box, items.length ? items.map((item) => {
    const isActive = item.id === activeId;
    const svc = item.serviceStatus;
    const svcUp = svc?.state === 'up';
    const protoLabel = VOICE_PROTOCOLS.find((p) => p.id === item.protocol)?.label || item.protocol || 'custom';
    const actions = [
      !isActive ? `<button type="button" class="btn primary sm" data-provider-activate="voice|${esc(item.id)}">设为当前</button>` : '',
      item.serviceId ? `<button type="button" class="btn ghost sm" data-svc-action="${svcUp ? 'stop' : 'start'}" data-svc="${esc(item.serviceId)}">${svcUp ? '停止进程' : '一键启动'}</button>` : '',
      `<button type="button" class="btn ghost sm" data-provider-edit="voice|${esc(item.id)}">编辑</button>`,
      !item.builtin ? `<button type="button" class="btn ghost danger-text sm" data-provider-delete="voice|${esc(item.id)}">删除</button>` : '',
    ].filter(Boolean).join('');
    return pluginRow({
      icon: 'i-volume',
      title: item.name || item.id,
      status: `${isActive ? '当前 · ' : ''}${item.serviceId ? (svcUp ? '运行中' : '未启动') : (isActive ? '已启用' : '待命')}`,
      tone: isActive ? 'green' : (svcUp ? 'green' : 'grey'),
      description: `${protoLabel} · ${item.baseUrl || '未配置地址'}${item.model ? ` · ${item.model}` : ''}`,
      meta: `<span class="mono">${esc(item.id)}</span>${item.serviceId ? `<span class="mono">托管 ${esc(item.serviceId)}</span>` : '<span>外部地址</span>'}`,
      actions,
    });
  }).join('') : '<div class="plugin-empty">暂无语音提供方。</div>');
}

async function loadRuntimeProviders(force = false) {
  return dedupedLoad('runtimeProviders', async () => {
    try {
      const data = await api('/api/runtime/providers');
      state.runtimeProviders = data;
      swrWrite('runtimeProviders', data);
      renderRuntimeProviders();
    } catch (err) {
      const box = $('#runtime-provider-list');
      if (box) setHtml(box, `<div class="plugin-empty bad">读取算力提供方失败：${esc(err.message)}</div>`);
    }
  }, { force });
}

function renderRuntimeProviders() {
  const box = $('#runtime-provider-list');
  const data = state.runtimeProviders;
  if (!box || !data) return;
  const activeId = data.activeId || '';
  const items = data.providers || [];
  setHtml(box, items.length ? items.map((item) => {
    const isActive = item.id === activeId;
    const svc = item.serviceStatus;
    const svcUp = svc?.state === 'up';
    const protoLabel = RUNTIME_PROTOCOLS.find((p) => p.id === item.protocol)?.label || item.protocol || 'openai-compatible';
    const actions = [
      !isActive ? `<button type="button" class="btn primary sm" data-provider-activate="runtime|${esc(item.id)}">设为当前</button>` : '',
      item.serviceId ? `<button type="button" class="btn ghost sm" data-svc-action="${svcUp ? 'stop' : 'start'}" data-svc="${esc(item.serviceId)}">${svcUp ? '停止进程' : '一键启动'}</button>` : '',
      `<button type="button" class="btn ghost sm" data-provider-edit="runtime|${esc(item.id)}">编辑</button>`,
      !item.builtin ? `<button type="button" class="btn ghost danger-text sm" data-provider-delete="runtime|${esc(item.id)}">删除</button>` : '',
    ].filter(Boolean).join('');
    return pluginRow({
      icon: 'i-chip',
      title: item.name || item.id,
      status: `${isActive ? '当前 · ' : ''}${item.serviceId ? (svcUp ? '运行中' : '未启动') : (isActive ? '已启用' : '外部地址')}`,
      tone: isActive ? 'green' : (svcUp ? 'green' : 'grey'),
      description: `${protoLabel} · ${item.baseUrl || '未配置地址'}${item.model ? ` · ${item.model}` : ''}`,
      meta: `<span class="mono">${esc(item.id)}</span>${item.serviceId ? `<span class="mono">托管 ${esc(item.serviceId)}</span>` : ''}`,
      actions,
    });
  }).join('') : '<div class="plugin-empty">暂无本地算力提供方。</div>');
}

function syncProviderLauncherFields() {
  const enabled = Boolean($('#prov-launcher-enabled')?.checked);
  const wrap = $('#prov-launcher-fields');
  if (wrap) {
    wrap.style.opacity = enabled ? '1' : '0.45';
    wrap.querySelectorAll('input').forEach((el) => { el.disabled = !enabled; });
  }
}

function openProviderModal(kind, editId = null) {
  const isVoice = kind === 'voice';
  const source = isVoice ? state.voiceProviders : state.runtimeProviders;
  const item = editId ? (source?.providers || []).find((p) => p.id === editId) : null;
  $('#prov-kind').value = kind;
  $('#provider-modal-title').textContent = item
    ? `编辑${isVoice ? '语音' : '本地算力'}提供方 · ${item.name || item.id}`
    : `添加自定义${isVoice ? '语音 (TTS)' : '本地算力'}`;
  const idInput = $('#prov-id');
  idInput.value = item?.id || '';
  idInput.disabled = Boolean(item);
  $('#prov-name').value = item?.name || '';
  const protos = isVoice ? VOICE_PROTOCOLS : RUNTIME_PROTOCOLS;
  $('#prov-protocol').innerHTML = protos.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
  $('#prov-protocol').value = item?.protocol || protos[0].id;
  $('#prov-base').value = item?.baseUrl || (isVoice ? 'http://127.0.0.1:9880' : 'http://127.0.0.1:1234/v1');
  $('#prov-model').value = item?.model || '';
  $('#prov-voice-wrap')?.classList.toggle('hidden', !isVoice);
  $('#prov-key-wrap')?.classList.toggle('hidden', !isVoice);
  if (isVoice) {
    $('#prov-voice').value = item?.defaultVoice || '';
    $('#prov-key').value = '';
    $('#prov-key').placeholder = item?.keySet ? '已保存密钥，留空不变' : '可选，本地服务通常留空';
  }
  const launcher = item?.launcher || {};
  $('#prov-launcher-enabled').checked = Boolean(launcher.enabled);
  $('#prov-launch-cmd').value = launcher.command || '';
  $('#prov-launch-port').value = launcher.port || (isVoice ? 9880 : 1234);
  $('#prov-launch-cwd').value = launcher.cwd || '';
  $('#prov-launch-health').value = launcher.healthPath || (isVoice ? '/health' : '/v1/models');
  $('#prov-launcher-enabled').disabled = Boolean(item?.builtin);
  syncProviderLauncherFields();
  if (item?.builtin) {
    $('#prov-launcher-fields')?.querySelectorAll('input').forEach((el) => { el.disabled = true; });
  }
  setNotice($('#provider-modal-msg'), '', '');
  $('#provider-modal').classList.remove('hidden');
  modalFocusIn($('#provider-modal'));
}

function closeProviderModal() {
  $('#provider-modal').classList.add('hidden');
  modalFocusOut($('#provider-modal'));
}

async function saveProviderModal() {
  const kind = $('#prov-kind').value === 'runtime' ? 'runtime' : 'voice';
  const id = $('#prov-id').value.trim();
  const name = $('#prov-name').value.trim();
  if (!id || !/^[a-zA-Z0-9_-]{2,40}$/.test(id)) {
    setNotice($('#provider-modal-msg'), 'bad', '英文 ID 仅支持 2-40 位字母、数字、下划线或短横线。');
    return;
  }
  const payload = {
    id,
    name: name || id,
    protocol: $('#prov-protocol').value,
    baseUrl: $('#prov-base').value.trim(),
    model: $('#prov-model').value.trim(),
    activate: true,
    launcher: {
      enabled: Boolean($('#prov-launcher-enabled').checked),
      command: $('#prov-launch-cmd').value.trim(),
      port: Number($('#prov-launch-port').value) || 0,
      cwd: $('#prov-launch-cwd').value.trim(),
      healthPath: $('#prov-launch-health').value.trim() || '/',
    },
  };
  if (kind === 'voice') {
    payload.defaultVoice = $('#prov-voice').value.trim();
    const k = $('#prov-key').value.trim();
    if (k) payload.apiKey = k;
  }
  const btn = $('#provider-modal-save');
  btn.disabled = true;
  try {
    await api(kind === 'voice' ? '/api/voice/providers' : '/api/runtime/providers', { method: 'PUT', body: payload });
    toast('提供方已保存并设为当前', 'ok');
    closeProviderModal();
    if (kind === 'voice') await Promise.all([loadVoiceProviders(), loadOverview(true)]);
    else await Promise.all([loadRuntimeProviders(), loadVision(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#provider-modal-msg'), 'bad', err.message);
  } finally {
    btn.disabled = false;
  }
}

async function activateProvider(kind, id) {
  try {
    await api(kind === 'voice' ? '/api/voice/providers' : '/api/runtime/providers', { method: 'PUT', body: { activeId: id } });
    toast('已切换当前提供方', 'ok');
    if (kind === 'voice') await Promise.all([loadVoiceProviders(), loadOverview(true)]);
    else {
      const target = (state.runtimeProviders?.providers || []).find((p) => p.id === id);
      if (target && $('#vision-local-base')) {
        $('#vision-local-protocol').value = target.protocol || 'ollama';
        $('#vision-local-base').value = target.baseUrl || '';
        if (target.model) $('#vision-local-model').value = target.model;
        state.dirty.vision = true;
        renderTopbarControls();
      }
      await Promise.all([loadRuntimeProviders(), loadOverview(true)]);
    }
  } catch (err) {
    toast('切换失败：' + err.message, 'bad');
  }
}

async function deleteProvider(kind, id) {
  const res = await confirmDialog({ title: '删除提供方', body: `确认移除自定义提供方 <b class="mono">${esc(id)}</b>？`, confirmText: '删除', danger: true });
  if (!res.ok) return;
  try {
    await api(kind === 'voice' ? '/api/voice/providers/delete' : '/api/runtime/providers/delete', { method: 'POST', body: { id } });
    toast('已删除提供方', 'ok');
    if (kind === 'voice') await Promise.all([loadVoiceProviders(), loadOverview(true)]);
    else await Promise.all([loadRuntimeProviders(), loadOverview(true)]);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  }
}

/* ------------------------------------------------------- models & vision */
function modelForm() {
  return {
    kind: $('#model-kind').value,
    baseUrl: $('#model-base').value.trim(),
    model: $('#model-name').value.trim(),
    reasoningEffort: $('#model-effort').value,
    contextWindow: $('#model-ctx').value.trim(),
    maxTokens: $('#model-max').value.trim(),
  };
}

function modelKindHelp() {
  const kind = ((state.modelAccess?.model?.kinds) || []).find((i) => i.id === $('#model-kind').value);
  $('#model-base').placeholder = kind ? kind.defaultBaseUrl : '';
  const tipBtn = $('#model-base-tip');
  if (tipBtn && kind) tipBtn.dataset.tip = `${kind.help || ''} 留空默认使用 ${kind.defaultBaseUrl}`;
  if (kind && kind.efforts) {
    const select = $('#model-effort');
    const current = select.value;
    select.innerHTML = '<option value="">跟随服务默认</option>' + kind.efforts.map((i) => `<option value="${esc(i.id)}">${esc(i.label)}</option>`).join('');
    select.value = kind.efforts.some((i) => i.id === current) ? current : '';
  }
}

function applyModelAccessView(data) {
  if (!data) return;
  const model = data.model || {};
  const select = $('#model-kind');
  if (select) {
    select.innerHTML = (model.kinds || []).map((k) => `<option value="${esc(k.id)}">${esc(k.label)}</option>`).join('');
    if (!state.dirty.model) {
      select.value = model.kind || ((model.kinds || [])[0] || {}).id || '';
      $('#model-base').value = model.baseUrl || '';
      $('#model-name').value = model.model || '';
      $('#model-effort').value = model.reasoningEffort || '';
      $('#model-ctx').value = model.contextWindow || '';
      $('#model-max').value = model.maxTokens || '';
      if (model.contextWindow || model.maxTokens) $('#model-adv-details').open = true;
      $('#model-clear-key').checked = false;
      $('#model-key').value = '';
      state.dirty.model = false;
    }
    modelKindHelp();
  }
  const keyEl = $('#model-key');
  if (keyEl) keyEl.placeholder = model.keySet ? '已保存，留空不修改' : '填写 API Key';
  $('#model-clear-wrap')?.classList.toggle('hidden', !model.keySet);

  const running = data.runningModel;
  const label = model.configured ? `${model.kindLabel || model.kind} / ${model.model}` : '';
  const live = Boolean(running && model.configured && running.provider === model.provider && running.model === model.model);
  const chipEl = $('#model-access-chip');
  if (chipEl) {
    if (!model.configured) {
      chipEl.className = 'chip warn'; chipEl.textContent = '未配置';
      setNotice($('#model-access-status'), 'warn', '尚未配置对话模型，填好参数并保存后才能聊天。');
    } else if (!model.keySet) {
      chipEl.className = 'chip warn'; chipEl.textContent = '缺密钥';
      setNotice($('#model-access-status'), 'warn', `已选 ${label}，请填入 API Key。`);
    } else if (!data.hostUp) {
      chipEl.className = 'chip grey'; chipEl.textContent = '核心离线';
      setNotice($('#model-access-status'), '', '');
    } else if (!live) {
      chipEl.className = 'chip warn'; chipEl.textContent = '待重启';
      setNotice($('#model-access-status'), 'warn', `当前运行旧模型，重启或重新保存将切换至 ${label}。`);
    } else {
      chipEl.className = 'chip green'; chipEl.textContent = '已生效';
      setNotice($('#model-access-status'), '', '');
    }
  }
  const mark = $('#nav-model-em');
  if (mark) {
    mark.textContent = model.configured && model.keySet ? '' : '!';
    mark.className = 'bad';
  }
}

async function loadModelAccess(force = false, opts = {}) {
  if (!force && state.dirty.model) return;
  return dedupedLoad('model', async () => {
    state.loading.model = true;
    try {
      const data = await api('/api/model');
      state.modelAccess = data;
      state.fetchedAt.model = Date.now();
      state.swrStalePages.delete('model');
      swrWrite('model', data);
      applyModelAccessView(data);
      clearPageSkeleton('model');
      state.renderedPages.add('model');
      if (state.page === 'model') renderTopbarControls();
    } catch (err) {
      if (!opts.quiet) setNotice($('#model-message'), 'bad', '读取失败：' + err.message);
    } finally {
      state.loading.model = false;
    }
  }, { force });
}

async function fetchModelList() {
  const btn = $('#model-list-btn');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '拉取中…';
  try {
    const res = await api('/api/model/list', { method: 'POST', body: { ...modelForm(), apiKey: $('#model-key').value.trim() } });
    if (!res.ok) { toast('拉取失败：' + (res.error || '无可用模型'), 'bad'); return; }
    $('#model-datalist').innerHTML = res.models.map((n) => `<option value="${esc(n)}"></option>`).join('');
    toast(`已拉取 ${res.models.length} 个模型`, 'ok');
    if (!$('#model-name').value && res.models.length === 1) $('#model-name').value = res.models[0];
  } catch (err) {
    toast('拉取失败：' + err.message, 'bad');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function testModelConnection() {
  const form = modelForm();
  if (!form.model) { toast('先填写模型名称', 'warn'); return; }
  setNotice($('#model-message'), '', '正在测试连接…');
  try {
    const res = await api('/api/model/test', { method: 'POST', body: { ...form, apiKey: $('#model-key').value.trim() } });
    const r = res.result || {};
    if (r.ok) {
      setNotice($('#model-message'), 'ok', `连接成功 (${r.latencyMs} ms)${r.reply ? `：${r.reply}` : ''}`);
      toast('连接测试通过', 'ok');
    } else {
      setNotice($('#model-message'), 'bad', `连接失败：${r.error || `HTTP ${r.status}`}`);
    }
  } catch (err) {
    setNotice($('#model-message'), 'bad', '连接失败：' + err.message);
  }
}

async function saveModelAccess() {
  const form = modelForm();
  if (!form.model) { toast('先填写模型名称', 'warn'); return; }
  const body = { model: form };
  const key = $('#model-key').value.trim();
  if (key) body.apiKey = key;
  if ($('#model-clear-key').checked) body.clearKey = true;
  state.busy.save = true;
  renderTopbarControls();
  try {
    const res = await api('/api/model', { method: 'PUT', body });
    state.dirty.model = false;
    if (res.warning) toast(res.warning, 'warn');
    if (res.restartJob) {
      const job = await api(`/api/jobs/${res.restartJob}`);
      await openJob(job.job, { task: { kind: 'core', label: '应用新模型并重启核心' } });
    } else {
      toast('模型配置已保存', 'ok');
    }
    await loadModelAccess(true);
  } catch (err) {
    toast('保存失败：' + err.message, 'bad');
  } finally {
    state.busy.save = false;
    renderTopbarControls();
  }
}

function setVisionModeUI(mode) {
  const next = ['local', 'api', 'off'].includes(mode) ? mode : 'local';
  $('#vision-mode').value = next;
  $$('#vision-mode-seg [data-vision-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.visionMode === next);
  });
  $('#vision-panel-local')?.classList.toggle('hidden', next !== 'local');
  $('#vision-panel-api')?.classList.toggle('hidden', next !== 'api');
  $('#vision-panel-off')?.classList.toggle('hidden', next !== 'off');
}

function renderVision(data) {
  const cfg = data?.config || {};
  const mode = cfg.mode || 'local';
  const apiCfg = cfg.api || {};
  const localCfg = cfg.local || {};
  setVisionModeUI(mode);
  $('#vision-api-kind').value = apiCfg.kind || 'openai-compatible';
  $('#vision-api-base').value = apiCfg.baseUrl || '';
  $('#vision-api-model').value = apiCfg.model || '';
  $('#vision-api-key').value = '';
  $('#vision-api-key').placeholder = data?.keySet ? '已保存，留空沿用' : '填写视觉 API Key';
  $('#vision-clear-key').checked = false;
  if ($('#vision-local-protocol')) $('#vision-local-protocol').value = localCfg.protocol || 'ollama';
  $('#vision-local-base').value = localCfg.baseUrl || '';
  $('#vision-local-model').value = localCfg.model || '';
  $('#vision-local-keepalive').value = localCfg.keepAlive || '45s';
  $('#vision-local-models').innerHTML = (data?.localModels || []).map((n) => `<option value="${esc(n)}"></option>`).join('');
  $('#vision-local-note').textContent = data?.localModels?.length ? `可用本地模型：${data.localModels.join(' · ')}` : '未检测到 Ollama 本地模型（也可选择上方通用本地算力提供方）。';
  state.dirty.vision = false;
  if (state.page === 'vision') renderTopbarControls();
}

async function loadVision(force = false, opts = {}) {
  if (!force && state.dirty.vision) return;
  return dedupedLoad('vision', async () => {
    state.loading.vision = true;
    try {
      const data = await api('/api/vision' + (force ? '?fresh=1' : ''));
      state.vision = data;
      state.fetchedAt.vision = Date.now();
      state.swrStalePages.delete('vision');
      swrWrite('vision', data);
      renderVision(data);
      clearPageSkeleton('vision');
      state.renderedPages.add('vision');
    } catch (err) {
      if (!opts.quiet) setNotice($('#vision-message'), 'bad', '读取视觉配置失败：' + err.message);
    } finally {
      state.loading.vision = false;
    }
  }, { force });
}

async function saveVision() {
  state.busy.save = true;
  renderTopbarControls();
  try {
    const body = {
      config: {
        mode: $('#vision-mode').value,
        api: { kind: $('#vision-api-kind').value, baseUrl: $('#vision-api-base').value.trim(), model: $('#vision-api-model').value.trim() },
        local: {
          protocol: $('#vision-local-protocol')?.value || 'ollama',
          baseUrl: $('#vision-local-base').value.trim(),
          model: $('#vision-local-model').value.trim(),
          keepAlive: $('#vision-local-keepalive').value.trim(),
        },
      },
      expectedMtimeNs: state.vision?.mtimeNs,
      clearKey: $('#vision-clear-key').checked,
    };
    const key = $('#vision-api-key').value.trim();
    if (key) body.apiKey = key;
    const res = await api('/api/vision', { method: 'PUT', body });
    state.dirty.vision = false;
    state.vision = { ...(state.vision || {}), ...res, config: res.config };
    setNotice($('#vision-message'), 'ok', '视觉配置已保存（本地视觉需重启核心生效）。');
    toast('视觉配置已保存', 'ok');
    await loadVision(true);
  } catch (err) {
    setNotice($('#vision-message'), 'bad', '保存失败：' + err.message);
    toast('保存失败', 'bad');
  } finally {
    state.busy.save = false;
    renderTopbarControls();
  }
}

async function testVision() {
  const mode = $('#vision-mode').value;
  if (mode === 'off') { toast('视觉能力当前已关闭', 'warn'); return; }
  const out = $('#vision-test-result');
  out.textContent = '测试中…';
  try {
    const res = await api('/api/vision/test', {
      method: 'POST',
      body: {
        mode,
        api: { kind: $('#vision-api-kind').value, baseUrl: $('#vision-api-base').value.trim(), model: $('#vision-api-model').value.trim() },
        local: {
          protocol: $('#vision-local-protocol')?.value || 'ollama',
          baseUrl: $('#vision-local-base').value.trim(),
          model: $('#vision-local-model').value.trim(),
          keepAlive: $('#vision-local-keepalive').value.trim(),
        },
      },
    });
    out.textContent = `成功 · ${res.provider || mode} / ${res.model} / ${res.elapsedMs}ms\n\n${res.text || '(空回复)'}`;
    toast('视觉测试成功', 'ok');
  } catch (err) {
    out.textContent = '测试失败：' + err.message;
    toast('视觉测试失败', 'bad');
  }
}

function renderLocalModels(snapshot) {
  const runtime = $('#model-runtime');
  const list = $('#model-list');
  const chipEl = $('#model-runtime-chip');
  if (!runtime || !list) return;
  const data = snapshot || {};
  const installed = Boolean(data.installed);
  const running = Boolean(data.running);
  if (chipEl) {
    chipEl.className = 'chip ' + (!installed ? 'grey' : running ? 'green' : 'warn');
    chipEl.textContent = !installed ? '未安装' : running ? '运行中' : '未启动';
  }
  if (!installed) {
    runtime.innerHTML = '<div class="model-runtime-empty">未检测到 Ollama 运行时。</div>';
    list.innerHTML = '<div class="plugin-empty">暂无本地模型。</div>';
    $('#model-count').textContent = '0 个模型';
    return;
  }
  const loaded = data.loaded || [];
  runtime.innerHTML = `<div class="model-runtime-head">
    <div><strong>Ollama</strong>${chip(running ? '运行中' : '未启动', running ? 'green' : 'warn')}<span class="mono small">v${esc(data.version || '?')}</span></div>
    <span class="mono small">${esc(data.endpoint || 'http://127.0.0.1:11434')}</span>
  </div>
  <div class="model-runtime-meta"><span class="mono">${esc(data.path || '')}</span><span>${loaded.length ? `${loaded.length} 个模型驻留显存` : '当前无模型驻留显存'}</span></div>`;
  const models = data.models || [];
  list.innerHTML = models.length
    ? models.map((item) => {
      const resident = loaded.find((e) => e.name === item.name);
      const disk = Math.round((Number(item.size) || 0) / 1048576);
      const vram = resident ? Math.round((Number(resident.sizeVRAM) || 0) / 1048576) : 0;
      return pluginRow({
        icon: 'i-chip',
        title: item.name,
        status: resident ? '驻留显存' : '未驻留',
        tone: resident ? 'green' : 'grey',
        description: `磁盘 ${fmtMB(disk)}${vram ? ` · 显存 ${fmtMB(vram)}` : ''}`,
        meta: `<span class="mono">${esc(fmtDateTime(item.modifiedAt))}</span>`,
        actions: resident ? `<button type="button" class="btn ghost sm" data-model-unload="${esc(item.name)}">卸载显存</button>` : '',
      });
    }).join('')
    : '<div class="plugin-empty">尚未安装模型。</div>';
  $('#model-count').textContent = `${models.length} 个模型 · ${loaded.length} 驻留`;
}

async function loadLocalModels(force = false) {
  return dedupedLoad('localModels', async () => {
    state.loading.models = true;
    try {
      const data = await api('/api/localmodels' + (force ? '?fresh=1' : ''));
      state.models = data;
      swrWrite('models', data);
      renderLocalModels(data);
    } catch (err) {
      const rt = $('#model-runtime');
      if (rt) rt.innerHTML = `<div class="model-runtime-empty bad">读取失败：${esc(err.message)}</div>`;
    } finally {
      state.loading.models = false;
    }
  }, { force });
}

async function unloadLocalModel(model) {
  const res = await confirmDialog({
    title: '卸载显存模型',
    body: `将从显存卸载 <b class="mono">${esc(model)}</b>（不删除磁盘文件）。`,
    confirmText: '卸载',
    danger: true,
  });
  if (!res.ok) return;
  try {
    await api('/api/localmodels/unload', { method: 'POST', body: { model, confirm: 'UNLOAD' } });
    toast(`已卸载 ${model}`, 'ok');
    await loadLocalModels(true);
  } catch (err) {
    toast('卸载失败：' + err.message, 'bad');
  }
}

/* -------------------------------------------------------- plugins & data */
function pluginRow({ icon, title, version, status, tone, description, meta, extra, actions }) {
  return `<div class="plugin-item">
    <span class="plugin-icon"><svg class="icon" aria-hidden="true"><use href="#${esc(icon)}"></use></svg></span>
    <div class="plugin-main">
      <div class="plugin-title"><strong>${esc(title)}</strong>${version ? `<span class="plugin-ver">v${esc(version)}</span>` : ''}${status ? chip(status, tone) : ''}</div>
      ${description ? `<div class="plugin-desc">${esc(description)}</div>` : ''}
      ${meta ? `<div class="plugin-meta">${meta}</div>` : ''}
      ${extra || ''}
    </div>
    <div class="plugin-actions">${actions || ''}</div>
  </div>`;
}

function pluginActions(item) {
  const actions = [];
  if (state.pluginConfigs?.[item.name]) {
    actions.push(`<button type="button" class="btn ghost sm" data-plugin-config="${esc(item.name)}">配置</button>`);
  }
  if (item.kind === 'bot-plugin') {
    actions.push(`<button type="button" class="btn ghost sm" data-plugin-toggle="${esc(item.name)}" data-plugin-enabled="${item.enabled ? '1' : '0'}">${item.enabled ? '停用' : '启用'}</button>`);
  }
  return actions.join('');
}

function renderPlugins() {
  const data = state.plugins;
  if (!data) return;

  const qqCaps = state.overview?.capabilities?.qq || {};
  const qqList = $('#qq-plugin-list');
  if (qqList) {
    setHtml(qqList, (data.qq || []).length
      ? data.qq.map((item) => pluginRow({
        icon: 'i-qq',
        title: item.title || item.name,
        version: item.version,
        status: qqCaps.snowlumaUp ? '运行中' : '离线',
        tone: qqCaps.snowlumaUp ? 'green' : 'grey',
        description: item.description,
        meta: `<span class="mono">${esc(item.path)}</span>`,
      })).join('')
      : '<div class="plugin-empty">未检测到 SnowLuma。</div>');
  }
  const qqCount = $('#qq-plugin-count');
  if (qqCount) {
    qqCount.className = 'chip ' + (qqCaps.snowlumaUp ? 'green' : 'grey');
    qqCount.textContent = qqCaps.snowlumaUp ? '运行中' : '离线';
  }

  const gameRunning = Boolean(state.overview?.capabilities?.stardew?.gameRunning);
  const sdList = $('#sd-mod-list');
  if (sdList) {
    setHtml(sdList, (data.stardew || []).length
      ? data.stardew.map((item) => pluginRow({
        icon: 'i-sprout',
        title: item.name,
        version: item.version,
        status: item.enabled ? '启用' : '禁用',
        tone: item.enabled ? 'green' : 'grey',
        description: item.description,
        meta: `<span>${esc(item.author || '未知作者')}</span><span class="mono">${esc(item.uniqueId || item.folder)}</span>`,
        actions: item.canToggle ? `<button type="button" class="btn ghost sm" data-mod-folder="${esc(item.folder)}" data-mod-enabled="${item.enabled ? '1' : '0'}" ${gameRunning ? 'disabled' : ''}>${item.enabled ? '停用' : '启用'}</button>` : '',
      })).join('')
      : '<div class="plugin-empty">未检测到星露谷 Mod。</div>');
  }
  const sdCount = $('#sd-mod-count');
  if (sdCount) sdCount.textContent = `${data.counts?.stardewEnabled ?? 0} 启用 · ${data.counts?.stardewDisabled ?? 0} 禁用`;
}

/* ------------------------------------------- extensions center & prefs */
async function loadExtensions(force = false, opts = {}) {
  return dedupedLoad('extensions', async () => {
    state.loading.extensions = true;
    try {
      const [data] = await Promise.all([api('/api/extensions' + (force ? '?fresh=1' : '')), loadPluginConfigs()]);
      state.extensionsData = data;
      state.fetchedAt.extensions = Date.now();
      state.swrStalePages.delete('extensions');
      swrWrite('extensions', data);
      renderExtensions();
      renderSidebarFavorites(data);
      clearPageSkeleton('extensions');
      state.renderedPages.add('extensions');
    } catch (err) {
      if (!opts.quiet) toast('加载扩展中心失败：' + err.message, 'bad');
    } finally {
      state.loading.extensions = false;
    }
  }, { force });
}

function renderExtensions() {
  const data = state.extensionsData;
  const list = $('#ext-list');
  if (!data || !list) return;
  const cat = state.extCat || 'all';
  const items = (data.extensions || []).filter((e) => cat === 'all' || e.category === cat);
  const catLabel = { channel: '渠道', capability: '能力', persona: '记忆与人格' };

  setHtml(list, items.length ? items.map((ext) => {
    const enabled = ext.enabled !== false;
    const isFav = Boolean(ext.favorite);
    const hasAlias = Boolean(ext.alias && ext.alias !== ext.title);
    const viewPage = ext.page || (ext.view && ext.view !== 'plugin-config' ? ext.view : '') || EXT_PAGE_MAP[ext.id] || '';
    const cfgId = ext.pluginConfigId || ext.configId || '';
    const canOpen = Boolean(viewPage || cfgId);
    return `<article class="card ext-card${enabled ? '' : ' is-disabled'}" data-ext-id="${esc(ext.id)}">
      <div class="ext-card-top">
        <div class="ext-card-id">
          <span class="plugin-icon"><svg class="icon" aria-hidden="true"><use href="#${esc(ext.icon || 'i-plug')}"></use></svg></span>
          <div>
            <h3>${esc(ext.title)}${hasAlias ? ` <span class="muted small">(${esc(ext.alias)})</span>` : ''}</h3>
            <div class="ext-card-badges">
              ${chip(catLabel[ext.category] || ext.category, 'grey')}
              ${chip(enabled ? '已启用' : '已停用', enabled ? 'green' : 'grey')}
            </div>
          </div>
        </div>
        <div class="ext-card-tools">
          <button type="button" class="btn ghost icon-btn ext-star${isFav ? ' is-fav' : ''}" data-ext-fav="${esc(ext.id)}" title="${isFav ? '从左侧常用移除' : '置顶到左侧常用'}" aria-label="收藏到常用">
            <svg class="icon" aria-hidden="true"><use href="#${isFav ? 'i-star-fill' : 'i-star'}"></use></svg>
          </button>
          <button type="button" class="btn ghost icon-btn" data-ext-alias="${esc(ext.id)}" title="设置左侧备注名" aria-label="备注名">
            <svg class="icon" aria-hidden="true"><use href="#i-edit"></use></svg>
          </button>
        </div>
      </div>
      <p class="ext-card-desc">${esc(ext.description || '')}</p>
      <div class="ext-card-foot">
        <label class="switch-label">
          <input type="checkbox" data-ext-toggle="${esc(ext.id)}" ${enabled ? 'checked' : ''} ${ext.removable === false ? 'disabled' : ''}>
          <span class="switch"></span>
          <span>${enabled ? '启用' : '停用'}</span>
        </label>
        <div class="btn-row">
          ${canOpen ? `<button type="button" class="btn ${enabled ? 'primary' : 'ghost'} sm" data-open-ext="${esc(ext.id)}">${viewPage ? '打开' : '配置'}</button>` : ''}
        </div>
      </div>
    </article>`;
  }).join('') : '<div class="plugin-empty">该分类下暂无扩展。</div>');

  const core = data.corePlugins || [];
  const coreCount = $('#ext-core-count');
  if (coreCount) coreCount.textContent = String(core.length);
  const coreList = $('#ext-core-list');
  if (coreList) {
    setHtml(coreList, core.length ? core.map((item) => pluginRow({
      icon: 'i-chip',
      title: item.title || item.name,
      version: item.version,
      status: item.role === 'core' ? '内核组件' : '内置连接器',
      tone: 'green',
      description: item.description,
      meta: `<span class="mono">${esc(item.name)}</span>`,
      actions: '<span class="muted small">系统内置 · 不可停用</span>',
    })).join('') : '<div class="plugin-empty">未检测到内核组件。</div>');
  }
}

async function toggleExtension(extId, enabled) {
  try {
    state.dashboard = null;
    const snap = await api('/api/extensions/toggle', { method: 'POST', body: { id: extId, enabled } });
    state.extensionsData = snap;
    if (state.overview) state.overview.extensions = snap;
    state.dashboard = await api('/api/dashboard?fresh=1').catch(() => state.dashboard);
    renderExtensions();
    renderSidebarFavorites(snap);
    renderTopbarControls();
    const ext = (snap.extensions || []).find((e) => e.id === extId);
    toast(`${ext?.title || extId} 已${enabled ? '启用' : '停用'}`, 'ok');
    loadOverview(true).catch(() => {});
  } catch (err) {
    toast('切换扩展失败：' + err.message, 'bad');
    await loadExtensions(true);
  }
}

async function openExtension(extId) {
  const exts = state.extensionsData?.extensions || state.overview?.extensions?.extensions || [];
  const ext = exts.find((e) => e.id === extId);
  const page = ext?.page || (ext?.view && ext.view !== 'plugin-config' ? ext.view : '') || EXT_PAGE_MAP[extId];
  if (page) {
    await switchPage(page);
    return;
  }
  const cfgId = ext?.pluginConfigId || ext?.configId || (extId.startsWith('ext-') ? `dsh-${extId.slice(4)}` : '');
  if (!state.pluginConfigs || !Object.keys(state.pluginConfigs).length) {
    await loadPluginConfigs();
  }
  if (cfgId && state.pluginConfigs?.[cfgId]) {
    openPluginConfig(cfgId);
    return;
  }
  await switchPage('extensions');
  toast('该扩展暂无独立配置项', 'warn');
}

async function toggleExtFavorite(extId) {
  const curPrefs = state.extensionsData?.prefs || state.overview?.extensions?.prefs || { favorites: [], aliases: {} };
  const favs = new Set(curPrefs.favorites || []);
  const adding = !favs.has(extId);
  if (adding) favs.add(extId);
  else favs.delete(extId);
  try {
    const prefs = await api('/api/ui-prefs', { method: 'PUT', body: { favorites: Array.from(favs) } });
    if (state.extensionsData) {
      state.extensionsData.prefs = { favorites: prefs.favorites, aliases: prefs.aliases };
      for (const e of state.extensionsData.extensions || []) e.favorite = prefs.favorites.includes(e.id);
    }
    if (state.overview?.extensions) {
      state.overview.extensions.prefs = { favorites: prefs.favorites, aliases: prefs.aliases };
      for (const e of state.overview.extensions.extensions || []) e.favorite = prefs.favorites.includes(e.id);
    }
    renderSidebarFavorites(state.extensionsData || state.overview?.extensions);
    renderExtensions();
    renderTopbarControls();
    toast(adding ? '已置顶到左侧常用' : '已从常用移除', 'ok');
  } catch (err) {
    toast('保存常用失败：' + err.message, 'bad');
  }
}

function openAliasModal(extId) {
  state.aliasModalExtId = extId;
  const exts = state.extensionsData?.extensions || state.overview?.extensions?.extensions || [];
  const ext = exts.find((e) => e.id === extId);
  $('#alias-modal-title').textContent = `设置备注名 · ${ext?.title || extId}`;
  $('#alias-input').value = ext?.alias || '';
  $('#alias-modal').classList.remove('hidden');
  modalFocusIn($('#alias-modal'));
}

function closeAliasModal() {
  $('#alias-modal').classList.add('hidden');
  modalFocusOut($('#alias-modal'));
  state.aliasModalExtId = null;
}

async function saveAliasModal() {
  const extId = state.aliasModalExtId;
  if (!extId) return;
  const curAliases = { ...(state.extensionsData?.prefs?.aliases || state.overview?.extensions?.prefs?.aliases || {}) };
  const val = $('#alias-input').value.trim();
  if (val) curAliases[extId] = val;
  else delete curAliases[extId];
  const btn = $('#alias-save');
  btn.disabled = true;
  try {
    const prefs = await api('/api/ui-prefs', { method: 'PUT', body: { aliases: curAliases } });
    for (const box of [state.extensionsData, state.overview?.extensions]) {
      if (!box) continue;
      box.prefs = { favorites: prefs.favorites, aliases: prefs.aliases };
      for (const e of box.extensions || []) {
        e.alias = prefs.aliases[e.id] || '';
        e.displayName = e.alias || e.title;
      }
    }
    renderSidebarFavorites(state.extensionsData || state.overview?.extensions);
    renderExtensions();
    closeAliasModal();
    toast('已更新备注名', 'ok');
  } catch (err) {
    toast('保存备注名失败：' + err.message, 'bad');
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------- stickers */
async function loadStickers(force = false, opts = {}) {
  return dedupedLoad('stickers', async () => {
    state.loading.stickers = true;
    try {
      const data = await api('/api/stickers' + (force ? '?fresh=1' : ''));
      state.stickersData = data;
      state.fetchedAt.stickers = Date.now();
      state.swrStalePages.delete('stickers');
      swrWrite('stickers', data);
      renderStickers();
      clearPageSkeleton('stickers');
      state.renderedPages.add('stickers');
      if (state.page === 'stickers') renderTopbarControls();
    } catch (err) {
      if (!opts.quiet) toast('加载表情包库失败：' + err.message, 'bad');
    } finally {
      state.loading.stickers = false;
    }
  }, { force });
}

function renderStickers() {
  const grid = $('#sticker-grid');
  const data = state.stickersData;
  if (!grid || !data) return;
  const src = state.stickerSrc || 'all';
  const kw = (state.stickerSearch || '').trim().toLowerCase();
  const srcLabel = { file: '本地导入', market: 'QQ 收藏', stolen: '自动偷图' };
  const items = (data.items || []).filter((item) => {
    if (src !== 'all' && item.source !== src) return false;
    if (!kw) return true;
    const hay = `${item.name || ''} ${item.desc || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
    return hay.includes(kw);
  });

  setHtml(grid, items.length ? items.map((item) => {
    const imgUrl = `/api/stickers/image?id=${encodeURIComponent(item.id)}&token=${encodeURIComponent(TOKEN)}`;
    const tags = (item.tags || []).map((t) => `<span class="sticker-tag">${esc(t)}</span>`).join('');
    return `<article class="card sticker-card" data-sticker-open="${esc(item.id)}" tabindex="0" role="button" aria-label="编辑表情包 ${esc(item.name || item.id)}">
      <div class="sticker-thumb"><img src="${esc(imgUrl)}" alt="${esc(item.desc || item.name || '表情包')}" loading="lazy"></div>
      <div class="sticker-meta">
        <div class="sticker-head">
          <span class="chip grey">${esc(srcLabel[item.source] || item.source)}</span>
          <span class="mono small muted" title="${esc(item.name || '')}">${esc(item.name || '')}</span>
        </div>
        <div class="sticker-tags">${tags || '<span class="muted small">无标签 · 点击标注</span>'}</div>
        ${item.desc ? `<div class="sticker-desc">${esc(item.desc)}</div>` : ''}
      </div>
    </article>`;
  }).join('') : '<div class="plugin-empty">暂无匹配的表情包，可点击右上「上传图片」或「重扫目录」。</div>');
}

function openStickerModal(stickerId) {
  const item = (state.stickersData?.items || []).find((i) => i.id === stickerId);
  if (!item) return;
  state.stickerModalId = stickerId;
  $('#sticker-modal-img').src = `/api/stickers/image?id=${encodeURIComponent(stickerId)}&token=${encodeURIComponent(TOKEN)}`;
  $('#sticker-modal-tags').value = (item.tags || []).join(' ');
  $('#sticker-modal-desc').value = item.desc || '';
  setNotice($('#sticker-modal-msg'), '', '');
  $('#sticker-modal').classList.remove('hidden');
  modalFocusIn($('#sticker-modal'));
}

function closeStickerModal() {
  $('#sticker-modal').classList.add('hidden');
  modalFocusOut($('#sticker-modal'));
  state.stickerModalId = null;
}

async function saveStickerModal() {
  const id = state.stickerModalId;
  if (!id) return;
  const btn = $('#sticker-modal-save');
  btn.disabled = true;
  try {
    await api('/api/stickers/item', {
      method: 'PUT',
      body: { id, tags: $('#sticker-modal-tags').value.trim(), desc: $('#sticker-modal-desc').value.trim() },
    });
    toast('表情包标签已保存', 'ok');
    closeStickerModal();
    await Promise.all([loadStickers(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#sticker-modal-msg'), 'bad', err.message);
  } finally {
    btn.disabled = false;
  }
}

async function autoTagSticker() {
  const id = state.stickerModalId;
  if (!id) return;
  const btn = $('#sticker-modal-autotag');
  btn.disabled = true;
  const prevHtml = btn.innerHTML;
  btn.innerHTML = '<span>识别中…</span>';
  setNotice($('#sticker-modal-msg'), '', '正在调用视觉模型识别…');
  try {
    const res = await api('/api/stickers/auto-tag', { method: 'POST', body: { id } });
    const item = res.item || {};
    $('#sticker-modal-tags').value = (item.tags || []).join(' ');
    $('#sticker-modal-desc').value = item.desc || '';
    setNotice($('#sticker-modal-msg'), 'ok', `已识别（${res.visionModel || 'vision'} · ${res.elapsedMs || '?'}ms）并保存`);
    toast('AI 识别打标签完成', 'ok');
    await loadStickers(true);
  } catch (err) {
    setNotice($('#sticker-modal-msg'), 'bad', '识别失败：' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = prevHtml;
  }
}

async function deleteStickerModal() {
  const id = state.stickerModalId;
  if (!id) return;
  const r = await confirmDialog({ title: '删除表情包', body: '将从表情包索引移除，本地导入文件会同步删除。', confirmText: '删除', danger: true });
  if (!r.ok) return;
  try {
    await api('/api/stickers/delete', { method: 'POST', body: { id } });
    toast('已删除表情包', 'ok');
    closeStickerModal();
    await Promise.all([loadStickers(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#sticker-modal-msg'), 'bad', err.message);
  }
}

async function handleStickerUpload(file) {
  if (!file) return;
  if (file.size > 4 * 1024 * 1024) { toast('图片大小不能超过 4MB', 'warn'); return; }
  const b64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
  try {
    await api('/api/stickers/upload', { method: 'POST', body: { filename: file.name, contentBase64: b64 } });
    toast(`已上传 ${file.name}`, 'ok');
    await Promise.all([loadStickers(true), loadOverview(true)]);
  } catch (err) {
    toast('上传失败：' + err.message, 'bad');
  }
}

async function syncQQStickers() {
  try {
    const res = await api('/api/stickers/sync', { method: 'POST', body: {} });
    toast(`同步完成：共 ${res.count ?? '?'} 张`, 'ok');
    await Promise.all([loadStickers(true), loadOverview(true)]);
  } catch (err) {
    toast(err.message, 'warn');
  }
}

async function rescanStickers() {
  try {
    const res = await api('/api/stickers/rescan', { method: 'POST', body: {} });
    toast(`重扫完成：${res.count ?? '?'} 张`, 'ok');
    await Promise.all([loadStickers(true), loadOverview(true)]);
  } catch (err) {
    toast('重扫失败：' + err.message, 'bad');
  }
}

/* --------------------------------------------------------- relationship */
async function loadRelationship(force = false, opts = {}) {
  return dedupedLoad('relationship', async () => {
    state.loading.relationship = true;
    try {
      const data = await api('/api/relationship');
      state.relationshipData = data;
      state.fetchedAt.relationship = Date.now();
      state.swrStalePages.delete('relationship');
      swrWrite('relationship', data);
      renderRelationshipPage();
      clearPageSkeleton('relationship');
      state.renderedPages.add('relationship');
    } catch (err) {
      if (!opts.quiet) {
        const body = $('#rel-ext-body');
        if (body) setHtml(body, `<div class="plugin-empty bad">读取关系状态失败：${esc(err.message)}</div>`);
      }
    } finally {
      state.loading.relationship = false;
    }
  }, { force });
}

function renderRelationshipPage() {
  const rel = state.relationshipData;
  const body = $('#rel-ext-body');
  const reasonsBox = $('#rel-ext-reasons');
  const lvlChip = $('#rel-ext-level');
  if (!rel || !body) return;
  if (lvlChip) {
    lvlChip.className = 'chip ' + (rel.mood === 'sulking' ? 'warn' : rel.exists ? 'green' : 'grey');
    lvlChip.textContent = rel.exists ? `L${rel.level ?? '?'} · ${rel.mood === 'sulking' ? '生闷气' : (rel.mood || '正常')}` : '暂无存档';
  }
  const exps = Array.isArray(rel.experiences) ? rel.experiences : [];
  setHtml(body, `
    <div class="rel-stats">
      <div class="rel-stat"><b>${fmtNumber(rel.score)}</b><span>好感度 / 100</span></div>
      <div class="rel-stat"><b>${fmtNumber(rel.turnsTotal)}</b><span>累计互动轮次</span></div>
      <div class="rel-stat"><b>${exps.length}</b><span>共同经历</span></div>
    </div>
    ${exps.length ? `<div class="rel-exps">${exps.slice(-12).map((e) => `<span class="chip grey">${esc(typeof e === 'string' ? e : (e.title || e.summary || JSON.stringify(e)))}</span>`).join('')}</div>` : '<div class="muted small">还没有解锁共同经历。</div>'}
  `);
  if (reasonsBox) {
    const reasons = (rel.recentReasons || []).slice(-10).reverse();
    setHtml(reasonsBox, reasons.length ? reasons.map((r) => pluginRow({
      icon: 'i-heart',
      title: typeof r === 'string' ? r : (r.reason || r.note || '互动变动'),
      status: r?.delta !== undefined ? `${r.delta >= 0 ? '+' : ''}${r.delta}` : '',
      tone: (r?.delta ?? 0) >= 0 ? 'green' : 'warn',
      meta: r?.at ? `<span class="mono">${esc(fmtDateTime(r.at))}</span>` : '',
    })).join('') : '<div class="plugin-empty">暂无好感变动记录。</div>');
  }
}

/* ---------------------------------------------------------- built-in chat */
function stopChatPoll() {
  if (state.chatPollTimer) {
    clearTimeout(state.chatPollTimer);
    state.chatPollTimer = null;
  }
}

function scheduleChatPoll() {
  stopChatPoll();
  if (state.page === 'chat' && state.chat?.activeTurn) {
    state.chatPollTimer = setTimeout(() => loadChat(true), 650);
  }
}

function renderToolCallsHtml(calls) {
  if (!Array.isArray(calls) || !calls.length) return '';
  const statusMap = {
    running: ['执行中…', 'blue'],
    waiting_approval: ['等待批准', 'warn'],
    done: ['已完成', 'green'],
    denied: ['已拦截', 'grey'],
    error: ['失败', 'bad'],
  };
  return `<div class="chat-tools">${calls.map((c) => {
    const [stLabel, tone] = statusMap[c.status] || [c.status || '未知', 'grey'];
    const tierBadge = c.tier === 'approval' ? '需审批' : c.tier === 'forbidden' ? '禁止' : '只读';
    const argsTxt = c.args && Object.keys(c.args).length ? JSON.stringify(c.args, null, 2) : '（无参数）';
    const dur = typeof c.durationMs === 'number' ? ` · ${c.durationMs}ms` : '';
    return `<details class="tool-call-card">
      <summary>
        <span>${esc(c.label || c.name || '工具调用')}${esc(dur)}</span>
        <span class="chip-row"><span class="chip grey">${esc(tierBadge)}</span><span class="chip ${tone}">${esc(stLabel)}</span></span>
      </summary>
      <div class="tool-call-body">
        <div class="muted small">工具名：<span class="mono">${esc(c.name || '')}</span></div>
        <pre>${esc(argsTxt)}</pre>
        ${c.resultSummary ? `<pre>${esc(c.resultSummary)}</pre>` : ''}
      </div>
    </details>`;
  }).join('')}</div>`;
}

async function loadChat(quiet = false) {
  return dedupedLoad('chat', async () => {
    state.loading.chat = true;
    if (!quiet && !state.chat && state.page === 'chat') showPageSkeleton('chat');
    try {
      const prevHost = state.chat?.hostUp;
      const prevPolicy = state.chat?.policy;
      const data = await api('/api/chat/state');
      state.chat = data;
      state.fetchedAt.chat = Date.now();
      state.swrStalePages.delete('chat');
      swrWrite('chat', data);
      renderChat();
      clearPageSkeleton('chat');
      state.renderedPages.add('chat');
      if (state.page === 'chat' && (!quiet || prevHost !== data.hostUp || prevPolicy !== data.policy)) {
        const sel = $('#chat-policy-select');
        if (!sel || document.activeElement !== sel) renderTopbarControls();
      }
      scheduleChatPoll();
    } catch (err) {
      if (!quiet) setNotice($('#chat-banner'), 'bad', '读取对话状态失败：' + err.message);
    } finally {
      state.loading.chat = false;
    }
  });
}

function renderChat() {
  const data = state.chat;
  const box = $('#chat-messages');
  const banner = $('#chat-banner');
  const sendBtn = $('#chat-send-btn');
  if (!data || !box) return;

  if (!data.hostUp) {
    setNotice(banner, 'warn', '陪玩核心当前离线，可浏览历史对话；请在「总览」启动核心后再发送消息。');
  } else if (!data.personaReady) {
    setNotice(banner, 'warn', '当前尚未保存人设，请先在「人格」页完善并保存。');
  } else if (!data.model) {
    setNotice(banner, 'warn', '尚未配置对话模型，请先在「对话模型」页保存可用模型。');
  } else {
    setNotice(banner, '', '');
  }

  const busyTurn = Boolean(data.activeTurn);
  if (sendBtn) sendBtn.disabled = !data.hostUp || state.chatSending || busyTurn;

  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 72;
  const msgs = Array.isArray(data.messages) ? data.messages : [];
  let html = '';

  if (!msgs.length && !data.activeTurn) {
    html = '<div class="plugin-empty">还没有内置对话记录。输入消息开始聊天——支持自动记忆、情绪反馈与工具调用审批。</div>';
  } else {
    html = msgs.map((m) => {
      const isUser = m.role === 'user';
      const who = isUser ? '主人' : '她';
      const timeStr = m.at ? fmtDateTime(m.at) : '';
      const speakBtn = !isUser && m.text ? `<button type="button" class="btn ghost sm" data-chat-speak="${esc(m.id)}" title="用当前语音合成试听这段回复">播报</button>` : '';
      const stickerHtml = m.sticker?.id
        ? `<div class="chat-sticker-wrap"><img class="chat-sticker-img" src="/api/stickers/image?id=${encodeURIComponent(m.sticker.id)}&token=${encodeURIComponent(TOKEN)}" alt="${esc(m.sticker.tag || '表情包')}"></div>`
        : '';
      return `<article class="chat-msg ${isUser ? 'is-user' : 'is-assistant'}">
        <div class="chat-meta"><span>${who}</span>${timeStr ? `<span class="mono">${esc(timeStr)}</span>` : ''}${speakBtn}</div>
        ${!isUser ? renderToolCallsHtml(m.toolCalls) : ''}
        <div class="chat-bubble">${esc(m.text || '')}</div>
        ${stickerHtml}
      </article>`;
    }).join('');

    if (data.activeTurn) {
      const t = data.activeTurn;
      const pa = t.pendingApproval;
      const paHtml = pa ? `<div class="approval-card" role="region" aria-label="工具调用审批请求">
        <div class="approval-head">
          <span class="approval-head-title"><span class="chip warn">需确认</span><span>${esc(pa.label || pa.toolName)}</span></span>
          <span class="mono small">${esc(pa.toolName)}</span>
        </div>
        <pre class="approval-args">${esc(JSON.stringify(pa.args || {}, null, 2))}</pre>
        <div class="approval-actions">
          <button type="button" class="btn ghost sm" data-chat-approve="deny" data-approval-id="${esc(pa.id)}">拒绝本次</button>
          <button type="button" class="btn primary sm" data-chat-approve="allow" data-approval-id="${esc(pa.id)}">批准执行</button>
        </div>
      </div>` : `<div class="chat-bubble muted">正在思考并组织回复…</div>`;
      html += `<article class="chat-msg is-assistant">
        <div class="chat-meta"><span>她（处理中…）</span></div>
        ${renderToolCallsHtml(t.toolCalls)}
        ${paHtml}
      </article>`;
    }
  }

  setHtml(box, html);
  if (wasNearBottom || busyTurn || (state.chatScrollPos?.atBottom && state.page === 'chat')) {
    box.scrollTop = box.scrollHeight;
  } else if (state.page === 'chat' && Number.isFinite(state.chatScrollPos?.top)) {
    box.scrollTop = state.chatScrollPos.top;
  }
}

async function sendChatMessage() {
  const input = $('#chat-input');
  const sendBtn = $('#chat-send-btn');
  const text = (input?.value || '').trim();
  if (!text || state.chatSending) return;
  state.chatSending = true;
  if (sendBtn) sendBtn.disabled = true;
  try {
    await api('/api/chat/send', { method: 'POST', body: { text } });
    if (input) input.value = '';
    await loadChat(true);
  } catch (err) {
    setNotice($('#chat-banner'), 'bad', err.message);
    toast(err.message, 'bad');
  } finally {
    state.chatSending = false;
    if (state.chat) renderChat();
  }
}

async function submitChatApproval(id, allow, btn) {
  if (!id) return;
  if (btn) btn.disabled = true;
  try {
    await api('/api/chat/approve', { method: 'POST', body: { id, allow } });
    toast(allow ? '已批准执行该工具' : '已拒绝该工具调用', allow ? 'ok' : 'warn');
    await loadChat(true);
  } catch (err) {
    toast('审批提交失败：' + err.message, 'bad');
    await loadChat(true);
  }
}

async function changeChatPolicy(policy) {
  try {
    const res = await api('/api/chat/policy', { method: 'PUT', body: { policy } });
    if (state.chat) state.chat.policy = res.policy;
    toast(`已切换工具权限：${policy === 'approve' ? '标准审批' : policy === 'readonly' ? '仅只读查询' : '禁用全部工具'}`, 'ok');
  } catch (err) {
    toast('切换失败：' + err.message, 'bad');
    await loadChat(true);
  }
}

async function speakChatText(msgId, btn) {
  const msg = (state.chat?.messages || []).find((m) => m.id === msgId);
  if (!msg?.text) return;
  if (btn) { btn.disabled = true; btn.textContent = '合成中…'; }
  try {
    await api('/api/voice/preview', { method: 'POST', body: { text: msg.text.slice(0, 120) } });
    toast('语音播报完成', 'ok');
  } catch (err) {
    toast('语音播报失败：' + err.message, 'warn');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '播报'; }
  }
}

function skelRowsHtml(count = 3) {
  return Array.from({ length: count }, () => (
    '<div class="cb-skel-row" data-cb-skeleton="1">'
    + '<span class="cb-skel cb-skel-icon"></span>'
    + '<div class="cb-skel-grow">'
    + '<span class="cb-skel cb-skel-bar w45"></span>'
    + '<span class="cb-skel cb-skel-bar sm w75"></span>'
    + '</div>'
    + '<span class="cb-skel cb-skel-chip"></span>'
    + '</div>'
  )).join('');
}

function skelKvHtml(count = 4) {
  return Array.from({ length: count }, () => (
    '<div class="cb-skel-kv" data-cb-skeleton="1">'
    + '<span class="cb-skel cb-skel-bar sm w30"></span>'
    + '<span class="cb-skel cb-skel-bar sm w45"></span>'
    + '</div>'
  )).join('');
}

function clearPageSkeleton(page) {
  const sec = document.getElementById(`page-${page}`);
  if (!sec) return;
  sec.querySelectorAll('.cb-form-loading').forEach((el) => el.classList.remove('cb-form-loading'));
}

function showPageSkeleton(page) {
  if (page === 'overview' && !state.overview) {
    const grid = $('#dashboard-grid');
    if (grid && grid.dataset.inlineSkeleton !== '1') {
      setHtml(grid,
        '<section class="card widget-card widget-wide cb-skel-card cb-skel-hero" data-cb-skeleton="1">'
        + '<div class="cb-skel-head"><div style="display:flex;align-items:center;gap:14px;flex:1;min-width:0">'
        + '<span class="cb-skel cb-skel-avatar"></span>'
        + '<div class="cb-skel-grow"><span class="cb-skel cb-skel-bar lg w30"></span><span class="cb-skel cb-skel-bar sm w60"></span></div>'
        + '</div><span class="cb-skel cb-skel-btn"></span></div>'
        + '<span class="cb-skel cb-skel-bar sm w45"></span>'
        + '</section>'
        + '<section class="card widget-card cb-skel-card cb-skel-widget" data-cb-skeleton="1">'
        + '<div class="cb-skel-head"><span class="cb-skel cb-skel-bar w30"></span><span class="cb-skel cb-skel-chip"></span></div>'
        + '<span class="cb-skel cb-skel-bar lg w60"></span><span class="cb-skel cb-skel-bar sm w85"></span>'
        + '</section>'
        + '<section class="card widget-card cb-skel-card cb-skel-widget" data-cb-skeleton="1">'
        + '<div class="cb-skel-head"><span class="cb-skel cb-skel-bar w30"></span><span class="cb-skel cb-skel-chip"></span></div>'
        + '<span class="cb-skel cb-skel-bar lg w45"></span><span class="cb-skel cb-skel-bar sm w75"></span>'
        + '</section>'
        + `<section class="card widget-card widget-wide cb-skel-card cb-skel-services" data-cb-skeleton="1">${skelRowsHtml(4)}</section>`
      );
    }
  } else if (page === 'chat' && !state.chat) {
    const box = $('#chat-messages');
    if (box) {
      setHtml(box,
        '<article class="chat-msg is-assistant cb-skel-chat-msg" data-cb-skeleton="1"><span class="cb-skel cb-skel-bar sm w30"></span><span class="cb-skel cb-skel-bubble w260"></span></article>'
        + '<article class="chat-msg is-user cb-skel-chat-msg" data-cb-skeleton="1"><span class="cb-skel cb-skel-bar sm w30"></span><span class="cb-skel cb-skel-bubble w190"></span></article>'
        + '<article class="chat-msg is-assistant cb-skel-chat-msg" data-cb-skeleton="1"><span class="cb-skel cb-skel-bar sm w30"></span><span class="cb-skel cb-skel-bubble w320"></span></article>'
      );
    }
  } else if (page === 'persona' && !state.personasData) {
    const grid = $('#persona-grid');
    if (grid) {
      setHtml(grid, Array.from({ length: 3 }, () => (
        '<article class="persona-item-card cb-skel-persona" data-cb-skeleton="1">'
        + '<div class="cb-skel-head"><span class="cb-skel cb-skel-bar lg w45"></span><span class="cb-skel cb-skel-chip"></span></div>'
        + '<span class="cb-skel cb-skel-bar w85"></span>'
        + '<span class="cb-skel cb-skel-bar sm w60"></span>'
        + '<div class="cb-skel-head" style="margin-top:auto"><span class="cb-skel cb-skel-btn"></span><span class="cb-skel cb-skel-chip"></span></div>'
        + '</article>'
      )).join(''));
    }
  } else if (page === 'model' && !state.modelAccess) {
    $('#page-model .card')?.classList.add('cb-form-loading');
  } else if (page === 'memory' && !state.data) {
    const summary = $('#data-summary');
    if (summary) {
      setHtml(summary, Array.from({ length: 4 }, () => (
        '<div class="data-stat cb-skel-stat" data-cb-skeleton="1"><span class="cb-skel cb-skel-bar lg w45"></span><span class="cb-skel cb-skel-bar sm w60"></span></div>'
      )).join(''));
    }
    const sess = $('#data-session-list');
    if (sess) setHtml(sess, skelRowsHtml(3));
    const mem = $('#data-memory-list');
    if (mem) setHtml(mem, skelRowsHtml(3));
    const bk = $('#data-backup-list');
    if (bk) setHtml(bk, skelRowsHtml(3));
  } else if (page === 'extensions' && !state.extensionsData) {
    const list = $('#ext-list');
    if (list) {
      setHtml(list, Array.from({ length: 6 }, () => (
        '<article class="card ext-card cb-skel-ext" data-cb-skeleton="1">'
        + '<div class="cb-skel-head"><div style="display:flex;gap:10px;flex:1;min-width:0">'
        + '<span class="cb-skel cb-skel-icon"></span>'
        + '<div class="cb-skel-grow"><span class="cb-skel cb-skel-bar w45"></span><span class="cb-skel cb-skel-bar sm w30"></span></div>'
        + '</div><span class="cb-skel cb-skel-chip"></span></div>'
        + '<span class="cb-skel cb-skel-bar w85"></span>'
        + '<div class="cb-skel-head" style="margin-top:auto"><span class="cb-skel cb-skel-bar sm w30"></span><span class="cb-skel cb-skel-btn"></span></div>'
        + '</article>'
      )).join(''));
    }
  } else if (page === 'qq' && !state.qq) {
    const acc = $('#qq-account');
    if (acc) setHtml(acc, '<div class="cb-skel-banner" data-cb-skeleton="1"><span class="cb-skel cb-skel-avatar" style="width:36px;height:36px"></span><div class="cb-skel-grow"><span class="cb-skel cb-skel-bar w45"></span><span class="cb-skel cb-skel-bar sm w60"></span></div></div>');
    const list = $('#qq-plugin-list');
    if (list) setHtml(list, skelRowsHtml(2));
    $$('#page-qq .card')[1]?.classList.add('cb-form-loading');
  } else if (page === 'stardew' && !state.stardew) {
    const bridge = $('#sd-bridge');
    if (bridge) setHtml(bridge, skelKvHtml(4));
    const acts = $('#sd-actions');
    if (acts) setHtml(acts, Array.from({ length: 4 }, () => '<span class="cb-skel cb-skel-action" data-cb-skeleton="1"></span>').join(''));
    const mods = $('#sd-mod-list');
    if (mods) setHtml(mods, skelRowsHtml(3));
    const save = $('#sd-save');
    if (save) setHtml(save, skelKvHtml(3));
  } else if (page === 'douyin' && !state.douyin) {
    const st = $('#douyin-status');
    if (st) setHtml(st, skelKvHtml(4));
  } else if (page === 'voice' && (!state.gateway || !state.voiceProviders)) {
    const list = $('#voice-provider-list');
    if (list && !state.voiceProviders) setHtml(list, skelRowsHtml(2));
    if (!state.gateway) $$('#page-voice .card')[1]?.classList.add('cb-form-loading');
  } else if (page === 'vision' && (!state.vision || !state.models || !state.runtimeProviders)) {
    if (!state.vision) $('#page-vision .card')?.classList.add('cb-form-loading');
    const rlist = $('#runtime-provider-list');
    if (rlist && !state.runtimeProviders) setHtml(rlist, skelRowsHtml(2));
    const rt = $('#model-runtime');
    if (rt && !state.models) setHtml(rt, '<div class="cb-skel-runtime" data-cb-skeleton="1"><span class="cb-skel cb-skel-bar w45"></span><span class="cb-skel cb-skel-bar sm w75"></span></div>');
    const mlist = $('#model-list');
    if (mlist && !state.models) setHtml(mlist, skelRowsHtml(2));
  } else if (page === 'stickers' && !state.stickersData) {
    const grid = $('#sticker-grid');
    if (grid) {
      setHtml(grid, Array.from({ length: 10 }, () => (
        '<article class="card sticker-card cb-skel-sticker" data-cb-skeleton="1">'
        + '<span class="cb-skel cb-skel-sticker-thumb"></span>'
        + '<div class="cb-skel-sticker-meta"><span class="cb-skel cb-skel-bar sm w60"></span><span class="cb-skel cb-skel-bar sm w85"></span></div>'
        + '</article>'
      )).join(''));
    }
  } else if (page === 'relationship' && !state.relationshipData) {
    const body = $('#rel-ext-body');
    if (body) {
      setHtml(body,
        '<div class="rel-stats" data-cb-skeleton="1">'
        + Array.from({ length: 3 }, () => '<div class="rel-stat cb-skel-stat"><span class="cb-skel cb-skel-bar lg w45"></span><span class="cb-skel cb-skel-bar sm w60"></span></div>').join('')
        + '</div>'
      );
    }
    const reasons = $('#rel-ext-reasons');
    if (reasons) setHtml(reasons, skelRowsHtml(3));
  }
}

async function loadPluginConfigs(force = false) {
  return dedupedLoad('pluginConfigs', async () => {
    try {
      const data = await api('/api/plugins/config');
      const map = {};
      for (const entry of data.plugins || []) map[entry.id] = entry;
      state.pluginConfigs = map;
    } catch {
      state.pluginConfigs = {};
    }
  }, { force });
}

async function loadPlugins(force = false, opts = {}) {
  return dedupedLoad('plugins', async () => {
    state.loading.plugins = true;
    try {
      const [data] = await Promise.all([api('/api/plugins' + (force ? '?fresh=1' : '')), loadPluginConfigs(force)]);
      state.plugins = data;
      state.fetchedAt.plugins = Date.now();
      swrWrite('plugins', data);
      renderPlugins();
    } catch (err) {
      if (!opts.quiet) toast('扫描插件失败：' + err.message, 'bad');
    } finally {
      state.loading.plugins = false;
    }
  }, { force });
}

function configFieldHtml(field, value) {
  const id = `cfg-${esc(field.key)}`;
  if (field.type === 'boolean') {
    return `<div class="config-field"><label class="switch-label"><input type="checkbox" id="${id}" data-config-key="${esc(field.key)}" ${value ? 'checked' : ''}><span class="switch"></span><span>${esc(field.title)}</span></label></div>`;
  }
  if (field.type === 'select') {
    const opts = (field.options || []).map((o) => `<option value="${esc(String(o.value))}"${String(o.value) === String(value) ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
    return `<div class="config-field"><label class="field-label" for="${id}">${esc(field.title)}</label><select id="${id}" data-config-key="${esc(field.key)}">${opts}</select></div>`;
  }
  if (field.type === 'number' || field.type === 'integer') {
    const step = field.step ?? (field.type === 'integer' ? 1 : 'any');
    return `<div class="config-field"><label class="field-label" for="${id}">${esc(field.title)}</label><input type="number" id="${id}" data-config-key="${esc(field.key)}" step="${step}" value="${value ?? ''}"></div>`;
  }
  if (field.type === 'textarea' || field.multiline) {
    return `<div class="config-field"><label class="field-label" for="${id}">${esc(field.title)}</label><textarea id="${id}" data-config-key="${esc(field.key)}" rows="3">${esc(value ?? '')}</textarea></div>`;
  }
  const val = Array.isArray(value) ? value.join(', ') : (value ?? '');
  return `<div class="config-field"><label class="field-label" for="${id}">${esc(field.title)}</label><input type="text" id="${id}" data-config-key="${esc(field.key)}" value="${esc(val)}"></div>`;
}

function openPluginConfig(id) {
  const entry = state.pluginConfigs?.[id];
  if (!entry) { toast('该插件无可配置项', 'warn'); return; }
  state.configModal = { id, entry };
  $('#config-title').textContent = `${entry.title || id} · 配置`;
  const src = $('#config-source');
  src.textContent = entry.exists ? '已保存' : '默认';
  src.className = 'chip ' + (entry.exists ? 'green' : 'grey');
  const groups = new Map();
  for (const field of entry.fields || []) {
    const g = field.group || '参数';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(field);
  }
  $('#config-body').innerHTML = Array.from(groups.entries()).map(([g, fields]) => `
    <div class="config-group"><h4>${esc(g)}</h4>${fields.map((f) => configFieldHtml(f, entry.values?.[f.key])).join('')}</div>
  `).join('');
  $('#config-note').textContent = entry.restartHint || (entry.reload ? '保存后自动热重载' : '');
  setNotice($('#config-message'), '', '');
  $('#config-modal').classList.remove('hidden');
  modalFocusIn($('#config-modal'));
}

function closePluginConfig() {
  $('#config-modal').classList.add('hidden');
  modalFocusOut($('#config-modal'));
  state.configModal = null;
}

async function savePluginConfig() {
  const modal = state.configModal;
  if (!modal) return;
  const values = {};
  for (const field of modal.entry.fields || []) {
    const el = document.querySelector(`[data-config-key="${CSS.escape(field.key)}"]`);
    if (!el) continue;
    if (field.type === 'boolean') values[field.key] = el.checked;
    else if (field.type === 'number' || field.type === 'integer') values[field.key] = el.value === '' ? (field.default ?? null) : Number(el.value);
    else values[field.key] = el.value;
  }
  const btn = $('#config-save');
  btn.disabled = true;
  try {
    const res = await api('/api/plugins/config', { method: 'POST', body: { id: modal.id, values } });
    toast(res.warnings?.length ? '已保存（有提醒）' : '插件配置已保存', res.warnings?.length ? 'warn' : 'ok');
    closePluginConfig();
    await loadPluginConfigs();
    renderPlugins();
    if (state.page === 'extensions' || state.extensionsData) await loadExtensions(true);
    if (state.page === 'relationship') await loadRelationship();
  } catch (err) {
    setNotice($('#config-message'), 'bad', err.message);
  } finally {
    btn.disabled = false;
  }
}

async function toggleBundle(name, enabled) {
  const res = await confirmDialog({
    title: `${enabled ? '启用' : '停用'}插件 ${name}`,
    body: '修改 profile 挂载列表，重启陪玩核心后生效。',
    confirmText: enabled ? '启用' : '停用',
    danger: !enabled,
  });
  if (!res.ok) return;
  try {
    const r = await api('/api/plugins/toggle', { method: 'POST', body: { name, enabled } });
    toast(`${name} 已${r.enabled ? '启用' : '停用'}，重启核心后生效`, 'ok');
    await loadPlugins(true);
  } catch (err) {
    toast('操作失败：' + err.message, 'bad');
  }
}

async function toggleStardewMod(folder, enabled) {
  if (state.overview?.capabilities?.stardew?.gameRunning) { toast('请先关闭星露谷再切换 Mod', 'warn'); return; }
  const item = (state.plugins?.stardew || []).find((i) => i.folder === folder);
  if (!item) return;
  const action = enabled ? '启用' : '停用';
  const res = await confirmDialog({
    title: `${action} Mod · ${item.name}`,
    body: `将把该 Mod ${enabled ? '移回游戏 Mods 目录' : '移至禁用目录'}，下次启动游戏生效。`,
    confirmText: action,
    danger: !enabled,
  });
  if (!res.ok) return;
  try {
    await api('/api/plugins/stardew/toggle', { method: 'POST', body: { folder, enabled, confirm: 'TOGGLE' } });
    toast(`${item.name} 已${action}`, 'ok');
    await loadPlugins(true);
  } catch (err) {
    toast('切换失败：' + err.message, 'bad');
  }
}

const DATA_SCOPES = [
  {
    id: 'sessions',
    label: '对话会话',
    short: '会话',
    clearDesc: '清空本工作区所有 DSH 会话日志与缓存，并立即切换为全新空白会话',
    backupDesc: '备份全部 DSH 会话压缩日志、投影缓存与当前会话状态',
    restoreDesc: '用备份中的 DSH 会话日志、投影缓存与当前会话状态覆盖当前工作区（核心运行中将自动短暂重启）',
  },
  {
    id: 'panel_chat',
    label: '内置聊天记录',
    short: '聊天',
    clearDesc: '清空控制台内置对话页展示记录（保留工具审批策略）',
    backupDesc: '备份控制台内置对话记录（panel-chat.json）',
    restoreDesc: '用备份中的内置对话记录（panel-chat.json）覆盖当前展示记录',
  },
  {
    id: 'memory',
    label: '长期记忆',
    short: '记忆',
    clearDesc: '清空 CompanionBot 工作区的全部长期记忆条目（不误伤其他工作区）',
    backupDesc: '备份当前工作区长期记忆文件与记忆插件配置',
    restoreDesc: '用备份中的长期记忆文件与配置覆盖当前工作区记忆（不误伤其他工作区）',
  },
  {
    id: 'relationship',
    label: '好感与关系',
    short: '关系',
    clearDesc: '重置好感度与互动历史回初始状态（保留自定义关系配置）',
    backupDesc: '备份好感度、等级、活动状态与关系配置文件',
    restoreDesc: '用备份中的好感度、等级与关系状态覆盖当前数据（核心运行中将自动短暂重启）',
  },
  {
    id: 'qq',
    label: 'QQ 消息库',
    short: 'QQ',
    clearDesc: '清空本地 SnowLuma 缓存的全部 QQ 消息（保留表结构与账号目录）',
    backupDesc: '在线一致性热备全部账号的 QQ 消息数据库（messages.db）',
    restoreDesc: '用备份中的 QQ 消息数据库（messages.db）覆盖本地记录（SnowLuma 运行中将自动短暂重启）',
  },
];
const DATA_SCOPE_MAP = Object.fromEntries(DATA_SCOPES.map((s) => [s.id, s]));

const BACKUP_KIND_META = {
  manual: { label: '手动', tone: 'green' },
  'before-clear': { label: '清空前', tone: 'warn' },
  'before-restore': { label: '恢复前', tone: 'info' },
  'auto-delete': { label: '单条删除', tone: 'grey' },
  legacy: { label: '旧版', tone: 'grey' },
};

function fmtBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isServiceUp(serviceId) {
  const svc = (state.overview?.services || []).find((s) => s.id === serviceId);
  return svc?.state === 'up' || svc?.state === 'starting' || svc?.state === 'degraded';
}

function currentScopeStatText(scopeId) {
  const d = state.data;
  const counts = d?.counts || {};
  if (scopeId === 'sessions') return `${counts.dshSessions ?? 0} 个会话`;
  if (scopeId === 'panel_chat') {
    const msgs = state.chat?.messages;
    return Array.isArray(msgs) ? `${msgs.length} 条记录` : '面板对话';
  }
  if (scopeId === 'memory') {
    if (d && d.memoryPluginEnabled === false) return '扩展未启用';
    return `${counts.memories ?? 0} 条记忆`;
  }
  if (scopeId === 'relationship') {
    const rel = state.relationshipData?.relationship || state.relationshipData || state.overview?.capabilities?.relationship;
    const score = rel?.score;
    const level = rel?.level;
    if (level != null && score != null) return `L${level} · ${score} 分`;
    if (score != null) return `${score} 分`;
    return '好感状态';
  }
  if (scopeId === 'qq') return `${counts.qqSessions ?? 0} 个会话`;
  return '';
}

function backupScopeStatText(scopeId, stats) {
  const s = stats?.[scopeId];
  if (!s || typeof s !== 'object') return '已包含';
  if (scopeId === 'sessions') {
    const base = `${s.dshCount ?? 0} 个会话`;
    return s.model ? `${base} · ${s.model}` : base;
  }
  if (scopeId === 'panel_chat') return `${s.messages ?? 0} 条记录`;
  if (scopeId === 'memory') return `${s.entries ?? 0} 条记忆`;
  if (scopeId === 'relationship') {
    if (s.level != null && s.score != null) return `L${s.level} · ${s.score} 分`;
    if (s.score != null) return `${s.score} 分`;
    return '关系数据';
  }
  if (scopeId === 'qq') return `${s.messages ?? 0} 条消息`;
  return '已包含';
}

function formatBackupStatsSummary(stats, scopes) {
  if (!stats || typeof stats !== 'object') return '';
  const parts = [];
  if (scopes.includes('sessions') && stats.sessions) parts.push(`${stats.sessions.dshCount ?? 0} 会话`);
  if (scopes.includes('panel_chat') && stats.panel_chat) parts.push(`${stats.panel_chat.messages ?? 0} 聊天`);
  if (scopes.includes('memory') && stats.memory) parts.push(`${stats.memory.entries ?? 0} 记忆`);
  if (scopes.includes('relationship') && stats.relationship && (stats.relationship.level != null || stats.relationship.score != null)) {
    const r = stats.relationship;
    parts.push(r.level != null ? `L${r.level}${r.score != null ? `(${r.score})` : ''}` : `${r.score}分`);
  }
  if (scopes.includes('qq') && stats.qq) parts.push(`${stats.qq.messages ?? 0} QQ`);
  return parts.join(' · ');
}

function showRuntimeSyncToasts(baseMsg, runtimeSync) {
  const hot = runtimeSync?.hotSynced || [];
  const restarted = runtimeSync?.restarted || [];
  const warnings = runtimeSync?.warnings || [];
  const details = [];
  if (hot.length) details.push('已热同步到核心');
  if (restarted.length) {
    const names = restarted.map((id) => (id === 'pet' ? '陪玩核心' : id === 'snowluma' ? 'SnowLuma' : id));
    details.push(`已自动重启 ${names.join('、')}`);
  }
  const msg = details.length ? `${baseMsg}（${details.join('，')}）` : baseMsg;
  toast(msg, warnings.length ? 'warn' : 'ok');
  for (const w of warnings) toast(w, 'warn');
}

function syncMemoryTabView() {
  const tab = state.memoryTab || 'sessions';
  const memEnabled = state.data ? state.data.memoryPluginEnabled !== false : true;
  $$('#memory-tabs [data-memory-tab]').forEach((btn) => {
    const active = btn.dataset.memoryTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('#sessions-card')?.classList.toggle('hidden', tab !== 'sessions');
  $('#memory-card')?.classList.toggle('hidden', tab !== 'memory' || !memEnabled);
  $('#memory-disabled-card')?.classList.toggle('hidden', tab !== 'memory' || memEnabled);
  $('#memory-backups-card')?.classList.toggle('hidden', tab !== 'backups');
}

function switchMemoryTab(tab) {
  if (!['sessions', 'memory', 'backups'].includes(tab)) return;
  const vp = $('#page-viewport');
  if (vp && state.page === 'memory') state.scrollPos[`memory:${state.memoryTab}`] = vp.scrollTop;
  state.memoryTab = tab;
  syncMemoryTabView();
  if (vp && state.page === 'memory') {
    const nextTop = state.scrollPos[`memory:${tab}`] ?? 0;
    vp.scrollTop = nextTop;
    requestAnimationFrame(() => { if (state.page === 'memory' && state.memoryTab === tab) vp.scrollTop = nextTop; });
  }
  if (tab === 'backups') loadBackups(false);
}

function renderDataSummary() {
  const data = state.data;
  const counts = data?.counts || {};
  const memEnabled = data ? data.memoryPluginEnabled !== false : true;
  const backupCount = state.backupsData?.total ?? counts.backups ?? 0;
  const summaryEl = $('#data-summary');
  if (summaryEl) {
    summaryEl.innerHTML = `
      <button type="button" class="data-stat data-stat-btn" data-summary-tab="sessions"><b>${counts.dshSessions ?? 0}</b><span>人格会话</span></button>
      <button type="button" class="data-stat data-stat-btn" data-summary-tab="memory"><b>${memEnabled ? (counts.memories ?? 0) : '未启用'}</b><span>长期记忆</span></button>
      <button type="button" class="data-stat data-stat-btn" data-summary-tab="sessions"><b>${counts.qqSessions ?? 0}</b><span>QQ 会话</span></button>
      <button type="button" class="data-stat data-stat-btn" data-summary-tab="backups"><b>${backupCount}</b><span>数据备份</span></button>`;
  }
  const sessBadge = $('#memory-tab-badge-sessions');
  if (sessBadge) sessBadge.textContent = String((counts.dshSessions ?? 0) + (counts.qqSessions ?? 0));
  const memBadge = $('#memory-tab-badge-memory');
  if (memBadge) memBadge.textContent = memEnabled ? String(counts.memories ?? 0) : '关';
  const bkBadge = $('#memory-tab-badge-backups');
  if (bkBadge) bkBadge.textContent = String(backupCount);
}

function renderData(data) {
  if (!data) return;
  renderDataSummary();
  $('#data-scan').textContent = data.scanAt ? `扫描于 ${fmtDateTime(data.scanAt)}` : '';
  syncMemoryTabView();

  const kw = (state.memorySearch || '').trim().toLowerCase();
  const allMem = data.memory?.entries || [];
  const memory = kw
    ? allMem.filter((item) => `${item.text || ''} ${item.category || ''} ${(item.tags || []).join(' ')}`.toLowerCase().includes(kw))
    : allMem;
  $('#data-memory-count').textContent = kw ? `${memory.length} / ${allMem.length} 条` : `${allMem.length} 条`;
  setHtml($('#data-memory-list'), memory.length
    ? memory.map((item) => pluginRow({
      icon: 'i-database',
      title: item.text || '(空)',
      status: item.category || '记忆',
      tone: 'grey',
      description: (item.tags || []).join(' · '),
      meta: `<span class="mono">${esc(fmtDateTime(item.createdAt || item.at))}</span>`,
      actions: `<button type="button" class="btn ghost danger-text sm" data-memory-delete="${esc(item.id)}" data-memory-file="${esc(item.file)}">删除</button>`,
    })).join('')
    : '<div class="plugin-empty">暂无匹配的记忆条目。</div>');

  const pet = data.sessions?.pet;
  const activeId = pet?.id || '';
  const dsh = data.sessions?.dsh || [];
  const qq = data.sessions?.qq || [];
  const coreRows = [];
  if (pet) {
    coreRows.push(pluginRow({
      icon: 'i-database', title: '当前对话会话（活动中）', status: '当前', tone: 'green',
      description: pet.rotatedAt ? `上次开启新会话：${fmtDateTime(pet.rotatedAt)}` : '正在记录当前对话上下文',
      meta: `<span class="mono">${esc(pet.id)}</span>${pet.updatedAt ? `<span class="mono">${esc(fmtDateTime(pet.updatedAt))}</span>` : ''}`,
    }));
  }
  for (const item of dsh) {
    const bare = String(item.id || '').replace(/^session-/, '');
    const isCurrent = Boolean(activeId && bare === activeId);
    coreRows.push(pluginRow({
      icon: 'i-database',
      title: item.title || item.id,
      status: isCurrent ? '当前' : (item.turns ? `${item.turns} 轮` : '空'),
      tone: isCurrent || item.turns ? 'green' : 'grey',
      meta: `<span class="mono">${esc(item.id)}</span><span class="mono">${esc(item.mtime)}</span>`,
      actions: isCurrent ? '' : `<button type="button" class="btn ghost danger-text sm" data-dsh-delete="${esc(item.id)}">删除</button>`,
    }));
  }
  const qqRows = qq.map((item) => pluginRow({
    icon: 'i-qq', title: `${item.isGroup ? 'QQ 群' : 'QQ 私聊'} · ${item.sessionId}`, status: `${item.messages} 条`,
    tone: 'grey', meta: `<span>账号 ${esc(item.account)}</span><span class="mono">${esc(item.lastAt || '—')}</span>`,
    actions: `<button type="button" class="btn ghost sm" data-qq-open="${esc(item.account)}|${item.isGroup ? 1 : 0}|${esc(item.sessionId)}">管理消息</button>`,
  }));
  const parts = [];
  if (coreRows.length) parts.push(`<div class="session-group-title">核心人格会话</div>${coreRows.join('')}`);
  if (qqRows.length) parts.push(`<div class="session-group-title">QQ 会话（点击「管理消息」在弹窗中处理）</div>${qqRows.join('')}`);
  setHtml($('#data-session-list'), parts.length ? parts.join('') : '<div class="plugin-empty">暂无会话记录。</div>');
  $('#data-session-count').textContent = `${dsh.length} 人格${qq.length ? ` · ${qq.length} QQ` : ''}`;
}

async function deleteDshSession(sessionId) {
  const r = await confirmDialog({
    title: '删除历史会话',
    body: `删除会话 <b class="mono">${esc(sessionId)}</b>？删除前会自动备份。`,
    confirmText: '删除',
    danger: true,
  });
  if (!r.ok) return;
  try {
    await api('/api/data/session/delete', { method: 'POST', body: { id: sessionId, confirm: 'DELETE' } });
    toast('已删除历史会话', 'ok');
    await Promise.all([loadData(true), loadOverview(true), loadBackups(true)]);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  }
}

async function loadData(force = false, opts = {}) {
  return dedupedLoad('data', async () => {
    state.loading.data = true;
    try {
      const data = await api('/api/data' + (force ? '?fresh=1' : ''));
      state.data = data;
      state.fetchedAt.memory = Date.now();
      state.swrStalePages.delete('memory');
      swrWrite('data', data);
      renderData(data);
      clearPageSkeleton('memory');
      state.renderedPages.add('memory');
    } catch (err) {
      if (!opts.quiet) toast('数据读取失败：' + err.message, 'bad');
    } finally {
      state.loading.data = false;
    }
  }, { force });
}

/* ----------------------------------------------------- backups & modals */
function updateBackupSelectionUI() {
  const list = state.backupsData?.backups || [];
  const visibleIds = new Set(list.map((b) => b.id));
  for (const id of [...state.backupSelected]) {
    if (!visibleIds.has(id)) state.backupSelected.delete(id);
  }
  const selectedCount = state.backupSelected.size;
  const selectAll = $('#backup-select-all');
  if (selectAll) {
    selectAll.disabled = list.length === 0;
    selectAll.checked = list.length > 0 && selectedCount === list.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < list.length;
  }
  const batchBtn = $('#backup-batch-delete-btn');
  if (batchBtn) {
    batchBtn.disabled = selectedCount === 0;
    batchBtn.textContent = selectedCount > 0 ? `批量删除 (${selectedCount})` : '批量删除';
  }
}

function renderBackups() {
  const data = state.backupsData;
  const errEl = $('#backup-list-error');
  if (errEl) {
    if (state.backupsError) {
      errEl.classList.remove('hidden');
      errEl.innerHTML = `<div class="backup-error-bar"><span>备份列表加载失败：${esc(state.backupsError)}</span><button type="button" class="btn ghost sm" data-backup-retry>重试</button></div>`;
    } else {
      errEl.classList.add('hidden');
      errEl.textContent = '';
    }
  }

  const legacyCount = data?.legacyCount ?? 0;
  const legacyTab = $('#backup-filter-legacy');
  if (legacyTab) legacyTab.classList.toggle('hidden', legacyCount <= 0);
  if (state.backupKind === 'legacy' && legacyCount <= 0) {
    state.backupKind = 'all';
  }
  $$('#backup-filter-tabs [data-backup-kind]').forEach((btn) => {
    const active = btn.dataset.backupKind === state.backupKind;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const autoCount = data?.autoCount ?? 0;
  const pruneBtn = $('#backup-prune-btn');
  if (pruneBtn) {
    pruneBtn.disabled = autoCount <= 20;
    pruneBtn.title = autoCount > 20
      ? `当前共 ${autoCount} 份自动备份，点击保留最近 20 份（不动手动与旧版备份）`
      : `保留最近 20 份自动备份，不动手动与旧版备份（当前 ${autoCount} 份，无需清理）`;
  }

  const rootNote = $('#backup-root-note');
  if (rootNote) rootNote.textContent = data?.root ? `备份目录：${data.root}` : '';

  renderDataSummary();

  const listEl = $('#data-backup-list');
  if (!listEl) return;
  if (!data && state.backupsError) {
    listEl.innerHTML = `<div class="backup-empty">
      <div class="backup-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg></div>
      <div class="backup-empty-title">无法读取备份列表</div>
      <div class="muted small">${esc(state.backupsError)}</div>
      <button type="button" class="btn ghost sm" data-backup-retry>重新加载</button>
    </div>`;
    updateBackupSelectionUI();
    return;
  }
  if (!data) {
    listEl.innerHTML = '<div class="plugin-empty">读取中…</div>';
    updateBackupSelectionUI();
    return;
  }

  const backups = data.backups || [];
  if (!backups.length) {
    const isAll = state.backupKind === 'all';
    listEl.innerHTML = `<div class="backup-empty">
      <div class="backup-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-backup"></use></svg></div>
      <div class="backup-empty-title">${isAll ? '还没有数据备份' : '当前筛选下暂无备份'}</div>
      <div class="muted small">${isAll ? '创建一份备份后，随时可以按类别恢复会话、记忆、关系或 QQ 记录。' : '切换筛选条件可查看其他来源的备份。'}</div>
      ${isAll
        ? '<button type="button" class="btn primary sm" data-backup-empty-create>立即创建第一份备份</button>'
        : '<button type="button" class="btn ghost sm" data-backup-empty-reset>查看全部备份</button>'}
    </div>`;
    updateBackupSelectionUI();
    return;
  }

  listEl.innerHTML = backups.map((b) => {
    const kindMeta = BACKUP_KIND_META[b.kind] || { label: b.kind || '未知', tone: 'grey' };
    const checked = state.backupSelected.has(b.id);
    const scopes = Array.isArray(b.scopes) ? b.scopes : [];
    const restorable = Array.isArray(b.restorableScopes) ? b.restorableScopes : scopes;
    const canRestore = restorable.length > 0;
    const noteText = (b.note || '').trim();
    const statsText = formatBackupStatsSummary(b.stats, scopes);
    const scopeChips = scopes.map((sid) => `<span class="scope-tag">${esc(DATA_SCOPE_MAP[sid]?.short || sid)}</span>`).join('');
    return `<div class="backup-row${checked ? ' is-selected' : ''}" data-backup-row="${esc(b.id)}">
      <input type="checkbox" class="backup-check" data-backup-check="${esc(b.id)}" aria-label="选择备份 ${esc(b.id)}" ${checked ? 'checked' : ''}>
      <div class="backup-main">
        <div class="backup-top">
          <span class="backup-time">${esc(fmtDateTime(b.at))}</span>
          ${chip(kindMeta.label, kindMeta.tone)}
          <span class="backup-note${noteText ? '' : ' is-empty'}" title="${esc(noteText || '无备注')}">${esc(noteText || '无备注')}</span>
        </div>
        <div class="backup-sub">
          <div class="backup-scopes">${scopeChips || '<span class="muted small">无数据类别</span>'}</div>
          <div class="backup-meta">
            ${statsText ? `<span>${esc(statsText)}</span>` : ''}
            <span>${b.fileCount ?? 0} 文件</span>
            <span>${esc(fmtBytes(b.bytes))}</span>
          </div>
        </div>
      </div>
      <div class="backup-actions">
        <button type="button" class="btn ghost sm" data-backup-restore="${esc(b.id)}" ${canRestore ? '' : 'disabled title="该备份不含可恢复的完整数据"'}>恢复</button>
        <button type="button" class="btn ghost sm" data-backup-note="${esc(b.id)}">备注</button>
        <button type="button" class="btn ghost sm" data-backup-open="${esc(b.id)}">目录</button>
        <button type="button" class="btn ghost danger-text sm" data-backup-delete="${esc(b.id)}">删除</button>
      </div>
    </div>`;
  }).join('');
  updateBackupSelectionUI();
}

let backupsReqSeq = 0;
async function loadBackups(force = false) {
  const kind = state.backupKind || 'all';
  return dedupedLoad(`backups:${kind}`, async () => {
    const seq = ++backupsReqSeq;
    state.loading.backups = true;
    state.backupsError = '';
    try {
      let data = await api(`/api/data/backups?kind=${encodeURIComponent(kind)}`);
      if (seq !== backupsReqSeq) return;
      if (kind === 'legacy' && (data.legacyCount ?? 0) <= 0) {
        state.backupKind = 'all';
        data = await api('/api/data/backups?kind=all');
        if (seq !== backupsReqSeq) return;
      }
      state.backupsData = data;
      if (state.data?.counts) state.data.counts.backups = data.total ?? 0;
      if (state.backupKind === 'all') swrWrite('backups', data);
      renderBackups();
    } catch (err) {
      if (seq !== backupsReqSeq) return;
      state.backupsError = err.message || '读取失败';
      renderBackups();
    } finally {
      if (seq === backupsReqSeq) state.loading.backups = false;
    }
  }, { force });
}

function renderScopeCardHtml({ scopeId, checked, disabled = false, mode = 'clear', statText = '', reason = '' }) {
  const meta = DATA_SCOPE_MAP[scopeId] || { label: scopeId, clearDesc: '', backupDesc: '', restoreDesc: '' };
  const desc = mode === 'backup' ? meta.backupDesc : mode === 'restore' ? meta.restoreDesc : meta.clearDesc;
  const cls = `scope-card${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}`;
  return `<label class="${cls}">
    <input type="checkbox" value="${esc(scopeId)}" data-scope-input="${esc(scopeId)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
    <div class="scope-card-body">
      <div class="scope-card-title">${esc(meta.label)}</div>
      <div class="scope-card-desc">${esc(desc)}</div>
      ${reason ? `<div class="scope-card-reason">${esc(reason)}</div>` : ''}
    </div>
    ${statText ? `<span class="scope-card-stat">${esc(statText)}</span>` : ''}
  </label>`;
}

function syncScopeCardsChecked(container) {
  if (!container) return [];
  const selected = [];
  $$('.scope-card', container).forEach((card) => {
    const cb = card.querySelector('input[type="checkbox"]');
    const on = Boolean(cb && cb.checked && !cb.disabled);
    card.classList.toggle('is-checked', on);
    if (on) selected.push(cb.value);
  });
  return selected;
}

/* -- Two-Step Clear Modal -- */
function updateClearRuntimeWarn() {
  const scopes = syncScopeCardsChecked($('#clear-scope-list'));
  if (scopes.length) setNotice($('#clear-modal-msg'), '', '');
  const warnings = [];
  if (scopes.includes('relationship') && isServiceUp('pet')) {
    warnings.push('已勾选「好感与关系」且陪玩核心运行中：清空时将自动短暂重启陪玩核心，防止内存旧值回写覆盖。');
  }
  if (scopes.includes('qq') && isServiceUp('snowluma')) {
    warnings.push('已勾选「QQ 消息库」且 SnowLuma 运行中：清空时将自动短暂重启 SnowLuma；QQ 附着连接会断开，完成后请到 QQ 渠道页重新连接。');
  }
  setNotice($('#clear-runtime-warn'), warnings.length ? 'warn' : '', warnings.join(' '));
  return scopes;
}

function setClearStep(step) {
  if (!state.clearModal) return;
  state.clearModal.step = step;
  const isStep2 = step === 2;
  $('#clear-step-1')?.classList.toggle('hidden', isStep2);
  $('#clear-step-2')?.classList.toggle('hidden', !isStep2);
  $('#clear-foot-1')?.classList.toggle('hidden', isStep2);
  $('#clear-foot-2')?.classList.toggle('hidden', !isStep2);
  const ind1 = $('#clear-step-ind-1');
  const ind2 = $('#clear-step-ind-2');
  if (ind1) {
    ind1.classList.toggle('active', !isStep2);
    ind1.classList.toggle('done', isStep2);
  }
  if (ind2) ind2.classList.toggle('active', isStep2);

  if (isStep2) {
    setNotice($('#clear-step2-msg'), '', '');
    const scopes = state.clearModal.scopes || [];
    const summaryEl = $('#clear-step2-summary');
    if (summaryEl) {
      const pills = scopes.map((sid) => {
        const meta = DATA_SCOPE_MAP[sid];
        const stat = currentScopeStatText(sid);
        return `<span class="chip warn">${esc(meta?.label || sid)}${stat ? ` · ${esc(stat)}` : ''}</span>`;
      }).join('');
      summaryEl.innerHTML = `
        <div class="clear-summary-head">
          <svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>
          <span>即将清空以下 ${scopes.length} 类数据，清空前是否先创建备份？</span>
        </div>
        <div class="clear-summary-list">${pills}</div>
        <div class="clear-summary-sub">清空后数据无法直接找回。选择「备份并清空」会先将快照保存到备份管理，随时可按类恢复。</div>`;
    }
    $('#clear-backup-note')?.focus();
  } else {
    $('#clear-next-btn')?.focus();
  }
}

function openClearModal(initialScopes = ['sessions', 'panel_chat'], opener = null) {
  const validInitial = initialScopes.filter((s) => DATA_SCOPE_MAP[s]);
  state.clearModal = { step: 1, scopes: validInitial, busy: false };
  const listEl = $('#clear-scope-list');
  if (listEl) {
    listEl.innerHTML = DATA_SCOPES.map((s) => renderScopeCardHtml({
      scopeId: s.id,
      checked: validInitial.includes(s.id),
      mode: 'clear',
      statText: currentScopeStatText(s.id),
    })).join('');
  }
  const noteInput = $('#clear-backup-note');
  if (noteInput) noteInput.value = '';
  const allBox = $('#clear-backup-all');
  if (allBox) allBox.checked = false;
  setNotice($('#clear-modal-msg'), '', '');
  setNotice($('#clear-step2-msg'), '', '');
  setClearStep(1);
  updateClearRuntimeWarn();
  const modal = $('#data-clear-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modalFocusIn(modal, opener);
  }
}

function closeClearModal(force = false) {
  if (state.clearModal?.busy && !force) return;
  const modal = $('#data-clear-modal');
  if (modal && !modal.classList.contains('hidden')) {
    modal.classList.add('hidden');
    modalFocusOut(modal);
  }
  state.clearModal = null;
}

async function submitClearData(withBackup) {
  if (!state.clearModal || state.clearModal.busy) return;
  const scopes = state.clearModal.scopes || [];
  if (!scopes.length) {
    setClearStep(1);
    setNotice($('#clear-modal-msg'), 'bad', '请至少勾选一项要清空的数据类别。');
    return;
  }
  const backupMode = withBackup
    ? ($('#clear-backup-all')?.checked ? 'all' : 'selected')
    : 'none';
  const note = ($('#clear-backup-note')?.value || '').trim();

  state.clearModal.busy = true;
  setNotice($('#clear-step2-msg'), '', '');
  const backBtn = $('#clear-back-btn');
  const directBtn = $('#clear-direct-btn');
  const goBtn = $('#clear-backup-go-btn');
  const closeBtn = $('#clear-modal-close');
  const origDirect = directBtn?.textContent || '直接清空（不备份）';
  const origGo = goBtn?.textContent || '备份并清空（推荐）';
  if (backBtn) backBtn.disabled = true;
  if (directBtn) { directBtn.disabled = true; if (!withBackup) directBtn.textContent = '正在清空…'; }
  if (goBtn) { goBtn.disabled = true; if (withBackup) goBtn.textContent = '正在备份并清空…'; }
  if (closeBtn) closeBtn.disabled = true;

  try {
    const res = await api('/api/data/clear', {
      method: 'POST',
      body: { confirm: 'CLEAR_DATA', scopes, backupMode, note },
    });
    const labels = scopes.map((s) => DATA_SCOPE_MAP[s]?.label || s).join('、');
    const baseMsg = res.backup
      ? `已备份并清空：${labels}`
      : `已清空：${labels}`;
    closeClearModal(true);
    showRuntimeSyncToasts(baseMsg, res.runtimeSync);
    if (scopes.includes('panel_chat')) state.chat = null;
    if (scopes.includes('relationship')) state.relationshipData = null;
    await Promise.all([loadData(true), loadBackups(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#clear-step2-msg'), 'bad', err.message || '清空失败');
  } finally {
    if (state.clearModal) state.clearModal.busy = false;
    if (backBtn) backBtn.disabled = false;
    if (directBtn) { directBtn.disabled = false; directBtn.textContent = origDirect; }
    if (goBtn) { goBtn.disabled = false; goBtn.textContent = origGo; }
    if (closeBtn) closeBtn.disabled = false;
  }
}

/* -- Manual Backup Modal -- */
function openBackupModal(opener = null) {
  state.backupModalBusy = false;
  const listEl = $('#backup-scope-list');
  if (listEl) {
    listEl.innerHTML = DATA_SCOPES.map((s) => renderScopeCardHtml({
      scopeId: s.id,
      checked: true,
      mode: 'backup',
      statText: currentScopeStatText(s.id),
    })).join('');
  }
  const noteInput = $('#backup-note-input');
  if (noteInput) noteInput.value = '';
  setNotice($('#backup-modal-msg'), '', '');
  const modal = $('#data-backup-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modalFocusIn(modal, opener);
  }
}

function closeBackupModal(force = false) {
  if (state.backupModalBusy && !force) return;
  const modal = $('#data-backup-modal');
  if (modal && !modal.classList.contains('hidden')) {
    modal.classList.add('hidden');
    modalFocusOut(modal);
  }
}

async function submitManualBackup() {
  if (state.backupModalBusy) return;
  const scopes = syncScopeCardsChecked($('#backup-scope-list'));
  if (!scopes.length) {
    setNotice($('#backup-modal-msg'), 'bad', '请至少选择一项要备份的数据类别。');
    return;
  }
  const note = ($('#backup-note-input')?.value || '').trim();
  state.backupModalBusy = true;
  setNotice($('#backup-modal-msg'), '', '');
  const submitBtn = $('#backup-modal-submit');
  const cancelBtn = $('#backup-modal-cancel');
  const closeBtn = $('#backup-modal-close');
  const origText = submitBtn?.textContent || '开始备份';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '正在备份…'; }
  if (cancelBtn) cancelBtn.disabled = true;
  if (closeBtn) closeBtn.disabled = true;

  try {
    const res = await api('/api/data/backups/create', {
      method: 'POST',
      body: { scopes, note },
    });
    const bk = res.backup || {};
    closeBackupModal(true);
    toast(`已创建手动备份（${bk.fileCount ?? 0} 个文件，${fmtBytes(bk.bytes)}）`, 'ok');
    await Promise.all([loadData(true), loadBackups(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#backup-modal-msg'), 'bad', err.message || '备份失败');
  } finally {
    state.backupModalBusy = false;
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = origText; }
    if (cancelBtn) cancelBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  }
}

/* -- Restore Backup Modal -- */
function updateRestoreWarnings() {
  const ctx = state.restoreModal;
  const scopes = syncScopeCardsChecked($('#restore-scope-list'));
  if (scopes.length) setNotice($('#restore-modal-msg'), '', '');
  const runtimeWarns = [];
  if ((scopes.includes('sessions') || scopes.includes('relationship')) && isServiceUp('pet')) {
    runtimeWarns.push('恢复「对话会话 / 好感与关系」时将自动短暂重启陪玩核心以重新加载状态。');
  }
  if (scopes.includes('qq') && isServiceUp('snowluma')) {
    runtimeWarns.push('恢复「QQ 消息库」时将自动短暂重启 SnowLuma；QQ 附着连接会断开，完成后请到 QQ 渠道页重新连接。');
  }
  setNotice($('#restore-runtime-warn'), runtimeWarns.length ? 'warn' : '', runtimeWarns.join(' '));

  const oldModel = (ctx?.backup?.stats?.sessions?.model || '').trim();
  const curModel = (state.backupsData?.currentModel || '').trim();
  if (scopes.includes('sessions') && oldModel && curModel && oldModel !== curModel) {
    setNotice(
      $('#restore-model-warn'),
      'warn',
      `该会话备份基于 ${oldModel}，当前模型为 ${curModel}，下次对话可能按新模型另开空白会话`,
    );
  } else {
    setNotice($('#restore-model-warn'), '', '');
  }
  return scopes;
}

function openRestoreModal(backupId, opener = null) {
  const backup = (state.backupsData?.backups || []).find((b) => b.id === backupId);
  if (!backup) {
    toast('未找到该备份记录，请刷新列表后重试', 'warn');
    return;
  }
  state.restoreModal = { backup, busy: false };
  const kindMeta = BACKUP_KIND_META[backup.kind] || { label: backup.kind || '未知', tone: 'grey' };
  const metaEl = $('#restore-modal-meta');
  if (metaEl) {
    const noteText = (backup.note || '').trim();
    metaEl.innerHTML = `<span class="mono">${esc(fmtDateTime(backup.at))}</span>${chip(kindMeta.label, kindMeta.tone)}${noteText ? `<span title="${esc(noteText)}">${esc(noteText)}</span>` : '<span class="muted">无备注</span>'}`;
  }
  const scopes = Array.isArray(backup.scopes) ? backup.scopes : [];
  const restorable = new Set(Array.isArray(backup.restorableScopes) ? backup.restorableScopes : scopes);
  const reasons = backup.nonRestorableReasons || {};
  const listEl = $('#restore-scope-list');
  if (listEl) {
    listEl.innerHTML = scopes.length
      ? scopes.map((sid) => {
        const can = restorable.has(sid);
        return renderScopeCardHtml({
          scopeId: sid,
          checked: can,
          disabled: !can,
          mode: 'restore',
          statText: backupScopeStatText(sid, backup.stats),
          reason: can ? '' : (reasons[sid] || '该备份中此类别不支持恢复'),
        });
      }).join('')
      : '<div class="plugin-empty">该备份不包含可恢复的数据类别。</div>';
  }
  const autoBox = $('#restore-auto-backup');
  if (autoBox) autoBox.checked = true;
  setNotice($('#restore-modal-msg'), '', '');
  updateRestoreWarnings();
  const modal = $('#data-restore-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modalFocusIn(modal, opener);
  }
}

function closeRestoreModal(force = false) {
  if (state.restoreModal?.busy && !force) return;
  const modal = $('#data-restore-modal');
  if (modal && !modal.classList.contains('hidden')) {
    modal.classList.add('hidden');
    modalFocusOut(modal);
  }
  state.restoreModal = null;
}

async function submitRestoreBackup() {
  const ctx = state.restoreModal;
  if (!ctx || ctx.busy) return;
  const scopes = updateRestoreWarnings();
  if (!scopes.length) {
    setNotice($('#restore-modal-msg'), 'bad', '请至少选择一项可恢复的数据类别。');
    return;
  }
  const autoBackup = Boolean($('#restore-auto-backup')?.checked);
  ctx.busy = true;
  setNotice($('#restore-modal-msg'), '', '');
  const submitBtn = $('#restore-modal-submit');
  const cancelBtn = $('#restore-modal-cancel');
  const closeBtn = $('#restore-modal-close');
  const origText = submitBtn?.textContent || '确认恢复';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '正在恢复…'; }
  if (cancelBtn) cancelBtn.disabled = true;
  if (closeBtn) closeBtn.disabled = true;

  try {
    const res = await api('/api/data/backups/restore', {
      method: 'POST',
      body: { id: ctx.backup.id, scopes, autoBackup, confirm: 'RESTORE_DATA' },
    });
    const labels = scopes.map((s) => DATA_SCOPE_MAP[s]?.label || s).join('、');
    closeRestoreModal(true);
    showRuntimeSyncToasts(`已恢复：${labels}`, res.runtimeSync);
    if (scopes.includes('panel_chat')) state.chat = null;
    if (scopes.includes('relationship')) state.relationshipData = null;
    await Promise.all([loadData(true), loadBackups(true), loadOverview(true)]);
  } catch (err) {
    setNotice($('#restore-modal-msg'), 'bad', err.message || '恢复失败');
  } finally {
    if (state.restoreModal) state.restoreModal.busy = false;
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = origText; }
    if (cancelBtn) cancelBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  }
}

/* -- Edit Backup Note Modal -- */
function openBackupNoteModal(backupId, opener = null) {
  const backup = (state.backupsData?.backups || []).find((b) => b.id === backupId);
  if (!backup) {
    toast('未找到该备份记录', 'warn');
    return;
  }
  state.backupNoteModal = { backup, busy: false };
  const metaEl = $('#backup-note-meta');
  if (metaEl) metaEl.textContent = `${fmtDateTime(backup.at)} · ${backup.id}`;
  const input = $('#backup-note-edit-input');
  if (input) input.value = backup.note || '';
  setNotice($('#backup-note-msg'), '', '');
  const modal = $('#backup-note-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modalFocusIn(modal, opener);
    input?.focus();
    input?.select();
  }
}

function closeBackupNoteModal(force = false) {
  if (state.backupNoteModal?.busy && !force) return;
  const modal = $('#backup-note-modal');
  if (modal && !modal.classList.contains('hidden')) {
    modal.classList.add('hidden');
    modalFocusOut(modal);
  }
  state.backupNoteModal = null;
}

async function submitBackupNote() {
  const ctx = state.backupNoteModal;
  if (!ctx || ctx.busy) return;
  const note = ($('#backup-note-edit-input')?.value || '').trim();
  ctx.busy = true;
  setNotice($('#backup-note-msg'), '', '');
  const saveBtn = $('#backup-note-save');
  const cancelBtn = $('#backup-note-cancel');
  const closeBtn = $('#backup-note-close');
  const origText = saveBtn?.textContent || '保存备注';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
  if (cancelBtn) cancelBtn.disabled = true;
  if (closeBtn) closeBtn.disabled = true;

  try {
    await api('/api/data/backups/note', {
      method: 'POST',
      body: { id: ctx.backup.id, note },
    });
    closeBackupNoteModal(true);
    toast('已更新备份备注', 'ok');
    await loadBackups(true);
  } catch (err) {
    setNotice($('#backup-note-msg'), 'bad', err.message || '保存备注失败');
  } finally {
    if (state.backupNoteModal) state.backupNoteModal.busy = false;
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = origText; }
    if (cancelBtn) cancelBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  }
}

async function deleteBackupsByIds(ids, triggerBtn = null) {
  const uniqueIds = [...new Set((ids || []).filter(Boolean))];
  if (!uniqueIds.length) return;
  const single = uniqueIds.length === 1;
  const r = await confirmDialog({
    title: single ? '删除备份' : `批量删除 ${uniqueIds.length} 份备份`,
    body: single
      ? `确认永久删除备份 <b class="mono">${esc(uniqueIds[0])}</b>？删除后无法找回。`
      : `确认永久删除选中的 <b>${uniqueIds.length}</b> 份备份？删除后无法找回。`,
    confirmText: '永久删除',
    danger: true,
  });
  if (!r.ok) return;
  const origText = triggerBtn?.textContent;
  if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '删除中…'; }
  try {
    const res = await api('/api/data/backups/delete', {
      method: 'POST',
      body: { ids: uniqueIds, confirm: 'DELETE_BACKUP' },
    });
    for (const id of uniqueIds) state.backupSelected.delete(id);
    toast(`已删除 ${res.count ?? uniqueIds.length} 份备份`, 'ok');
    await Promise.all([loadData(true), loadBackups(true), loadOverview(true)]);
  } catch (err) {
    toast('删除备份失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn && document.contains(triggerBtn)) {
      triggerBtn.disabled = false;
      if (origText) triggerBtn.textContent = origText;
    }
    updateBackupSelectionUI();
  }
}

async function pruneOldAutoBackups(triggerBtn = null) {
  const autoCount = state.backupsData?.autoCount ?? 0;
  if (autoCount <= 20) return;
  const willDelete = autoCount - 20;
  const r = await confirmDialog({
    title: '清理旧自动备份',
    body: `当前共有 <b>${autoCount}</b> 份系统自动备份（清空前 / 恢复前 / 单条删除），将清理最旧的 <b>${willDelete}</b> 份并保留最近 20 份。<br>手动备份与旧版备份不会被删除。`,
    confirmText: '开始清理',
    danger: true,
  });
  if (!r.ok) return;
  const origText = triggerBtn?.textContent;
  if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '清理中…'; }
  try {
    const res = await api('/api/data/backups/prune', {
      method: 'POST',
      body: { keep: 20, confirm: 'PRUNE_BACKUP' },
    });
    toast(`已清理 ${res.deletedCount ?? 0} 份旧自动备份，保留 ${res.keptAutoCount ?? 0} 份`, 'ok');
    await Promise.all([loadData(true), loadBackups(true), loadOverview(true)]);
  } catch (err) {
    toast('清理失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn && document.contains(triggerBtn)) {
      if (origText) triggerBtn.textContent = origText;
    }
    renderBackups();
  }
}

async function openBackupDir(backupId, triggerBtn = null) {
  if (!backupId) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    await api('/api/data/backups/open', { method: 'POST', body: { id: backupId } });
  } catch (err) {
    toast('打开备份目录失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn && document.contains(triggerBtn)) triggerBtn.disabled = false;
  }
}

function closeQQAdminModal() {
  const modal = $('#qq-admin-modal');
  if (modal && !modal.classList.contains('hidden')) {
    modal.classList.add('hidden');
    modalFocusOut(modal);
  }
  state.qqView = null;
}

async function openQQSession(account, isGroup, sessionId, triggerBtn = null) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const data = await api(`/api/data/qq/messages?account=${encodeURIComponent(account)}&is_group=${isGroup ? 1 : 0}&session_id=${encodeURIComponent(sessionId)}`);
    state.qqView = { account: data.account, isGroup: data.isGroup, sessionId: data.sessionId, messages: data.messages || [] };
    $('#qq-admin-title').textContent = `${data.isGroup ? 'QQ 群' : 'QQ 私聊'} · ${data.sessionId}`;
    $('#qq-admin-sub').textContent = `账号 ${data.account} · ${state.qqView.messages.length} 条消息`;
    $('#qq-message-list').innerHTML = state.qqView.messages.length
      ? state.qqView.messages.map((m) => `<label class="qq-message ${m.outgoing ? 'outgoing' : ''}">
          <input type="checkbox" data-qq-hash="${m.hash}">
          <span class="qq-meta">${esc(m.time || '')}<br>${esc(m.sender || '')}${m.outgoing ? '（她）' : ''}</span>
          <span class="qq-text">${esc(m.text || '(空)')}</span>
        </label>`).join('')
      : '<div class="plugin-empty">暂无消息。</div>';
    updateQQSelection();
    const modal = $('#qq-admin-modal');
    if (modal) {
      modal.classList.remove('hidden');
      modalFocusIn(modal);
      $('#qq-admin-close')?.focus();
    }
  } catch (err) {
    toast('读取 QQ 消息失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

function updateQQSelection() {
  const boxes = $$('#qq-message-list [data-qq-hash]');
  const selected = boxes.filter((b) => b.checked).length;
  const all = $('#qq-select-all');
  if (all) { all.checked = boxes.length > 0 && selected === boxes.length; all.indeterminate = selected > 0 && selected < boxes.length; }
  $('#qq-delete-selected').disabled = selected === 0;
}

async function deleteQQMessages(all) {
  const view = state.qqView;
  if (!view) return;
  const hashes = all ? [] : $$('#qq-message-list [data-qq-hash]').filter((b) => b.checked).map((b) => Number(b.dataset.qqHash));
  if (!all && !hashes.length) return;
  const res = await confirmDialog({
    title: all ? '清空 QQ 会话' : '删除选中的消息',
    body: `将删除${all ? '整个会话' : ` ${hashes.length} 条`}消息；删除前会自动备份数据库。`,
    confirmText: '删除',
    danger: true,
  });
  if (!res.ok) return;
  try {
    const r = await api('/api/data/qq/delete', {
      method: 'POST',
      body: { account: view.account, isGroup: view.isGroup, sessionId: view.sessionId, hashes, all, confirm: 'DELETE-QQ' },
    });
    toast(`已删除 ${r.deleted} 条消息`, 'ok');
    await Promise.all([loadData(true), loadBackups(true)]);
    await openQQSession(view.account, view.isGroup, view.sessionId);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  }
}

/* ------------------------------------------------------------------ logs */
async function loadLogSources() {
  if (state.logSourcesLoaded) return;
  try {
    const data = await api('/api/logs');
    const select = $('#log-source');
    select.innerHTML = (data.sources || []).map((i) => `<option value="${esc(i.id)}">${esc(i.label)}</option>`).join('');
    if ([...select.options].some((o) => o.value === 'pet_qq')) select.value = 'pet_qq';
    state.logSourcesLoaded = true;
    renderTermTabs(select.value);
  } catch (err) {
    toast('读取日志源失败：' + err.message, 'bad');
  }
}

function renderTermTabs(activeSource) {
  const active = TERM_SOURCE_TAB[activeSource] || activeSource;
  setHtml($('#term-tabs'), TERM_TABS.map((t) => (
    `<button type="button" class="term-tab${t.id === active ? ' active' : ''}" data-term-source="${esc(t.source)}">${esc(t.label)}</button>`
  )).join(''));
}

async function loadLogs() {
  if (state.loading.logs) return;
  const source = $('#log-source')?.value;
  if (!source) return;
  state.loading.logs = true;
  try {
    const lines = $('#log-lines').value || '300';
    const data = await api(`/api/logs?source=${encodeURIComponent(source)}&lines=${encodeURIComponent(lines)}`);
    const pre = $('#log-view');
    pre.textContent = (data.lines || []).join('\n') || '（空）';
    pre.scrollTop = pre.scrollHeight;
    $('#log-status').textContent = data.exists ? `${(data.lines || []).length} 行` : '文件不存在';
    renderTermTabs(source);
  } catch (err) {
    $('#log-status').textContent = '读取失败';
  } finally {
    state.loading.logs = false;
  }
}

/* -------------------------------------------------------------- routing */
const inflightLoads = new Map();
function dedupedLoad(key, fn, { force = false } = {}) {
  if (!force && inflightLoads.has(key)) return inflightLoads.get(key);
  const p = Promise.resolve().then(fn).finally(() => {
    if (inflightLoads.get(key) === p) inflightLoads.delete(key);
  });
  inflightLoads.set(key, p);
  return p;
}

const SWR_PREFIX = 'cb_swr_v1_';
const SWR_MAX_AGE_MS = 24 * 3600 * 1000;
const SWR_MAX_CHARS = 240000;

function stripSecretsDeep(value) {
  if (Array.isArray(value)) return value.map(stripSecretsDeep);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/^(apiKey|api_key|token|onebot_token|secret|password)$/i.test(k)) continue;
    out[k] = stripSecretsDeep(v);
  }
  return out;
}

function sanitizeSwrPayload(key, data) {
  if (!data || typeof data !== 'object') return null;
  if (key === 'chat') {
    const msgs = Array.isArray(data.messages) ? data.messages.slice(-30) : [];
    const { activeTurn, ...rest } = data;
    return { ...rest, messages: msgs };
  }
  if (key === 'data') {
    const out = { ...data };
    if (data.memory && Array.isArray(data.memory.entries)) {
      out.memory = { ...data.memory, entries: data.memory.entries.slice(0, 80) };
    }
    return out;
  }
  if (key === 'stickers') {
    const items = Array.isArray(data.items) ? data.items.slice(0, 60) : [];
    return { ...data, items };
  }
  if (key === 'qq' || key === 'gateway' || key === 'model' || key === 'vision') {
    return stripSecretsDeep(data);
  }
  if (key === 'voiceProviders' || key === 'runtimeProviders') {
    return stripSecretsDeep(data);
  }
  return data;
}

function swrWrite(key, data) {
  if (!key || !data) return;
  try {
    const sanitized = sanitizeSwrPayload(key, data);
    if (!sanitized) return;
    const raw = JSON.stringify({ t: Date.now(), d: sanitized });
    if (raw.length > SWR_MAX_CHARS) return;
    localStorage.setItem(SWR_PREFIX + key, raw);
  } catch {}
}

function swrRead(key) {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(SWR_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.t !== 'number' || !parsed.d) return null;
    if (Date.now() - parsed.t > SWR_MAX_AGE_MS) {
      localStorage.removeItem(SWR_PREFIX + key);
      return null;
    }
    return parsed.d;
  } catch {
    return null;
  }
}

function hydratePageFromSwr(page) {
  let hit = false;
  const pull = (stateKey, swrKey) => {
    if (state[stateKey] !== null && state[stateKey] !== undefined) return false;
    const cached = swrRead(swrKey);
    if (cached) {
      state[stateKey] = cached;
      hit = true;
      return true;
    }
    return false;
  };
  if (page === 'overview') {
    pull('overview', 'overview');
    pull('dashboard', 'dashboard');
    pull('relationshipData', 'relationship');
    if (state.overview?.extensions && !state.extensionsData) state.extensionsData = state.overview.extensions;
  } else if (page === 'chat') {
    pull('chat', 'chat');
  } else if (page === 'persona') {
    if (pull('personasData', 'persona')) state.persona = state.personasData;
  } else if (page === 'model') {
    pull('modelAccess', 'model');
  } else if (page === 'memory') {
    pull('data', 'data');
    pull('backupsData', 'backups');
  } else if (page === 'extensions') {
    pull('extensionsData', 'extensions');
    if (!state.extensionsData && state.overview?.extensions) {
      state.extensionsData = state.overview.extensions;
      hit = true;
    }
  } else if (page === 'qq') {
    pull('qq', 'qq');
    pull('plugins', 'plugins');
  } else if (page === 'stardew') {
    pull('stardew', 'stardew');
    pull('plugins', 'plugins');
  } else if (page === 'douyin') {
    pull('douyin', 'douyin');
  } else if (page === 'voice') {
    pull('gateway', 'gateway');
    pull('voiceProviders', 'voiceProviders');
  } else if (page === 'vision') {
    pull('vision', 'vision');
    pull('models', 'models');
    pull('runtimeProviders', 'runtimeProviders');
  } else if (page === 'stickers') {
    pull('stickersData', 'stickers');
  } else if (page === 'relationship') {
    pull('relationshipData', 'relationship');
  }
  if (hit) {
    state.swrStalePages.add(page);
    if (!state.fetchedAt[page]) state.fetchedAt[page] = 0;
  }
  return hit;
}

function renderPageFromCache(page) {
  let rendered = false;
  try {
    if (page === 'overview' && state.overview) {
      renderShell(state.overview);
      renderOverview(state.overview);
      rendered = true;
    } else if (page === 'chat' && state.chat) {
      renderChat();
      rendered = true;
    } else if (page === 'persona' && state.personasData) {
      syncPersonaViewDOM();
      renderPersonaGrid();
      rendered = true;
    } else if (page === 'model' && state.modelAccess) {
      applyModelAccessView(state.modelAccess);
      rendered = true;
    } else if (page === 'memory' && state.data) {
      renderData(state.data);
      if (state.backupsData) renderBackups();
      rendered = true;
    } else if (page === 'extensions' && state.extensionsData) {
      renderExtensions();
      renderSidebarFavorites(state.extensionsData);
      rendered = true;
    } else if (page === 'qq' && state.qq) {
      if (!state.dirty.qq) fillQQConfig(state.qq.config);
      renderQQStatus(qqDataToStatus(state.qq));
      const out = $('#qq-output');
      if (out) out.textContent = state.qqOutput;
      if (state.plugins) renderPlugins();
      rendered = true;
    } else if (page === 'stardew' && state.stardew) {
      renderStardew(state.stardew);
      if (state.plugins) renderPlugins();
      rendered = true;
    } else if (page === 'douyin' && state.douyin) {
      renderDouyin(state.douyin);
      rendered = true;
    } else if (page === 'voice' && (state.gateway || state.voiceProviders)) {
      if (state.gateway && !state.dirty.voice) renderVoice(state.gateway);
      if (state.voiceProviders) renderVoiceProviders();
      rendered = true;
    } else if (page === 'vision' && (state.vision || state.models || state.runtimeProviders)) {
      if (state.vision && !state.dirty.vision) renderVision(state.vision);
      if (state.models) renderLocalModels(state.models);
      if (state.runtimeProviders) renderRuntimeProviders();
      rendered = true;
    } else if (page === 'stickers' && state.stickersData) {
      renderStickers();
      rendered = true;
    } else if (page === 'relationship' && state.relationshipData) {
      renderRelationshipPage();
      rendered = true;
    }
  } catch {}
  if (rendered) {
    clearPageSkeleton(page);
    state.renderedPages.add(page);
  }
  return rendered;
}

function routeScrollKey(page, sub) {
  if (page === 'memory') return `memory:${state.memoryTab || 'sessions'}`;
  const meta = PAGE_META[page];
  if (meta?.tabs?.length) return `${page}/${sub || state.tab[page] || meta.tabs[0].id}`;
  return page;
}

function pageNeedsHydrate(page) {
  const sec = document.getElementById(`page-${page}`);
  if (!sec) return false;
  return !state.renderedPages.has(page) || Boolean(sec.querySelector('[data-cb-skeleton="1"], .cb-form-loading'));
}

async function switchPage(rawRoute, opts = {}) {
  let [page, sub] = String(rawRoute || 'overview').split('/');
  if (page === 'logs') { await openLogDrawer(); return; }
  if (LEGACY_ROUTES[page]) [page, sub] = LEGACY_ROUTES[page];
  if (!PAGE_META[page]) page = 'overview';

  const meta = PAGE_META[page];
  if (meta.tabs.length) {
    const valid = meta.tabs.some((t) => t.id === sub);
    if (valid) state.tab[page] = sub;
    else sub = state.tab[page] || meta.tabs[0].id;
  }

  const prevPage = state.page;
  const vp = $('#page-viewport');
  if (vp && prevPage) {
    state.scrollPos[routeScrollKey(prevPage, state.tab[prevPage])] = vp.scrollTop;
    state.visitedPages.add(prevPage);
  }
  if (prevPage === 'chat') {
    const box = $('#chat-messages');
    if (box) {
      state.chatScrollPos = {
        top: box.scrollTop,
        atBottom: box.scrollHeight - box.scrollTop - box.clientHeight < 72,
      };
    }
    if (page !== 'chat') stopChatPoll();
  }

  if (!PAGE_META[prevPage]?.extId && PAGE_META[page]?.extId) {
    state.returnPage = prevPage;
  }

  const seq = ++state.navSeq;
  state.page = page;
  closeMoreMenu();
  if (state.drawer && state.drawer !== page) closeDrawer();

  // Ensure skeleton or cached SWR content is in the DOM BEFORE flipping .page.active (zero blank frame)
  let cached = hasPageCache(page, sub);
  if (!cached && hydratePageFromSwr(page)) {
    renderPageFromCache(page);
    cached = hasPageCache(page, sub) || state.renderedPages.has(page);
  } else if (cached && pageNeedsHydrate(page)) {
    renderPageFromCache(page);
  } else if (!cached) {
    showPageSkeleton(page, sub);
  }

  const isKeepAlive = state.visitedPages.has(page) && cached;
  $$('.nav-item[data-page]').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
  $$('.page').forEach((sec) => {
    const active = sec.id === `page-${page}`;
    sec.classList.toggle('active', active);
    if (active) {
      sec.classList.toggle('is-keepalive', isKeepAlive);
      sec.classList.toggle('is-entering', !isKeepAlive);
    } else {
      sec.classList.remove('is-entering', 'is-keepalive');
    }
  });
  state.visitedPages.add(page);
  if (vp) vp.classList.toggle('is-fixed', page === 'douyin' || page === 'chat');
  const titleEl = $('#page-title');
  if (titleEl) titleEl.textContent = meta.title;

  if (meta.tabs.length) {
    $$(`#page-${page} .tab-panel`).forEach((panel) => {
      const prefix = page === 'stardew' ? 'sd-tab-' : `${page}-tab-`;
      panel.classList.toggle('active', panel.id === prefix + sub);
    });
  }

  renderSidebarFavorites(state.extensionsData || state.overview?.extensions);
  renderTopbarTabs();
  renderTopbarControls();

  const targetHash = meta.tabs.length ? `#${page}/${sub}` : `#${page}`;
  if (location.hash !== targetHash) {
    if (opts.fromPop) history.replaceState(null, '', targetHash);
    else history.pushState(null, '', targetHash);
  }

  // Restore scroll position synchronously and re-confirm on next frame after layout
  if (vp) {
    const targetScroll = state.scrollPos[routeScrollKey(page, sub)] ?? 0;
    vp.scrollTop = targetScroll;
    requestAnimationFrame(() => {
      if (state.navSeq === seq && vp) vp.scrollTop = targetScroll;
    });
  }
  if (page === 'chat') {
    const box = $('#chat-messages');
    if (box) {
      const applyChatScroll = () => {
        if (state.chatScrollPos?.atBottom) box.scrollTop = box.scrollHeight;
        else if (Number.isFinite(state.chatScrollPos?.top)) box.scrollTop = state.chatScrollPos.top;
      };
      applyChatScroll();
      requestAnimationFrame(() => { if (state.navSeq === seq) applyChatScroll(); });
    }
    if (state.chat?.activeTurn) scheduleChatPoll();
  }

  // Run viewport sync and page data loading in parallel (never serially block data behind viewport sync)
  await Promise.all([
    syncDouyinViewport().catch(() => {}),
    loadPageData(page, sub),
  ]);
}

const PAGE_TTL_MS = {
  overview: 4000,
  chat: 4000,
  qq: 5000,
  stardew: 5000,
  douyin: 5000,
  relationship: 6000,
  persona: 20000,
  model: 20000,
  memory: 20000,
  extensions: 20000,
  voice: 20000,
  vision: 20000,
  stickers: 20000,
};

function hasPageCache(page, sub) {
  if (page === 'overview') return Boolean(state.overview);
  if (page === 'chat') return Boolean(state.chat);
  if (page === 'qq') return Boolean(state.qq && state.plugins);
  if (page === 'stardew') return sub === 'mods' ? Boolean(state.stardew && state.plugins) : Boolean(state.stardew);
  if (page === 'douyin') return Boolean(state.douyin);
  if (page === 'persona') return Boolean(state.personasData);
  if (page === 'voice') return Boolean(state.gateway && state.voiceProviders);
  if (page === 'model') return Boolean(state.modelAccess);
  if (page === 'vision') return Boolean(state.vision && state.models && state.runtimeProviders);
  if (page === 'memory') return Boolean(state.data && state.backupsData);
  if (page === 'extensions') return Boolean(state.extensionsData);
  if (page === 'stickers') return Boolean(state.stickersData);
  if (page === 'relationship') return Boolean(state.relationshipData);
  return false;
}

async function runPageLoader(page, sub, { force = false, quiet = false } = {}) {
  const opts = { quiet };
  if (page === 'overview') await loadOverview(force);
  else if (page === 'chat') await loadChat(quiet);
  else if (page === 'qq') await Promise.all([loadQQ(force, opts), loadPlugins(force, opts)]);
  else if (page === 'stardew') await Promise.all([loadStardew(force, opts), loadPlugins(force, opts)]);
  else if (page === 'douyin') await loadDouyin(force, opts);
  else if (page === 'persona') await loadPersona(force, opts);
  else if (page === 'voice') await Promise.all([loadGateway(force, opts), loadVoiceProviders(force)]);
  else if (page === 'model') await loadModelAccess(force, opts);
  else if (page === 'vision') await Promise.all([loadVision(force, opts), loadLocalModels(force), loadRuntimeProviders(force)]);
  else if (page === 'memory') await Promise.all([loadData(force, opts), loadBackups(force)]);
  else if (page === 'extensions') await loadExtensions(force, opts);
  else if (page === 'stickers') await loadStickers(force, opts);
  else if (page === 'relationship') await Promise.all([loadRelationship(force, opts), loadPluginConfigs(force)]);
  state.fetchedAt[page] = Date.now();
}

async function loadPageData(page, sub, opts = {}) {
  const force = Boolean(opts.force);
  const ttl = PAGE_TTL_MS[page] ?? 10000;
  const age = Date.now() - (state.fetchedAt[page] || 0);
  if (!force && hasPageCache(page, sub)) {
    if (age >= ttl || state.swrStalePages.has(page)) {
      // SWR: cached content already rendered immediately; revalidate silently in background.
      runPageLoader(page, sub, { force: false, quiet: true }).catch(() => {});
    }
    if (page === 'douyin') probeDouyinDesktopLogin();
    return;
  }
  await runPageLoader(page, sub, { force, quiet: false });
}

async function refreshCurrent() {
  const page = state.page;
  const sub = state.tab[page];
  await runPageLoader(page, sub, { force: true, quiet: false });
}

function preloadPageChunk(page) {
  if (!page || !PAGE_META[page]) return;
  state.pageChunksWarmed.add(page);
  if (!hasPageCache(page, state.tab[page])) hydratePageFromSwr(page);
  if (hasPageCache(page, state.tab[page]) && pageNeedsHydrate(page)) {
    renderPageFromCache(page);
  }
}

async function prefetchPage(page) {
  if (!page || !PAGE_META[page] || page === state.page) return;
  preloadPageChunk(page);
  const ttl = PAGE_TTL_MS[page] ?? 10000;
  const stale = state.swrStalePages.has(page) || (Date.now() - (state.fetchedAt[page] || 0) >= ttl);
  if (hasPageCache(page, state.tab[page]) && !stale) return;
  try {
    await runPageLoader(page, state.tab[page], { force: false, quiet: true });
  } catch {}
}

function startIdlePreload() {
  if (state.idlePreloadStarted) return;
  state.idlePreloadStarted = true;
  const run = async () => {
    const queue = [];
    const seen = new Set([state.page, 'overview', 'chat']);
    const pushPage = (p) => {
      if (p && !seen.has(p) && PAGE_META[p]) {
        seen.add(p);
        queue.push(p);
      }
    };
    ['persona', 'model', 'memory', 'extensions'].forEach(pushPage);
    const extBox = state.extensionsData || state.overview?.extensions;
    const favIds = extBox?.prefs?.favorites || [];
    const extList = extBox?.extensions || [];
    for (const id of favIds) {
      const ext = extList.find((e) => e.id === id);
      if (!ext || ext.enabled === false) continue;
      const mapped = ext.page || EXT_PAGE_MAP[id];
      pushPage(mapped);
    }
    const concurrency = 2;
    let idx = 0;
    const worker = async () => {
      while (idx < queue.length) {
        const nextPage = queue[idx++];
        await prefetchPage(nextPage);
        await sleep(60);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  };
  const scheduleIdle = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn, { timeout: 1200 })
    : (fn) => setTimeout(fn, 350);
  scheduleIdle(() => { run().catch(() => {}); });
}

function initSidebarPrefetch() {
  const aside = $('.sidebar');
  if (!aside) return;
  let hoverTimer = null;
  const resolvePage = (target) => {
    const navBtn = target?.closest?.('.nav-item[data-page]');
    if (navBtn) return navBtn.dataset.page;
    const favBtn = target?.closest?.('.nav-item[data-open-ext]');
    if (favBtn) {
      const extId = favBtn.dataset.openExt;
      const extList = state.extensionsData?.extensions || state.overview?.extensions?.extensions || [];
      const found = extList.find((it) => it.id === extId);
      return found?.page || EXT_PAGE_MAP[extId] || '';
    }
    const navTgt = target?.closest?.('[data-nav-target]');
    if (navTgt) return String(navTgt.dataset.navTarget || '').split('/')[0];
    return '';
  };
  const triggerHover = (e) => {
    const p = resolvePage(e.target);
    if (!p || p === state.page) return;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      prefetchPage(p);
    }, 50);
  };
  aside.addEventListener('mouseover', triggerHover);
  aside.addEventListener('focusin', triggerHover);
  aside.addEventListener('pointerdown', (e) => {
    const p = resolvePage(e.target);
    if (!p || p === state.page) return;
    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
    prefetchPage(p);
  });
  aside.addEventListener('mouseout', (e) => {
    if (!e.relatedTarget || !aside.contains(e.relatedTarget)) {
      if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
    }
  });
}

async function resetDashboardLayout(triggerBtn = null) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const dash = await api('/api/dashboard/reset', { method: 'POST', body: {} });
    state.dashboard = dash;
    if (state.overview) renderOverview(state.overview);
    toast('已恢复总览默认布局', 'ok');
  } catch (err) {
    toast('恢复默认布局失败：' + err.message, 'bad');
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

/* --------------------------------------------------------------- actions */
async function handleTopOrDrawerAction(action, trigger) {
  closeMoreMenu();
  const desktop = window.companionbotDesktop?.douyin;
  if (action === 'core-toggle') {
    const services = state.overview?.services || [];
    const up = services.filter((s) => !s.external && s.state === 'up').length;
    if (up === 0) {
      state.busy.core = true; renderTopbarControls();
      try { await runAction({ action: 'core.start', target: 'core' }, { task: { kind: 'core', label: '启动核心' }, button: trigger }); }
      finally { state.busy.core = false; renderTopbarControls(); }
    } else {
      const res = await confirmDialog({ title: '停止核心', body: '将停止陪玩核心、发声桥与 Breeze，配置不会丢失。', confirmText: '停止核心', danger: true });
      if (!res.ok) return;
      state.busy.core = true; renderTopbarControls();
      try { await runAction({ action: 'core.stop', target: 'core', confirm: 'STOP' }, { task: { kind: 'core', label: '停止核心' }, button: trigger }); }
      finally { state.busy.core = false; renderTopbarControls(); }
    }
  } else if (action === 'dashboard-edit') {
    state.dashboardEdit = !state.dashboardEdit;
    renderTopbarControls();
    if (!state.dashboard) state.dashboard = await api('/api/dashboard').catch(() => state.dashboard);
    if (state.overview) renderOverview(state.overview);
  } else if (action === 'dashboard-reset') {
    await resetDashboardLayout(trigger);
  } else if (action === 'open-pet-gui') {
    window.open(state.overview?.links?.petGui || 'http://127.0.0.1:1120/', '_blank', 'noreferrer');
  } else if (action === 'connectors-reload') {
    await api('/api/connectors/reload', { method: 'POST', body: {} });
    toast('已重载连接器清单', 'ok');
    await loadOverview(true);
  } else if (action === 'qq-toggle') await toggleQQConnection();
  else if (action === 'qq-save') await saveQQ();
  else if (action === 'qq-revert') { state.dirty.qq = false; await loadQQ(true); toast('已撤销修改', 'ok'); renderDrawerFoot(); renderTopbarControls(); }
  else if (action === 'drawer-qq') openDrawer('qq');
  else if (action === 'open-snowluma') window.open(state.overview?.links?.snowluma || 'http://127.0.0.1:5099/', '_blank', 'noreferrer');
  else if (action === 'qq-snow-start') await runAction({ action: 'service.start', target: 'snowluma' });
  else if (action === 'qq-snow-stop') {
    const r = await confirmDialog({ title: '停止 SnowLuma', body: 'OneBot 将下线，不会关闭 QQ 客户端。', confirmText: '停止', danger: true });
    if (r.ok) await runAction({ action: 'service.stop', target: 'snowluma', confirm: 'STOP-SNOWLUMA' });
  } else if (action === 'qq-guard-start') await runAction({ action: 'service.start', target: 'guard' });
  else if (action === 'qq-guard-stop') {
    const r = await confirmDialog({ title: '停止 QQ 守卫', body: '停止后将不再自动保护小号防误挂接。', confirmText: '停止', danger: true });
    if (r.ok) await runAction({ action: 'service.stop', target: 'guard' });
  } else if (action === 'sd-toggle') await toggleStardewMode();
  else if (action === 'sd-bridge-start') await runAction({ action: 'service.start', target: 'stardew_mcp' });
  else if (action === 'sd-bridge-stop') await runAction({ action: 'service.stop', target: 'stardew_mcp' });
  else if (action === 'sd-smapi-log') await openLogDrawer('stardew_smapi');
  else if (action === 'douyin-toggle') await toggleDouyinMode();
  else if (action === 'douyin-view-hide' && desktop) {
    state.douyinUserHidden = true;
    state.douyinDesktopActive = false;
    await syncDouyinViewport();
    renderTopbarControls();
  } else if (action === 'douyin-view-show' && desktop) {
    state.douyinUserClosed = false;
    state.douyinUserHidden = false;
    state.douyinDesktopActive = true;
    await syncDouyinViewport();
    renderTopbarControls();
  } else if (action === 'douyin-mute' && desktop?.setMuted) {
    state.douyinDesktopState = await desktop.setMuted();
    renderTopbarControls();
  } else if (action === 'douyin-browse') {
    if (state.busy.douyinBrowse) return;
    state.busy.douyinBrowse = true;
    renderTopbarControls();
    try {
      const res = await api('/api/douyin/browse', { method: 'POST', body: { rounds: 6, dwellMs: 2500 } });
      const rounds = res?.result?.rounds;
      toast(Number.isFinite(rounds) ? `巡航完成：浏览 ${rounds} 条` : '已触发浏览推荐', 'ok');
      await loadDouyin(true);
    } catch (err) {
      toast('操作失败：' + err.message, 'bad');
    } finally {
      state.busy.douyinBrowse = false;
      renderTopbarControls();
    }
  } else if (action === 'drawer-douyin') openDrawer('douyin');
  else if (action === 'douyin-save') await saveDouyin();
  else if (action === 'douyin-restart') await runAction({ action: 'service.restart', target: 'pet' }, { task: { kind: 'douyin', label: '重启陪玩核心' } });
  else if (action === 'douyin-view-reload' && desktop?.reload) await desktop.reload();
  else if (action === 'douyin-view-home' && desktop?.goHome) await desktop.goHome();
  else if (action === 'douyin-view-close' && desktop?.close) {
    state.douyinUserClosed = true;
    state.douyinDesktopActive = false;
    state.douyinDesktopState = await desktop.close();
    await syncDouyinViewport();
    renderTopbarControls();
    toast('已销毁内置浏览器进程', 'ok');
  } else if (action === 'persona-new') openPersonaEditor(null);
  else if (action === 'persona-import-new') openPersonaEditor(null, { openImport: true });
  else if (action === 'persona-save') await savePersona();
  else if (action === 'persona-activate-editing' && state.personaEditingId) await activatePersonaCard(state.personaEditingId, trigger);
  else if (action === 'persona-revert' || action === 'persona-disk-reload') { state.dirty.persona = false; await loadPersona(true); toast('已重新读取人格列表', 'ok'); }
  else if (action === 'persona-hot-reload') {
    const r = await api('/api/persona/reload', { method: 'POST' });
    toast(`已热重载 ${r.reload?.length ?? ''} 字`, 'ok');
    await loadPersona(true);
  } else if (action === 'voice-toggle') {
    const cur = state.gateway?.config?.voice_enabled !== false;
    await saveVoice(!cur);
  } else if (action === 'voice-preview') await previewVoice();
  else if (action === 'voice-save') await saveVoice();
  else if (action === 'voice-revert') { state.dirty.voice = false; await loadGateway(true); toast('已撤销修改', 'ok'); }
  else if (action === 'model-test') await testModelConnection();
  else if (action === 'model-save') await saveModelAccess();
  else if (action === 'model-revert') { state.dirty.model = false; setNotice($('#model-message'), '', ''); await loadModelAccess(true); toast('已撤销修改', 'ok'); }
  else if (action === 'ollama-start') await runAction({ action: 'service.start', target: 'ollama' });
  else if (action === 'ollama-stop') await runAction({ action: 'service.stop', target: 'ollama' });
  else if (action === 'vision-test') await testVision();
  else if (action === 'vision-save') await saveVision();
  else if (action === 'vision-revert') { state.dirty.vision = false; setNotice($('#vision-message'), '', ''); await loadVision(true); toast('已撤销修改', 'ok'); }
  else if (action === 'local-refresh') await Promise.all([loadLocalModels(true), loadRuntimeProviders()]);
  else if (action === 'plugins-refresh') await loadExtensions(true);
  else if (action === 'sticker-upload') $('#sticker-upload-input')?.click();
  else if (action === 'sticker-sync') await syncQQStickers();
  else if (action === 'sticker-rescan') await rescanStickers();
  else if (action === 'rel-refresh') await loadRelationship();
  else if (action === 'chat-reset-session') {
    const r = await confirmDialog({ title: '开启新会话', body: '将重置底层对话上下文并保留长期记忆，确定开启新会话吗？', confirmText: '开启新会话' });
    if (!r.ok) return;
    await api('/api/data/session/reset', { method: 'POST', body: { confirm: 'RESET' } });
    toast('已开启新对话会话', 'ok');
    await loadChat(true);
  } else if (action === 'chat-clear-ui') {
    const r = await confirmDialog({ title: '清空对话记录', body: '仅清除内置对话页展示记录，不影响长期记忆与后端会话。', confirmText: '清空', danger: true });
    if (!r.ok) return;
    await api('/api/chat/clear', { method: 'POST', body: {} });
    toast('已清空对话记录', 'ok');
    await loadChat(true);
  }
  else if (action === 'data-backup') {
    openBackupModal(trigger);
  }
  else if (action === 'data-clear') {
    openClearModal(['sessions', 'panel_chat'], trigger);
  }
}

async function restoreBackup(kind, name) {
  const res = await confirmDialog({
    title: '从备份还原',
    body: `将用 <b class="mono">${esc(name)}</b> 覆盖当前${kind === 'persona' ? '人设' : '配置'}（覆盖前自动留底）。`,
    confirmText: '确认还原',
    danger: true,
  });
  if (!res.ok) return;
  try {
    const r = await api('/api/backups/restore', { method: 'POST', body: { kind, name, confirm: 'RESTORE' } });
    toast(r.reload ? '已还原并热重载' : '已还原', 'ok');
    state.dirty.persona = false; state.dirty.voice = false; state.dirty.qq = false;
    if (kind === 'persona') await loadPersona(true);
    else { await loadGateway(true); await loadQQ(true); }
    await loadOverview(true);
  } catch (err) {
    toast('还原失败：' + err.message, 'bad');
  }
}

async function handleServiceAction(sid, action) {
  if (action === 'stop' && sid === 'snowluma') {
    const r = await confirmDialog({ title: '停止 SnowLuma', body: 'OneBot 将下线，QQ 客户端不受影响。', confirmText: '停止', danger: true });
    if (!r.ok) return;
    await runAction({ action: 'service.stop', target: sid, confirm: 'STOP-SNOWLUMA' });
    return;
  }
  await runAction({ action: `service.${action}`, target: sid });
}

async function shutdownPanel() {
  let info;
  try { info = await api('/api/exit-info'); } catch { info = { count: 0, services: [], gameRunning: false }; }
  const names = (info.services || []).map((i) => i.name).filter(Boolean);
  const body = info.count
    ? `仍有 <b>${info.count}</b> 个托管进程在运行（${esc(names.join('、'))}）。`
    : '当前无运行中的托管进程。';
  const res = await confirmDialog({
    title: '退出 CompanionBot',
    body,
    secondaryText: '只退出界面',
    confirmText: '一并退出',
    danger: true,
  });
  if (!res.ok) return;
  const bridge = window.companionbotDesktop?.app;
  if (bridge?.exit) {
    await bridge.exit(res.choice === 'secondary' ? 'app' : 'all');
    return;
  }
  if (res.choice === 'secondary') { toast('请直接关闭浏览器标签页', 'warn'); return; }
  await api('/api/shutdown', { method: 'POST', body: { confirm: 'QUIT' } });
  toast('正在停止托管服务并退出…', 'warn');
  $$('button').forEach((b) => { b.disabled = true; });
  setTimeout(() => window.close(), 1200);
}

/* ---------------------------------------------------------------- polling */
async function loadOverview(force = false) {
  return dedupedLoad(force ? 'overview:force' : 'overview', async () => {
    state.loading.overview = true;
    try {
      const needDash = state.page === 'overview' || !state.dashboard;
      const knowRelNeeded = Boolean((state.dashboard?.widgets || []).some((w) => w.id === 'ext-relationship:card'));
      const needRelParallel = state.page === 'overview' && knowRelNeeded && (!state.relationshipData || force);
      const [data, dash, rel] = await Promise.all([
        api('/api/overview' + (force ? '?fresh=1' : '')),
        needDash ? api('/api/dashboard' + (force ? '?fresh=1' : '')).catch(() => null) : Promise.resolve(null),
        needRelParallel ? api('/api/relationship').catch(() => state.relationshipData) : Promise.resolve(null),
      ]);
      state.overview = data;
      state.fetchedAt.overview = Date.now();
      state.swrStalePages.delete('overview');
      if (dash) {
        state.dashboard = dash;
        swrWrite('dashboard', dash);
      }
      if (rel) {
        state.relationshipData = rel;
        swrWrite('relationship', rel);
      }
      swrWrite('overview', data);
      if (data.extensions && !state.extensionsData) state.extensionsData = data.extensions;
      const widgets = state.dashboard?.widgets || [];
      renderShell(data);
      if (state.page === 'overview' || !state.renderedPages.has('overview')) {
        renderOverview(data);
        clearPageSkeleton('overview');
        state.renderedPages.add('overview');
      }
      // If dashboard wasn't known before and needs relationship card, fetch in background without blocking first render
      if (!needRelParallel && state.page === 'overview' && widgets.some((w) => w.id === 'ext-relationship:card') && (!state.relationshipData || force)) {
        api('/api/relationship').then((freshRel) => {
          if (!freshRel) return;
          state.relationshipData = freshRel;
          swrWrite('relationship', freshRel);
          if (state.page === 'overview' && state.overview) renderOverview(state.overview);
        }).catch(() => {});
      }
      if (state.page === 'qq') renderQQStatus(data.capabilities?.qq || {});
      if (state.page === 'stardew') renderSDCaps(data.capabilities?.stardew || {});
      if (state.page === 'douyin') syncDouyinFromOverview(data.capabilities?.douyin || null);
      // 抖音已启用且核心在线时，自动在后台准备唯一的内置浏览器（静音、屏外），不再拉起独立 Edge
      const desktopDy = window.companionbotDesktop?.douyin;
      const dyCap = data.capabilities?.douyin;
      if (desktopDy && dyCap?.enabled && dyCap?.health && !dyCap?.ready && !state.douyinDesktopState?.created && !state.douyinUserClosed) {
        desktopDy.toggle(false).then((s) => { if (s) state.douyinDesktopState = s; }).catch(() => {});
      }
      if (state.page === 'voice') renderVoiceStatus(state.gateway);
      renderTopbarControls();
    } catch (err) {
      const sideSum = $('#side-summary');
      if (sideSum) {
        sideSum.title = '控制台服务离线';
        sideSum.innerHTML = '<span class="dot bad"></span><span class="side-status-text">控制台离线</span>';
      }
      if (state.page === 'overview') {
        const el = $('#overview-error');
        if (el) {
          el.textContent = '读取状态失败：' + err.message;
          el.classList.remove('hidden');
        }
      }
    } finally {
      state.loading.overview = false;
    }
  }, { force });
}

/* ------------------------------------------------------------------ init */
function initSidebar() {
  const toggle = $('#sidebar-toggle');
  if (!toggle) return;
  const key = 'control.sidebar.collapsed';
  const apply = (collapsed) => {
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? '展开侧边栏' : '收起侧边栏';
    setTimeout(syncDouyinViewport, 200);
  };
  let collapsed = false;
  try { collapsed = localStorage.getItem(key) === '1'; } catch {}
  apply(collapsed);
  toggle.addEventListener('click', () => {
    const next = !document.body.classList.contains('sidebar-collapsed');
    apply(next);
    try { localStorage.setItem(key, next ? '1' : '0'); } catch {}
  });
}

function bindEvents() {
  // 导航与页内 Tab
  $$('.nav-item[data-page]').forEach((item) => item.addEventListener('click', () => switchPage(item.dataset.page)));
  $('#topbar-tabs').addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) switchPage(`${state.page}/${tabBtn.dataset.tab}`);
  });

  // 总览主视觉区按钮（启动 / 停止核心）
  $('#overview-hero')?.addEventListener('click', async (e) => {
    const coreBtn = e.target.closest('[data-ov-action]');
    if (!coreBtn) return;
    const act = coreBtn.dataset.ovAction;
    if (act === 'core-start') {
      if (state.busy.core) return;
      state.busy.core = true;
      renderTopbarControls();
      if (state.overview) renderOverview(state.overview);
      try {
        await runAction({ action: 'core.start', target: 'core' }, { task: { kind: 'core', label: '启动核心' }, button: coreBtn });
      } finally {
        state.busy.core = false;
        renderTopbarControls();
        if (state.overview) renderOverview(state.overview);
      }
      return;
    }
    if (act === 'core-stop') {
      await handleTopOrDrawerAction('core-toggle', coreBtn);
      if (state.overview) renderOverview(state.overview);
    }
  });

  // 总览告警操作 / 关闭 与 侧边栏左下状态点击
  $('#alerts')?.addEventListener('click', async (e) => {
    const actBtn = e.target.closest('[data-alert-action]');
    if (actBtn) {
      if (actBtn.dataset.alertAction === 'core-start') {
        state.busy.core = true;
        renderTopbarControls();
        renderOverview(state.overview);
        try { await runAction({ action: 'core.start', target: 'core' }, { task: { kind: 'core', label: '启动核心' }, button: actBtn }); }
        finally { state.busy.core = false; renderTopbarControls(); }
      }
      return;
    }
    const disBtn = e.target.closest('[data-alert-dismiss]');
    if (disBtn) {
      state.dismissedAlerts.add(disBtn.dataset.alertDismiss);
      if (state.overview) renderOverview(state.overview);
    }
  });
  $('#side-summary')?.addEventListener('click', async () => {
    await switchPage('overview');
    requestAnimationFrame(() => {
      const proc = $('#dashboard-grid [data-widget-card="processes"]') || $('#services');
      proc?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  // 总览小组件网格（编辑模式：添加、移除、切换单双列、拖拽排序）与进程操作
  let dragWidgetId = null;
  $('#dashboard-reset-btn')?.addEventListener('click', (e) => resetDashboardLayout(e.currentTarget));
  $('#dashboard-picker')?.addEventListener('click', async (e) => {
    const addBtn = e.target.closest('[data-widget-add]');
    if (!addBtn) return;
    const avail = (state.dashboard?.available || []).find((a) => a.id === addBtn.dataset.widgetAdd);
    if (!avail) return;
    const list = (state.dashboard?.widgets || []).map((w) => ({ ...w }));
    if (!list.some((w) => w.id === avail.id)) {
      list.push({ id: avail.id, span: avail.defaultSpan || 1 });
      await saveDashboardLayout(list);
      if (avail.id === 'ext-relationship:card' && !state.relationshipData) {
        state.relationshipData = await api('/api/relationship').catch(() => null);
        if (state.overview) renderOverview(state.overview);
      }
    }
  });
  $('#dashboard-grid')?.addEventListener('click', async (e) => {
    const mvBtn = e.target.closest('[data-widget-move]');
    if (mvBtn) {
      const wid = mvBtn.dataset.widgetId;
      const delta = Number(mvBtn.dataset.widgetMove);
      const list = (state.dashboard?.widgets || []).map((w) => ({ ...w }));
      const idx = list.findIndex((w) => w.id === wid);
      const next = idx + delta;
      if (idx >= 0 && next >= 0 && next < list.length) {
        [list[idx], list[next]] = [list[next], list[idx]];
        await saveDashboardLayout(list);
      }
      return;
    }
    const spanBtn = e.target.closest('[data-widget-span]');
    if (spanBtn) {
      const wid = spanBtn.dataset.widgetSpan;
      const list = (state.dashboard?.widgets || []).map((w) => (w.id === wid ? { ...w, span: w.span === 2 ? 1 : 2 } : { ...w }));
      await saveDashboardLayout(list);
      return;
    }
    const remBtn = e.target.closest('[data-widget-remove]');
    if (remBtn) {
      const wid = remBtn.dataset.widgetRemove;
      const list = (state.dashboard?.widgets || []).filter((w) => w.id !== wid).map((w) => ({ ...w }));
      await saveDashboardLayout(list);
      return;
    }
    const term = e.target.closest('[data-svc-terminal]');
    if (term) { openLogDrawer(term.dataset.svcTerminal); return; }
    const act = e.target.closest('[data-svc-action]');
    if (act) { handleServiceAction(act.dataset.svc, act.dataset.svcAction); return; }
  });
  $('#dashboard-grid')?.addEventListener('dragstart', (e) => {
    const card = e.target.closest('[data-widget-card]');
    if (!card || !state.dashboardEdit) return;
    dragWidgetId = card.dataset.widgetCard;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragWidgetId);
    }
    card.classList.add('is-dragging');
  });
  $('#dashboard-grid')?.addEventListener('dragend', () => {
    dragWidgetId = null;
    $$('.widget-card.is-dragging', $('#dashboard-grid')).forEach((c) => c.classList.remove('is-dragging'));
  });
  $('#dashboard-grid')?.addEventListener('dragover', (e) => {
    if (!state.dashboardEdit || !dragWidgetId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  });
  $('#dashboard-grid')?.addEventListener('drop', async (e) => {
    if (!state.dashboardEdit || !dragWidgetId) return;
    e.preventDefault();
    const targetCard = e.target.closest('[data-widget-card]');
    if (!targetCard) return;
    const toId = targetCard.dataset.widgetCard;
    if (!toId || toId === dragWidgetId) return;
    const list = (state.dashboard?.widgets || []).map((w) => ({ ...w }));
    const fromIdx = list.findIndex((w) => w.id === dragWidgetId);
    const toIdx = list.findIndex((w) => w.id === toId);
    dragWidgetId = null;
    if (fromIdx >= 0 && toIdx >= 0) {
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      await saveDashboardLayout(list);
    }
  });

  // 顶栏与抽屉控制
  $('#topbar-controls').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-top-action]');
    if (btn) handleTopOrDrawerAction(btn.dataset.topAction, btn);
  });
  $('#topbar-more-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    const popupMenu = window.companionbotDesktop?.app?.popupMenu;
    // 在抖音页且内置浏览器处于显示态时，走 Electron 原生菜单（浮在 WebContentsView 之上，无白屏遮罩）
    if (state.page === 'douyin' && popupMenu && state.douyinDesktopState?.visible) {
      const list = state.currentMoreItems || [];
      if (!list.length) return;
      const items = list.map((it, idx) => {
        if (it.type === 'sep') return { type: 'separator' };
        if (it.type === 'title') return { label: it.label, enabled: false };
        return { id: String(idx), label: it.label };
      });
      const r = e.currentTarget.getBoundingClientRect();
      const picked = await popupMenu({ items, x: Math.round(r.left), y: Math.round(r.bottom + 4) }).catch(() => null);
      if (picked === null || picked === undefined) return;
      const chosen = list[Number(picked)];
      if (!chosen) return;
      if (chosen.action) await handleTopOrDrawerAction(chosen.action, e.currentTarget);
      else if (chosen.openTarget) await api('/api/open-folder', { method: 'POST', body: { target: chosen.openTarget } }).catch((err) => toast(err.message, 'bad'));
      else if (chosen.restore) {
        const [kind, name] = chosen.restore.split('|');
        await restoreBackup(kind, name);
      }
      return;
    }
    const menu = $('#topbar-more-menu');
    const willOpen = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !willOpen);
    $('#topbar-more-btn').setAttribute('aria-expanded', String(willOpen));
    syncDouyinViewport();
  });
  $('#topbar-more-menu').addEventListener('click', (e) => {
    const act = e.target.closest('[data-top-action]');
    if (act) { handleTopOrDrawerAction(act.dataset.topAction, act); return; }
    const rst = e.target.closest('[data-restore-backup]');
    if (rst) {
      closeMoreMenu();
      const [kind, name] = rst.dataset.restoreBackup.split('|');
      restoreBackup(kind, name);
    }
  });
  $('#drawer-foot').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-drawer-action]');
    if (btn) handleTopOrDrawerAction(btn.dataset.drawerAction, btn);
  });
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#refresh-btn').addEventListener('click', refreshCurrent);
  $('#auto-toggle').addEventListener('change', (e) => { state.auto = e.target.checked; });

  // 主题与日志抽屉
  $('#theme-toggle').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
  $('#log-drawer-toggle').addEventListener('click', toggleLogDrawer);
  $('#log-close').addEventListener('click', closeLogDrawer);
  $('#log-expand').addEventListener('click', () => {
    state.logExpanded = !state.logExpanded;
    $('#log-drawer').classList.toggle('expanded', state.logExpanded);
    $('#log-expand').textContent = state.logExpanded ? '标准' : '放大';
    setTimeout(syncDouyinViewport, 220);
  });
  $('#log-source').addEventListener('change', loadLogs);
  $('#log-lines').addEventListener('change', loadLogs);
  $('#log-refresh').addEventListener('click', loadLogs);
  $('#log-auto').addEventListener('change', () => { if ($('#log-auto').checked) loadLogs(); });
  $('#term-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-term-source]');
    if (tab) {
      $('#log-source').value = tab.dataset.termSource;
      loadLogs();
    }
  });
  $('#log-open').addEventListener('click', () => api('/api/open-folder', { method: 'POST', body: { target: 'logs' } }).catch((err) => toast(err.message, 'bad')));

  // 全局点击委托（目录/扩展/收藏/提供方/Mod/记忆/QQ消息/表情包）
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('#topbar-more-wrap')) closeMoreMenu();
    const open = e.target.closest('[data-open-target]');
    if (open) { closeMoreMenu(); await api('/api/open-folder', { method: 'POST', body: { target: open.dataset.openTarget } }).catch((err) => toast(err.message, 'bad')); return; }
    const navTgt = e.target.closest('[data-nav-target]');
    if (navTgt) { await switchPage(navTgt.dataset.navTarget); return; }
    const favHint = e.target.closest('#nav-favorites [data-page]');
    if (favHint) { await switchPage(favHint.dataset.page); return; }
    const openExtBtn = e.target.closest('[data-open-ext]');
    if (openExtBtn) {
      if (favSuppressClick && openExtBtn.closest('#nav-favorites')) return;
      await openExtension(openExtBtn.dataset.openExt);
      return;
    }
    const favBtn = e.target.closest('[data-ext-fav]');
    if (favBtn) { await toggleExtFavorite(favBtn.dataset.extFav); return; }
    const aliasBtn = e.target.closest('[data-ext-alias]');
    if (aliasBtn) { openAliasModal(aliasBtn.dataset.extAlias); return; }
    const provAct = e.target.closest('[data-provider-activate]');
    if (provAct) { const [k, id] = provAct.dataset.providerActivate.split('|'); await activateProvider(k, id); return; }
    const provEdit = e.target.closest('[data-provider-edit]');
    if (provEdit) { const [k, id] = provEdit.dataset.providerEdit.split('|'); openProviderModal(k, id); return; }
    const provDel = e.target.closest('[data-provider-delete]');
    if (provDel) { const [k, id] = provDel.dataset.providerDelete.split('|'); await deleteProvider(k, id); return; }
    const svcAct = e.target.closest('[data-svc-action]');
    if (svcAct && !svcAct.closest('#dashboard-grid')) { await handleServiceAction(svcAct.dataset.svc, svcAct.dataset.svcAction); return; }
    const cfgBtn = e.target.closest('[data-plugin-config]');
    if (cfgBtn) { openPluginConfig(cfgBtn.dataset.pluginConfig); return; }
    const modBtn = e.target.closest('[data-mod-folder]');
    if (modBtn) { await toggleStardewMod(modBtn.dataset.modFolder, modBtn.dataset.modEnabled !== '1'); return; }
    const unloadBtn = e.target.closest('[data-model-unload]');
    if (unloadBtn) { await unloadLocalModel(unloadBtn.dataset.modelUnload); return; }
    const stickerCard = e.target.closest('[data-sticker-open]');
    if (stickerCard) { openStickerModal(stickerCard.dataset.stickerOpen); return; }
    const dshDel = e.target.closest('[data-dsh-delete]');
    if (dshDel) { await deleteDshSession(dshDel.dataset.dshDelete); return; }
    const memBtn = e.target.closest('[data-memory-delete]');
    if (memBtn) {
      const r = await confirmDialog({ title: '删除记忆', body: '删除前会自动备份记忆文件。', confirmText: '删除', danger: true });
      if (!r.ok) return;
      await api('/api/data/memory/delete', { method: 'POST', body: { file: memBtn.dataset.memoryFile, id: memBtn.dataset.memoryDelete, confirm: 'DELETE' } });
      toast('已删除记忆', 'ok');
      await Promise.all([loadData(true), loadOverview(true), loadBackups(true)]);
      return;
    }
    const qqOpen = e.target.closest('[data-qq-open]');
    if (qqOpen) {
      const [account, isGroup, sessionId] = qqOpen.dataset.qqOpen.split('|');
      await openQQSession(account, isGroup === '1', sessionId, qqOpen);
    }
  });

  // 常用扩展长按拖动排序
  initFavoritesDragSort();

  // 人格列表卡片 & 页内详情表单
  $('#persona-grid')?.addEventListener('click', async (e) => {
    const actBtn = e.target.closest('[data-persona-activate]');
    if (actBtn) { await activatePersonaCard(actBtn.dataset.personaActivate, actBtn); return; }
    const editBtn = e.target.closest('[data-persona-edit]');
    if (editBtn) { openPersonaEditor(editBtn.dataset.personaEdit); return; }
    const dupBtn = e.target.closest('[data-persona-duplicate]');
    if (dupBtn) { await duplicatePersonaCard(dupBtn.dataset.personaDuplicate, dupBtn); return; }
    const delBtn = e.target.closest('[data-persona-delete]');
    if (delBtn) { await deletePersonaCard(delBtn.dataset.personaDelete, delBtn); return; }
    const card = e.target.closest('[data-persona-card]');
    if (card) openPersonaEditor(card.dataset.personaCard);
  });
  $('#persona-grid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('button')) return;
    const card = e.target.closest('[data-persona-card]');
    if (card) { e.preventDefault(); openPersonaEditor(card.dataset.personaCard); }
  });
  $('#persona-back-btn')?.addEventListener('click', closePersonaEditor);
  $('#persona-import-toggle')?.addEventListener('click', () => togglePersonaImport());
  $('#persona-import-run')?.addEventListener('click', runPersonaParse);
  $('#persona-import-from-form')?.addEventListener('click', fillImportFromCurrentForm);
  $('#persona-import-undo')?.addEventListener('click', undoPersonaParse);
  $('#persona-import-text')?.addEventListener('input', () => {
    clearPersonaImportError();
    updatePersonaImportCount();
  });
  $('#persona-preview-toggle')?.addEventListener('click', () => {
    state.personaPreviewOpen = !state.personaPreviewOpen;
    $('#persona-preview-box')?.classList.toggle('hidden', !state.personaPreviewOpen);
    $('#persona-preview-toggle')?.setAttribute('aria-expanded', String(state.personaPreviewOpen));
    $('#persona-preview-toggle').textContent = state.personaPreviewOpen ? '收起完整文本' : '预览完整文本';
    personaCount();
  });

  // 扩展中心过滤 & 启用开关
  $('#ext-filter-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ext-cat]');
    if (!tab) return;
    state.extCat = tab.dataset.extCat;
    $$('#ext-filter-tabs [data-ext-cat]').forEach((b) => b.classList.toggle('active', b === tab));
    renderExtensions();
  });
  $('#ext-list')?.addEventListener('change', (e) => {
    const t = e.target.closest('[data-ext-toggle]');
    if (t) toggleExtension(t.dataset.extToggle, t.checked);
  });

  // 表情包管理
  $('#sticker-filter-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-sticker-src]');
    if (!tab) return;
    state.stickerSrc = tab.dataset.stickerSrc;
    $$('#sticker-filter-tabs [data-sticker-src]').forEach((b) => b.classList.toggle('active', b === tab));
    renderStickers();
  });
  $('#sticker-search')?.addEventListener('input', (e) => {
    state.stickerSearch = e.target.value;
    renderStickers();
  });
  $('#sticker-upload-input')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await handleStickerUpload(f);
  });
  $('#sticker-grid')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-sticker-open]');
    if (card) { e.preventDefault(); openStickerModal(card.dataset.stickerOpen); }
  });

  // 记忆与会话控制 + 备份管理 + 关系详情配置 + 语音/算力提供方新增
  $('#data-summary')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-summary-tab]');
    if (btn) switchMemoryTab(btn.dataset.summaryTab);
  });
  $('#memory-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-memory-tab]');
    if (tab) switchMemoryTab(tab.dataset.memoryTab);
  });
  $('#session-reset-btn')?.addEventListener('click', (e) => openClearModal(['sessions', 'panel_chat'], e.currentTarget));
  $('#memory-clear-btn')?.addEventListener('click', (e) => openClearModal(['memory'], e.currentTarget));
  $('#memory-search')?.addEventListener('input', (e) => {
    state.memorySearch = e.target.value;
    if (state.data) renderData(state.data);
  });
  $('#backup-filter-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-backup-kind]');
    if (!tab) return;
    state.backupKind = tab.dataset.backupKind;
    state.backupSelected.clear();
    loadBackups(true);
  });
  $('#backup-select-all')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    state.backupSelected.clear();
    $$('#data-backup-list [data-backup-check]').forEach((cb) => {
      cb.checked = checked;
      if (checked) state.backupSelected.add(cb.dataset.backupCheck);
      cb.closest('.backup-row')?.classList.toggle('is-selected', checked);
    });
    updateBackupSelectionUI();
  });
  $('#backup-create-btn')?.addEventListener('click', (e) => openBackupModal(e.currentTarget));
  $('#backup-batch-delete-btn')?.addEventListener('click', (e) => deleteBackupsByIds([...state.backupSelected], e.currentTarget));
  $('#backup-prune-btn')?.addEventListener('click', (e) => pruneOldAutoBackups(e.currentTarget));
  $('#backup-list-error')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-backup-retry]')) loadBackups(true);
  });
  $('#data-backup-list')?.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-backup-check]');
    if (!cb) return;
    const id = cb.dataset.backupCheck;
    if (cb.checked) state.backupSelected.add(id);
    else state.backupSelected.delete(id);
    cb.closest('.backup-row')?.classList.toggle('is-selected', cb.checked);
    updateBackupSelectionUI();
  });
  $('#data-backup-list')?.addEventListener('click', async (e) => {
    if (e.target.closest('[data-backup-retry]')) { await loadBackups(true); return; }
    const emptyCreate = e.target.closest('[data-backup-empty-create]');
    if (emptyCreate) { openBackupModal(emptyCreate); return; }
    if (e.target.closest('[data-backup-empty-reset]')) { state.backupKind = 'all'; await loadBackups(true); return; }
    const restoreBtn = e.target.closest('[data-backup-restore]');
    if (restoreBtn) { openRestoreModal(restoreBtn.dataset.backupRestore, restoreBtn); return; }
    const noteBtn = e.target.closest('[data-backup-note]');
    if (noteBtn) { openBackupNoteModal(noteBtn.dataset.backupNote, noteBtn); return; }
    const openBtn = e.target.closest('[data-backup-open]');
    if (openBtn) { await openBackupDir(openBtn.dataset.backupOpen, openBtn); return; }
    const delBtn = e.target.closest('[data-backup-delete]');
    if (delBtn) { await deleteBackupsByIds([delBtn.dataset.backupDelete], delBtn); }
  });

  // 两步清空 / 手动备份 / 恢复 / 改备注弹窗交互
  $('#clear-scope-list')?.addEventListener('change', updateClearRuntimeWarn);
  $('#clear-modal-close')?.addEventListener('click', () => closeClearModal());
  $('#clear-cancel-btn')?.addEventListener('click', () => closeClearModal());
  $('#clear-next-btn')?.addEventListener('click', () => {
    const scopes = updateClearRuntimeWarn();
    if (!scopes.length) {
      setNotice($('#clear-modal-msg'), 'bad', '请至少勾选一项要清空的数据类别。');
      return;
    }
    if (state.clearModal) state.clearModal.scopes = scopes;
    setClearStep(2);
  });
  $('#clear-back-btn')?.addEventListener('click', () => setClearStep(1));
  $('#clear-direct-btn')?.addEventListener('click', () => submitClearData(false));
  $('#clear-backup-go-btn')?.addEventListener('click', () => submitClearData(true));
  $('#data-clear-modal')?.addEventListener('click', (e) => { if (e.target === $('#data-clear-modal')) closeClearModal(); });

  $('#backup-scope-list')?.addEventListener('change', () => {
    const scopes = syncScopeCardsChecked($('#backup-scope-list'));
    if (scopes.length) setNotice($('#backup-modal-msg'), '', '');
  });
  $('#backup-modal-close')?.addEventListener('click', () => closeBackupModal());
  $('#backup-modal-cancel')?.addEventListener('click', () => closeBackupModal());
  $('#backup-modal-submit')?.addEventListener('click', submitManualBackup);
  $('#backup-note-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitManualBackup(); }
  });
  $('#data-backup-modal')?.addEventListener('click', (e) => { if (e.target === $('#data-backup-modal')) closeBackupModal(); });

  $('#restore-scope-list')?.addEventListener('change', updateRestoreWarnings);
  $('#restore-modal-close')?.addEventListener('click', () => closeRestoreModal());
  $('#restore-modal-cancel')?.addEventListener('click', () => closeRestoreModal());
  $('#restore-modal-submit')?.addEventListener('click', submitRestoreBackup);
  $('#data-restore-modal')?.addEventListener('click', (e) => { if (e.target === $('#data-restore-modal')) closeRestoreModal(); });

  $('#backup-note-close')?.addEventListener('click', () => closeBackupNoteModal());
  $('#backup-note-cancel')?.addEventListener('click', () => closeBackupNoteModal());
  $('#backup-note-save')?.addEventListener('click', submitBackupNote);
  $('#backup-note-edit-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitBackupNote(); }
  });
  $('#backup-note-modal')?.addEventListener('click', (e) => { if (e.target === $('#backup-note-modal')) closeBackupNoteModal(); });
  $('#rel-ext-config-btn')?.addEventListener('click', async () => {
    if (!state.pluginConfigs || !Object.keys(state.pluginConfigs).length) await loadPluginConfigs();
    openPluginConfig('dsh-relationship');
  });
  $('#voice-provider-add-btn')?.addEventListener('click', () => openProviderModal('voice'));
  $('#runtime-provider-add-btn')?.addEventListener('click', () => openProviderModal('runtime'));
  $('#prov-launcher-enabled')?.addEventListener('change', syncProviderLauncherFields);

  // QQ 抽屉预检与 Token 显隐
  $('#qq-preflight').addEventListener('click', () => runAction({ action: 'qq.preflight', target: 'qq' }));
  $('#qq-token-reveal').addEventListener('click', () => {
    const input = $('#qq-onebot-token');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('#qq-token-reveal').textContent = show ? '隐藏' : '显示';
  });

  // 星露谷操作
  $('#sd-actions').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tool]');
    if (!btn) return;
    const args = btn.dataset.tool === 'stardew_set_auto_combat'
      ? { companion: $('#sd-companion').value || 'Companion1', enabled: btn.dataset.enabled === 'true' }
      : {};
    runAction({ action: 'stardew.tool', target: 'stardew', params: { name: btn.dataset.tool, args } });
  });
  $('#sd-mode-apply').addEventListener('click', () => {
    runAction({ action: 'stardew.tool', target: 'stardew', params: { name: 'stardew_set_mode', args: { companion: $('#sd-companion').value, mode: $('#sd-mode').value } } });
  });
  $('#sd-backup').addEventListener('click', () => runAction({ action: 'stardew.backup', target: 'stardew' }));

  // 抖音舞台打开与 ResizeObserver
  $('#douyin-stage-open').addEventListener('click', async () => {
    state.douyinUserClosed = false;
    state.douyinUserHidden = false;
    state.douyinDesktopActive = true;
    await syncDouyinViewport();
    renderTopbarControls();
  });
  wireScreenInput();
  if (typeof ResizeObserver !== 'undefined') {
    let rafId = 0;
    state.douyinResizeObserver = new ResizeObserver(() => {
      if (state.page !== 'douyin' || rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (state.page === 'douyin') syncDouyinViewport();
      });
    });
    const host = $('#douyin-stage-host');
    if (host) state.douyinResizeObserver.observe(host);
  }
  window.addEventListener('resize', () => { if (state.page === 'douyin') syncDouyinViewport(); });
  const desktopDouyin = window.companionbotDesktop?.douyin;
  if (desktopDouyin) {
    desktopDouyin.onState?.((s) => {
      state.douyinDesktopState = s;
      if (!s?.created) state.douyinDesktopLoggedIn = null;
      else probeDouyinDesktopLogin();
      if (state.page === 'douyin') renderTopbarControls();
    });
    desktopDouyin.onToggleRequest?.(async () => {
      if (state.page !== 'douyin') {
        state.douyinUserHidden = false;
        state.douyinDesktopActive = true;
        await switchPage('douyin');
      } else {
        state.douyinDesktopActive = !state.douyinDesktopActive;
        state.douyinUserHidden = !state.douyinDesktopActive;
        await syncDouyinViewport();
        renderTopbarControls();
      }
    });
    desktopDouyin.state?.().then((s) => { state.douyinDesktopState = s; }).catch(() => {});
  }

  // 数据管理 QQ 消息弹窗
  $('#qq-admin-close')?.addEventListener('click', closeQQAdminModal);
  $('#qq-admin-modal')?.addEventListener('click', (e) => { if (e.target === $('#qq-admin-modal')) closeQQAdminModal(); });
  $('#qq-select-all').addEventListener('change', (e) => {
    $$('#qq-message-list [data-qq-hash]').forEach((b) => { b.checked = e.target.checked; });
    updateQQSelection();
  });
  $('#qq-message-list').addEventListener('change', updateQQSelection);
  $('#qq-delete-selected').addEventListener('click', () => deleteQQMessages(false));
  $('#qq-delete-all').addEventListener('click', () => deleteQQMessages(true));

  // 视觉分段切换 & 模型列表
  $('#vision-mode-seg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-vision-mode]');
    if (!btn) return;
    setVisionModeUI(btn.dataset.visionMode);
    state.dirty.vision = true;
    renderTopbarControls();
  });
  $('#model-list-btn').addEventListener('click', fetchModelList);

  // Dirty 脏状态监听
  ['#pf-name', '#pf-tagline', '#pf-core', '#pf-style', '#pf-examples', '#pf-background', '#pf-rules'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => {
      clearPersonaFieldErrors();
      personaCount();
      state.dirty.persona = true;
      renderTopbarControls();
    });
  });
  $('#voice-chance').addEventListener('input', voicePercent);
  $('#voice-cfgscale').addEventListener('input', cfgScaleText);
  ['#voice-chance', '#voice-maxchars', '#voice-id', '#voice-hint', '#voice-cfgscale', '#voice-suppress', '#voice-tts'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => { state.dirty.voice = true; renderTopbarControls(); });
    el.addEventListener('change', () => { state.dirty.voice = true; renderTopbarControls(); });
  });
  ['#qq-masters', '#qq-bots', '#qq-onebot-api', '#qq-onebot-token', '#qq-group-keyword', '#qq-line-gap', '#qq-dry-run', '#qq-silent', '#qq-quote'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => { state.dirty.qq = true; renderTopbarControls(); renderDrawerFoot(); });
    el.addEventListener('change', () => { state.dirty.qq = true; renderTopbarControls(); renderDrawerFoot(); });
  });
  ['#model-kind', '#model-base', '#model-name', '#model-key', '#model-effort', '#model-ctx', '#model-max', '#model-clear-key'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => { state.dirty.model = true; renderTopbarControls(); });
    el.addEventListener('change', () => {
      state.dirty.model = true;
      if (s === '#model-kind') modelKindHelp();
      renderTopbarControls();
    });
  });
  ['#vision-api-kind', '#vision-api-base', '#vision-api-model', '#vision-api-key', '#vision-clear-key', '#vision-local-protocol', '#vision-local-base', '#vision-local-model', '#vision-local-keepalive'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => { state.dirty.vision = true; renderTopbarControls(); });
    el.addEventListener('change', () => { state.dirty.vision = true; renderTopbarControls(); });
  });
  ['#douyin-recipient', '#douyin-poll', '#douyin-autoreply', '#douyin-watch-mode', '#douyin-cdp', '#douyin-im-receive', '#douyin-friend-uid', '#douyin-refresh-interval', '#douyin-watch-frames', '#douyin-watch-side', '#douyin-visibility', '#douyin-cdp-port', '#douyin-edge-cdp-port', '#douyin-autonomy-enabled', '#douyin-autonomy-thoughts', '#douyin-autonomy-interval', '#douyin-autonomy-rounds', '#douyin-max-shares', '#douyin-max-comments', '#douyin-use-open-cli', '#douyin-open-cli-bin'].forEach((s) => {
    const el = $(s);
    if (!el) return;
    el.addEventListener('input', () => { state.dirty.douyin = true; renderDrawerFoot(); });
    el.addEventListener('change', () => { state.dirty.douyin = true; renderDrawerFoot(); });
  });
  $('#douyin-cli-install-btn')?.addEventListener('click', installDouyinOpenCli);
  $('#douyin-cli-check-btn')?.addEventListener('click', checkDouyinOpenCliUpdate);
  $('#douyin-cli-login-btn')?.addEventListener('click', () => {
    const alreadyAuth = Boolean(state.douyin?.openCli?.authorized);
    startDouyinOpenCliLogin(alreadyAuth);
  });
  $('#douyin-cli-logout-btn')?.addEventListener('click', logoutDouyinOpenCli);
  $('#douyin-cli-qr-confirm-btn')?.addEventListener('click', () => completeDouyinOpenCliLogin(true));
  $('#douyin-cli-qr-refresh-btn')?.addEventListener('click', () => startDouyinOpenCliLogin(true));
  $('#douyin-cli-qr-cancel-btn')?.addEventListener('click', () => {
    stopDouyinCliQrPolling(true);
    setDouyinCliMsg('', '');
  });

  // 顶部返回与内置对话交互
  $('#topbar-back-btn')?.addEventListener('click', () => {
    switchPage(state.returnPage || 'extensions');
  });
  $('#topbar-controls')?.addEventListener('change', (e) => {
    if (e.target?.id === 'chat-policy-select') changeChatPolicy(e.target.value);
  });
  $('#chat-send-btn')?.addEventListener('click', sendChatMessage);
  $('#chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChatMessage();
    }
  });
  $('#chat-messages')?.addEventListener('click', async (e) => {
    const apprBtn = e.target.closest('[data-chat-approve]');
    if (apprBtn) {
      await submitChatApproval(apprBtn.dataset.approvalId, apprBtn.dataset.chatApprove === 'allow', apprBtn);
      return;
    }
    const speakBtn = e.target.closest('[data-chat-speak]');
    if (speakBtn) {
      await speakChatText(speakBtn.dataset.chatSpeak, speakBtn);
    }
  });

  // 弹窗与退出
  $('#shutdown-btn').addEventListener('click', shutdownPanel);
  $('#confirm-ok').addEventListener('click', () => settleConfirm(true));
  $('#confirm-secondary').addEventListener('click', () => settleConfirm(true, 'secondary'));
  $('#confirm-cancel').addEventListener('click', () => settleConfirm(false));
  $('#confirm-cancel-x').addEventListener('click', () => settleConfirm(false));
  $('#confirm-check').addEventListener('change', (e) => {
    const wrap = $('#confirm-check-wrap');
    if (!wrap.classList.contains('hidden') && wrap.dataset.optional !== '1') {
      $('#confirm-ok').disabled = !e.target.checked;
    }
  });
  $('#confirm').addEventListener('click', (e) => { if (e.target === $('#confirm')) settleConfirm(false); });
  $('#job-close').addEventListener('click', () => { $('#job-modal').classList.add('hidden'); state.activeJobId = null; modalFocusOut($('#job-modal')); });
  $('#config-save').addEventListener('click', savePluginConfig);
  $('#config-cancel').addEventListener('click', closePluginConfig);
  $('#config-close-x').addEventListener('click', closePluginConfig);
  $('#config-modal').addEventListener('click', (e) => { if (e.target === $('#config-modal')) closePluginConfig(); });

  $('#provider-modal-close')?.addEventListener('click', closeProviderModal);
  $('#provider-modal-cancel')?.addEventListener('click', closeProviderModal);
  $('#provider-modal-save')?.addEventListener('click', saveProviderModal);
  $('#provider-modal')?.addEventListener('click', (e) => { if (e.target === $('#provider-modal')) closeProviderModal(); });

  $('#sticker-modal-close')?.addEventListener('click', closeStickerModal);
  $('#sticker-modal-save')?.addEventListener('click', saveStickerModal);
  $('#sticker-modal-autotag')?.addEventListener('click', autoTagSticker);
  $('#sticker-modal-delete')?.addEventListener('click', deleteStickerModal);
  $('#sticker-modal')?.addEventListener('click', (e) => { if (e.target === $('#sticker-modal')) closeStickerModal(); });

  $('#alias-modal-close')?.addEventListener('click', closeAliasModal);
  $('#alias-cancel')?.addEventListener('click', closeAliasModal);
  $('#alias-save')?.addEventListener('click', saveAliasModal);
  $('#alias-modal')?.addEventListener('click', (e) => { if (e.target === $('#alias-modal')) closeAliasModal(); });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const modal = $('#cmd-palette-modal');
      if (modal && !modal.classList.contains('hidden')) closeCmdPalette();
      else openCmdPalette(document.activeElement);
      return;
    }
    trapModalTab(e);
    if (e.altKey && e.key === 'ArrowLeft' && PAGE_META[state.page]?.extId) {
      e.preventDefault();
      switchPage(state.returnPage || 'extensions');
      return;
    }
    if (e.key === 'Escape') {
      closeMoreMenu();
      if (!$('#confirm').classList.contains('hidden')) settleConfirm(false);
      else if (!$('#cmd-palette-modal')?.classList.contains('hidden')) closeCmdPalette();
      else if (!$('#job-modal').classList.contains('hidden')) { $('#job-modal').classList.add('hidden'); state.activeJobId = null; modalFocusOut($('#job-modal')); }
      else if (!$('#data-clear-modal')?.classList.contains('hidden')) closeClearModal();
      else if (!$('#data-backup-modal')?.classList.contains('hidden')) closeBackupModal();
      else if (!$('#data-restore-modal')?.classList.contains('hidden')) closeRestoreModal();
      else if (!$('#backup-note-modal')?.classList.contains('hidden')) closeBackupNoteModal();
      else if (!$('#qq-admin-modal').classList.contains('hidden')) closeQQAdminModal();
      else if (!$('#provider-modal').classList.contains('hidden')) closeProviderModal();
      else if (!$('#sticker-modal').classList.contains('hidden')) closeStickerModal();
      else if (!$('#alias-modal').classList.contains('hidden')) closeAliasModal();
      else if (!$('#config-modal').classList.contains('hidden')) closePluginConfig();
      else if (state.drawer) closeDrawer();
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.auto) loadOverview(true); });
  window.addEventListener('beforeunload', (e) => {
    if (Object.values(state.dirty).some(Boolean)) { e.preventDefault(); e.returnValue = ''; }
  });
  const onHistory = () => {
    const route = (location.hash || '#overview').replace('#', '');
    switchPage(route, { fromPop: true });
  };
  window.addEventListener('popstate', onHistory);
  window.addEventListener('hashchange', onHistory);
}

/* ---------------------------------------------- titlebar & command palette */
function buildCmdPaletteItems() {
  const extBox = state.extensionsData || state.overview?.extensions;
  const exts = extBox?.extensions || [];
  const enabledMap = new Map(exts.map((e) => [e.id, e.enabled !== false]));
  const items = [
    { id: 'page:overview', kind: '页面', title: '总览', desc: '小组件看板、服务状态与显存', kw: 'overview dashboard home', run: () => switchPage('overview') },
    { id: 'page:chat', kind: '页面', title: '对话', desc: '与她直接文字聊天', kw: 'chat talk message', run: () => switchPage('chat') },
    { id: 'page:persona', kind: '页面', title: '人格', desc: '管理人格卡片与提示词设定', kw: 'persona character prompt', run: () => switchPage('persona') },
    { id: 'page:model', kind: '页面', title: '对话模型', desc: '配置 LLM 接口与密钥', kw: 'model api key llm', run: () => switchPage('model') },
    { id: 'page:memory', kind: '页面', title: '记忆与会话', desc: '长期记忆、历史会话与备份恢复', kw: 'memory session backup', run: () => switchPage('memory') },
    { id: 'page:extensions', kind: '页面', title: '扩展中心', desc: '管理渠道、能力扩展与置顶常用', kw: 'extensions plugins', run: () => switchPage('extensions') },
  ];
  const extPages = [
    ['ext-qq', 'qq', 'QQ 渠道', 'QQ 小号挂接与消息策略', 'qq onebot snowluma'],
    ['ext-douyin', 'douyin', '抖音渠道', '内置抖音浏览与自主巡航', 'douyin video patrol'],
    ['ext-stardew', 'stardew', '星露谷联机', '星露谷 MCP 桥、Mods 与存档', 'stardew smapi game'],
    ['ext-voice', 'voice', '语音合成', 'TTS 声线与 Breeze 发声桥', 'voice tts breeze speaker'],
    ['ext-vision', 'vision', '视觉与本地算力', '视觉模型与 Ollama 本地模型', 'vision ollama local'],
    ['ext-stickers', 'stickers', '表情包管理', '本地与 QQ 表情包标注同步', 'stickers emoji'],
    ['ext-relationship', 'relationship', '好感与关系', '好感度、情绪状态与共同经历', 'relationship affinity mood'],
  ];
  for (const [extId, pageId, title, desc, kw] of extPages) {
    if (enabledMap.has(extId) && !enabledMap.get(extId)) continue;
    items.push({ id: `ext:${pageId}`, kind: '扩展', title, desc, kw, run: () => switchPage(pageId) });
  }
  const services = state.overview?.services || [];
  const coreUp = services.some((s) => !s.external && s.state === 'up');
  items.push(
    { id: 'act:core', kind: '操作', title: coreUp ? '停止陪玩核心' : '启动陪玩核心', desc: '一键启停核心、发声桥与网关', kw: 'core start stop', run: () => handleTopOrDrawerAction('core-toggle', $('#titlebar-core-btn')) },
    { id: 'act:theme', kind: '操作', title: document.documentElement.dataset.theme === 'dark' ? '切换为浅色模式' : '切换为深色模式', desc: '同步窗口标题栏与面板配色', kw: 'theme dark light mode', run: () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark') },
    { id: 'act:logs', kind: '操作', title: '打开 / 收起终端日志', desc: '查看核心、发声桥与通道输出', kw: 'logs terminal output', run: () => openLogDrawer() },
    { id: 'act:refresh', kind: '操作', title: '刷新当前页面', desc: '强制重新拉取当前页最新状态', kw: 'refresh reload', run: () => refreshCurrent() },
    { id: 'act:dash-edit', kind: '操作', title: '编辑总览小组件', desc: '跳转到总览并切换编辑模式', kw: 'dashboard edit layout', run: async () => { await switchPage('overview'); if (!state.dashboardEdit) handleTopOrDrawerAction('dashboard-edit'); } },
  );
  if (window.companionbotDesktop?.window?.setAlwaysOnTop) {
    items.push({
      id: 'act:pin',
      kind: '窗口',
      title: '切换窗口置顶',
      desc: '保持 CompanionBot 浮在其他窗口前方',
      kw: 'pin always on top window',
      run: () => $('#titlebar-pin-btn')?.click(),
    });
  }
  return items;
}

function renderCmdPaletteList() {
  const list = $('#cmd-palette-list');
  if (!list) return;
  const q = ($('#cmd-palette-input')?.value || '').trim().toLowerCase();
  const all = buildCmdPaletteItems();
  const filtered = q
    ? all.filter((it) => `${it.title} ${it.desc} ${it.kind} ${it.kw}`.toLowerCase().includes(q))
    : all;
  state.cmdPaletteItems = filtered;
  if (state.cmdPaletteIndex >= filtered.length) state.cmdPaletteIndex = 0;
  if (!filtered.length) {
    setHtml(list, '<div class="plugin-empty">没有匹配的页面或操作</div>');
    return;
  }
  setHtml(list, filtered.map((it, idx) => `<button type="button" class="cmd-item${idx === state.cmdPaletteIndex ? ' active' : ''}" role="option" aria-selected="${idx === state.cmdPaletteIndex ? 'true' : 'false'}" data-cmd-idx="${idx}">
    <span class="cmd-item-title">${esc(it.title)}</span>
    <span class="cmd-item-desc">${esc(it.desc)}</span>
    <span class="cmd-item-kind">${esc(it.kind)}</span>
  </button>`).join(''));
}

function openCmdPalette(opener = null) {
  const modal = $('#cmd-palette-modal');
  const input = $('#cmd-palette-input');
  if (!modal || !input) return;
  state.cmdPaletteIndex = 0;
  input.value = '';
  modal.classList.remove('hidden');
  renderCmdPaletteList();
  modalFocusIn(modal, opener);
  input.focus();
}

function closeCmdPalette() {
  const modal = $('#cmd-palette-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  modalFocusOut(modal);
}

async function executeCmdPaletteItem(item) {
  if (!item) return;
  closeCmdPalette();
  await item.run?.();
}

function initTitlebar() {
  const desktopWin = window.companionbotDesktop?.window;
  document.body.classList.toggle('is-desktop', Boolean(window.companionbotDesktop?.isDesktop));

  const coreBtn = $('#titlebar-core-btn');
  coreBtn?.addEventListener('click', () => handleTopOrDrawerAction('core-toggle', coreBtn));

  const searchBtn = $('#cmd-palette-trigger');
  searchBtn?.addEventListener('click', () => openCmdPalette(searchBtn));

  const pinBtn = $('#titlebar-pin-btn');
  if (pinBtn && desktopWin?.setAlwaysOnTop) {
    pinBtn.classList.remove('hidden');
    const syncPinUI = (pinned) => {
      pinBtn.classList.toggle('is-pinned', Boolean(pinned));
      pinBtn.setAttribute('aria-pressed', String(Boolean(pinned)));
      pinBtn.title = pinned ? '已置顶 · 点击取消窗口置顶' : '窗口置顶';
    };
    desktopWin.getAlwaysOnTop?.().then(syncPinUI).catch(() => {});
    pinBtn.addEventListener('click', async () => {
      try {
        const next = !pinBtn.classList.contains('is-pinned');
        const actual = await desktopWin.setAlwaysOnTop(next);
        syncPinUI(actual);
      } catch {}
    });
  }

  const cmdModal = $('#cmd-palette-modal');
  const cmdInput = $('#cmd-palette-input');
  const cmdList = $('#cmd-palette-list');
  cmdModal?.addEventListener('click', (e) => { if (e.target === cmdModal) closeCmdPalette(); });
  cmdInput?.addEventListener('input', () => {
    state.cmdPaletteIndex = 0;
    renderCmdPaletteList();
  });
  cmdInput?.addEventListener('keydown', (e) => {
    const items = state.cmdPaletteItems || [];
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.cmdPaletteIndex = (state.cmdPaletteIndex + 1) % items.length;
      renderCmdPaletteList();
      cmdList?.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.cmdPaletteIndex = (state.cmdPaletteIndex - 1 + items.length) % items.length;
      renderCmdPaletteList();
      cmdList?.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeCmdPaletteItem(items[state.cmdPaletteIndex]);
    }
  });
  cmdList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cmd-idx]');
    if (!btn) return;
    const item = state.cmdPaletteItems?.[Number(btn.dataset.cmdIdx)];
    if (item) executeCmdPaletteItem(item);
  });

  renderTitlebarCore();
}

async function init() {
  initTheme();
  initSidebar();
  initTitlebar();
  initSidebarPrefetch();
  bindEvents();
  // Eagerly hydrate & render core pages (overview & chat — never lazy loaded)
  if (hydratePageFromSwr('overview')) renderPageFromCache('overview');
  if (hydratePageFromSwr('chat')) renderPageFromCache('chat');
  const route = (location.hash || '#overview').replace('#', '');
  const initialPromise = switchPage(route, { fromPop: true });
  await Promise.allSettled([loadOverview(false), loadChat(true), initialPromise]);
  startIdlePreload();
  setInterval(() => { if (state.auto && !document.hidden) loadOverview(false); }, 4000);
  setInterval(() => { if (!document.hidden && state.logOpen && $('#log-auto')?.checked) loadLogs(); }, 2000);
}

document.addEventListener('DOMContentLoaded', init);

/* ============================================================================
 * [UX-PACK START] CompanionBot 前端体验包（独立区块 · 不改动上方业务代码）
 * 包含：乐观更新 / Toast(带撤销) / 空状态 / tabular-nums / 微交互 /
 *       日志虚拟列表 / 全局快捷键 / 焦点环可见
 * ============================================================================ */

const __UX_STYLES__ = new Map();

function __uxEnsureStyleTag() {
  if (typeof document === 'undefined' || !document.head) return null;
  let tag = document.getElementById('cb-ux-pack-styles');
  if (!tag) {
    tag = document.createElement('style');
    tag.id = 'cb-ux-pack-styles';
    document.head.appendChild(tag);
  }
  tag.textContent = Array.from(__UX_STYLES__.values()).join('\n\n');
  return tag;
}

function __uxRegisterStyle(key, css) {
  __UX_STYLES__.set(key, String(css || '').trim());
  __uxEnsureStyleTag();
}

function __uxAnnounce(message) {
  if (typeof document === 'undefined' || !document.body) return;
  let region = document.getElementById('cb-ux-live');
  if (!region) {
    region = document.createElement('div');
    region.id = 'cb-ux-live';
    region.className = 'sr-only';
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'true');
    document.body.appendChild(region);
  }
  region.textContent = '';
  const text = String(message || '');
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => { region.textContent = text; });
  } else {
    region.textContent = text;
  }
}

function __uxOnReady(fn) {
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fn, { once: true });
  } else {
    fn();
  }
}

const __UX_API__ = {
  version: '1.0.0',
  registerStyle: __uxRegisterStyle,
  announce: __uxAnnounce,
};
if (typeof window !== 'undefined') {
  window.CompanionBotUX = __UX_API__;
}

/* ----------------------------------------------------- 1. 乐观更新（Optimistic） */
__uxRegisterStyle('optimistic', `
.cb-optimistic .chip {
  animation: cbOptPulse 1.1s ease-in-out infinite;
}
.cb-optimistic-btn,
.btn.cb-optimistic-btn:disabled {
  opacity: 0.82;
  cursor: progress;
}
@keyframes cbOptPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.62; }
}
@media (prefers-reduced-motion: reduce) {
  .cb-optimistic .chip {
    animation: none !important;
  }
}
`);

(() => {
  const pendingServices = new Map();
  const baseRenderOverview = typeof renderOverview === 'function' ? renderOverview : null;
  const baseRunAction = typeof runAction === 'function' ? runAction : null;
  const baseRenderTitlebarCore = typeof renderTitlebarCore === 'function' ? renderTitlebarCore : null;

  function actionVerb(action) {
    if (action === 'core.start' || action === 'service.start') return '启动';
    if (action === 'core.stop' || action === 'service.stop') return '停止';
    if (action === 'service.restart') return '重启';
    return '操作';
  }

  function applyPendingOverlay(data) {
    if (!data || !Array.isArray(data.services) || pendingServices.size === 0) return data;
    let changed = false;
    const nextServices = data.services.map((svc) => {
      const entry = pendingServices.get(svc.id);
      if (!entry) return svc;
      changed = true;
      return { ...svc, state: entry.nextState };
    });
    return changed ? { ...data, services: nextServices } : data;
  }

  function decoratePendingDom() {
    if (typeof document === 'undefined' || pendingServices.size === 0) return;
    for (const [sid, entry] of pendingServices.entries()) {
      const btns = Array.from(document.querySelectorAll(`[data-svc="${sid}"]`));
      for (const btn of btns) {
        const row = btn.closest?.('.service-row');
        if (row) row.classList.add('cb-optimistic');
        if (btn.matches?.('[data-svc-action]')) {
          const act = btn.getAttribute('data-svc-action');
          const matchesPrimary =
            (entry.action === 'service.restart' && act === 'restart') ||
            (entry.nextState === 'starting' && (act === 'start' || act === 'stop')) ||
            (entry.nextState === 'stopping' && (act === 'stop' || act === 'start'));
          btn.disabled = true;
          btn.classList.add('cb-optimistic-btn');
          if (matchesPrimary && (act === 'restart' ? entry.action === 'service.restart' : true)) {
            if (entry.action === 'service.restart' && act === 'restart') btn.textContent = '重启中…';
            else if (entry.nextState === 'starting' && act !== 'restart') btn.textContent = '启动中…';
            else if (entry.nextState === 'stopping' && act !== 'restart') btn.textContent = '停止中…';
          }
        }
      }
    }
  }

  function refreshOptimisticUi() {
    try { baseRenderTitlebarCore?.(); } catch {}
    if (typeof state !== 'undefined' && state.overview && state.page === 'overview') {
      try { renderOverview(state.overview); } catch {}
    } else {
      decoratePendingDom();
    }
  }

  function snapshotAndApply(payload) {
    const action = payload?.action || '';
    const isCore = action === 'core.start' || action === 'core.stop';
    const isSvc = action === 'service.start' || action === 'service.stop' || action === 'service.restart';
    if (!isCore && !isSvc) return null;

    const services = (typeof state !== 'undefined' && Array.isArray(state.overview?.services))
      ? state.overview.services
      : [];
    const targetIds = [];
    const nextState = (action === 'core.stop' || action === 'service.stop') ? 'stopping' : 'starting';
    const label = isCore
      ? (action === 'core.start' ? '启动核心' : '停止核心')
      : `${actionVerb(action)} ${payload.target || '服务'}`;

    if (isCore) {
      for (const s of services) {
        if (s.external) continue;
        if (action === 'core.start' && s.state !== 'up') targetIds.push(s.id);
        else if (action === 'core.stop' && s.state === 'up') targetIds.push(s.id);
      }
    } else if (payload.target) {
      targetIds.push(payload.target);
    }

    const snapshots = new Map();
    const now = Date.now();
    for (const sid of targetIds) {
      const svc = services.find((s) => s.id === sid);
      const prevState = svc ? svc.state : (nextState === 'stopping' ? 'up' : 'down');
      snapshots.set(sid, prevState);
      pendingServices.set(sid, { prevState, nextState, action, label, startedAt: now });
    }

    const prevCoreBusy = (typeof state !== 'undefined' && state.busy) ? Boolean(state.busy.core) : false;
    if (isCore && typeof state !== 'undefined' && state.busy) {
      state.busy.core = true;
    }

    return { action, isCore, label, nextState, snapshots, prevCoreBusy, settled: false };
  }

  function clearSnapshot(ctx) {
    if (!ctx) return;
    for (const sid of ctx.snapshots.keys()) {
      pendingServices.delete(sid);
    }
    if (ctx.isCore && typeof state !== 'undefined' && state.busy) {
      state.busy.core = ctx.prevCoreBusy;
    }
  }

  function rollbackSnapshot(ctx, reason) {
    if (!ctx) return;
    if (typeof state !== 'undefined' && Array.isArray(state.overview?.services)) {
      for (const [sid, prevState] of ctx.snapshots.entries()) {
        const svc = state.overview.services.find((s) => s.id === sid);
        if (svc) svc.state = prevState;
      }
    }
    clearSnapshot(ctx);
    refreshOptimisticUi();
    const msg = `${ctx.label}失败，已回滚原状态${reason ? `：${reason}` : ''}`;
    __uxAnnounce(msg);
    if (typeof toast === 'function') toast(msg, 'bad');
  }

  if (baseRenderOverview) {
    renderOverview = function uxRenderOverview(data) {
      const overlaid = applyPendingOverlay(data);
      const out = baseRenderOverview.call(this, overlaid);
      decoratePendingDom();
      return out;
    };
  }

  if (baseRunAction) {
    runAction = async function uxRunAction(payload, opts = {}) {
      const ctx = snapshotAndApply(payload);
      const trigger = opts.button || null;
      const prevBtnText = trigger ? trigger.textContent : null;

      if (ctx) {
        if (trigger) {
          trigger.disabled = true;
          trigger.classList.add('cb-optimistic-btn');
          if (!ctx.isCore) {
            trigger.textContent = ctx.action === 'service.restart'
              ? '重启中…'
              : (ctx.nextState === 'stopping' ? '停止中…' : '启动中…');
          }
        }
        refreshOptimisticUi();
        __uxAnnounce(`正在${ctx.label}…`);
      }

      const wrappedOpts = ctx ? {
        ...opts,
        onDone: (finalJob) => {
          ctx.settled = true;
          if (finalJob?.status === 'error') {
            rollbackSnapshot(ctx, finalJob.error || '请查看日志');
          } else {
            clearSnapshot(ctx);
            __uxAnnounce(`${ctx.label}完成`);
          }
          if (typeof opts.onDone === 'function') opts.onDone(finalJob);
        },
      } : opts;

      try {
        const job = await baseRunAction.call(this, payload, wrappedOpts);
        if (ctx && !job) {
          ctx.settled = true;
          rollbackSnapshot(ctx, '请求未成功提交');
        } else if (ctx && !ctx.settled) {
          clearSnapshot(ctx);
        }
        return job;
      } catch (err) {
        if (ctx && !ctx.settled) {
          ctx.settled = true;
          rollbackSnapshot(ctx, err?.message || '未知错误');
        }
        throw err;
      } finally {
        if (ctx && trigger) {
          trigger.classList.remove('cb-optimistic-btn');
          if (prevBtnText !== null && trigger.textContent && trigger.textContent.endsWith('中…')) {
            trigger.textContent = prevBtnText;
          }
        }
      }
    };
  }

  __UX_API__.optimistic = {
    apply: (sid, nextState, action = 'service.start', label = sid) => {
      const services = (typeof state !== 'undefined' && Array.isArray(state.overview?.services))
        ? state.overview.services
        : [];
      const svc = services.find((s) => s.id === sid);
      const prevState = svc ? svc.state : 'down';
      pendingServices.set(sid, { prevState, nextState, action, label, startedAt: Date.now() });
      refreshOptimisticUi();
      return prevState;
    },
    rollback: (sid, reason = '') => {
      const entry = pendingServices.get(sid);
      if (!entry) return false;
      const snapshots = new Map([[sid, entry.prevState]]);
      rollbackSnapshot({ action: entry.action, isCore: false, label: entry.label, snapshots, prevCoreBusy: false }, reason);
      return true;
    },
    clear: (sid) => {
      if (sid) pendingServices.delete(sid);
      else pendingServices.clear();
      refreshOptimisticUi();
    },
    getPending: () => Array.from(pendingServices.entries()).map(([id, v]) => ({ id, ...v })),
  };
})();

/* ------------------------------------------- 2. Toast 系统（右下角 + 撤销） */
__uxRegisterStyle('toast', `
#toasts.toasts {
  top: auto;
  bottom: 20px;
  right: 20px;
  z-index: 135;
  max-width: min(380px, calc(100vw - 40px));
  width: max-content;
  align-items: flex-end;
}
#toasts.toasts.has-tasks {
  bottom: 132px;
}
.toast.cb-toast {
  position: relative;
  overflow: hidden;
  min-width: 240px;
  max-width: min(380px, calc(100vw - 40px));
  padding: 10px 12px 12px;
  border-radius: var(--radius-sm, 8px);
  box-shadow: var(--shadow, 0 8px 24px rgba(16, 24, 40, 0.14));
  animation: cbToastIn 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
  transition: opacity 160ms ease, transform 160ms ease;
}
.toast.cb-toast.is-leaving {
  opacity: 0;
  transform: translateY(8px);
}
.cb-toast-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  margin-top: 1px;
}
.cb-toast-icon .icon {
  width: 16px;
  height: 16px;
}
.toast-msg {
  flex: 1 1 auto;
  line-height: 1.5;
  word-break: break-word;
}
.toast-undo {
  flex: 0 0 auto;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  opacity: 0.92;
  transition: background-color 160ms ease, opacity 160ms ease, transform 150ms ease;
}
.toast-undo:hover:not(:disabled) {
  opacity: 1;
  background: rgba(127, 127, 127, 0.14);
}
.toast-undo:active:not(:disabled) {
  transform: scale(0.98);
}
.toast-undo:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.toast-progress {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  width: 100%;
  background: currentColor;
  opacity: 0.28;
  transform-origin: left center;
  animation: cbToastProgress var(--cb-toast-dur, 4600ms) linear forwards;
}
.toast.cb-toast:hover .toast-progress,
.toast.cb-toast:focus-within .toast-progress {
  animation-play-state: paused;
}
@keyframes cbToastIn {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes cbToastProgress {
  from { transform: scaleX(1); }
  to { transform: scaleX(0); }
}
@media (prefers-reduced-motion: reduce) {
  .toast.cb-toast,
  .toast-progress,
  .toast-undo {
    animation: none !important;
    transition: none !important;
  }
}
`);

(() => {
  const MAX_TOASTS = 4;
  const activeTimers = new WeakMap();
  let suppressThemeToast = false;
  let themeBootDone = false;

  function iconForTone(tone) {
    if (tone === 'ok') return '#i-check';
    if (tone === 'warn' || tone === 'bad') return '#i-alert';
    return '#i-help';
  }

  function removeToastEl(el) {
    if (!el || el.dataset.cbClosing === '1') return;
    el.dataset.cbClosing = '1';
    const t = activeTimers.get(el);
    if (t?.timerId) clearTimeout(t.timerId);
    activeTimers.delete(el);
    el.classList.add('is-leaving');
    setTimeout(() => { try { el.remove(); } catch {} }, 170);
  }

  function startAutoDismiss(el, duration) {
    if (!duration || duration <= 0) return;
    const st = { remaining: duration, startedAt: Date.now(), timerId: null };
    const schedule = () => {
      st.startedAt = Date.now();
      st.timerId = setTimeout(() => removeToastEl(el), st.remaining);
    };
    const pause = () => {
      if (!st.timerId) return;
      clearTimeout(st.timerId);
      st.timerId = null;
      st.remaining = Math.max(250, st.remaining - (Date.now() - st.startedAt));
    };
    el.addEventListener?.('mouseenter', pause);
    el.addEventListener?.('mouseleave', schedule);
    el.addEventListener?.('focusin', pause);
    el.addEventListener?.('focusout', schedule);
    activeTimers.set(el, st);
    schedule();
  }

  function syncTaskStackOffset() {
    if (typeof document === 'undefined') return;
    const toastsEl = document.getElementById('toasts');
    const tasksEl = document.getElementById('task-stack');
    if (!toastsEl) return;
    const hasTasks = Boolean(tasksEl && tasksEl.children && tasksEl.children.length > 0);
    toastsEl.classList.toggle('has-tasks', hasTasks);
  }

  function uxToast(message, toneOrOpts = '', maybeOpts = null) {
    const opts = (toneOrOpts && typeof toneOrOpts === 'object')
      ? toneOrOpts
      : (maybeOpts && typeof maybeOpts === 'object' ? { ...maybeOpts, tone: toneOrOpts } : { tone: toneOrOpts });
    const tone = String(opts.tone || '');
    const hasUndo = typeof opts.onUndo === 'function';
    const defaultDuration = hasUndo ? 6500 : (tone === 'bad' ? 7000 : 4600);
    const duration = typeof opts.duration === 'number' ? opts.duration : defaultDuration;

    const host = (typeof document !== 'undefined') ? document.getElementById('toasts') : null;
    if (!host) return null;

    while (host.children && host.children.length >= MAX_TOASTS) {
      const oldest = host.children[0];
      if (!oldest) break;
      oldest.remove();
    }

    const el = document.createElement('div');
    el.className = `toast cb-toast${tone ? ' ' + tone : ''}`;
    el.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
    el.style.setProperty('--cb-toast-dur', `${duration}ms`);

    const iconWrap = document.createElement('span');
    iconWrap.className = 'cb-toast-icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = `<svg class="icon" aria-hidden="true"><use href="${iconForTone(tone)}"></use></svg>`;
    el.appendChild(iconWrap);

    const text = document.createElement('span');
    text.className = 'toast-msg';
    text.textContent = String(message ?? '');
    el.appendChild(text);

    if (hasUndo) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'toast-undo';
      undoBtn.textContent = opts.undoLabel || '撤销';
      let undoing = false;
      undoBtn.addEventListener('click', async () => {
        if (undoing) return;
        undoing = true;
        undoBtn.disabled = true;
        undoBtn.textContent = '撤销中…';
        try {
          await opts.onUndo();
          removeToastEl(el);
          uxToast(opts.undoneMessage || '已撤销', 'ok', { duration: 2800 });
        } catch (err) {
          undoing = false;
          undoBtn.disabled = false;
          undoBtn.textContent = opts.undoLabel || '撤销';
          uxToast(`撤销失败：${err?.message || '请重试'}`, 'bad');
        }
      });
      el.appendChild(undoBtn);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', '关闭提示');
    close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>';
    close.addEventListener('click', () => removeToastEl(el));
    el.appendChild(close);

    if (duration > 0) {
      const bar = document.createElement('span');
      bar.className = 'toast-progress';
      bar.setAttribute('aria-hidden', 'true');
      el.appendChild(bar);
    }

    host.appendChild(el);
    syncTaskStackOffset();
    startAutoDismiss(el, duration);
    return el;
  }

  toast = uxToast;

  // 主题切换可撤销 toast
  const baseApplyThemeForToast = typeof applyTheme === 'function' ? applyTheme : null;
  if (baseApplyThemeForToast) {
    applyTheme = function uxApplyThemeToast(nextTheme) {
      const prevTheme = document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
      const normalized = nextTheme === 'dark' ? 'dark' : 'light';
      const out = baseApplyThemeForToast.call(this, normalized);
      if (themeBootDone && !suppressThemeToast && prevTheme !== normalized) {
        uxToast(`已切换为${normalized === 'dark' ? '深色' : '浅色'}模式`, {
          tone: 'ok',
          undoLabel: '撤销',
          undoneMessage: `已切回${prevTheme === 'dark' ? '深色' : '浅色'}模式`,
          onUndo: () => {
            suppressThemeToast = true;
            try { applyTheme(prevTheme); } finally { suppressThemeToast = false; }
          },
        });
      }
      return out;
    };
  }

  __uxOnReady(() => {
    setTimeout(() => { themeBootDone = true; }, 60);

    const tasksEl = document.getElementById('task-stack');
    if (tasksEl && typeof MutationObserver === 'function') {
      new MutationObserver(syncTaskStackOffset).observe(tasksEl, { childList: true });
      syncTaskStackOffset();
    }

    // 总览小组件移除可撤销
    const grid = document.getElementById('dashboard-grid');
    grid?.addEventListener('click', (e) => {
      const rmBtn = e.target?.closest?.('[data-widget-remove]');
      if (!rmBtn || typeof state === 'undefined' || !Array.isArray(state.dashboard?.widgets)) return;
      const widgetId = rmBtn.dataset.widgetRemove;
      const prevWidgets = state.dashboard.widgets.map((w) => ({ ...w }));
      const removed = prevWidgets.find((w) => w.id === widgetId);
      setTimeout(() => {
        if (!Array.isArray(state.dashboard?.widgets)) return;
        const stillThere = state.dashboard.widgets.some((w) => w.id === widgetId);
        if (!stillThere && removed && typeof saveDashboardLayout === 'function') {
          uxToast(`已移除「${removed.title || widgetId}」`, {
            tone: 'ok',
            undoLabel: '撤销',
            undoneMessage: `已恢复「${removed.title || widgetId}」`,
            onUndo: () => saveDashboardLayout(prevWidgets),
          });
        }
      }, 120);
    }, true);

    // 告警提示关闭可撤销
    const alertsEl = document.getElementById('alerts');
    alertsEl?.addEventListener('click', (e) => {
      const disBtn = e.target?.closest?.('[data-alert-dismiss]');
      if (!disBtn || typeof state === 'undefined' || !(state.dismissedAlerts instanceof Set)) return;
      const key = disBtn.dataset.alertDismiss;
      setTimeout(() => {
        if (state.dismissedAlerts.has(key)) {
          uxToast('已隐藏这条提醒', {
            tone: 'ok',
            undoLabel: '撤销',
            undoneMessage: '已恢复显示提醒',
            onUndo: () => {
              state.dismissedAlerts.delete(key);
              if (state.overview && typeof renderOverview === 'function') renderOverview(state.overview);
            },
          });
        }
      }, 40);
    }, true);
  });

  __UX_API__.toast = {
    show: uxToast,
    dismissAll: () => {
      const host = document.getElementById('toasts');
      if (!host) return;
      Array.from(host.children).forEach(removeToastEl);
    },
  };
})();

/* --------------------------------- 3. 空状态组件（图标 + 一句话 + 下一步按钮） */
__uxRegisterStyle('empty-state', `
.cb-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 20px;
  text-align: center;
  border: 1px dashed var(--border, #e3e7ec);
  border-radius: var(--radius, 12px);
  background: var(--surface, var(--card-2, #f7f8fa));
  color: var(--text-2, var(--muted, #6b7280));
}
.cb-empty-state.is-bad {
  border-color: var(--bad-border, var(--error, #dc2626));
  background: var(--bad-bg, var(--surface, #fef2f2));
  color: var(--bad-text, var(--error, #991b1b));
}
.cb-empty-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: var(--card, var(--bg, #ffffff));
  border: 1px solid var(--border-soft, var(--border, #eef0f3));
  color: var(--muted, var(--text-2, #6b7280));
}
.cb-empty-state.is-bad .cb-empty-icon {
  color: var(--bad-text, var(--error, #dc2626));
  border-color: var(--bad-border, var(--error, #dc2626));
}
.cb-empty-icon .icon {
  width: 20px;
  height: 20px;
}
.cb-empty-msg {
  max-width: 360px;
  font-size: 13.5px;
  line-height: 1.6;
  color: inherit;
}
.cb-empty-cta {
  margin-top: 2px;
}
`);

(() => {
  function createEmptyState(opts = {}) {
    const {
      icon = 'i-sparkle',
      message = '这里暂时还是空的。',
      actionLabel = '',
      onAction = null,
      tone = '',
      primary = false,
    } = opts;

    const wrap = document.createElement('div');
    wrap.className = `cb-empty-state${tone === 'bad' ? ' is-bad' : ''}`;
    wrap.setAttribute('data-ux-empty-done', '1');
    wrap.setAttribute('role', tone === 'bad' ? 'alert' : 'status');

    const iconBox = document.createElement('span');
    iconBox.className = 'cb-empty-icon';
    iconBox.setAttribute('aria-hidden', 'true');
    const safeIcon = String(icon || 'i-sparkle').replace(/^#/, '');
    iconBox.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#${safeIcon}"></use></svg>`;
    wrap.appendChild(iconBox);

    const msgEl = document.createElement('div');
    msgEl.className = 'cb-empty-msg';
    msgEl.textContent = String(message || '');
    wrap.appendChild(msgEl);

    if (actionLabel && typeof onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${primary ? 'primary' : 'ghost'} sm cb-empty-cta`;
      btn.textContent = String(actionLabel);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        onAction(e);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  function resolveEmptySpec(el, rawText) {
    const isBad = el.classList.contains('bad');
    if (isBad) {
      return {
        tone: 'bad',
        icon: 'i-alert',
        message: rawText,
        actionLabel: '重试',
        onAction: () => { if (typeof refreshCurrent === 'function') refreshCurrent(); },
      };
    }

    if (el.closest?.('#dashboard-grid')) {
      return {
        icon: 'i-grid',
        message: '总览里还没有小组件，挑几个你关心的放进来吧',
        actionLabel: '编辑总览',
        primary: true,
        onAction: () => { if (typeof handleTopOrDrawerAction === 'function') handleTopOrDrawerAction('dashboard-edit'); },
      };
    }
    if (rawText.includes('记忆')) {
      return {
        icon: 'i-database',
        message: '还没有共同记忆，聊几句后她会慢慢记住你',
        actionLabel: '去聊两句',
        onAction: () => { if (typeof switchPage === 'function') switchPage('chat'); },
      };
    }
    if (rawText.includes('好感') || rawText.includes('经历')) {
      return {
        icon: 'i-heart',
        message: '还没有共同经历，从第一句话开始',
        actionLabel: '去和她说话',
        onAction: () => { if (typeof switchPage === 'function') switchPage('chat'); },
      };
    }
    if (rawText.includes('内置对话')) {
      return {
        icon: 'i-chat',
        message: '还没有对话记录，随便打个招呼聊聊今天吧',
        actionLabel: '开始输入',
        primary: true,
        onAction: () => document.getElementById('chat-input')?.focus?.(),
      };
    }
    if (rawText.includes('会话')) {
      return {
        icon: 'i-chat',
        message: '还没有历史会话，发第一句话开启聊天吧',
        actionLabel: '开始对话',
        onAction: () => { if (typeof switchPage === 'function') switchPage('chat'); },
      };
    }
    if (rawText.includes('表情包')) {
      return {
        icon: 'i-sticker',
        message: '还没有匹配的表情包，上传几张图片或重扫目录吧',
        actionLabel: '上传图片',
        onAction: () => { if (typeof handleTopOrDrawerAction === 'function') handleTopOrDrawerAction('sticker-upload'); },
      };
    }
    if (rawText.includes('模型') || rawText.includes('提供方')) {
      return {
        icon: 'i-chip',
        message: rawText,
        actionLabel: '刷新列表',
        onAction: () => { if (typeof handleTopOrDrawerAction === 'function') handleTopOrDrawerAction('local-refresh'); },
      };
    }
    if (rawText.includes('SnowLuma') || rawText.includes('Mod') || rawText.includes('扩展')) {
      return {
        icon: 'i-plug',
        message: rawText,
        actionLabel: '前往扩展中心',
        onAction: () => { if (typeof switchPage === 'function') switchPage('extensions'); },
      };
    }
    if (rawText.includes('没有匹配')) {
      return {
        icon: 'i-search',
        message: '没有找到匹配项，换个关键词试试',
        actionLabel: '清空搜索',
        onAction: () => {
          const inp = document.getElementById('cmd-palette-input');
          if (inp) {
            inp.value = '';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.focus();
          }
        },
      };
    }
    return {
      icon: 'i-sparkle',
      message: rawText,
    };
  }

  function enhanceEmptyStates(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    const nodes = Array.from(root.querySelectorAll('.plugin-empty:not([data-ux-empty-done])'));
    let upgraded = 0;
    for (const el of nodes) {
      if (el.querySelector?.('button, .cb-empty-icon')) {
        el.setAttribute('data-ux-empty-done', '1');
        continue;
      }
      const rawText = String(el.textContent || '').trim();
      if (!rawText || rawText.includes('读取中') || rawText.includes('加载中')) continue;
      const spec = resolveEmptySpec(el, rawText);
      const nextNode = createEmptyState(spec);
      el.classList.add('cb-empty-state');
      if (spec.tone === 'bad') el.classList.add('is-bad');
      el.setAttribute('data-ux-empty-done', '1');
      el.setAttribute('role', spec.tone === 'bad' ? 'alert' : 'status');
      el.textContent = '';
      while (nextNode.firstChild) {
        el.appendChild(nextNode.firstChild);
      }
      upgraded += 1;
    }
    return upgraded;
  }

  let emptyScanTimer = null;
  function scheduleEmptyScan() {
    if (emptyScanTimer) return;
    emptyScanTimer = setTimeout(() => {
      emptyScanTimer = null;
      enhanceEmptyStates(document);
    }, 60);
  }

  __uxOnReady(() => {
    enhanceEmptyStates(document);
    if (document.body && typeof MutationObserver === 'function') {
      new MutationObserver(scheduleEmptyScan).observe(document.body, { childList: true, subtree: true });
    }
  });

  __UX_API__.emptyState = {
    create: createEmptyState,
    enhance: enhanceEmptyStates,
  };
})();

/* ------------------------------ 4. 数字 tabular-nums 与中文排版（Typography） */
__uxRegisterStyle('tabular', `
.tabular-nums,
[data-tabular],
.mono,
.gpu-number,
.vram-legend b,
.vram-target,
.vram-foot,
.svc-ports,
.svc-meta,
.port,
.rel-stat b,
.data-stat b,
.nav-item em,
.task-pct,
.task-meta,
.chip,
.kbd-hint,
kbd,
#log-status,
.stat-value,
.metric-value,
.count,
time,
td,
th,
.cb-vlog-ln {
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}
.modal-body,
.card p,
.alert-detail,
.plugin-desc,
.cb-empty-msg,
.toast-msg {
  line-height: 1.6;
}
h1 { font-weight: 600; }
h2 { font-weight: 600; }
.card h3,
.service-row h3 { font-weight: 500; }
`);

(() => {
  function markTabular(el) {
    if (!el || typeof el.setAttribute !== 'function') return el;
    el.classList?.add('tabular-nums');
    el.setAttribute('data-tabular', '1');
    return el;
  }
  __UX_API__.typography = { markTabular };
})();

/* ------------------------------------------- 5. 微交互 150–250ms（Micro） */
__uxRegisterStyle('micro', `
.btn,
.titlebar-core-pill,
.titlebar-btn,
.seg-tab,
.action-btn,
.cmd-item,
.term-tab,
.nav-item {
  transition: background-color 180ms ease, color 180ms ease, border-color 180ms ease, box-shadow 180ms ease, transform 150ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease;
}
.btn:not(:disabled):active,
.titlebar-core-pill:not(:disabled):active,
.titlebar-btn:not(:disabled):active,
.seg-tab:not(:disabled):active,
.action-btn:not(:disabled):active,
.toast-undo:not(:disabled):active {
  transform: scale(0.98);
}
.switch,
.switch::before,
.switch::after,
.ms-track,
.ms-track::before,
.ms-track::after {
  transition: background-color 200ms ease, border-color 200ms ease, transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.card.widget-card:not(.is-editing),
.cap-card,
.persona-card,
.ext-card,
.sticker-card {
  transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 200ms ease, border-color 200ms ease, background-color 200ms ease;
}
.card.widget-card:not(.is-editing):hover,
.cap-card:hover,
.persona-card:hover,
.ext-card:hover,
.sticker-card:hover {
  transform: translateY(-2px);
}
html.cb-theme-switching body,
html.cb-theme-switching .sidebar,
html.cb-theme-switching .titlebar,
html.cb-theme-switching .topbar,
html.cb-theme-switching .card,
html.cb-theme-switching .modal-card,
html.cb-theme-switching .log-drawer,
html.cb-theme-switching .toast {
  transition: background-color 200ms ease, color 200ms ease, border-color 200ms ease !important;
}
.cb-num-tick {
  animation: cbNumTick 200ms ease-out;
}
@keyframes cbNumTick {
  from { opacity: 0.55; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .btn:not(:disabled):active,
  .titlebar-core-pill:not(:disabled):active,
  .titlebar-btn:not(:disabled):active,
  .seg-tab:not(:disabled):active,
  .action-btn:not(:disabled):active,
  .toast-undo:not(:disabled):active,
  .card.widget-card:not(.is-editing):hover,
  .cap-card:hover,
  .persona-card:hover,
  .ext-card:hover,
  .sticker-card:hover {
    transform: none !important;
  }
}
`);

(() => {
  function reducedMotion() {
    try {
      return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  }

  function tickNumber(el) {
    if (!el || reducedMotion() || !el.classList) return;
    el.classList.remove('cb-num-tick');
    void el.offsetWidth;
    el.classList.add('cb-num-tick');
    setTimeout(() => { try { el.classList.remove('cb-num-tick'); } catch {} }, 230);
  }

  function trackNumericElements(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const nodes = root.querySelectorAll('.gpu-number, .rel-stat b, .data-stat b');
    for (const el of nodes) {
      const text = String(el.textContent || '').trim();
      if (!text) continue;
      const prev = el.dataset?.cbPrevNum;
      if (prev !== undefined && prev !== text) {
        tickNumber(el);
      }
      if (el.dataset) el.dataset.cbPrevNum = text;
    }
  }

  const baseRenderOverviewMicro = typeof renderOverview === 'function' ? renderOverview : null;
  if (baseRenderOverviewMicro) {
    renderOverview = function uxRenderOverviewMicro(data) {
      const out = baseRenderOverviewMicro.call(this, data);
      trackNumericElements(document);
      return out;
    };
  }

  let themeSwitchTimer = null;
  const baseApplyThemeMicro = typeof applyTheme === 'function' ? applyTheme : null;
  if (baseApplyThemeMicro) {
    applyTheme = function uxApplyThemeMicro(nextTheme) {
      const root = typeof document !== 'undefined' ? document.documentElement : null;
      if (root && !reducedMotion()) {
        root.classList.add('cb-theme-switching');
        if (themeSwitchTimer) clearTimeout(themeSwitchTimer);
        themeSwitchTimer = setTimeout(() => {
          root.classList.remove('cb-theme-switching');
          themeSwitchTimer = null;
        }, 220);
      }
      return baseApplyThemeMicro.call(this, nextTheme);
    };
  }

  __UX_API__.micro = { reducedMotion, tickNumber, trackNumericElements };
})();

/* -------------------------------- 6. 日志虚拟列表（万行不卡 / 自动滚底 / 可暂停） */
__uxRegisterStyle('virtual-log', `
#log-drawer {
  position: relative;
}
#log-view.cb-vlog-viewport {
  position: relative;
  overflow-y: auto;
  overflow-x: auto;
  padding: 0;
  font-family: var(--mono, "Cascadia Mono", Consolas, monospace);
  font-size: 12px;
  line-height: 20px;
}
.cb-vlog-spacer {
  position: relative;
  width: max-content;
  min-width: 100%;
}
.cb-vlog-window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  will-change: transform;
}
.cb-vlog-row {
  display: flex;
  align-items: baseline;
  height: 20px;
  line-height: 20px;
  padding: 0 12px;
  white-space: pre;
}
.cb-vlog-ln {
  flex: 0 0 auto;
  min-width: 44px;
  text-align: right;
  margin-right: 12px;
  opacity: 0.48;
  user-select: none;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}
.cb-vlog-txt {
  color: inherit;
}
.cb-vlog-txt.is-err {
  color: var(--bad-text, var(--error, #dc2626));
}
.cb-vlog-txt.is-warn {
  color: var(--warn-text, #d97706);
}
.cb-vlog-empty {
  padding: 16px 14px;
  color: var(--muted, var(--text-2, #6b7280));
  font-family: var(--font, sans-serif);
  font-size: 13px;
}
.cb-vlog-jump {
  position: absolute;
  right: 18px;
  bottom: 14px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border, #e3e7ec);
  background: var(--card, var(--surface, #ffffff));
  color: var(--text, #1a1d21);
  box-shadow: var(--shadow, 0 4px 12px rgba(0, 0, 0, 0.14));
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: transform 150ms ease, background-color 160ms ease, border-color 160ms ease;
}
.cb-vlog-jump:hover {
  border-color: var(--accent, #0e9f8a);
  color: var(--accent-strong, var(--accent, #0e9f8a));
}
.cb-vlog-jump:active {
  transform: scale(0.98);
}
#cb-log-follow-btn[aria-pressed="false"] {
  border-color: var(--warn-border, #fde68a);
  background: var(--warn-bg, #fffbeb);
  color: var(--warn-text, #92400e);
}
`);

(() => {
  const ROW_HEIGHT = 20;
  const OVERSCAN = 16;

  function classifyLogLine(text) {
    if (/(?:\bERROR\b|\bERR\b|\bFATAL\b|\bTRACEBACK\b|报错|失败|异常)/i.test(text)) return 'is-err';
    if (/(?:\bWARN(?:ING)?\b|警告)/i.test(text)) return 'is-warn';
    return '';
  }

  class VirtualLogList {
    constructor(viewport = null) {
      this.viewport = viewport;
      this.spacer = null;
      this.windowEl = null;
      this.jumpBtn = null;
      this.followBtn = null;
      this.lines = [];
      this.exists = true;
      this.followTail = true;
      this.unreadCount = 0;
      this.rafId = null;
      this.resizeObserver = null;
      this._lastStart = -1;
      this._lastEnd = -1;
      if (viewport) this.mount(viewport);
    }

    mount(viewport) {
      if (!viewport || this.spacer) return this;
      this.viewport = viewport;
      viewport.classList.add('cb-vlog-viewport');
      viewport.textContent = '';
      if (!viewport.hasAttribute?.('tabindex')) {
        viewport.setAttribute?.('tabindex', '0');
      }

      const spacer = document.createElement('div');
      spacer.className = 'cb-vlog-spacer';
      const windowEl = document.createElement('div');
      windowEl.className = 'cb-vlog-window';
      spacer.appendChild(windowEl);
      viewport.appendChild(spacer);
      this.spacer = spacer;
      this.windowEl = windowEl;

      viewport.addEventListener?.('scroll', () => this._onScroll(), { passive: true });
      if (typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(() => this._scheduleRender(true));
        this.resizeObserver.observe(viewport);
      }

      const drawer = document.getElementById('log-drawer');
      if (drawer && !document.getElementById('cb-vlog-jump')) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.id = 'cb-vlog-jump';
        jumpBtn.className = 'cb-vlog-jump hidden';
        jumpBtn.innerHTML = '<svg class="icon" aria-hidden="true" style="width:14px;height:14px"><use href="#i-arrow-down"></use></svg><span>回到底部</span>';
        jumpBtn.addEventListener('click', () => {
          this.setFollow(true);
          this.scrollToBottom();
        });
        drawer.appendChild(jumpBtn);
        this.jumpBtn = jumpBtn;
      }

      const refreshBtn = document.getElementById('log-refresh');
      if (refreshBtn && refreshBtn.parentElement && !document.getElementById('cb-log-follow-btn')) {
        const followBtn = document.createElement('button');
        followBtn.type = 'button';
        followBtn.id = 'cb-log-follow-btn';
        followBtn.className = 'btn ghost sm';
        followBtn.setAttribute('aria-pressed', 'true');
        followBtn.textContent = '滚底：开';
        followBtn.title = '自动滚动到最新日志，向上滚动时自动暂停';
        followBtn.addEventListener('click', () => {
          const next = !this.followTail;
          this.setFollow(next);
          if (next) this.scrollToBottom();
        });
        refreshBtn.parentElement.insertBefore(followBtn, refreshBtn);
        this.followBtn = followBtn;
      }

      const linesSel = document.getElementById('log-lines');
      if (linesSel && !Array.from(linesSel.options || []).some((o) => String(o.value) === '10000')) {
        const opt = document.createElement('option');
        opt.value = '10000';
        opt.textContent = '10000 行';
        linesSel.appendChild(opt);
      }

      this._syncControls();
      this.render(true);
      return this;
    }

    _syncControls() {
      if (this.followBtn) {
        this.followBtn.setAttribute('aria-pressed', String(this.followTail));
        this.followBtn.textContent = this.followTail ? '滚底：开' : '滚底：暂停';
      }
      if (this.jumpBtn) {
        const show = !this.followTail && this.lines.length > 0;
        this.jumpBtn.classList.toggle('hidden', !show);
        const span = this.jumpBtn.querySelector?.('span');
        if (span) {
          span.textContent = this.unreadCount > 0 ? `↓ ${this.unreadCount} 条新日志` : '回到底部';
        }
      }
    }

    _onScroll() {
      if (!this.viewport) return;
      const distBottom = (this.viewport.scrollHeight || 0) - (this.viewport.scrollTop || 0) - (this.viewport.clientHeight || 0);
      if (distBottom > 24 && this.followTail) {
        this.followTail = false;
        this._syncControls();
      } else if (distBottom <= 12 && !this.followTail) {
        this.followTail = true;
        this.unreadCount = 0;
        this._syncControls();
      }
      this._scheduleRender(false);
    }

    _scheduleRender(force) {
      if (this.rafId !== null) {
        if (!force) return;
      }
      const run = () => {
        this.rafId = null;
        this.render(force);
      };
      if (typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(run);
      } else {
        run();
      }
    }

    setFollow(enabled) {
      this.followTail = Boolean(enabled);
      if (this.followTail) this.unreadCount = 0;
      this._syncControls();
    }

    scrollToBottom() {
      if (!this.viewport) return;
      const maxScroll = Math.max(0, (this.lines.length * ROW_HEIGHT) - (this.viewport.clientHeight || 260));
      this.viewport.scrollTop = maxScroll;
      this.unreadCount = 0;
      this.render(true);
      this._syncControls();
    }

    setLines(nextLines, opts = {}) {
      const arr = Array.isArray(nextLines) ? nextLines : [];
      const prevLen = this.lines.length;
      const prevTail = prevLen > 0 ? this.lines[prevLen - 1] : null;
      this.lines = arr;
      this.exists = opts.exists !== false;

      if (!this.followTail && arr.length > prevLen) {
        this.unreadCount += (arr.length - prevLen);
      } else if (!this.followTail && arr.length > 0 && prevTail !== null && arr[arr.length - 1] !== prevTail) {
        this.unreadCount += 1;
      }

      if (this.spacer) {
        this.spacer.style.height = `${arr.length * ROW_HEIGHT}px`;
      }
      if (this.followTail && arr.length > 0 && this.viewport) {
        const target = Math.max(0, (arr.length * ROW_HEIGHT) - (this.viewport.clientHeight || 260));
        this.viewport.scrollTop = target;
      }
      this.render(true);
      this._syncControls();
    }

    render(force = false) {
      if (!this.viewport || !this.windowEl || !this.spacer) return;
      const total = this.lines.length;
      this.spacer.style.height = `${total * ROW_HEIGHT}px`;

      if (total === 0) {
        this._lastStart = 0;
        this._lastEnd = 0;
        this.windowEl.style.transform = 'translateY(0px)';
        this.windowEl.textContent = '';
        const empty = document.createElement('div');
        empty.className = 'cb-vlog-empty';
        empty.textContent = this.exists ? '当前日志为空。' : '日志文件尚不存在。';
        this.windowEl.appendChild(empty);
        return;
      }

      const scrollTop = Math.max(0, Number(this.viewport.scrollTop) || 0);
      const viewHeight = Math.max(ROW_HEIGHT, Number(this.viewport.clientHeight) || 260);
      const visibleCount = Math.ceil(viewHeight / ROW_HEIGHT);
      const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
      const end = Math.min(total, start + visibleCount + OVERSCAN * 2);

      if (!force && start === this._lastStart && end === this._lastEnd) return;
      this._lastStart = start;
      this._lastEnd = end;

      this.windowEl.style.transform = `translateY(${start * ROW_HEIGHT}px)`;
      const frag = (typeof document.createDocumentFragment === 'function')
        ? document.createDocumentFragment()
        : this.windowEl;
      this.windowEl.textContent = '';

      for (let i = start; i < end; i++) {
        const row = document.createElement('div');
        row.className = 'cb-vlog-row';
        row.dataset.line = String(i + 1);

        const ln = document.createElement('span');
        ln.className = 'cb-vlog-ln';
        ln.textContent = String(i + 1);

        const txt = document.createElement('span');
        const lineText = String(this.lines[i] ?? '');
        const cls = classifyLogLine(lineText);
        txt.className = cls ? `cb-vlog-txt ${cls}` : 'cb-vlog-txt';
        txt.textContent = lineText;

        row.appendChild(ln);
        row.appendChild(txt);
        frag.appendChild(row);
      }

      if (frag !== this.windowEl) {
        this.windowEl.appendChild(frag);
      }
    }

    getStats() {
      const renderedRows = this.windowEl ? this.windowEl.children.length : 0;
      return {
        totalLines: this.lines.length,
        renderedRows,
        start: this._lastStart,
        end: this._lastEnd,
        followTail: this.followTail,
        unreadCount: this.unreadCount,
        rowHeight: ROW_HEIGHT,
      };
    }
  }

  const virtualLogList = new VirtualLogList(null);

  function ensureMounted() {
    const view = document.getElementById('log-view');
    if (view && !virtualLogList.spacer) {
      virtualLogList.mount(view);
    }
    return virtualLogList;
  }

  const baseLoadLogs = typeof loadLogs === 'function' ? loadLogs : null;
  if (baseLoadLogs) {
    loadLogs = async function uxLoadLogs() {
      if (typeof state === 'undefined' || state.loading.logs) return;
      const source = document.getElementById('log-source')?.value;
      if (!source) return;
      state.loading.logs = true;
      try {
        const linesVal = document.getElementById('log-lines')?.value || '300';
        const data = await api(`/api/logs?source=${encodeURIComponent(source)}&lines=${encodeURIComponent(linesVal)}`);
        const vl = ensureMounted();
        const arr = Array.isArray(data.lines) ? data.lines : [];
        vl.setLines(arr, { exists: data.exists });
        const statusEl = document.getElementById('log-status');
        if (statusEl) statusEl.textContent = data.exists ? `${arr.length} 行` : '文件不存在';
        if (typeof renderTermTabs === 'function') renderTermTabs(source);
      } catch {
        const statusEl = document.getElementById('log-status');
        if (statusEl) statusEl.textContent = '读取失败';
      } finally {
        state.loading.logs = false;
      }
    };
  }

  __uxOnReady(() => {
    ensureMounted();
  });

  __UX_API__.virtualLogs = virtualLogList;
  __UX_API__.VirtualLogList = VirtualLogList;
})();

/* ------------------------------------------- 7. 全局快捷键（Shortcuts） */
__uxRegisterStyle('shortcuts', `
.cb-shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cb-shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft, var(--border, #eef0f3));
  font-size: 13px;
}
.cb-shortcut-row:last-child {
  border-bottom: 0;
}
.cb-shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}
.cb-shortcut-keys kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--border, #e3e7ec);
  background: var(--surface, var(--card-2, #f3f4f6));
  color: var(--text-2, var(--text, #374151));
  font-family: var(--mono, monospace);
  font-size: 11.5px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
`);

(() => {
  const SHORTCUT_LIST = [
    { keys: ['Ctrl', 'K'], label: '打开命令面板 / 快速跳转' },
    { keys: ['/'], label: '聚焦当前页搜索框（无则打开命令面板）' },
    { keys: ['Ctrl', 'Alt', 'T'], label: '切换浅色 / 深色主题（亦支持 Ctrl+Shift+L）' },
    { keys: ['Ctrl', 'Alt', 'S'], label: '启动 / 停止陪玩核心' },
    { keys: ['?'], label: '打开 / 关闭快捷键速查' },
    { keys: ['Alt', '←'], label: '从扩展页返回上一页' },
    { keys: ['Esc'], label: '关闭弹窗、速查或收起日志抽屉' },
  ];

  function isEditableTarget(el) {
    if (!el || typeof el !== 'object') return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    if (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true') return true;
    return false;
  }

  function isHelpOpen() {
    const modal = document.getElementById('cb-shortcut-modal');
    return Boolean(modal && !modal.classList.contains('hidden'));
  }

  function anyBlockingModalOpen() {
    if (isHelpOpen()) return true;
    if (typeof hasOpenModalOrMenu === 'function') {
      try { if (hasOpenModalOrMenu()) return true; } catch {}
    }
    return false;
  }

  function ensureHelpModal() {
    if (typeof document === 'undefined' || !document.body) return null;
    let modal = document.getElementById('cb-shortcut-modal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'cb-shortcut-modal';
    modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'cb-shortcut-title');

    const rowsHtml = SHORTCUT_LIST.map((item) => {
      const kbdHtml = item.keys.map((k) => `<kbd>${k}</kbd>`).join('<span>+</span>');
      return `<div class="cb-shortcut-row"><span>${item.label}</span><span class="cb-shortcut-keys">${kbdHtml}</span></div>`;
    }).join('');

    modal.innerHTML = `
      <div class="modal-card">
        <div class="modal-head">
          <h3 id="cb-shortcut-title">快捷键速查</h3>
          <button type="button" class="btn ghost icon-btn" id="cb-shortcut-close" aria-label="关闭快捷键速查">
            <svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>
          </button>
        </div>
        <div class="modal-body">
          <div class="cb-shortcut-list">${rowsHtml}</div>
        </div>
        <div class="modal-foot">
          <span class="muted small">在输入框内打字时单键快捷键不会触发</span>
          <button type="button" class="btn primary sm" id="cb-shortcut-ok">知道了</button>
        </div>
      </div>`;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeHelp();
    });
    document.body.appendChild(modal);
    modal.querySelector('#cb-shortcut-close')?.addEventListener('click', closeHelp);
    modal.querySelector('#cb-shortcut-ok')?.addEventListener('click', closeHelp);
    return modal;
  }

  function openHelp(opener = null) {
    const modal = ensureHelpModal();
    if (!modal) return;
    modal.classList.remove('hidden');
    if (typeof modalFocusIn === 'function') modalFocusIn(modal, opener || document.activeElement);
    else modal.querySelector('#cb-shortcut-close')?.focus?.();
  }

  function closeHelp() {
    const modal = document.getElementById('cb-shortcut-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (typeof modalFocusOut === 'function') modalFocusOut(modal);
  }

  function toggleThemeShortcut() {
    if (typeof applyTheme !== 'function') return;
    const cur = document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  }

  function toggleCoreShortcut() {
    if (anyBlockingModalOpen()) return false;
    if (typeof state !== 'undefined' && state.busy?.core) return false;
    if (typeof handleTopOrDrawerAction !== 'function') return false;
    const btn = document.getElementById('titlebar-core-btn');
    handleTopOrDrawerAction('core-toggle', btn);
    return true;
  }

  function focusSearchShortcut() {
    const activePage = document.querySelector('.page.active');
    const candidates = activePage
      ? Array.from(activePage.querySelectorAll('input[type="search"], input[id*="search"]'))
      : [];
    const target = candidates.find((el) => !el.disabled && el.offsetParent !== null);
    if (target) {
      target.focus();
      target.select?.();
      return target;
    }
    if (typeof openCmdPalette === 'function') {
      openCmdPalette(document.activeElement);
      return document.getElementById('cmd-palette-input');
    }
    return null;
  }

  function handleShortcutKeydown(e) {
    if (!e) return;
    // 中文输入法组合键安全保护
    if (e.isComposing || e.keyCode === 229) return;
    const key = String(e.key || '');
    const lower = key.toLowerCase();

    // 避免与 Windows 切换输入法冲突
    if ((e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && key === ' ')) {
      return;
    }

    // 弹窗打开时 Esc 优先关闭快捷键速查
    if (key === 'Escape') {
      if (isHelpOpen()) {
        e.preventDefault();
        closeHelp();
        return;
      }
      if (!anyBlockingModalOpen() && typeof state !== 'undefined' && !state.drawer && state.logOpen && typeof closeLogDrawer === 'function') {
        e.preventDefault();
        closeLogDrawer();
        return;
      }
      return;
    }

    // 快捷键速查弹窗内简单焦点循环
    if (isHelpOpen() && key === 'Tab') {
      const modal = document.getElementById('cb-shortcut-modal');
      const items = modal ? Array.from(modal.querySelectorAll('button:not(:disabled)')).filter((el) => el.offsetParent !== null) : [];
      if (items.length) {
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      return;
    }

    // Ctrl+Alt+T 或 Ctrl+Shift+L：切换主题
    if (((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && lower === 't') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && lower === 'l')) {
      e.preventDefault();
      toggleThemeShortcut();
      return;
    }

    // Ctrl+Alt+S：启动 / 停止核心
    if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && lower === 's') {
      e.preventDefault();
      toggleCoreShortcut();
      return;
    }

    // 单键快捷键：在输入框内或弹窗打开时忽略
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;

    if (key === '?' || (e.shiftKey && key === '/')) {
      if (isHelpOpen()) {
        e.preventDefault();
        closeHelp();
      } else if (!anyBlockingModalOpen()) {
        e.preventDefault();
        openHelp(document.activeElement);
      }
      return;
    }

    if (key === '/' && !e.shiftKey) {
      if (anyBlockingModalOpen()) return;
      e.preventDefault();
      focusSearchShortcut();
    }
  }

  // 命令面板补充「快捷键速查」入口
  const baseBuildCmdItems = typeof buildCmdPaletteItems === 'function' ? buildCmdPaletteItems : null;
  if (baseBuildCmdItems) {
    buildCmdPaletteItems = function uxBuildCmdPaletteItems() {
      const items = baseBuildCmdItems.call(this);
      if (Array.isArray(items) && !items.some((it) => it && it.id === 'act:shortcuts')) {
        items.push({
          id: 'act:shortcuts',
          kind: '帮助',
          title: '快捷键速查 (?)',
          desc: '查看主题切换、核心启停、聚焦搜索等全部快捷键',
          kw: 'shortcut keyboard help hotkey',
          run: () => openHelp(),
        });
      }
      return items;
    };
  }

  __uxOnReady(() => {
    const themeBtn = document.getElementById('theme-toggle');
    if (themeBtn && !String(themeBtn.title || '').includes('Ctrl+Alt+T')) {
      themeBtn.title = `${themeBtn.title || '切换深色/浅色模式'} (Ctrl+Alt+T)`;
    }
    document.addEventListener('keydown', handleShortcutKeydown);
  });

  __UX_API__.shortcuts = {
    list: () => SHORTCUT_LIST.map((it) => ({ ...it, keys: [...it.keys] })),
    toggleTheme: toggleThemeShortcut,
    toggleCore: toggleCoreShortcut,
    focusSearch: focusSearchShortcut,
    openHelp,
    closeHelp,
    handleKeydown: handleShortcutKeydown,
  };
})();

/* ------------------------------------------- 8. 焦点环可见（Focus Visible） */
__uxRegisterStyle('focus', `
:focus-visible {
  outline: 2px solid var(--accent, #0e9f8a);
  outline-offset: 2px;
  box-shadow: 0 0 0 4px var(--accent-soft, rgba(14, 159, 138, 0.22));
}
.titlebar button:focus-visible,
.nav-item:focus-visible,
.seg-tab:focus-visible,
.term-tab:focus-visible,
.cmd-item:focus-visible,
.cb-vlog-viewport:focus-visible {
  outline: 2px solid var(--accent, #0e9f8a);
  outline-offset: -2px;
  box-shadow: inset 0 0 0 2px var(--accent-soft, rgba(14, 159, 138, 0.22));
}
input:focus-visible + .switch,
.master-switch:focus-visible {
  outline: 2px solid var(--accent, #0e9f8a);
  outline-offset: 2px;
  box-shadow: 0 0 0 4px var(--accent-soft, rgba(14, 159, 138, 0.22));
}
#page-viewport,
.page,
.modal-body,
.drawer-body,
.nav-scroll {
  scroll-padding-top: 72px;
  scroll-padding-bottom: 64px;
}
.cb-skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 200;
  padding: 6px 14px;
  border-radius: 999px;
  background: var(--accent, #0e9f8a);
  color: var(--on-accent, #ffffff);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  transform: translateY(-140%);
  opacity: 0;
  pointer-events: none;
  transition: transform 150ms ease, opacity 150ms ease;
}
.cb-skip-link:focus,
.cb-skip-link:focus-visible {
  transform: translateY(0);
  opacity: 1;
  pointer-events: auto;
  outline: 2px solid var(--bg, #ffffff);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .cb-skip-link {
    transition: none !important;
  }
}
`);

(() => {
  let keyboardMode = false;

  function setKeyboardMode(on) {
    keyboardMode = Boolean(on);
    if (typeof document !== 'undefined' && document.body?.classList) {
      document.body.classList.toggle('cb-kbd-nav', keyboardMode);
    }
  }

  function ensureSkipLink() {
    if (typeof document === 'undefined' || !document.body) return null;
    let link = document.getElementById('cb-skip-link');
    if (link) return link;
    link = document.createElement('a');
    link.id = 'cb-skip-link';
    link.className = 'cb-skip-link';
    link.href = '#page-viewport';
    link.textContent = '跳到主内容';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const target = document.getElementById('page-viewport');
      if (!target) return;
      if (!target.hasAttribute?.('tabindex')) target.setAttribute?.('tabindex', '-1');
      target.focus?.();
    });
    if (document.body.firstChild) {
      document.body.insertBefore(link, document.body.firstChild);
    } else {
      document.body.appendChild(link);
    }
    return link;
  }

  __uxOnReady(() => {
    ensureSkipLink();
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow')) setKeyboardMode(true);
    }, true);
    document.addEventListener('pointerdown', () => setKeyboardMode(false), true);
  });

  __UX_API__.focus = {
    isKeyboardMode: () => keyboardMode,
    ensureSkipLink,
  };
})();

/* [UX-PACK END] */

/* === [SESSION 6/6] 陪伴细节（头像在场感 / 静音勿扰 / 渠道健康卡 / 深夜降音） === */
(() => {
  'use strict';

  const DND_KEY = 'cb_companion_dnd_v1';
  const NIGHT_KEY = 'cb_companion_night_v1';
  const SEEN_KEY = 'cb_channel_seen_v1';
  const PLAY_GUARD_SYM = Symbol.for('cb.session6.mediaPlayGuarded');

  const DY_NON_ERROR_MSGS = new Set([
    '已停止',
    '抖音通道已停用',
    '等待应用内置抖音浏览器打开',
    '内置浏览器已关闭',
  ]);

  const DEFAULT_NIGHT = {
    enabled: true,
    startHour: 23,
    endHour: 7,
    nightVolume: 35,
    lowerVoiceChance: true,
    dimBrightness: false,
    preview: false,
    savedDayChance: null,
    appliedNightChance: false,
  };

  function readStore(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return { ...fallback };
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? { ...fallback, ...parsed } : { ...fallback };
    } catch {
      return { ...fallback };
    }
  }

  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  }

  function escHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function getToken() {
    return document.querySelector('meta[name="control-token"]')?.content || '';
  }

  async function cbApi(path, opts = {}) {
    if (typeof api === 'function') return api(path, opts);
    const init = {
      method: opts.method || 'GET',
      headers: { 'X-Control-Token': getToken() },
    };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json; charset=utf-8';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    const resp = await fetch(path, init);
    let data = null;
    try { data = await resp.json(); } catch { /* ignore */ }
    if (!resp.ok) {
      const err = new Error(data?.error?.message || `HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  function getOverview() {
    try {
      if (typeof state !== 'undefined' && state?.overview) return state.overview;
    } catch { /* ignore */ }
    return null;
  }

  function getCurrentPage() {
    try {
      if (typeof state !== 'undefined' && state?.page) return state.page;
    } catch { /* ignore */ }
    return '';
  }

  function getChatState() {
    try {
      if (typeof state !== 'undefined' && state?.chat) return state.chat;
    } catch { /* ignore */ }
    return null;
  }

  function goToPage(pageId) {
    if (typeof switchPage === 'function') {
      switchPage(pageId);
      return;
    }
    location.hash = `#${pageId}`;
  }

  function notify(msg, tone) {
    if (typeof toast === 'function') toast(msg, tone);
  }

  function svgIcon(name) {
    const paths = {
      volume: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 6a8.5 8.5 0 0 1 0 12"/>',
      volumeOff: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>',
      moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
      qq: '<path d="M12 3.2c-3.1 0-5 2.3-5 5.3 0 .8.1 1.6.3 2.3-1.3 1.6-2 3.5-2 5.1 0 1.5.7 2.5 1.8 2.5.8 0 1.5-.5 2-1.3.8.4 1.8.7 2.9.7s2.1-.3 2.9-.7c.5.8 1.2 1.3 2 1.3 1.1 0 1.8-1 1.8-2.5 0-1.6-.7-3.5-2-5.1.2-.7.3-1.5.3-2.3 0-3-1.9-5.3-5-5.3z"/><circle cx="9.9" cy="8.3" r=".85" fill="currentColor" stroke="none"/><circle cx="14.1" cy="8.3" r=".85" fill="currentColor" stroke="none"/>',
      douyin: '<path d="M14 3v10.2a3.8 3.8 0 1 1-3-3.72"/><path d="M14 3c.35 2.6 2.15 4.4 4.9 4.7"/>',
      alert: '<path d="M12 4 3 19h18z"/><path d="M12 10v4"/><circle cx="12" cy="16.8" r=".7" fill="currentColor" stroke="none"/>',
      check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
      sliders: '<path d="M4 6h8M16 6h4M4 12h4M12 12h8M4 18h10M18 18h2"/><circle cx="14" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
      arrowRight: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    };
    const body = paths[name] || '';
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function relTime(iso) {
    if (!iso) return '暂无记录';
    const d = new Date(iso);
    const ts = d.getTime();
    if (Number.isNaN(ts)) return '暂无记录';
    const now = new Date();
    const diffSec = Math.floor((now.getTime() - ts) / 1000);
    if (diffSec < 0) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (diffSec < 45) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    const sameDay = d.getFullYear() === now.getFullYear()
      && d.getMonth() === now.getMonth()
      && d.getDate() === now.getDate();
    if (sameDay) return `今天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const yday = new Date(now);
    yday.setDate(now.getDate() - 1);
    const isYday = d.getFullYear() === yday.getFullYear()
      && d.getMonth() === yday.getMonth()
      && d.getDate() === yday.getDate();
    if (isYday) return `昨天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function soundwaveHtml(cls) {
    return `<span class="cb-soundwave ${cls}" aria-hidden="true">
      <span class="cb-wave-bar"></span>
      <span class="cb-wave-bar"></span>
      <span class="cb-wave-bar"></span>
      <span class="cb-wave-bar"></span>
      <span class="cb-wave-bar"></span>
    </span>`;
  }

  /* ------------------------------------------------ module local state */
  const dndState = readStore(DND_KEY, { muted: false, updatedAt: 0 });
  const nightCfg = readStore(NIGHT_KEY, DEFAULT_NIGHT);
  const seenState = readStore(SEEN_KEY, {
    qqLastEventAt: '',
    qqUnread: 0,
    dyReceived: null,
    dyUnread: 0,
  });

  let dndBusy = false;
  let dndError = '';
  let nightSyncBusy = false;
  let nightMsg = '';
  let nightMsgIsErr = false;
  let nightOpen = false;
  let nightWasActive = false;
  let manualPresence = null;
  let activeMediaCount = 0;
  let renderQueued = false;
  let lastSnapshotRef = null;
  let lastPageSeen = '';
  let controlsEl = null;

  /* ------------------------------------------------ volume & night mode */
  function inScheduledWindow(cfg, date = new Date()) {
    const start = Number(cfg.startHour);
    const end = Number(cfg.endHour);
    const h = date.getHours();
    if (start === end) return true;
    if (start > end) return h >= start || h < end;
    return h >= start && h < end;
  }

  function isNightQuietActive(cfg = nightCfg) {
    if (cfg.preview) return true;
    return Boolean(cfg.enabled) && inScheduledWindow(cfg);
  }

  function isCurrentlyMuted(overview = getOverview()) {
    const voice = overview?.capabilities?.voice;
    if (voice && typeof voice.enabled === 'boolean') {
      return !voice.enabled;
    }
    return Boolean(dndState.muted);
  }

  function getEffectiveVolume() {
    if (isCurrentlyMuted()) return 0;
    if (isNightQuietActive()) {
      const v = Number(nightCfg.nightVolume);
      return Math.max(0.05, Math.min(1, Number.isFinite(v) ? v / 100 : 0.35));
    }
    return 1;
  }

  function applyMediaVolume(el) {
    if (!el || typeof el.volume !== 'number') return;
    const eff = getEffectiveVolume();
    try {
      el.muted = eff <= 0;
      el.volume = Math.max(0, Math.min(1, eff));
    } catch { /* ignore */ }
  }

  function applyAllMediaVolumes() {
    document.querySelectorAll('audio, video').forEach((el) => applyMediaVolume(el));
  }

  function installMediaPlayGuard() {
    if (typeof HTMLMediaElement === 'undefined') return;
    const proto = HTMLMediaElement.prototype;
    if (proto[PLAY_GUARD_SYM] || typeof proto.play !== 'function') return;
    const origPlay = proto.play;
    Object.defineProperty(proto, PLAY_GUARD_SYM, { value: true, enumerable: false });
    proto.play = function cbGuardedPlay(...args) {
      applyMediaVolume(this);
      activeMediaCount += 1;
      const onDone = () => {
        activeMediaCount = Math.max(0, activeMediaCount - 1);
        scheduleRender();
      };
      this.addEventListener('ended', onDone, { once: true });
      this.addEventListener('pause', onDone, { once: true });
      this.addEventListener('error', onDone, { once: true });
      scheduleRender();
      const res = origPlay.apply(this, args);
      if (res && typeof res.catch === 'function') {
        res.catch(() => onDone());
      }
      return res;
    };
  }

  async function syncNightQuiet(overview = getOverview()) {
    const active = isNightQuietActive();
    const scheduledNow = Boolean(nightCfg.enabled) && inScheduledWindow(nightCfg);
    const root = document.documentElement;
    root.dataset.cbNightQuiet = active ? '1' : '0';
    root.dataset.cbNightDim = active && nightCfg.dimBrightness ? '1' : '0';

    if (active && !nightWasActive && !nightCfg.preview) {
      window.companionbotDesktop?.douyin?.setMuted?.(true)?.catch?.(() => {});
    }
    nightWasActive = active;
    applyAllMediaVolumes();

    if (!overview || nightSyncBusy) return;
    const needApply = scheduledNow && !nightCfg.preview && nightCfg.lowerVoiceChance && !nightCfg.appliedNightChance;
    const needRestore = (!scheduledNow || !nightCfg.lowerVoiceChance || !nightCfg.enabled)
      && nightCfg.appliedNightChance && nightCfg.savedDayChance !== null;
    if (!needApply && !needRestore) return;

    nightSyncBusy = true;
    try {
      const gw = await cbApi('/api/gateway');
      const curChance = Number(gw?.config?.voice_chance ?? 0.65);
      if (needApply) {
        const factor = Math.max(0.1, Math.min(0.7, (Number(nightCfg.nightVolume) || 35) / 100));
        const target = Math.min(curChance, Math.max(0.1, Number((curChance * factor).toFixed(2))));
        if (target < curChance) {
          await cbApi('/api/gateway', {
            method: 'PUT',
            body: { patch: { voice_chance: target }, expectedMtimeNs: gw.mtimeNs },
          });
          nightCfg.savedDayChance = curChance;
          nightCfg.appliedNightChance = true;
          writeStore(NIGHT_KEY, nightCfg);
          nightMsg = `已自动进入深夜模式：发声概率 ${Math.round(curChance * 100)}% → ${Math.round(target * 100)}%`;
          nightMsgIsErr = false;
        }
      } else if (needRestore) {
        const restore = Number(nightCfg.savedDayChance);
        if (Number.isFinite(restore) && restore >= 0 && restore <= 1) {
          await cbApi('/api/gateway', {
            method: 'PUT',
            body: { patch: { voice_chance: restore }, expectedMtimeNs: gw.mtimeNs },
          });
        }
        nightCfg.appliedNightChance = false;
        nightCfg.savedDayChance = null;
        writeStore(NIGHT_KEY, nightCfg);
        nightMsg = '已退出深夜时段，发声概率已恢复';
        nightMsgIsErr = false;
      }
      updateNightPopoverFields();
    } catch (err) {
      nightMsg = `深夜降音同步失败：${err.message}`;
      nightMsgIsErr = true;
      updateNightPopoverFields();
    } finally {
      nightSyncBusy = false;
    }
  }

  /* -------------------------------------------- one-click mute / dnd */
  async function waitJob(jobId, maxMs = 8000) {
    if (!jobId) return;
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      try {
        const res = await cbApi(`/api/jobs/${encodeURIComponent(jobId)}`);
        const st = res?.job?.status;
        if (st && st !== 'running') return res.job;
      } catch {
        return;
      }
      await new Promise((r) => setTimeout(r, 450));
    }
  }

  async function toggleMuteDnd() {
    if (dndBusy) return;
    const overview = getOverview();
    const wantMute = !isCurrentlyMuted(overview);
    dndBusy = true;
    dndError = '';
    updateControls();
    try {
      const gw = await cbApi('/api/gateway');
      await cbApi('/api/gateway', {
        method: 'PUT',
        body: { patch: { voice_enabled: !wantMute }, expectedMtimeNs: gw.mtimeNs },
      });

      const services = overview?.services || [];
      const speaker = services.find((s) => s.id === 'speaker');
      const pet = services.find((s) => s.id === 'pet');
      if (wantMute && speaker?.state === 'up') {
        const res = await cbApi('/api/actions', {
          method: 'POST',
          body: { action: 'service.stop', target: 'speaker' },
        });
        await waitJob(res?.job?.id, 8000);
      } else if (!wantMute && pet?.state === 'up' && speaker && speaker.state !== 'up') {
        const res = await cbApi('/api/actions', {
          method: 'POST',
          body: { action: 'service.start', target: 'speaker' },
        });
        await waitJob(res?.job?.id, 8000);
      }

      if (wantMute) {
        window.companionbotDesktop?.douyin?.setMuted?.(true)?.catch?.(() => {});
      }

      dndState.muted = wantMute;
      dndState.updatedAt = Date.now();
      writeStore(DND_KEY, dndState);
      applyAllMediaVolumes();
      notify(wantMute ? '已开启静音 / 勿扰模式' : '已恢复声音', 'ok');
      if (typeof loadOverview === 'function') {
        await loadOverview(true).catch(() => {});
      }
    } catch (err) {
      dndError = `${wantMute ? '开启静音失败' : '取消静音失败'}：${err.message}`;
    } finally {
      dndBusy = false;
      updateControls();
      scheduleRender();
    }
  }

  /* ---------------------------------------------- presence resolution */
  function isRecentIso(iso, maxAgeMs) {
    if (!iso) return false;
    const ts = new Date(iso).getTime();
    return Number.isFinite(ts) && ts > 0 && (Date.now() - ts) <= maxAgeMs;
  }

  function resolvePresence(overview = getOverview()) {
    const persona = overview?.capabilities?.persona || {};
    const qq = overview?.capabilities?.qq || {};
    const dy = overview?.capabilities?.douyin || {};
    const chat = getChatState();
    const muted = isCurrentlyMuted(overview);
    const personaName = persona.activeName || '许霁宁';
    const initial = personaName.trim().slice(0, 1) || '她';

    let mode = 'idle';
    if (manualPresence && ['idle', 'online', 'listening', 'speaking'].includes(manualPresence)) {
      mode = manualPresence;
    } else if (!persona.hostUp) {
      mode = 'idle';
    } else {
      const recentChatAssistant = Array.isArray(chat?.messages) && chat.messages.length
        ? (() => {
          const last = chat.messages[chat.messages.length - 1];
          return last?.role === 'assistant' && isRecentIso(last.at || last.ts, 10000);
        })()
        : false;
      const speakingNow = activeMediaCount > 0
        || isRecentIso(qq.lastOutgoing?.at, 12000)
        || isRecentIso(dy.health?.lastOutgoingAt, 12000)
        || recentChatAssistant;

      const lastEvMs = qq.lastEventAt ? new Date(qq.lastEventAt).getTime() : 0;
      const lastOutMs = qq.lastOutgoing?.at ? new Date(qq.lastOutgoing.at).getTime() : 0;
      const listeningNow = Boolean(chat?.activeTurn)
        || (isRecentIso(qq.lastEventAt, 15000) && lastEvMs > lastOutMs)
        || Boolean(dy.currentAction?.label);

      if (speakingNow) mode = 'speaking';
      else if (listeningNow) mode = 'listening';
      else mode = 'online';
    }

    if (mode === 'idle') {
      return { mode, pillText: '待机', pillCls: 'is-idle', caption: '她在休息，启动核心后就能聊天了', personaName, initial };
    }
    if (mode === 'speaking') {
      return { mode, pillText: '说话中', pillCls: 'is-speaking', caption: '正在说话…', personaName, initial };
    }
    if (mode === 'listening') {
      return { mode, pillText: '聆听中', pillCls: 'is-listening', caption: '正在听你说…', personaName, initial };
    }
    if (muted) {
      return { mode, pillText: '静音勿扰', pillCls: 'is-muted', caption: '正在安静陪你', personaName, initial };
    }
    const sulking = persona.mood === 'sulking';
    return {
      mode,
      pillText: '陪伴中',
      pillCls: 'is-online',
      caption: sulking ? '有点小情绪，哄哄她吧' : '正在陪你',
      personaName,
      initial,
    };
  }

  /* -------------------------------------------- channel health cards */
  function isExtEnabled(overview, extId) {
    const exts = overview?.extensions?.extensions;
    if (!Array.isArray(exts)) return true;
    const hit = exts.find((e) => e.id === extId);
    return hit ? hit.enabled !== false : true;
  }

  function updateUnreadWatermarks(overview) {
    if (!overview) return;
    let changed = false;
    const page = getCurrentPage();
    const qq = overview.capabilities?.qq || {};
    const dy = overview.capabilities?.douyin || {};

    if (page === 'qq' && seenState.qqUnread > 0) {
      seenState.qqUnread = 0;
      changed = true;
    }
    if (page === 'douyin' && seenState.dyUnread > 0) {
      seenState.dyUnread = 0;
      changed = true;
    }

    const evAt = qq.lastEventAt || '';
    if (evAt && evAt !== seenState.qqLastEventAt) {
      const hadBaseline = Boolean(seenState.qqLastEventAt);
      const outMs = qq.lastOutgoing?.at ? new Date(qq.lastOutgoing.at).getTime() : 0;
      const evMs = new Date(evAt).getTime();
      if (hadBaseline && page !== 'qq' && evMs >= outMs) {
        seenState.qqUnread = (Number(seenState.qqUnread) || 0) + 1;
      }
      seenState.qqLastEventAt = evAt;
      changed = true;
    }

    if (dy.health && typeof dy.health.received === 'number') {
      const rx = dy.health.received;
      if (seenState.dyReceived === null || seenState.dyReceived === undefined) {
        seenState.dyReceived = rx;
        changed = true;
      } else if (rx > seenState.dyReceived) {
        if (page !== 'douyin') {
          seenState.dyUnread = (Number(seenState.dyUnread) || 0) + (rx - seenState.dyReceived);
        }
        seenState.dyReceived = rx;
        changed = true;
      } else if (rx < seenState.dyReceived) {
        seenState.dyReceived = rx;
        changed = true;
      }
    }

    if (changed) writeStore(SEEN_KEY, seenState);
  }

  function markChannelRead(which) {
    if (which === 'qq' || which === 'all') seenState.qqUnread = 0;
    if (which === 'douyin' || which === 'all') seenState.dyUnread = 0;
    writeStore(SEEN_KEY, seenState);
    renderChannels(getOverview());
  }

  function evaluateChannels(overview) {
    const cards = [];
    const services = overview?.services || [];

    if (isExtEnabled(overview, 'ext-qq')) {
      const qq = overview.capabilities?.qq || {};
      const snowSvc = services.find((s) => s.id === 'snowluma');
      let tone = 'idle';
      let label = '未启动';
      let errText = '';

      if (qq.mismatch) {
        tone = 'error';
        label = '账号异常';
        errText = `已挂接 ${qq.loadedUin || '未知账号'}，与配置小号不符`;
      } else if ((qq.qqClient?.mainCount || 0) > 1) {
        tone = 'error';
        label = '多开冲突';
        errText = `检测到 ${qq.qqClient.mainCount} 个 QQ 主进程，请只保留小号`;
      } else if (snowSvc?.state === 'degraded') {
        tone = 'error';
        label = '连接异常';
        errText = 'SnowLuma 状态异常，请检查日志';
      } else if (qq.snowlumaUp && qq.attached && !qq.onebotUp) {
        tone = 'error';
        label = '端口异常';
        errText = 'OneBot 端口未响应';
      } else if (qq.snowlumaUp && !qq.guardRunning) {
        tone = 'error';
        label = '守卫异常';
        errText = 'QQ 守卫未运行';
      } else if (qq.attached && qq.onebotUp) {
        tone = 'ok';
        label = '已连接';
      } else if (qq.snowlumaUp) {
        tone = 'warn';
        label = '待连接';
      }

      const account = qq.attached
        ? (qq.onebotLogin?.nickname || qq.loadedUin || '已连接小号')
        : (qq.botUin ? `小号 ${qq.botUin}` : '尚未配置小号');
      const note = qq.dryRun
        ? '仅记录模式（dry-run 开启）'
        : qq.attached
          ? (qq.guardRunning ? '守卫保护中' : '已就绪')
          : '启动核心或前往渠道页连接';

      cards.push({
        id: 'qq',
        page: 'qq',
        title: 'QQ 渠道',
        icon: 'qq',
        account,
        tone,
        label,
        unread: Number(seenState.qqUnread) || 0,
        lastIn: relTime(qq.lastEventAt),
        lastOut: relTime(qq.lastOutgoing?.at),
        errText,
        note,
      });
    }

    if (isExtEnabled(overview, 'ext-douyin')) {
      const dy = overview.capabilities?.douyin || {};
      const h = dy.health || null;
      const lastErr = String(h?.lastError || '').trim();
      const restarts = Number(h?.restarts || 0);
      let tone = 'idle';
      let label = dy.enabled === false ? '已停用' : '未启动';
      let errText = '';

      if (dy.enabled !== false && h && !dy.ready && ((lastErr && !DY_NON_ERROR_MSGS.has(lastErr)) || restarts >= 3)) {
        tone = 'error';
        label = '通道异常';
        errText = lastErr && !DY_NON_ERROR_MSGS.has(lastErr) ? lastErr : `已连续重启 ${restarts} 次`;
      } else if (dy.ready) {
        tone = 'ok';
        label = dy.browsing ? '巡航中' : '已连接';
      } else if (dy.enabled !== false && h && (dy.starting || dy.loggedIn || dy.value === '待登录')) {
        tone = 'warn';
        label = dy.starting ? '连接中' : '待登录';
      }

      const account = dy.recipient
        ? `私信对象：${dy.recipient}`
        : (dy.loggedIn ? '已扫码登录' : '未绑定收件人');
      const counts = h
        ? `收 ${Number(h.received || 0)} · 发 ${Number(h.sent || 0)} · 刷 ${Number(h.browsed || 0)}`
        : (dy.enabled === false ? '已在渠道页停用' : '启动核心后自动连接');

      cards.push({
        id: 'douyin',
        page: 'douyin',
        title: '抖音渠道',
        icon: 'douyin',
        account,
        tone,
        label,
        unread: Number(seenState.dyUnread) || 0,
        lastIn: relTime(h?.lastCycleAt || h?.lastBrowsedAt || h?.lastAction?.at),
        lastOut: relTime(h?.lastOutgoingAt),
        errText,
        note: counts,
      });
    }

    return cards;
  }

  /* -------------------------------------------- controls & popover DOM */
  function buildHourOptions(selected) {
    let html = '';
    for (let h = 0; h < 24; h += 1) {
      html += `<option value="${h}"${h === Number(selected) ? ' selected' : ''}>${pad2(h)}:00</option>`;
    }
    return html;
  }

  function ensureControlsEl() {
    if (controlsEl) return controlsEl;
    const wrap = document.createElement('div');
    wrap.id = 'cb-companion-controls';
    wrap.className = 'cb-companion-controls';
    wrap.innerHTML = `
      <div class="cb-ctrl-row">
        <button type="button" class="cb-ctrl-btn" id="cb-dnd-btn" aria-pressed="false" title="一键静音或开启勿扰模式">
          <span class="cb-dnd-ico">${svgIcon('volume')}</span>
          <span class="cb-dnd-txt">声音开启</span>
        </button>
        <div class="cb-night-wrap">
          <button type="button" class="cb-ctrl-btn" id="cb-night-btn" aria-haspopup="dialog" aria-expanded="false" aria-controls="cb-night-popover" title="深夜自动降音量设置">
            ${svgIcon('moon')}
            <span class="cb-night-txt">深夜降音</span>
            <span class="cb-ctrl-vol hidden" id="cb-night-vol-badge"></span>
          </button>
          <div class="cb-night-popover hidden" id="cb-night-popover" role="dialog" aria-label="深夜自动降音量设置">
            <div class="cb-night-head">
              <h3 class="cb-night-title">${svgIcon('moon')}<span>深夜自动降音量</span></h3>
              <span class="cb-night-state" id="cb-night-state-pill">未生效</span>
            </div>
            <label class="cb-night-check">
              <input type="checkbox" id="cb-night-enabled">
              <span>启用深夜时段自动降低音量</span>
            </label>
            <div class="cb-night-row">
              <span class="cb-night-label">生效时段</span>
              <span class="cb-night-hours">
                <select class="cb-night-select" id="cb-night-start" aria-label="开始小时">${buildHourOptions(nightCfg.startHour)}</select>
                <span class="cb-night-label">至</span>
                <select class="cb-night-select" id="cb-night-end" aria-label="结束小时">${buildHourOptions(nightCfg.endHour)}</select>
              </span>
            </div>
            <div class="cb-night-slider-row">
              <div class="cb-night-slider-head">
                <span class="cb-night-label">深夜目标音量</span>
                <span class="cb-night-vol-val" id="cb-night-vol-val">35%</span>
              </div>
              <input type="range" class="cb-night-range" id="cb-night-volume" min="10" max="70" step="5" aria-label="深夜目标音量百分比">
            </div>
            <label class="cb-night-check">
              <input type="checkbox" id="cb-night-chance">
              <span>同步降低发声概率（白天自动恢复）</span>
            </label>
            <label class="cb-night-check">
              <input type="checkbox" id="cb-night-dim">
              <span>深夜轻微降低界面亮度</span>
            </label>
            <label class="cb-night-check">
              <input type="checkbox" id="cb-night-preview">
              <span>立即预览深夜效果</span>
            </label>
            <div class="cb-night-msg hidden" id="cb-night-msg" role="status"></div>
          </div>
        </div>
      </div>
      <div class="cb-inline-err hidden" id="cb-controls-err" role="alert"></div>`;

    wrap.querySelector('#cb-dnd-btn').addEventListener('click', toggleMuteDnd);
    wrap.querySelector('#cb-night-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      setNightOpen(!nightOpen);
    });

    const pop = wrap.querySelector('#cb-night-popover');
    pop.addEventListener('click', (e) => e.stopPropagation());

    const bind = (sel, evt, fn) => {
      const el = pop.querySelector(sel);
      if (el) el.addEventListener(evt, fn);
    };

    bind('#cb-night-enabled', 'change', (e) => {
      nightCfg.enabled = Boolean(e.target.checked);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });
    bind('#cb-night-start', 'change', (e) => {
      nightCfg.startHour = Number(e.target.value);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });
    bind('#cb-night-end', 'change', (e) => {
      nightCfg.endHour = Number(e.target.value);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });
    bind('#cb-night-volume', 'input', (e) => {
      nightCfg.nightVolume = Number(e.target.value);
      writeStore(NIGHT_KEY, nightCfg);
      updateNightPopoverFields();
      updateControls();
      applyAllMediaVolumes();
    });
    bind('#cb-night-volume', 'change', () => {
      syncNightQuiet(getOverview());
    });
    bind('#cb-night-chance', 'change', (e) => {
      nightCfg.lowerVoiceChance = Boolean(e.target.checked);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });
    bind('#cb-night-dim', 'change', (e) => {
      nightCfg.dimBrightness = Boolean(e.target.checked);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });
    bind('#cb-night-preview', 'change', (e) => {
      nightCfg.preview = Boolean(e.target.checked);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      updateControls();
    });

    controlsEl = wrap;
    return wrap;
  }

  function setNightOpen(next) {
    nightOpen = Boolean(next);
    const wrap = ensureControlsEl();
    const pop = wrap.querySelector('#cb-night-popover');
    const btn = wrap.querySelector('#cb-night-btn');
    if (pop) pop.classList.toggle('hidden', !nightOpen);
    if (btn) btn.setAttribute('aria-expanded', String(nightOpen));
    if (nightOpen) updateNightPopoverFields();
  }

  function updateNightPopoverFields() {
    if (!controlsEl) return;
    const pop = controlsEl.querySelector('#cb-night-popover');
    if (!pop) return;
    const active = isNightQuietActive();
    const pill = pop.querySelector('#cb-night-state-pill');
    if (pill) {
      pill.textContent = nightCfg.preview ? '预览中' : active ? '深夜生效中' : nightCfg.enabled ? '待命中' : '已关闭';
      pill.classList.toggle('is-on', active);
    }
    const setCheck = (sel, val) => {
      const el = pop.querySelector(sel);
      if (el && el.checked !== Boolean(val)) el.checked = Boolean(val);
    };
    setCheck('#cb-night-enabled', nightCfg.enabled);
    setCheck('#cb-night-chance', nightCfg.lowerVoiceChance);
    setCheck('#cb-night-dim', nightCfg.dimBrightness);
    setCheck('#cb-night-preview', nightCfg.preview);

    const startEl = pop.querySelector('#cb-night-start');
    if (startEl && document.activeElement !== startEl) startEl.value = String(nightCfg.startHour);
    const endEl = pop.querySelector('#cb-night-end');
    if (endEl && document.activeElement !== endEl) endEl.value = String(nightCfg.endHour);
    const volEl = pop.querySelector('#cb-night-volume');
    if (volEl && document.activeElement !== volEl) volEl.value = String(nightCfg.nightVolume);
    const volVal = pop.querySelector('#cb-night-vol-val');
    if (volVal) volVal.textContent = `${nightCfg.nightVolume}%`;

    const msgEl = pop.querySelector('#cb-night-msg');
    if (msgEl) {
      if (nightMsg) {
        msgEl.textContent = nightMsg;
        msgEl.classList.remove('hidden');
        msgEl.classList.toggle('is-error', nightMsgIsErr);
      } else {
        msgEl.classList.add('hidden');
        msgEl.textContent = '';
      }
    }
  }

  function updateControls() {
    const wrap = ensureControlsEl();
    const dndBtn = wrap.querySelector('#cb-dnd-btn');
    const nightBtn = wrap.querySelector('#cb-night-btn');
    const volBadge = wrap.querySelector('#cb-night-vol-badge');
    const errEl = wrap.querySelector('#cb-controls-err');
    const muted = isCurrentlyMuted();
    const nightActive = isNightQuietActive();

    if (dndBtn) {
      dndBtn.disabled = dndBusy;
      dndBtn.setAttribute('aria-busy', String(dndBusy));
      dndBtn.setAttribute('aria-pressed', String(muted));
      dndBtn.classList.toggle('is-muted', muted && !dndBusy);
      const ico = dndBtn.querySelector('.cb-dnd-ico');
      const txt = dndBtn.querySelector('.cb-dnd-txt');
      if (dndBusy) {
        if (ico) ico.innerHTML = '<span class="cb-spin" aria-hidden="true"></span>';
        if (txt) txt.textContent = '切换中…';
      } else if (muted) {
        if (ico) ico.innerHTML = svgIcon('volumeOff');
        if (txt) txt.textContent = '已静音 · 勿扰';
      } else {
        if (ico) ico.innerHTML = svgIcon('volume');
        if (txt) txt.textContent = '一键静音';
      }
    }

    if (nightBtn) {
      nightBtn.classList.toggle('is-night-active', nightActive);
      const txt = nightBtn.querySelector('.cb-night-txt');
      if (txt) txt.textContent = nightCfg.preview ? '深夜预览' : nightActive ? '深夜降音中' : '深夜降音';
    }
    if (volBadge) {
      volBadge.textContent = `${nightCfg.nightVolume}%`;
      volBadge.classList.toggle('hidden', !nightActive);
    }

    if (errEl) {
      if (dndError) {
        errEl.classList.remove('hidden');
        errEl.innerHTML = `<span>${escHtml(dndError)}</span><button type="button" class="cb-inline-retry" id="cb-dnd-retry">重试</button>`;
        errEl.querySelector('#cb-dnd-retry')?.addEventListener('click', toggleMuteDnd);
      } else {
        errEl.classList.add('hidden');
        errEl.innerHTML = '';
      }
    }

    if (nightOpen) updateNightPopoverFields();
  }

  /* -------------------------------------------- hero & channel render */
  function enhanceSiblingHero(heroEl, pres) {
    const avatar = heroEl.querySelector('.ov-avatar');
    if (avatar) {
      avatar.classList.add('cb-presence-host');
      if (avatar.dataset.presence !== pres.mode) {
        avatar.dataset.presence = pres.mode;
      }
      if (!avatar.querySelector('.cb-presence-ring')) {
        const ring = document.createElement('span');
        ring.className = 'cb-presence-ring';
        ring.setAttribute('aria-hidden', 'true');
        avatar.appendChild(ring);
      }
      if (!avatar.querySelector('.cb-presence-ring-outer')) {
        const outer = document.createElement('span');
        outer.className = 'cb-presence-ring-outer';
        outer.setAttribute('aria-hidden', 'true');
        avatar.appendChild(outer);
      }
      if (!avatar.querySelector('.cb-soundwave-badge')) {
        const tmp = document.createElement('span');
        tmp.innerHTML = soundwaveHtml('cb-soundwave-badge');
        if (tmp.firstElementChild) avatar.appendChild(tmp.firstElementChild);
      }
    }

    // 仅在额外状态（聆听中 / 说话中 / 静音勿扰）时补一枚小胶囊，避免重复「待机」
    const titleRow = heroEl.querySelector('.ov-hero-title-row');
    if (titleRow) {
      let extraPill = titleRow.querySelector('#cb-extra-presence-pill');
      const showExtra = pres.mode === 'speaking' || pres.mode === 'listening' || (pres.mode === 'online' && isCurrentlyMuted());
      if (showExtra) {
        if (!extraPill) {
          extraPill = document.createElement('span');
          extraPill.id = 'cb-extra-presence-pill';
          titleRow.appendChild(extraPill);
        }
        const cls = `cb-presence-pill ${pres.pillCls}`;
        if (extraPill.className !== cls) extraPill.className = cls;
        const inner = pres.mode === 'speaking'
          ? `${soundwaveHtml('cb-soundwave-inline')}<span>${escHtml(pres.pillText)}</span>`
          : `<span class="cb-presence-dot" aria-hidden="true"></span><span>${escHtml(pres.pillText)}</span>`;
        if (extraPill.__cbHtml !== inner) {
          extraPill.__cbHtml = inner;
          extraPill.innerHTML = inner;
        }
      } else if (extraPill) {
        extraPill.remove();
      }
    }

    const actions = heroEl.querySelector('.ov-hero-actions');
    const ctrl = ensureControlsEl();
    if (actions) {
      ctrl.classList.add('is-embedded');
      if (ctrl.parentElement !== actions) {
        actions.insertBefore(ctrl, actions.firstChild);
      }
    } else if (ctrl.parentElement === heroEl) {
      ctrl.remove();
    }

    const fallback = document.getElementById('cb-companion-hero');
    if (fallback) fallback.remove();
  }

  function renderFallbackHero(pageOverview, overview, pres) {
    let hero = document.getElementById('cb-companion-hero');
    if (!hero) {
      hero = document.createElement('section');
      hero.id = 'cb-companion-hero';
      hero.className = 'cb-companion-hero';
      hero.setAttribute('aria-label', '陪伴状态');
      hero.innerHTML = `
        <div class="cb-companion-identity">
          <div class="cb-presence-avatar" id="cb-fallback-avatar" data-presence="idle">
            <span class="cb-presence-ring" aria-hidden="true"></span>
            <span class="cb-presence-ring-outer" aria-hidden="true"></span>
            <div class="cb-avatar-core" id="cb-fallback-initial"></div>
            ${soundwaveHtml('cb-soundwave-badge')}
          </div>
          <div class="cb-companion-copy">
            <div class="cb-companion-title-row">
              <h2 class="cb-companion-name" id="cb-fallback-name"></h2>
              <span class="cb-presence-pill is-idle" id="cb-fallback-pill"></span>
            </div>
            <p class="cb-companion-caption" id="cb-fallback-caption"></p>
            <div class="cb-companion-meta" id="cb-fallback-meta"></div>
          </div>
        </div>`;
      const alerts = pageOverview.querySelector('#alerts');
      const anchor = alerts ? alerts.nextSibling : pageOverview.firstChild;
      pageOverview.insertBefore(hero, anchor);
    }

    const av = hero.querySelector('#cb-fallback-avatar');
    if (av && av.dataset.presence !== pres.mode) av.dataset.presence = pres.mode;
    const ini = hero.querySelector('#cb-fallback-initial');
    if (ini && ini.textContent !== pres.initial) ini.textContent = pres.initial;
    const nm = hero.querySelector('#cb-fallback-name');
    if (nm && nm.textContent !== pres.personaName) nm.textContent = pres.personaName;
    const cap = hero.querySelector('#cb-fallback-caption');
    if (cap && cap.textContent !== pres.caption) cap.textContent = pres.caption;
    const pill = hero.querySelector('#cb-fallback-pill');
    if (pill) {
      const cls = `cb-presence-pill ${pres.pillCls}`;
      if (pill.className !== cls) pill.className = cls;
      const inner = pres.mode === 'speaking'
        ? `${soundwaveHtml('cb-soundwave-inline')}<span>${escHtml(pres.pillText)}</span>`
        : `<span class="cb-presence-dot" aria-hidden="true"></span><span>${escHtml(pres.pillText)}</span>`;
      if (pill.__cbHtml !== inner) {
        pill.__cbHtml = inner;
        pill.innerHTML = inner;
      }
    }
    const meta = hero.querySelector('#cb-fallback-meta');
    if (meta && overview) {
      const services = overview.services || [];
      const managed = services.filter((s) => !s.external);
      const up = managed.filter((s) => s.state === 'up').length;
      const model = overview.capabilities?.model || {};
      const modelText = model.configured && model.keySet ? model.model : '模型待配置';
      const nextMeta = `对话模型：${modelText} · 托管服务 ${up}/${managed.length}`;
      if (meta.textContent !== nextMeta) meta.textContent = nextMeta;
    }

    const ctrl = ensureControlsEl();
    ctrl.classList.remove('is-embedded');
    if (ctrl.parentElement !== hero) hero.appendChild(ctrl);
  }

  function renderChannels(overview) {
    const pageOverview = document.getElementById('page-overview');
    if (!pageOverview) return;
    let section = document.getElementById('cb-channel-health');
    if (!section) {
      section = document.createElement('section');
      section.id = 'cb-channel-health';
      section.className = 'cb-channel-section';
      section.setAttribute('aria-label', '渠道健康状态');
      section.addEventListener('click', (e) => {
        const markAll = e.target.closest('#cb-ch-mark-all');
        if (markAll) {
          markChannelRead('all');
          return;
        }
        const navBtn = e.target.closest('[data-cb-channel-page]');
        if (navBtn) {
          const chId = navBtn.dataset.cbChannelId || '';
          const targetPage = navBtn.dataset.cbChannelPage || '';
          if (chId) markChannelRead(chId);
          if (targetPage) goToPage(targetPage);
        }
      });
    }

    const hero = pageOverview.querySelector('#overview-hero, .overview-hero, [data-overview-hero], #cb-companion-hero');
    const heroReady = Boolean(hero && (hero.id === 'cb-companion-hero' || hero.querySelector('.ov-hero-main')));
    const skelEl = pageOverview.querySelector('#overview-skeleton');
    const anchorEl = (!overview && !heroReady && skelEl) ? skelEl : hero;
    const picker = pageOverview.querySelector('#dashboard-picker');
    const gridAnchor = pageOverview.querySelector('#dashboard-grid');
    const desiredNext = anchorEl ? anchorEl.nextSibling : (picker || gridAnchor || null);
    if (section.parentElement !== pageOverview || (anchorEl && section.previousElementSibling !== anchorEl)) {
      pageOverview.insertBefore(section, desiredNext);
    }

    if (!overview) {
      const siblingSkel = pageOverview.querySelector('#overview-skeleton, .cb-skel-card, .cb-skel-hero');
      if (siblingSkel) {
        section.classList.add('hidden');
        return;
      }
      section.classList.remove('hidden');
      const skel = `
        <div class="cb-channel-head">
          <div class="cb-channel-title-wrap">
            <h2 class="cb-channel-title">她在哪 · 渠道健康</h2>
            <span class="cb-channel-summary" role="status">读取中…</span>
          </div>
        </div>
        <div class="cb-channel-grid">
          <div class="cb-ch-skel" aria-hidden="true"></div>
          <div class="cb-ch-skel" aria-hidden="true"></div>
        </div>`;
      if (section.__cbHtml !== skel) {
        section.__cbHtml = skel;
        section.innerHTML = skel;
      }
      return;
    }

    const cards = evaluateChannels(overview);
    if (!cards.length) {
      section.classList.add('hidden');
      return;
    }
    section.classList.remove('hidden');

    const totalUnread = cards.reduce((sum, c) => sum + c.unread, 0);
    const errCount = cards.filter((c) => c.tone === 'error').length;
    const okCount = cards.filter((c) => c.tone === 'ok').length;
    const summaryText = errCount > 0
      ? `${errCount} 个渠道需要检查`
      : okCount > 0
        ? `${okCount}/${cards.length} 渠道已连接${totalUnread ? ` · ${totalUnread} 条未读` : ''}`
        : totalUnread > 0
          ? `${totalUnread} 条未读`
          : '暂无连接中的渠道';

    const cardsHtml = cards.map((c) => `
      <article class="cb-channel-card is-${c.tone}" data-cb-channel="${escHtml(c.id)}">
        <div class="cb-ch-top">
          <div class="cb-ch-id">
            <div class="cb-ch-icon">${svgIcon(c.icon)}</div>
            <div class="cb-ch-name-wrap">
              <div class="cb-ch-name">${escHtml(c.title)}</div>
              <div class="cb-ch-account" title="${escHtml(c.account)}">${escHtml(c.account)}</div>
            </div>
          </div>
          <div class="cb-ch-badges">
            ${c.unread > 0 ? `<span class="cb-ch-unread" aria-label="${escHtml(c.title)} ${c.unread} 条未读">未读 ${c.unread}</span>` : ''}
            <span class="cb-ch-status is-${c.tone}"><span class="cb-ch-status-dot" aria-hidden="true"></span><span>${escHtml(c.label)}</span></span>
          </div>
        </div>
        <div class="cb-ch-metrics">
          <div class="cb-ch-metric">
            <span class="cb-ch-metric-label">最近收到</span>
            <span class="cb-ch-metric-val">${escHtml(c.lastIn)}</span>
          </div>
          <div class="cb-ch-metric">
            <span class="cb-ch-metric-label">最近发出</span>
            <span class="cb-ch-metric-val">${escHtml(c.lastOut)}</span>
          </div>
        </div>
        <div class="cb-ch-foot">
          ${c.errText
            ? `<div class="cb-ch-err-inline" title="${escHtml(c.errText)}">${svgIcon('alert')}<span>${escHtml(c.errText)}</span></div>`
            : `<span class="cb-ch-note" title="${escHtml(c.note)}">${escHtml(c.note)}</span>`}
          <button type="button" class="cb-ch-link" data-cb-channel-id="${escHtml(c.id)}" data-cb-channel-page="${escHtml(c.page)}">
            <span>进入渠道</span>
            ${svgIcon('arrowRight')}
          </button>
        </div>
      </article>`).join('');

    const html = `
      <div class="cb-channel-head">
        <div class="cb-channel-title-wrap">
          <h2 class="cb-channel-title">她在哪 · 渠道健康</h2>
          <span class="cb-channel-summary" role="status">${escHtml(summaryText)}</span>
        </div>
        ${totalUnread > 0 ? `<button type="button" class="cb-channel-mark-all" id="cb-ch-mark-all">${svgIcon('check')} 全部标为已读</button>` : ''}
      </div>
      <div class="cb-channel-grid">${cardsHtml}</div>`;

    if (section.__cbHtml !== html) {
      section.__cbHtml = html;
      section.innerHTML = html;
    }
  }

  function renderAll() {
    renderQueued = false;
    const overview = getOverview();
    updateUnreadWatermarks(overview);
    syncNightQuiet(overview);

    const pageOverview = document.getElementById('page-overview');
    if (!pageOverview) return;

    const pres = resolvePresence(overview);
    const siblingHero = pageOverview.querySelector('#overview-hero, .overview-hero, [data-overview-hero]');
    if (siblingHero) enhanceSiblingHero(siblingHero, pres);
    else renderFallbackHero(pageOverview, overview, pres);

    updateControls();
    renderChannels(overview);
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(renderAll);
    else setTimeout(renderAll, 16);
  }

  /* -------------------------------------------- bootstrap & listeners */
  function start() {
    installMediaPlayGuard();

    const pageOverview = document.getElementById('page-overview');
    if (pageOverview && typeof MutationObserver === 'function') {
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'childList' && (r.target === pageOverview || r.target.id === 'overview-hero')) {
            scheduleRender();
            break;
          }
        }
      });
      mo.observe(pageOverview, { childList: true, subtree: true });
    }

    document.addEventListener('click', (e) => {
      if (!nightOpen) return;
      if (controlsEl && controlsEl.contains(e.target)) return;
      setNightOpen(false);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && nightOpen) {
        setNightOpen(false);
        controlsEl?.querySelector('#cb-night-btn')?.focus();
      }
    });

    setInterval(() => {
      const ov = getOverview();
      const pg = getCurrentPage();
      if (ov !== lastSnapshotRef || pg !== lastPageSeen) {
        lastSnapshotRef = ov;
        lastPageSeen = pg;
        scheduleRender();
      }
    }, 1000);

    setInterval(() => {
      syncNightQuiet(getOverview());
      scheduleRender();
    }, 30000);

    scheduleRender();
  }

  window.CompanionPresence = {
    getState: () => ({
      presence: resolvePresence(getOverview()),
      muted: isCurrentlyMuted(),
      nightActive: isNightQuietActive(),
      effectiveVolume: getEffectiveVolume(),
      unread: { qq: seenState.qqUnread, douyin: seenState.dyUnread },
    }),
    setState: (mode) => {
      manualPresence = mode && ['idle', 'online', 'listening', 'speaking'].includes(mode) ? mode : null;
      scheduleRender();
    },
    toggleMute: toggleMuteDnd,
    getEffectiveVolume,
    setNightPreview: (on) => {
      nightCfg.preview = Boolean(on);
      writeStore(NIGHT_KEY, nightCfg);
      syncNightQuiet(getOverview());
      scheduleRender();
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
/* === [/SESSION 6/6] === */
