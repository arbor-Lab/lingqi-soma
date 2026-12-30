/* CompanionBot — vanilla JS, no dependencies. */
const TOKEN = document.querySelector('meta[name="control-token"]')?.content || '';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  page: 'overview',
  auto: true,
  overview: null,
  gateway: null,
  persona: null,
  qq: null,
  stardew: null,
  plugins: null,
  models: null,
  data: null,
  qqView: null,
  activitySeen: undefined,
  playModeSeen: undefined,
  logSourcesLoaded: false,
  dirty: { persona: false, voice: false, qq: false },
  loading: { overview: false, persona: false, gateway: false, qq: false, stardew: false, logs: false, plugins: false, models: false, data: false },
  activeJobId: null,
  polled: new Set(),
  qqOutput: '还没有运行预检。',
  pendingLogSource: null,
  clockTimer: null,
};

const TERM_TABS = [
  { id: 'pet', label: '陪玩核心', source: 'pet_qq' },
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

/* ------------------------------------------------------------------ base */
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

function toast(message, tone = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + tone;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), tone === 'bad' ? 8000 : 4600);
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleTimeString('zh-CN', { hour12: false });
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

/* -------------------------------------------------------------- confirm */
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
    const wrap = $('#confirm-check-wrap');
    if (opts.checkbox) {
      wrap.classList.remove('hidden');
      $('#confirm-check-text').textContent = opts.checkbox;
      $('#confirm-check').checked = false;
      $('#confirm-ok').disabled = true;
    } else {
      wrap.classList.add('hidden');
      $('#confirm-check').checked = false;
      $('#confirm-ok').disabled = false;
    }
    $('#confirm').classList.remove('hidden');
    setTimeout(() => $('#confirm-cancel').focus(), 20);
  });
}

function settleConfirm(ok) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  const checked = $('#confirm-check').checked;
  $('#confirm').classList.add('hidden');
  resolve({ ok, checked });
}

/* ------------------------------------------------------------------ jobs */
const JOB_LABELS = {
  'service.start': '启动服务',
  'service.stop': '停止服务',
  'service.restart': '重启服务',
  'core.start': '启动核心',
  'core.stop': '停止核心',
  'qq.preflight': 'QQ 预检',
  'qq.attach': 'QQ 挂接',
  'qq.unload': 'QQ 卸载',
  'stardew.launch': '启动游戏',
  'stardew.backup': '备份存档',
  'stardew.tool': '星露谷动作',
};

function jobTitle(job) {
  const label = JOB_LABELS[job.action] || job.action;
  const target = job.target && job.target !== 'qq' && job.target !== 'stardew' && job.target !== 'core'
    ? ` · ${job.target}` : '';
  return label + target;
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
  state.activeJobId = job.id;
  $('#job-modal').classList.remove('hidden');
  renderJob(job);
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
    if (state.activeJobId === job.id) renderJob(current);
    if (current.status !== 'running') break;
    await sleep(800);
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
  const ok = current.status === 'ok';
  toast(`${jobTitle(current)}：${ok ? '完成' : '失败' + (current.error ? '：' + current.error : '')}`, ok ? 'ok' : 'bad');
  if (opts.onDone) opts.onDone(current);
  await refreshAfterJob(current);
}

async function runAction(payload, opts = {}) {
  try {
    const res = await api('/api/actions', { method: 'POST', body: payload });
    openJob(res.job, opts);
    return res.job;
  } catch (err) {
    toast(err.message, 'bad');
    return null;
  }
}

async function refreshAfterJob(job) {
  await loadOverview(true);
  if (state.page === 'persona') {
    if (!state.dirty.persona) await loadPersona(true);
  } else if (state.page === 'voice') {
    if (!state.dirty.voice) await loadGateway(true);
  } else if (state.page === 'qq') {
    await loadQQ(true);
  } else if (state.page === 'stardew') {
    await loadStardew(true);
  }
}

/* ------------------------------------------------------------- activity */
function renderActivity(activity) {
  const data = activity || { mode: 'chat', label: 'QQ 对话' };
  const mode = data.mode || 'chat';
  const stardew = mode === 'stardew';
  const chip = $('#activity-pill');
  if (chip) {
    chip.className = 'chip ' + (stardew ? 'warn' : 'grey');
    chip.textContent = data.label || (stardew ? '星露谷模式' : 'QQ 对话');
    chip.title = data.declaration || '当前活动模式';
  }
  const title = $('#activity-title');
  const hint = $('#activity-hint');
  const dot = $('#activity-dot');
  if (title) title.textContent = stardew ? '星露谷模式 · QQ 对话保持' : 'QQ 对话模式';
  if (hint) hint.textContent = stardew
    ? '检测到星露谷游戏在运行；QQ 对话仍然在线。退出后回到纯对话。'
    : '默认只做 QQ 对话；点击「进入星露谷模式」才会启动桥和游戏。';
  if (dot) dot.className = 'dot ' + (stardew ? 'green' : 'grey');
  const enter = $('#activity-enter');
  const leave = $('#activity-leave');
  if (enter) enter.disabled = mode !== 'chat';
  if (leave) leave.disabled = mode === 'chat';
  if (state.activitySeen !== undefined && state.activitySeen !== mode) {
    toast(`${data.declaration || '活动模式已切换'}`, stardew ? 'warn' : 'ok');
  }
  state.activitySeen = mode;
}

/* ---------------------------------------------------------------- shell */
function renderShell(data) {
  const services = data.services || [];
  const managed = services.filter((item) => !item.external);
  const up = managed.filter((item) => item.state === 'up').length;
  const alerts = data.alerts || [];
  const critical = alerts.filter((item) => item.level === 'critical').length;
  const warnings = alerts.filter((item) => item.level === 'warn').length;
  const tone = critical ? 'bad' : warnings ? 'warn' : 'green';
  const text = `${up}/${managed.length} 运行` + (critical ? ` · ${critical} 严重` : '') + (warnings ? ` · ${warnings} 提醒` : '');
  const pill = $('#top-status');
  pill.className = `status-pill ${tone}`;
  pill.innerHTML = `<span class="dot ${tone === 'green' ? 'green' : tone === 'bad' ? 'bad' : 'warn'}"></span><span>${esc(text)}</span>`;
  $('#side-summary').innerHTML = `<span class="dot ${tone === 'green' ? 'green' : tone === 'bad' ? 'bad' : 'warn'}"></span><span>${esc(text)}</span>`;
  const em = $('#nav-overview-em');
  if (critical) {
    em.textContent = String(critical);
    em.className = 'bad';
  } else if (warnings) {
    em.textContent = String(warnings);
    em.className = 'warn';
  } else {
    em.textContent = '';
    em.className = '';
  }
  $('#last-refresh').textContent = '刷新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  renderActivity(data.activity);
  if (data.panel?.version) $('#side-version').textContent = 'v' + data.panel.version;
  if (data.links?.petGui) $('#open-pet').href = data.links.petGui;
  if (data.links?.snowluma) $('#qq-open-snow').href = data.links.snowluma;
  const jobInfo = data.panel?.job;
  const termChip = $('#term-managed');
  if (termChip) {
    if (!jobInfo || !jobInfo.enabled) {
      termChip.className = 'chip warn';
      termChip.textContent = '面板托管不可用';
    } else {
      termChip.className = 'chip green';
      termChip.textContent = `面板托管 ${jobInfo.count ?? 0} 个进程`;
    }
    termChip.title = '退出面板（或面板进程被杀掉）时，这些进程会一并结束';
  }
}

/* ------------------------------------------------------------- overview */
function renderCaps(data) {
  const caps = data.capabilities || {};
  const persona = caps.persona || {};
  const voice = caps.voice || {};
  const qq = caps.qq || {};
  const sd = caps.stardew || {};
  const personaTone = persona.hostUp ? 'green' : 'grey';
  const voiceTone = !voice.enabled ? 'grey' : voice.breezeUp && voice.speakerUp ? 'green' : 'warn';
  const qqTone = qq.mismatch ? 'bad' : qq.attached ? 'green' : qq.snowlumaUp ? 'warn' : 'grey';
  const sdUsable = Boolean(sd.bridgeUp && sd.canTool);
  const sdTone = sdUsable ? 'green' : sd.bridgeUp ? 'warn' : 'grey';
  const personaValue = persona.hostUp ? `${fmtNumber(persona.chars)} 字` : '核心离线';
  const voiceValue = voice.enabled ? `${Math.round((Number(voice.chance) || 0) * 100)}%` : '已关闭';
  const qqValue = qq.attached ? '已挂接' : qq.snowlumaUp ? '未挂接' : '离线';
  const sdValue = sdUsable ? (sd.gameRunning ? '游戏在线' : '桥在线') : sd.bridgeUp ? '动作不可用' : '离线';
  const qqDetail = qq.attached
    ? `${qq.loaded?.[0]?.uin || qq.loadedUin || ''}${qq.onebotLogin?.nickname ? ' · ' + qq.onebotLogin.nickname : ''}`
    : (qq.snowlumaUp ? '等待挂接小号' : 'SnowLuma 未启动');
  const sdDetail = sdUsable
    ? `${seasonName(sd.summary?.season)} ${sd.summary?.day ?? '?'} 日 ${sd.summary?.clock || ''} · ${sd.toolCount || '?'} 工具`
    : (!sd.bridgeUp && sd.gameRunning ? '游戏在跑 · MCP 桥未启动' : (sd.bridgeUp ? (sd.reason || '动作暂不可用') : 'MCP 桥未启动'));
  const html = [
    `<div class="cap" data-page="persona">
      <div class="cap-top"><span class="cap-icon"><svg class="icon"><use href="#i-user"></use></svg></span>${chip(persona.hostUp ? '在线' : '离线', personaTone)}</div>
      <div class="cap-value">${esc(personaValue)}</div><div class="cap-label">人格设定</div>
      <div class="cap-detail">${persona.hostUp ? `关系 L${persona.level ?? '?'} · ${fmtNumber(persona.turnsTotal)} 轮对话` : '陪玩核心未运行'}</div>
    </div>`,
    `<div class="cap" data-page="voice">
      <div class="cap-top"><span class="cap-icon"><svg class="icon"><use href="#i-wave"></use></svg></span>${chip(voice.enabled ? '开启' : '关闭', voiceTone)}</div>
      <div class="cap-value">${esc(voiceValue)}</div><div class="cap-label">语音能力</div>
      <div class="cap-detail">${esc(voice.voiceId || '未选音色')} · ${voice.breezeUp ? 'Breeze 在线' : 'Breeze 离线'}</div>
    </div>`,
    `<div class="cap" data-page="qq">
      <div class="cap-top"><span class="cap-icon"><svg class="icon"><use href="#i-qq"></use></svg></span>${chip(qq.attached ? '已连接' : qq.snowlumaUp ? '待挂接' : '离线', qqTone)}</div>
      <div class="cap-value">${esc(qqValue)}</div><div class="cap-label">QQ 连接</div>
      <div class="cap-detail">${esc(qqDetail)}</div>
    </div>`,
    `<div class="cap" data-page="stardew">
      <div class="cap-top"><span class="cap-icon"><svg class="icon"><use href="#i-sprout"></use></svg></span>${chip(sdUsable ? '可用' : sd.bridgeUp ? '动作禁用' : '离线', sdTone)}</div>
      <div class="cap-value">${esc(sdValue)}</div><div class="cap-label">星露谷能力</div>
      <div class="cap-detail">${esc(sdDetail)}</div>
    </div>`,
  ].join('');
  $('#caps').innerHTML = html;
}

function renderAlerts(alerts) {  if (!alerts || !alerts.length) {
    $('#alerts').innerHTML = `<div class="alert info"><span class="dot" style="background:var(--ok)"></span><div><strong>没有待处理提醒</strong><div class="alert-detail">服务与配置看起来一致。</div></div></div>`;
    return;
  }
  $('#alerts').innerHTML = alerts.map((item) => {
    const dot = item.level === 'critical' ? 'bad' : item.level === 'warn' ? 'warn' : 'info';
    let detail = item.detail || '';
    if ((item.title || '').includes('未纳入面板托管')) {
      detail += '（lifecycle watchdog 在线时会兜底停止/关闭）';
    }
    return `<div class="alert ${esc(item.level)}"><span class="dot ${dot}"></span><div><strong>${esc(item.title)}</strong><div class="alert-detail">${esc(detail)}</div></div></div>`;
  }).join('');
}

function renderServices(services, data) {
  const caps = data.capabilities || {};
  const qq = caps.qq || {};
  const sd = caps.stardew || {};
  $('#services').innerHTML = (services || []).map((svc) => {
    const tone = stateTone(svc.state);
    const ports = (svc.ports || []).map((p) => `<span class="port"><span class="dot ${p.up ? 'green' : 'bad'}"></span>:${p.port}</span>`).join('');
    let detail = '';
    if (svc.id === 'pet') detail = `L${caps.persona?.level ?? '?'} · dryRun=${qq.dryRun ? '开' : '关'}${svc.detail?.health ? ' · 在线' : ''}`;
    else if (svc.id === 'snowluma') detail = qq.attached ? `已挂接 ${qq.loadedUin || ''}` : (svc.ports?.find((p) => p.port === 3000)?.up ? 'OneBot 在线' : '未挂接');
    else if (svc.id === 'stardew_mcp') detail = sd.bridgeUp ? `工具 ${sd.toolCount || '?'} · ${sd.gameRunning ? '游戏在线' : '游戏离线'}` : (sd.gameRunning ? '游戏在线 · 桥未启动' : '未启动');
    else if (svc.id === 'guard') detail = svc.pid ? `PID ${svc.pid}` : '未运行';
    else if (svc.id === 'qq_client') detail = `${svc.detail?.mainCount ?? 0} 个主进程`;
    else if (svc.id === 'breeze') detail = svc.state === 'up' ? '已就绪' : '语音会退回文字';
    else if (svc.id === 'speaker') detail = svc.state === 'up' ? '已就绪' : '语音会退回文字';
    const actions = svc.external
      ? `<span class="muted tiny">只读 · 手动登录</span>`
      : [
        `<button class="btn ghost" data-svc-action="start" data-svc="${esc(svc.id)}" ${svc.canStart ? '' : 'disabled'}>启动</button>`,
        `<button class="btn ghost" data-svc-action="stop" data-svc="${esc(svc.id)}" ${svc.canStop ? '' : 'disabled'}>停止</button>`,
        `<button class="btn ghost" data-svc-action="restart" data-svc="${esc(svc.id)}" ${svc.canStart || svc.canStop ? '' : 'disabled'}>重启</button>`,
      ].join('');
    const terminalSource = SVC_TERMINAL[svc.id];
    const terminalBtn = terminalSource
      ? `<button class="btn ghost" data-svc-terminal="${esc(terminalSource)}">终端</button>`
      : '';
    const links = (svc.links || []).map((link) => `<a class="btn ghost" href="${esc(link.url)}" target="_blank" rel="noreferrer">${esc(link.label)}</a>`).join('');
    const meta = [
      svc.pid ? `PID ${svc.pid}` : '',
      svc.memMB ? fmtMB(svc.memMB) : '',
      svc.managed ? '面板托管' : (!svc.external && svc.state !== 'down' ? '未托管' : ''),
    ].filter(Boolean).join(' · ');
    return `<div class="service-row ${esc(svc.state)}">
      <div class="svc-name">
        <span class="dot ${tone === 'green' ? 'green' : tone === 'bad' ? 'bad' : 'warn'}"></span>
        <div class="svc-copy"><h3>${esc(svc.name)}</h3><div class="svc-sub">${esc(svc.subtitle)}</div></div>
      </div>
      <div class="svc-ports">${ports || '<span class="muted small">—</span>'}</div>
      <div class="svc-status">${chip(stateText(svc.state), tone)}</div>
      <div class="svc-info">
        <div class="svc-detail">${esc(detail)}</div>
        ${svc.note ? `<div class="svc-note">${esc(svc.note)}</div>` : ''}
        <div class="svc-meta">${esc(meta || ' ')}</div>
      </div>
      <div class="svc-actions">${actions}${terminalBtn}${links}</div>
    </div>`;
  }).join('');
}

function pluginRow({ icon, title, version, status, tone, description, meta, extra, actions }) {
  return `<div class="plugin-item">
    <span class="plugin-icon"><svg class="icon"><use href="#${esc(icon)}"></use></svg></span>
    <div class="plugin-main">
      <div class="plugin-title"><strong>${esc(title)}</strong>${version ? `<span class="plugin-ver">v${esc(version)}</span>` : ''}${status ? chip(status, tone) : ''}</div>
      <div class="plugin-desc">${esc(description || '')}</div>
      <div class="plugin-meta">${meta || ''}</div>
      ${extra || ''}
    </div>
    <div class="plugin-actions">${actions || ''}</div>
  </div>`;
}

function renderBotPlugins(data) {
  const list = $('#bot-plugin-list');
  if (!list) return;
  list.innerHTML = (data.bot || []).length
    ? data.bot.map((item) => {
      const source = item.source === 'profile' ? 'profile 依赖' : '本地模块';
      const extra = item.detail
        ? `<div class="plugin-extra">好感度 <b>${esc(item.detail.score ?? '—')}</b> · ${esc(item.detail.mood || '—')} · ${esc(fmtDateTime(item.detail.updatedAt))}</div>`
        : '';
      return pluginRow({
        icon: 'i-plug',
        title: item.title || item.name,
        version: item.version,
        status: item.enabled ? '已挂载' : '未挂载',
        tone: item.enabled ? 'green' : 'grey',
        description: item.description,
        meta: `<span>${esc(source)}</span><span class="mono">${esc(item.path)}</span>`,
        extra,
        actions: item.name === 'dsh-ji-affection' ? '<span class="plugin-hint">好感度 / 关系层</span>' : '',
      });
    }).join('')
    : '<div class="plugin-empty">没有找到 Bot 插件。</div>';
  const count = $('#bot-plugin-count');
  if (count) count.textContent = `${data.counts?.botEnabled ?? 0}/${data.counts?.bot ?? 0} 已挂载`;
}

function renderQQPlugins(data) {
  const list = $('#qq-plugin-list');
  if (!list) return;
  const qq = state.overview?.capabilities?.qq || {};
  list.innerHTML = (data.qq || []).length
    ? data.qq.map((item) => pluginRow({
      icon: 'i-qq',
      title: item.title || item.name,
      version: item.version,
      status: qq.snowlumaUp ? '运行中' : '离线',
      tone: qq.snowlumaUp ? 'green' : 'grey',
      description: item.description,
      meta: `<span>QQ 运行时</span><span class="mono">${esc(item.path)}</span>`,
      actions: '<button class="btn ghost" data-open-target="snowluma">打开目录</button>',
    })).join('')
    : '<div class="plugin-empty">没有找到 SnowLuma。</div>';
  const count = $('#qq-plugin-count');
  if (count) {
    count.className = 'chip ' + (qq.snowlumaUp ? 'green' : 'grey');
    count.textContent = qq.snowlumaUp ? '运行中' : '离线';
  }
}

function renderStardewMods(data) {
  const list = $('#sd-mod-list');
  if (!list) return;
  const caps = state.overview?.capabilities || {};
  const gameRunning = Boolean(caps.stardew?.gameRunning);
  list.innerHTML = (data.stardew || []).length
    ? data.stardew.map((item) => {
      const toggle = item.canToggle
        ? `<button class="btn ghost" data-mod-folder="${esc(item.folder)}" data-mod-enabled="${item.enabled ? '1' : '0'}" ${gameRunning ? 'disabled' : ''} title="${gameRunning ? '先关闭游戏 / SMAPI 再切换' : (item.enabled ? '停用这个 Mod' : '启用这个 Mod')}">${item.enabled ? '停用' : '启用'}</button>`
        : '';
      return pluginRow({
        icon: 'i-sprout',
        title: item.name,
        version: item.version,
        status: item.enabled ? '已启用' : '已禁用',
        tone: item.enabled ? 'green' : 'grey',
        description: item.description,
        meta: `<span>${esc(item.author || '未知作者')}</span><span class="mono">${esc(item.uniqueId || item.folder)}</span><span class="mono">${esc(item.path)}</span>`,
        actions: toggle,
      });
    }).join('')
    : '<div class="plugin-empty">没有找到星露谷 Mod。</div>';
  const count = $('#sd-mod-count');
  if (count) {
    count.className = 'chip ' + (gameRunning ? 'warn' : 'grey');
    count.textContent = `${data.counts?.stardewEnabled ?? 0} 启用 · ${data.counts?.stardewDisabled ?? 0} 禁用${gameRunning ? ' · 游戏在跑' : ''}`;
  }
}

function renderOptionalPlugins(data) {
  const list = $('#optional-plugin-list');
  if (!list) return;
  list.innerHTML = pluginRow({
    icon: 'i-external',
    title: '浏览器能力',
    version: 'plan',
    status: '规划中',
    tone: 'grey',
    description: '抖音 / B 站等如果走浏览器实现，共用一个浏览器会话，不按站点开多个窗口。',
    meta: '<span>底座</span><span class="mono">browser plugin · shared context</span>',
  });
  const count = $('#optional-plugin-count');
  if (count) {
    count.className = 'chip grey';
    count.textContent = '浏览器能力规划中';
  }
}

function renderLocalModels(snapshot) {
  const runtime = $('#model-runtime');
  const list = $('#model-list');
  const chip = $('#model-runtime-chip');
  if (!runtime || !list) return;
  const data = snapshot || {};
  const installed = Boolean(data.installed);
  const running = Boolean(data.running);
  if (chip) {
    chip.className = 'chip ' + (!installed ? 'grey' : running ? 'green' : 'warn');
    chip.textContent = !installed ? '未安装' : running ? '运行中' : '未启动';
  }
  if (!installed) {
    runtime.innerHTML = '<div class="model-runtime-empty">没有检测到 Ollama。安装后重新扫描即可在这里管理本地模型。</div>';
    list.innerHTML = '<div class="plugin-empty">没有检测到 Ollama。</div>';
    const count = $('#model-count');
    if (count) count.textContent = '0 个模型';
    return;
  }
  const loaded = data.loaded || [];
  runtime.innerHTML = `<div class="model-runtime-head">
      <div><strong>Ollama</strong>${chipText(running ? '运行中' : '未启动', running ? 'green' : 'warn')}<span class="mono">v${esc(data.version || '?')}</span></div>
      <span class="mono">${esc(data.endpoint || 'http://127.0.0.1:11434')}</span>
    </div>
    <div class="model-runtime-meta"><span class="mono">${esc(data.path || '')}</span><span>${loaded.length ? `${loaded.length} 个模型驻留显存` : '当前没有模型驻留显存'}</span></div>
    <div class="model-runtime-note">游玩模式自动判断：星露谷运行时会按显存余量分档；这里只管理模型列表和驻留。</div>`;
  const models = data.models || [];
  list.innerHTML = models.length
    ? models.map((item) => {
      const resident = loaded.find((entry) => entry.name === item.name);
      const disk = Math.round((Number(item.size) || 0) / 1048576);
      const vram = resident ? Math.round((Number(resident.sizeVRAM) || 0) / 1048576) : 0;
      return pluginRow({
        icon: 'i-chip',
        title: item.name,
        version: '',
        status: resident ? '驻留显存' : '未驻留',
        tone: resident ? 'green' : 'grey',
        description: `磁盘占用 ${fmtMB(disk)}`,
        meta: `<span>修改时间</span><span class="mono">${esc(fmtDateTime(item.modifiedAt))}</span>${vram ? `<span class="mono">显存 ${fmtMB(vram)}</span>` : ''}`,
        actions: resident ? `<button class="btn ghost" data-model-unload="${esc(item.name)}">卸载</button>` : '',
      });
    }).join('')
    : '<div class="plugin-empty">还没有安装模型。</div>';
  const count = $('#model-count');
  if (count) count.textContent = `${models.length} 个模型 · ${loaded.length} 驻留`;
}

function chipText(text, tone) {
  return chip(text, tone);
}

async function loadLocalModels(force = false) {
  if (state.loading.models) return;
  state.loading.models = true;
  try {
    const data = await api('/api/localmodels' + (force ? '?fresh=1' : ''));
    state.models = data;
    if (state.page === 'models') renderLocalModels(data);
  } catch (err) {
    const runtime = $('#model-runtime');
    if (runtime) runtime.innerHTML = `<div class="model-runtime-empty bad">读取本地模型失败：${esc(err.message)}</div>`;
    const list = $('#model-list');
    if (list) list.innerHTML = '<div class="plugin-empty bad">读取失败。</div>';
  } finally {
    state.loading.models = false;
  }
}

async function unloadLocalModel(model) {
  const result = await confirmDialog({
    title: '卸载本地模型',
    body: `将从显存卸载 <b>${esc(model)}</b>，不会删除磁盘上的模型文件；下次需要时会重新加载。`,
    confirmText: '卸载',
    danger: true,
  });
  if (!result.ok) return;
  try {
    await api('/api/localmodels/unload', { method: 'POST', body: { model, confirm: 'UNLOAD' } });
    toast(`已卸载 ${model}`, 'ok');
    await loadLocalModels(true);
  } catch (err) {
    toast('卸载失败：' + err.message, 'bad');
  }
}

function renderData(data) {
  const summary = $('#data-summary');
  const memoryList = $('#data-memory-list');
  const sessionList = $('#data-session-list');
  if (!summary || !memoryList || !sessionList) return;
  if (!data) {
    for (const el of [memoryList, sessionList]) el.innerHTML = '<div class="plugin-empty">读取中…</div>';
    return;
  }
  const counts = data.counts || {};
  summary.innerHTML = `<div class="data-stat"><b>${counts.memories ?? 0}</b><span>记忆条目</span></div>
    <div class="data-stat"><b>${counts.dshSessions ?? 0}</b><span>人格会话</span></div>
    <div class="data-stat"><b>${counts.qqSessions ?? 0}</b><span>QQ 会话</span></div>
    <div class="data-stat"><b>${counts.brainHistoryLines ?? 0}</b><span>旧版历史行</span></div>
    <div class="data-stat"><b>${counts.petSession ?? 0}</b><span>当前陪玩会话</span></div>`;
  const scan = $('#data-scan');
  if (scan) scan.textContent = data.scanAt ? `扫描于 ${fmtDateTime(data.scanAt)}` : '已读取';

  const memory = data.memory?.entries || [];
  memoryList.innerHTML = memory.length
    ? memory.map((item) => pluginRow({
      icon: 'i-database',
      title: item.text || '(空记忆)',
      version: '',
      status: item.category || '记忆',
      tone: 'grey',
      description: (item.tags || []).join(' · ') + (item.source ? ` · ${item.source}` : ''),
      meta: `<span>${esc(item.file)}</span><span class="mono">${esc(fmtDateTime(item.createdAt || item.at))}</span>`,
      actions: `<button class="btn ghost danger-text" data-memory-delete="${esc(item.id)}" data-memory-file="${esc(item.file)}">删除</button>`,
    })).join('')
    : '<div class="plugin-empty">没有找到记忆条目。</div>';
  const memCount = $('#data-memory-count');
  if (memCount) memCount.textContent = `${memory.length} 条记忆`;

  const pet = data.sessions?.pet;
  const dsh = data.sessions?.dsh || [];
  const qq = data.sessions?.qq || [];
  const rows = [];
  if (pet) {
    rows.push(pluginRow({
      icon: 'i-database',
      title: '当前陪玩会话（内部）',
      version: '',
      status: '活动',
      tone: 'green',
      description: `陪玩核心长期 DSH 会话，不是 QQ 聊天记录；session ${pet.id}`,
      meta: `<span>L${esc(pet.level ?? '?')}</span><span>${esc(pet.turnsTotal ?? 0)} 轮</span><span class="mono">${esc(fmtDateTime(pet.updatedAt))}</span>`,
    }));
  }
  for (const item of dsh) {
    rows.push(pluginRow({
      icon: 'i-database',
      title: item.title || item.id,
      version: '',
      status: item.turns ? `${item.turns} 轮` : '空会话',
      tone: item.turns ? 'green' : 'grey',
      description: `人格会话 · ${item.workspace || ''}`,
      meta: `<span>DSH</span><span class="mono">${esc(item.id)}</span><span class="mono">${esc(item.mtime)}</span>`,
    }));
  }
  for (const item of qq) {
    rows.push(pluginRow({
      icon: 'i-qq',
      title: `${item.isGroup ? 'QQ 群' : 'QQ 私聊'} · ${item.sessionId}`,
      version: '',
      status: `${item.messages} 条`,
      tone: 'grey',
      description: `账号 ${item.account} · 可删除指定消息或清空`,
      meta: `<span>最后消息</span><span class="mono">${esc(item.lastAt || '未知')}</span>`,
      actions: `<button class="btn ghost" data-qq-open="${esc(item.account)}|${item.isGroup ? 1 : 0}|${esc(item.sessionId)}">管理消息</button>`,
    }));
  }
  sessionList.innerHTML = rows.length ? rows.join('') : '<div class="plugin-empty">没有找到会话。</div>';
  const sesCount = $('#data-session-count');
  if (sesCount) sesCount.textContent = `${dsh.length} 人格 · ${qq.length} QQ${pet ? ' · 1 陪玩' : ''}`;
}

async function loadData(force = false) {
  if (state.loading.data) return;
  state.loading.data = true;
  try {
    const data = await api('/api/data' + (force ? '?fresh=1' : ''));
    state.data = data;
    if (state.page === 'data') renderData(data);
  } catch (err) {
    const message = `<div class="plugin-empty bad">数据读取失败：${esc(err.message)}</div>`;
    for (const id of ['#data-memory-list', '#data-session-list']) {
      const el = $(id);
      if (el) el.innerHTML = message;
    }
  } finally {
    state.loading.data = false;
  }
}

async function backupData() {
  const result = await confirmDialog({
    title: '备份全部数据',
    body: '将备份 fish-memory、pet 状态、DSH 会话元数据、brain 和 QQ 消息库到 backup/control/data。不会删除原数据。',
    confirmText: '开始备份',
  });
  if (!result.ok) return;
  try {
    const res = await api('/api/data/backup', { method: 'POST', body: { confirm: 'BACKUP' } });
    toast(`已备份 ${res.count} 个文件到 ${res.path}`, 'ok');
    await loadData(true);
  } catch (err) {
    toast('备份失败：' + err.message, 'bad');
  }
}

async function deleteMemory(file, id) {
  const result = await confirmDialog({
    title: '删除记忆',
    body: '将删除这条记忆；删除前会备份 fish-memory 文件，并写入 deleted 记录。',
    confirmText: '删除',
    danger: true,
  });
  if (!result.ok) return;
  try {
    await api('/api/data/memory/delete', { method: 'POST', body: { file, id, confirm: 'DELETE' } });
    toast('记忆已删除', 'ok');
    await loadData(true);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  }
}

function hideQQAdmin() {
  const panel = $('#qq-admin');
  if (panel) panel.hidden = true;
  state.qqView = null;
}

function updateQQSelection() {
  const boxes = [...document.querySelectorAll('#qq-message-list [data-qq-hash]')];
  const selected = boxes.filter((box) => box.checked).length;
  const all = $('#qq-select-all');
  if (all) {
    all.checked = boxes.length > 0 && selected === boxes.length;
    all.indeterminate = selected > 0 && selected < boxes.length;
  }
  const button = $('#qq-delete-selected');
  if (button) button.disabled = selected === 0;
  return selected;
}

function renderQQAdmin() {
  const panel = $('#qq-admin');
  const list = $('#qq-message-list');
  const title = $('#qq-admin-title');
  const sub = $('#qq-admin-sub');
  const view = state.qqView;
  if (!panel || !list || !view) return;
  panel.hidden = false;
  if (title) title.textContent = `${view.isGroup ? 'QQ 群' : 'QQ 私聊'} · ${view.sessionId}`;
  if (sub) sub.textContent = `账号 ${view.account} · 最近 ${view.messages.length} 条消息；可勾选指定消息删除，或清空整个会话。`;
  list.innerHTML = view.messages.length
    ? view.messages.map((item) => `<label class="qq-message ${item.outgoing ? 'outgoing' : ''}">
        <input type="checkbox" data-qq-hash="${item.hash}">
        <span class="qq-meta">${esc(item.time || '')}<br>${esc(item.sender || '')}${item.outgoing ? '（她）' : ''}</span>
        <span class="qq-text">${esc(item.text || '(空消息)')}</span>
      </label>`).join('')
    : '<div class="plugin-empty">这个会话没有消息了。</div>';
  updateQQSelection();
}

async function openQQSession(account, isGroup, sessionId) {
  try {
    const data = await api(`/api/data/qq/messages?account=${encodeURIComponent(account)}&is_group=${isGroup ? 1 : 0}&session_id=${encodeURIComponent(sessionId)}`);
    state.qqView = {
      account: data.account,
      isGroup: data.isGroup,
      sessionId: data.sessionId,
      messages: data.messages || [],
    };
    renderQQAdmin();
  } catch (err) {
    toast('读取 QQ 消息失败：' + err.message, 'bad');
  }
}

async function deleteQQMessages(all) {
  const view = state.qqView;
  if (!view) return;
  const hashes = all ? [] : [...document.querySelectorAll('#qq-message-list [data-qq-hash]')]
    .filter((box) => box.checked)
    .map((box) => Number(box.dataset.qqHash))
    .filter((value) => Number.isFinite(value));
  if (!all && hashes.length === 0) {
    toast('先勾选要删除的消息', 'warn');
    return;
  }
  const result = await confirmDialog({
    title: all ? '清空 QQ 会话' : '删除选中的 QQ 消息',
    body: all
      ? `将删除 <b>${esc(view.sessionId)}</b> 整个会话的消息；删除前会把 QQ 消息库备份到 backup/control/data。<br><br>SnowLuma 正在运行时会拒绝删除，请先在 QQ 连接页停止 SnowLuma。`
      : `将删除选中的 <b>${hashes.length}</b> 条消息；删除前会备份 QQ 消息库。SnowLuma 运行中会拒绝删除。`,
    checkbox: '我确认要删除 QQ 消息',
    confirmText: all ? '清空会话' : '删除选中',
    danger: true,
  });
  if (!result.ok) return;
  try {
    const res = await api('/api/data/qq/delete', {
      method: 'POST',
      body: {
        account: view.account,
        isGroup: view.isGroup,
        sessionId: view.sessionId,
        hashes,
        all,
        confirm: 'DELETE-QQ',
      },
    });
    toast(`已删除 ${res.deleted} 条消息，备份在 ${res.backup}`, 'ok');
    await loadData(true);
    await openQQSession(view.account, view.isGroup, view.sessionId);
  } catch (err) {
    toast('删除失败：' + err.message, 'bad');
  }
}

function renderPlugins() {
  const data = state.plugins;
  if (!data) {
    for (const id of ['#bot-plugin-list', '#qq-plugin-list', '#sd-mod-list', '#optional-plugin-list']) {
      const el = $(id);
      if (el) el.innerHTML = '<div class="plugin-empty">读取中…</div>';
    }
    return;
  }
  renderBotPlugins(data);
  renderQQPlugins(data);
  renderStardewMods(data);
  renderOptionalPlugins(data);
  const refresh = $('#plugin-refresh');
  if (refresh) refresh.title = `扫描于 ${data.scanAt || '—'}`;
}

async function enterStardewMode() {
  const mode = state.overview?.activity?.mode || 'chat';
  if (mode !== 'chat') {
    toast('先退出当前娱乐模式，再进入星露谷', 'warn');
    return;
  }
  const result = await confirmDialog({
    title: '进入星露谷模式',
    body: '将启动星露谷桥和游戏；<b>QQ 对话仍然保留</b>。娱乐模式之间互斥，之后要切换其他娱乐能力也需要先退出。',
    checkbox: '我确认进入星露谷模式',
    confirmText: '进入',
  });
  if (result.ok) runAction({ action: 'stardew.enter', target: 'stardew', confirm: 'ENTER' });
}

async function leaveStardewMode() {
  const result = await confirmDialog({
    title: '回到 QQ 对话',
    body: '将关闭星露谷游戏和桥，QQ 对话继续在线。',
    checkbox: '我确认退出星露谷模式',
    confirmText: '退出',
    danger: true,
  });
  if (result.ok) runAction({ action: 'stardew.leave', target: 'stardew', confirm: 'LEAVE' });
}

async function loadPlugins(force = false) {
  if (state.loading.plugins) return;
  state.loading.plugins = true;
  try {
    const data = await api('/api/plugins' + (force ? '?fresh=1' : ''));
    state.plugins = data;
    renderPlugins();
  } catch (err) {
    const message = `<div class="plugin-empty bad">插件扫描失败：${esc(err.message)}</div>`;
    for (const id of ['#bot-plugin-list', '#qq-plugin-list', '#sd-mod-list', '#optional-plugin-list']) {
      const el = $(id);
      if (el) el.innerHTML = message;
    }
  } finally {
    state.loading.plugins = false;
  }
}

async function openFolderTarget(target) {
  try {
    await api('/api/open-folder', { method: 'POST', body: { target } });
  } catch (err) {
    toast('打开目录失败：' + err.message, 'bad');
  }
}

async function toggleStardewMod(folder, enabled) {
  const item = (state.plugins?.stardew || []).find((entry) => entry.folder === folder);
  if (!item) return;
  if (state.overview?.capabilities?.stardew?.gameRunning) {
    toast('星露谷 / SMAPI 正在运行，先关闭游戏再切换 Mod', 'warn');
    return;
  }
  const action = enabled ? '启用' : '停用';
  const result = await confirmDialog({
    title: `${action}星露谷 Mod`,
    body: `将把 <b>${esc(item.name)}</b> 从 <span class="mono">${esc(item.path)}</span> ${enabled ? '移回游戏 Mods 目录' : '移到本地禁用目录'}。<br><br>游戏必须先关闭，SMAPI 下次启动时才会重新加载。`,
    checkbox: `我确认${action}这个 Mod`,
    confirmText: action,
    danger: !enabled,
  });
  if (!result.ok) return;
  try {
    await api('/api/plugins/stardew/toggle', { method: 'POST', body: { folder, enabled, confirm: 'TOGGLE' } });
    toast(`${item.name} 已${action}`, 'ok');
    await loadPlugins(true);
  } catch (err) {
    toast('切换失败：' + err.message, 'bad');
  }
}

function renderGpu(gpu, playMode, overview) {
  const el = $('#gpu-body');
  if (!gpu) {
    el.innerHTML = '<span class="muted small">nvidia-smi 不可用或没有检测到 GPU。</span>';
    return;
  }
  const total = Math.max(0, Number(gpu.totalMB) || 0);
  const used = Math.min(total, Math.max(0, Number(gpu.usedMB) || 0));
  const free = Math.max(0, total - used);
  const pct = total ? Math.round((used / total) * 100) : 0;
  const caps = overview?.capabilities || {};
  const gameRunning = Boolean(caps.stardew?.gameRunning);
  const breezeUp = Boolean(caps.voice?.breezeUp);
  const ollama = overview?.ollama || {};
  const loadedModels = ollama.loaded || [];
  const loadedMB = loadedModels.reduce((sum, item) => sum + (Number(item.sizeVRAM) || 0), 0) / 1048576;

  let remaining = used;
  const take = (value) => {
    const amount = Math.max(0, Math.min(Math.round(Number(value) || 0), remaining));
    remaining -= amount;
    return amount;
  };
  const model = take(loadedMB);
  const breeze = take(breezeUp ? 3700 : 0);
  const game = take(gameRunning ? 500 : 0);
  const other = Math.max(0, remaining);

  const segments = [
    { key: 'model', label: '本地模型', mb: model },
    { key: 'breeze', label: 'Breeze（估算 3.7GB）', mb: breeze },
    { key: 'game', label: '星露谷（估算 0.5GB）', mb: game },
    { key: 'other', label: '桌面 / 其他', mb: other },
    { key: 'free', label: '空闲', mb: free },
  ].filter((item) => item.mb > 0 || item.key === 'free');
  const stack = segments.map((item) => {
    const width = total ? (item.mb / total) * 100 : 0;
    return `<span class="vram-seg ${item.key}" style="width:${width.toFixed(2)}%" title="${esc(item.label)} ${fmtMB(item.mb)}"></span>`;
  }).join('');
  const legend = segments.map((item) => `<span class="vram-item"><i class="vram-dot ${item.key}"></i>${esc(item.label)} <b>${fmtMB(item.mb)}</b></span>`).join('');
  const effective = Boolean(playMode?.effective);
  const modeText = effective ? `游玩模式 · ${playMode?.reason || '娱乐进程在跑'}` : '日常模式 · 仅 QQ 对话';
  const targetClass = free >= 3072 ? 'ok' : 'warn';
  const loadedText = loadedModels.length
    ? loadedModels.map((item) => item.name).join(' · ')
    : (ollama.installed ? (ollama.running ? '未驻留' : 'Ollama 未启动') : '未安装 Ollama');
  const util = gpu.utilization !== null && gpu.utilization !== undefined ? `${gpu.utilization}%` : '—';
  const temp = gpu.tempC !== null && gpu.tempC !== undefined ? `${Number(gpu.tempC).toFixed(0)}°C` : '—';
  const changed = playMode?.changedAt ? fmtDateTime(playMode.changedAt) : '—';
  el.innerHTML = `<div class="gpu-top"><span class="gpu-number">${fmtMB(used)} / ${fmtMB(total)}</span><span class="muted small">显存 ${pct}% · 利用率 ${util} · ${temp}</span></div>
    <div class="vram-stack" role="img" aria-label="显存预算">${stack}</div>
    <div class="vram-legend">${legend}</div>
    <div class="vram-foot"><span class="chip ${effective ? 'warn' : 'grey'}">${esc(modeText)}</span><span class="vram-target ${targetClass}">空闲 ${fmtMB(free)} · 目标 ≥ ${fmtMB(3072)}</span></div>
    <div class="vram-plan">本地模型：${esc(loadedText)}；${effective ? '按余量自动分档，给娱乐进程让路' : '平时优先高模型'}。</div>
    <div class="vram-declaration">最近切换：${esc(changed)} · ${esc(playMode?.declaration || '自动判断，无需手动开启')}</div>
    <div class="vram-note">游玩模式自动判断：星露谷运行即进入；切换会在页面和日志里声明。Breeze / 游戏为实测估算，nvidia-smi 不给单进程显存。</div>`;
}

function renderRelationship(persona) {
  const el = $('#rel-body');
  if (!persona || !persona.hostUp) {
    el.innerHTML = '<span class="muted small">陪玩核心离线，暂时读不到关系状态。</span>';
    return;
  }
  const last = persona.lastInteraction
    ? new Date(Number(persona.lastInteraction)).toLocaleString('zh-CN', { hour12: false })
    : '还没聊过';
  el.innerHTML = `<div class="rel-stats">
    <div class="rel-stat"><b>L${esc(persona.level ?? '?')}</b><span>关系档位</span></div>
    <div class="rel-stat"><b>${fmtNumber(persona.turnsTotal)}</b><span>累计轮次</span></div>
    <div class="rel-stat"><b>${fmtNumber(persona.turnsAtLevel)}</b><span>本档轮次</span></div>
    <div class="rel-stat"><b>${fmtNumber(persona.experiences)}</b><span>共同经历</span></div>
  </div><div class="muted tiny" style="margin-top:8px">上次说话：${esc(last)}</div>`;
}

function renderOverview(data) {
  renderCaps(data);
  renderAlerts(data.alerts || []);
  renderServices(data.services || [], data);
  renderGpu(data.gpu, data.playMode, data);
  const effective = Boolean(data.playMode?.effective);
  if (state.playModeSeen === undefined) {
    state.playModeSeen = effective;
  } else if (state.playModeSeen !== effective) {
    toast(data.playMode?.declaration || (effective ? '进入游玩模式' : '退出游玩模式'), effective ? 'warn' : 'ok');
    state.playModeSeen = effective;
  }
  renderRelationship(data.capabilities?.persona);
  const up = (data.services || []).filter((s) => !s.external && s.state === 'up').length;
  const managed = (data.services || []).filter((s) => !s.external).length;
  $('#core-start-btn').disabled = up >= managed && managed > 0;
  $('#core-stop-btn').disabled = up === 0;
  $('#services-updated').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  $('#overview-error').classList.add('hidden');
}

/* --------------------------------------------------------------- persona */
function personaCount() {
  $('#persona-count').textContent = `${$('#persona-text').value.length} 字`;
}

async function loadPersona(force = false) {
  if (state.loading.persona) return;
  if (!force && state.dirty.persona) return;
  state.loading.persona = true;
  try {
    const data = await api('/api/persona');
    state.persona = data;
    $('#persona-text').value = data.text || '';
    personaCount();
    $('#persona-count').textContent = `${fmtNumber(data.length)} 字`;
    $('#persona-saved').textContent = `文件更新于 ${fmtNs(data.mtimeNs)}`;
    $('#persona-host').textContent = data.health
      ? `陪玩核心在线：保存后会立即热重载（当前关系 L${state.overview?.capabilities?.persona?.level ?? '?'}）。`
      : '陪玩核心离线：保存仍会写盘，但下次启动才生效。';
    const chipEl = $('#persona-chip');
    chipEl.className = 'chip ' + (data.health ? 'green' : 'grey');
    chipEl.textContent = data.health ? '核心在线' : '核心离线';
    fillBackups($('#persona-backups'), data.backups || []);
    state.dirty.persona = false;
  } catch (err) {
    $('#persona-message').textContent = '读取失败：' + err.message;
    $('#persona-message').className = 'notice bad';
  } finally {
    state.loading.persona = false;
  }
}

async function savePersona() {
  const text = $('#persona-text').value;
  const btn = $('#persona-save');
  btn.disabled = true;
  try {
    const res = await api('/api/persona', {
      method: 'PUT',
      body: { text, expectedMtimeNs: state.persona?.mtimeNs },
    });
    state.dirty.persona = false;
    const message = $('#persona-message');
    if (res.reloadError) {
      message.className = 'notice warn';
      message.textContent = `已保存，但热重载失败：${res.reloadError}。重启陪玩核心后生效。`;
    } else if (res.reload) {
      message.className = 'notice ok';
      message.textContent = `已保存并热重载（${fmtNumber(res.reload.length || res.length)} 字）。`;
      toast('人格已保存并生效', 'ok');
    } else {
      message.className = 'notice warn';
      message.textContent = '已保存。陪玩核心未运行，下次启动生效。';
      toast('人格已保存（核心离线）', 'warn');
    }
    await loadPersona(true);
  } catch (err) {
    const message = $('#persona-message');
    message.className = 'notice bad';
    message.textContent = err.status === 409 ? '文件已被外部修改，请先点「从磁盘重载」。' : '保存失败：' + err.message;
    toast('人格保存失败', 'bad');
  } finally {
    btn.disabled = false;
  }
}

/* ----------------------------------------------------------------- voice */
function fillBackups(select, backups) {
  if (!select) return;
  if (!backups || !backups.length) {
    select.innerHTML = '<option value="">暂无历史版本</option>';
    select.disabled = true;
    return;
  }
  select.disabled = false;
  select.innerHTML = backups.map((item) => `<option value="${esc(item.name)}">${esc(item.mtime)} · ${esc(item.name)}</option>`).join('');
}

function voicePercent() {
  const value = Number($('#voice-chance').value) || 0;
  $('#voice-chance-val').textContent = `${Math.round(value * 100)}%`;
}

function cfgScaleText() {
  $('#voice-cfgscale-val').textContent = (Number($('#voice-cfgscale').value) || 1).toFixed(2);
}

function renderVoice(data) {
  const cfg = data.config || {};
  const voices = data.voices || [];
  $('#voice-enabled').checked = cfg.voice_enabled !== false;
  $('#voice-enabled-text').textContent = cfg.voice_enabled !== false ? '开启' : '关闭';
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
    list.unshift({ id: current, description: '当前配置（Breeze 未列出）', registered: false });
  }
  const select = $('#voice-id');
  select.innerHTML = list.map((item) => {
    const suffix = item.description ? ` — ${item.description}` : '';
    return `<option value="${esc(item.id)}">${esc(item.id)}${esc(suffix)}</option>`;
  }).join('');
  if (current) select.value = current;
  fillBackups($('#voice-backups'), data.backups || []);
  renderVoiceStatus(data);
  state.dirty.voice = false;
}

function renderVoiceStatus(data = state.gateway) {
  const ov = state.overview?.capabilities?.voice || {};
  const cfg = data?.config || state.overview?.capabilities?.voice || {};
  const health = data?.petHealth;
  const effective = health?.voice;
  const enabled = (state.overview ? ov.enabled : data?.config?.voice_enabled) !== false;
  const breezeUp = ov.breezeUp;
  const speakerUp = ov.speakerUp;
  const hostUp = data ? data.hostUp : ov.hostUp;
  const pluginReady = state.overview ? ov.pluginReady : Boolean(data?.pluginReady);
  const chance = ov.chance ?? effective?.chance ?? data?.config?.voice_chance ?? 0.65;
  const voiceId = ov.voiceId ?? effective?.voiceId ?? data?.config?.voice_id ?? '';
  const chipEl = $('#voice-chip');
  const tone = !enabled ? 'grey' : (breezeUp && speakerUp && hostUp) ? 'green' : 'warn';
  chipEl.className = 'chip ' + tone;
  chipEl.textContent = enabled ? `${Math.round(Number(chance) * 100)}% · ${voiceId || '未选'}` : '已关闭';
  const chips = [
    chip(hostUp ? '核心在线' : '核心离线', hostUp ? 'green' : 'grey'),
    chip(breezeUp ? 'Breeze 在线' : 'Breeze 离线', breezeUp ? 'green' : 'warn'),
    chip(speakerUp ? '发声桥在线' : '发声桥离线', speakerUp ? 'green' : 'warn'),
    chip(hostUp ? (pluginReady ? '热更就绪' : '旧插件') : '核心离线', hostUp ? (pluginReady ? 'green' : 'warn') : 'grey'),
  ];
  if (effective?.envOverride) chips.push(chip('环境变量覆盖概率', 'warn'));
  if (effective?.lastSynthError) chips.push(chip('上次合成失败', 'bad'));
  $('#voice-status').innerHTML = chips.join('');
  const envNote = $('#voice-env-note');
  envNote.textContent = effective?.envOverride
    ? '注意：PET_VOICE_CHANCE 环境变量正在覆盖面板里的概率；要由面板控制，请重启核心时不要带这个变量。'
    : '';
  if (effective?.lastSynthError) {
    envNote.textContent = (envNote.textContent ? envNote.textContent + ' ' : '') + '上次合成错误：' + effective.lastSynthError;
  }
  if (data && data.pluginReady === false && data.hostUp) {
    const message = $('#voice-message');
    if (!message.textContent) {
      message.className = 'notice warn';
      message.textContent = '陪玩核心还在跑旧插件：重启一次核心后，语音/QQ 参数才能热更。';
    }
  }
}

async function loadGateway(force = false) {
  if (state.loading.gateway) return;
  if (!force && state.dirty.voice) return;
  state.loading.gateway = true;
  try {
    const data = await api('/api/gateway');
    state.gateway = data;
    if (!state.dirty.voice) renderVoice(data);
    fillBackups($('#voice-backups'), data.backups || []);
    fillBackups($('#qq-backups'), data.backups || []);
  } catch (err) {
    toast('读取语音配置失败：' + err.message, 'bad');
  } finally {
    state.loading.gateway = false;
  }
}

function collectVoicePatch() {
  const suppress = $('#voice-suppress').value.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
  const tts = $('#voice-tts').value.trim() || 'http://127.0.0.1:8090/synth';
  return {
    voice_enabled: $('#voice-enabled').checked,
    voice_chance: Number($('#voice-chance').value),
    voice_max_chars: Number($('#voice-maxchars').value),
    voice_id: $('#voice-id').value,
    voice_hint: $('#voice-hint').value,
    voice_cfg_scale: Number($('#voice-cfgscale').value),
    suppress_voice_on_process: suppress,
    tts_synth: tts,
  };
}

async function saveVoice() {
  const btn = $('#voice-save');
  btn.disabled = true;
  try {
    const res = await api('/api/gateway', {
      method: 'PUT',
      body: { patch: collectVoicePatch(), expectedMtimeNs: state.gateway?.mtimeNs },
    });
    state.dirty.voice = false;
    const message = $('#voice-message');
    const warnings = (res.warnings || []).slice();
    if (res.reloadError) warnings.push('热重载失败：' + res.reloadError + '（重启核心后生效）');
    if (warnings.length) {
      message.className = 'notice warn';
      message.textContent = '已保存。' + warnings.join('；');
      toast('语音配置已保存（有提醒）', 'warn');
    } else if (res.reload) {
      message.className = 'notice ok';
      message.textContent = '已保存并热重载，下一条回复就按新参数走。';
      toast('语音配置已生效', 'ok');
    } else {
      message.className = 'notice warn';
      message.textContent = '已保存。陪玩核心未运行，下次启动生效。';
      toast('语音配置已保存（核心离线）', 'warn');
    }
    await loadGateway(true);
    await loadOverview(true);
  } catch (err) {
    const message = $('#voice-message');
    message.className = 'notice bad';
    message.textContent = err.status === 409 ? '配置文件已被外部修改，请点「撤销修改」重新读取。' : '保存失败：' + err.message;
    toast('语音配置保存失败', 'bad');
  } finally {
    btn.disabled = false;
  }
}

async function previewVoice() {
  const text = $('#voice-preview-text').value.trim();
  if (!text) { toast('先填试听文本', 'warn'); return; }
  const btn = $('#voice-preview');
  btn.disabled = true;
  $('#voice-preview-result').textContent = '合成并播放中…';
  try {
    const res = await api('/api/voice/preview', {
      method: 'POST',
      body: {
        text,
        voiceId: $('#voice-id').value,
        hint: $('#voice-hint').value,
        cfgScale: Number($('#voice-cfgscale').value),
      },
    });
    $('#voice-preview-result').textContent = `已播放 ${res.duration ?? '?'} 秒（${res.voice || '默认音色'}）。`;
    toast('试听完成', 'ok');
  } catch (err) {
    $('#voice-preview-result').textContent = '试听失败：' + err.message;
    toast('试听失败：' + err.message, 'bad');
  } finally {
    btn.disabled = false;
  }
}

/* -------------------------------------------------------------------- QQ */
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
    chip(q.channelUp ? '通道在线' : '通道离线', q.channelUp ? 'green' : 'grey'),
    chip(q.guardRunning ? '守卫在线' : '守卫离线', q.guardRunning ? 'green' : 'grey'),
  ];
  if (q.dryRun) chips.push(chip('dry-run', 'warn'));
  $('#qq-chips').innerHTML = chips.join('');
  const nickname = q.onebotLogin?.nickname || '';
  const account = $('#qq-account');
  if (q.mismatch) {
    account.innerHTML = `<span class="chip bad">账号不匹配</span> 当前挂接 <b class="mono">${esc(q.mismatchUin)}</b>，配置的小号是 <b class="mono">${esc(q.botUin)}</b>。守卫应当立即 unload。主人：${esc((q.masters || []).join('、'))}`;
  } else if (q.attached) {
    account.innerHTML = `<span class="chip green">已挂接</span> <b>${esc(nickname || '小号')}</b> · <span class="mono">${esc(q.loadedUin)}</span>${attachedPid ? ` · PID ${esc(attachedPid)}` : ''} · 主人：${esc((q.masters || []).join('、'))}`;
  } else {
    account.innerHTML = `<span class="chip grey">未挂接</span> 小号 <span class="mono">${esc(q.botUin || '—')}</span> · 主人：${esc((q.masters || []).join('、') || '—')}`;
  }
  $('#qq-hard-uin').textContent = q.botUin || '—';
  $('#qq-attach').disabled = q.attached || !q.snowlumaUp || (client.mainCount !== 1);
  $('#qq-unload').disabled = !q.attached || !attachedPid;
  $('#qq-snow-start').disabled = q.snowlumaUp;
  $('#qq-snow-stop').disabled = !q.snowlumaUp;
  $('#qq-guard-start').disabled = q.guardRunning;
  $('#qq-guard-stop').disabled = !q.guardRunning;
  const warnings = q.consistency?.warnings || [];
  const note = $('#qq-consistency-note');
  if (warnings.length) {
    note.classList.remove('hidden');
    note.className = 'notice warn';
    note.textContent = warnings.join('；');
  } else {
    note.classList.add('hidden');
    note.textContent = '';
  }
  $('#qq-host-note').textContent = q.channelUp
    ? '陪玩核心在线：QQ 配置保存后即热重载。'
    : '陪玩核心离线：保存仍成功，但不会即时生效。';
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
  $('#qq-hard-uin').textContent = (cfg.bot_uins || [])[0] || '—';
}

async function loadQQ(force = false) {
  if (state.loading.qq) return;
  state.loading.qq = true;
  try {
    const data = await api('/api/qq');
    state.qq = data;
    if (!state.dirty.qq) fillQQConfig(data.config);
    fillBackups($('#qq-backups'), data.backups || []);
    renderQQStatus(qqDataToStatus(data));
    $('#qq-output').textContent = state.qqOutput;
  } catch (err) {
    toast('读取 QQ 状态失败：' + err.message, 'bad');
  } finally {
    state.loading.qq = false;
  }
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
  const btn = $('#qq-save');
  btn.disabled = true;
  try {
    const res = await api('/api/gateway', {
      method: 'PUT',
      body: { patch: collectQQPatch(), expectedMtimeNs: state.qq?.mtimeNs ?? state.gateway?.mtimeNs },
    });
    state.dirty.qq = false;
    const warnings = (res.warnings || []).slice();
    if (res.reloadError) warnings.push('热重载失败：' + res.reloadError + '（重启核心后生效）');
    if (res.guardJob) warnings.push('守卫正在按新的小号重启');
    const message = $('#qq-message');
    if (warnings.length) {
      message.className = 'notice warn';
      message.textContent = '已保存。' + warnings.join('；');
      toast('QQ 配置已保存（有提醒）', 'warn');
    } else if (res.reload) {
      message.className = 'notice ok';
      message.textContent = '已保存并热重载。';
      toast('QQ 配置已生效', 'ok');
    } else {
      message.className = 'notice warn';
      message.textContent = '已保存。陪玩核心未运行，下次启动生效。';
      toast('QQ 配置已保存（核心离线）', 'warn');
    }
    await loadQQ(true);
    await loadGateway(false);
    await loadOverview(true);
  } catch (err) {
    const message = $('#qq-message');
    message.className = 'notice bad';
    message.textContent = err.status === 409 ? 'gateway 配置已被外部修改，请点「撤销修改」重新读取。' : '保存失败：' + err.message;
    toast('QQ 配置保存失败', 'bad');
  } finally {
    btn.disabled = false;
  }
}

async function qqPreflight() {
  await runAction({ action: 'qq.preflight', target: 'qq' });
}

async function qqAttach() {
  const bot = (state.qq?.config?.bot_uins || state.gateway?.config?.bot_uins || [])[0] || '小号';
  const result = await confirmDialog({
    title: '挂接 QQ',
    body: `将运行 <b>qq_preflight.ps1</b> → <b>qq_attach.ps1</b>，只挂接命令行和 UIN 都通过校验的那个 QQ 实例。<br><br>当前配置的小号：<b class="mono">${esc(bot)}</b><br>如果 UIN 不符，脚本会立刻 unload。`,
    checkbox: '我确认 QQ 只开了一个实例，并且登录的是上面的小号（不是大号）',
    confirmText: '开始挂接',
  });
  if (!result.ok) return;
  await runAction({ action: 'qq.attach', target: 'qq', confirm: 'ATTACH' });
}

async function qqUnload() {
  const data = state.qq;
  const status = data ? qqDataToStatus(data) : (state.overview?.capabilities?.qq || {});
  const pid = status.loadedPid;
  if (!pid) { toast('没有可卸载的已挂接 PID', 'warn'); return; }
  const result = await confirmDialog({
    title: '卸载挂接',
    body: `将让 SnowLuma unload PID <b class="mono">${esc(pid)}</b>。QQ 客户端不会被关闭，但 OneBot 会下线，需要重新挂接。`,
    checkbox: '我确认要断开当前挂接',
    confirmText: '卸载',
    danger: true,
  });
  if (!result.ok) return;
  await runAction({ action: 'qq.unload', target: 'qq', confirm: 'UNLOAD', params: { pid } });
}

/* --------------------------------------------------------------- Stardew */
function sdCapsFromData(data) {
  return {
    bridgeUp: Boolean(data.bridge?.up),
    bridgeStatus: data.bridge?.status,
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
    chip(sd.canTool ? '动作可用' : '动作禁用', sd.canTool ? 'green' : 'grey'),
    chip(`工具 ${sd.toolCount ?? '?'}`, 'grey'),
  ];
  if (sd.gameRunning) {
    chips.push(chip(sd.gameManaged ? '游戏托管' : '游戏未托管', sd.gameManaged ? 'green' : 'warn'));
  }
  $('#sd-chips').innerHTML = chips.join('');
  $('#sd-data-age').textContent = sd.dataAgeSec === null || sd.dataAgeSec === undefined
    ? '没有桥数据'
    : `${fmtAge(sd.dataAgeSec)}前更新`;
  $('#sd-reason').textContent = sd.canTool ? '' : (sd.reason || '');
  $('#sd-mode-apply').disabled = !sd.canTool;
  $('#sd-companion').disabled = !sd.canTool;
  $('#sd-mode').disabled = !sd.canTool;
  $('#sd-launch')?.setAttribute('disabled', String(Boolean(sd.gameRunning)));
  $('#sd-bridge-start').disabled = Boolean(sd.bridgeUp);
  $('#sd-bridge-stop').disabled = !sd.bridgeUp;
  $$('#sd-actions button[data-tool]').forEach((btn) => { btn.disabled = !sd.canTool; });
}

function renderSDData(data) {
  const el = $('#sd-bridge');
  if (!data || !data.present) {
    el.innerHTML = '<span class="muted small">游戏没开，或者 <span class="mono">bridge_data.json</span> 还没生成。</span>';
    return;
  }
  const player = data.player || {};
  const multi = data.multiplayer || {};
  const companions = data.companions || [];
  const role = multi.isServer ? '房主' : '客机';
  const rows = [
    ['日期', `${seasonName(data.season)}季 · 第 ${data.day ?? '?'} 天`],
    ['时间', data.clock || '?'],
    ['天气', weatherName(data.weather)],
    ['地点', data.location || '?'],
    ['玩家', `${player.name || '?'} · ${player.gender === 'Female' ? '女' : player.gender === 'Male' ? '男' : (player.gender || '?')}`],
    ['体力 / 血', `${player.stamina ?? '?'} / ${player.health ?? '?'}`],
    ['金币', fmtNumber(player.money)],
    ['联机', `${role} · 朋友 ${multi.farmhands ?? 0} 人${multi.inviteCode ? ' · 邀请码 ' + multi.inviteCode : ''}`],
  ];
  const companionRows = companions.map((item) => [
    `同伴 ${item.name || '?'}`,
    `${item.mode || '?'} · ${item.status || ''}${item.autoCombat ? ' · 自动战斗开' : ''}`,
  ]);
  el.innerHTML = [...rows, ...companionRows].map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');
}

function renderSDSave(save, backups) {
  const el = $('#sd-save');
  if (!save) { el.innerHTML = '<span class="muted small">读取不到存档信息。</span>'; return; }
  const rows = [
    ['存档目录', save.path || '—'],
    ['主档大小', save.mainBytes ? `${(save.mainBytes / 1024 / 1024).toFixed(2)} MB` : '—'],
    ['SaveGameInfo', save.hasInfo ? '存在' : '缺失'],
    ['主档更新', save.mtime || '—'],
  ];
  el.innerHTML = rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');
  const list = backups || [];
  $('#sd-backups').textContent = list.length
    ? '最近备份：' + list.map((item) => `${item.name}（${item.sizeMB} MB）`).join('、')
    : '还没有存档备份。';
}

function renderSDActions(data) {
  const can = Boolean(data.canTool);
  const companion = $('#sd-companion').value || 'Companion1';
  const auto = (data.data?.companions || []).find((item) => item.name === companion)?.autoCombat;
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
  $('#sd-actions').innerHTML = actions.map((item) => {
    const enabledAttr = item.tool === 'stardew_set_auto_combat' ? ` data-enabled="${item.enabled}"` : '';
    return `<button class="action-btn" data-tool="${esc(item.tool)}"${enabledAttr} ${can ? '' : 'disabled'} title="${esc(item.label)}">
      <svg class="icon"><use href="#${item.icon}"></use></svg><span>${esc(item.label)}</span>
    </button>`;
  }).join('');
}

function renderStardew(data) {
  renderSDCaps(sdCapsFromData(data));
  renderSDData(data.data);
  renderSDSave(data.save, data.backups);
  renderSDActions(data);
  const gpu = state.overview?.gpu;
  const breeze = state.overview?.capabilities?.voice?.breezeUp;
  $('#sd-gpu-note').textContent = gpu && breeze && gpu.percent >= 80
    ? `显存已用 ${gpu.usedMB}/${gpu.totalMB} MB；启动游戏前建议先到总览停止 Breeze。`
    : '';
  $('#sd-tool-result').textContent = $('#sd-tool-result').textContent || '快捷动作的输出会出现在这里。';
}

async function loadStardew(force = false) {
  if (state.loading.stardew) return;
  state.loading.stardew = true;
  try {
    const data = await api('/api/stardew');
    state.stardew = data;
    renderStardew(data);
  } catch (err) {
    toast('读取星露谷状态失败：' + err.message, 'bad');
  } finally {
    state.loading.stardew = false;
  }
}

async function runStardewTool(name, args = {}) {
  await runAction({ action: 'stardew.tool', target: 'stardew', params: { name, args } });
}

/* ----------------------------------------------------------------- logs */
async function loadLogSources() {
  if (state.logSourcesLoaded) {
    renderTermTabs($('#log-source').value);
    return;
  }
  try {
    const data = await api('/api/logs');
    const select = $('#log-source');
    select.innerHTML = (data.sources || []).map((item) => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('');
    if (select.options.length) {
      select.value = [...select.options].some((option) => option.value === 'pet_qq')
        ? 'pet_qq'
        : select.options[0].value;
    }
    state.logSourcesLoaded = true;
    renderTermTabs(select.value);
  } catch (err) {
    toast('读取日志源失败：' + err.message, 'bad');
  }
}

function renderTermTabs(activeSource) {
  const active = TERM_SOURCE_TAB[activeSource] || activeSource;
  const target = $('#term-tabs');
  if (!target) return;
  target.innerHTML = TERM_TABS.map((tab) => (
    `<button class="term-tab ${tab.id === active ? 'active' : ''}" data-term-source="${esc(tab.source)}" title="查看 ${esc(tab.label)} 输出">${esc(tab.label)}</button>`
  )).join('');
}

function selectTerminal(source) {
  const select = $('#log-source');
  if (select && [...select.options].some((option) => option.value === source)) {
    select.value = source;
  }
  renderTermTabs(source);
  loadLogs();
}

async function openTerminal(source) {
  if (state.page === 'logs') {
    selectTerminal(source);
    return;
  }
  state.pendingLogSource = source;
  await switchPage('logs');
}

async function loadLogs() {
  if (state.loading.logs) return;
  const source = $('#log-source').value;
  if (!source) return;
  state.loading.logs = true;
  $('#log-status').textContent = '读取中…';
  try {
    const lines = $('#log-lines').value || '300';
    const data = await api(`/api/logs?source=${encodeURIComponent(source)}&lines=${encodeURIComponent(lines)}`);
    const pre = $('#log-view');
    pre.textContent = (data.lines || []).join('\n') || '（空）';
    pre.scrollTop = pre.scrollHeight;
    $('#log-meta').textContent = `${data.label || source} · ${data.path || ''}`;
    $('#log-status').textContent = data.exists
      ? `${(data.lines || []).length} 行${data.truncated ? '（已截断）' : ''} · ${data.mtime || ''}`
      : '文件不存在';
    renderTermTabs(source);
  } catch (err) {
    $('#log-status').textContent = '读取失败：' + err.message;
  } finally {
    state.loading.logs = false;
  }
}

/* --------------------------------------------------------------- pages */
const PAGE_META = {
  overview: ['总览', '进程、能力与显存，一屏看完'],
  persona: ['人格设定', 'brain/persona.txt · 保存后立即热重载'],
  voice: ['语音能力', 'qq/gateway_config.json · 保存后即时生效'],
  qq: ['QQ 连接', 'SnowLuma · OneBot v11 · 账号五层闸门'],
  stardew: ['星露谷能力', 'Stardew MCP · 状态 / 快捷动作 / 启动与备份'],
  extensions: ['插件管理', 'Bot 插件 / 未来扩展 / 基础底座 + 插件'],
  models: ['本地模型', 'Ollama 运行时 / 模型 / 显存驻留'],
  data: ['数据管理', '记忆 / 会话 / 备份'],
  logs: ['终端与日志', '面板内终端 · 实时查看 SMAPI / Breeze / 核心输出'],
};

async function switchPage(page) {
  if (!PAGE_META[page]) page = 'overview';
  state.page = page;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
  $('#side-logs').classList.toggle('active', page === 'logs');
  $$('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  const [title, subtitle] = PAGE_META[page];
  $('#page-title').textContent = title;
  $('#page-subtitle').textContent = subtitle;
  if (location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (page === 'overview') await loadOverview(true);
  if (page === 'persona' && !state.dirty.persona) await loadPersona(true);
  if (page === 'voice') {
    await loadGateway(false);
    if (state.overview) renderVoiceStatus(state.gateway);
  }
  if (page === 'qq') {
    await Promise.all([loadQQ(true), loadPlugins(false)]);
  }
  if (page === 'stardew') {
    await Promise.all([loadStardew(true), loadPlugins(false)]);
  }
  if (page === 'extensions') await loadPlugins(false);
  if (page === 'models') await loadLocalModels(false);
  if (page === 'data') await loadData(false);
  if (page === 'logs') {
    await loadLogSources();
    if (state.pendingLogSource) {
      const select = $('#log-source');
      if ([...select.options].some((option) => option.value === state.pendingLogSource)) {
        select.value = state.pendingLogSource;
      }
      state.pendingLogSource = null;
    }
    await loadLogs();
  }
}

async function refreshCurrent(force = false) {
  const dirtyByPage = {
    persona: state.dirty.persona,
    voice: state.dirty.voice,
    qq: state.dirty.qq,
    stardew: false,
    overview: false,
    extensions: false,
    logs: false,
  };
  if (dirtyByPage[state.page] && !force) {
    const result = await confirmDialog({
      title: '放弃未保存的修改？',
      body: '当前页有还没保存的修改，刷新会丢弃它们。',
      confirmText: '放弃并刷新',
      danger: true,
    });
    if (!result.ok) return;
    state.dirty.persona = false;
    state.dirty.voice = false;
    state.dirty.qq = false;
  }
  if (state.page === 'overview') await loadOverview(true);
  else if (state.page === 'persona') await loadPersona(true);
  else if (state.page === 'voice') await loadGateway(true);
  else if (state.page === 'qq') {
    await loadQQ(true);
    await loadPlugins(true);
  } else if (state.page === 'stardew') {
    await loadStardew(true);
    await loadPlugins(true);
  } else if (state.page === 'extensions') await loadPlugins(true);
  else if (state.page === 'models') await loadLocalModels(true);
  else if (state.page === 'data') await loadData(true);
  else if (state.page === 'logs') await loadLogs();
}

/* --------------------------------------------------------------- actions */
async function handleServiceAction(sid, action) {
  const name = ({ breeze: 'Breeze', speaker: '发声桥', pet: '陪玩核心', snowluma: 'SnowLuma', stardew_mcp: '星露谷桥', guard: 'QQ 守卫' })[sid] || sid;
  if (action === 'stop' && sid === 'snowluma') {
    const result = await confirmDialog({
      title: '停止 SnowLuma',
      body: 'QQ 客户端不会被关闭；但 OneBot 会下线，重新挂接需要你在 WebUI 或面板里再做一次。',
      checkbox: '我确认要断开当前 QQ 挂接',
      confirmText: '停止',
      danger: true,
    });
    if (!result.ok) return;
    await runAction({ action: 'service.stop', target: sid, confirm: 'STOP-SNOWLUMA' });
    return;
  }
  if (action === 'stop' && (sid === 'pet' || sid === 'breeze' || sid === 'guard')) {
    const result = await confirmDialog({
      title: `停止 ${name}`,
      body: sid === 'pet'
        ? '会中断正在进行的 QQ 回复；会话与记忆保存在 pet/pet-state.json，不会丢。'
        : sid === 'breeze'
          ? '语音合成会立即不可用（QQ 会退回文字），显存会被释放。'
          : '停止后不再自动卸载非小号账号，挂接保护少一层。',
      checkbox: '我确认要停止',
      confirmText: '停止',
      danger: true,
    });
    if (!result.ok) return;
    await runAction({ action: 'service.stop', target: sid });
    return;
  }
  if (action === 'restart' && (sid === 'pet' || sid === 'snowluma')) {
    const result = await confirmDialog({
      title: `重启 ${name}`,
      body: sid === 'pet'
        ? '重启会短暂中断 QQ 回复，并从磁盘重新加载人设与插件。'
        : '重启 SnowLuma 会让 OneBot 下线，需要重新挂接。',
      checkbox: '我确认要重启',
      confirmText: '重启',
    });
    if (!result.ok) return;
    await runAction({ action: 'service.restart', target: sid });
    return;
  }
  await runAction({ action: `service.${action}`, target: sid });
}

async function restoreBackup(kind) {
  const select = kind === 'persona' ? $('#persona-backups') : kind === 'voice' ? $('#voice-backups') : $('#qq-backups');
  const name = select?.value;
  if (!name) { toast('没有可还原的历史版本', 'warn'); return; }
  const apiKind = kind === 'persona' ? 'persona' : 'gateway';
  const result = await confirmDialog({
    title: '还原历史版本',
    body: `将用 <b class="mono">${esc(name)}</b> 覆盖当前${kind === 'persona' ? '人设' : ' gateway 配置'}；覆盖前会先备份当前版本。`,
    checkbox: '我确认要还原',
    confirmText: '还原',
    danger: true,
  });
  if (!result.ok) return;
  try {
    const res = await api('/api/backups/restore', { method: 'POST', body: { kind: apiKind, name, confirm: 'RESTORE' } });
    if (res.reloadError) toast('已还原，但热重载失败：' + res.reloadError, 'warn');
    else if (res.reload) toast('已还原并重载', 'ok');
    else toast('已还原；陪玩核心离线，下次启动生效', 'warn');
    state.dirty.persona = false;
    state.dirty.voice = false;
    state.dirty.qq = false;
    if (kind === 'persona') await loadPersona(true);
    else { await loadGateway(true); await loadQQ(true); }
    await loadOverview(true);
  } catch (err) {
    toast('还原失败：' + err.message, 'bad');
  }
}

async function shutdownPanel() {
  const services = (state.overview?.services || [])
    .filter((item) => !item.external && item.state !== 'down')
    .map((item) => item.name);
  const gameRunning = Boolean(state.overview?.capabilities?.stardew?.gameRunning);
  const body = [
    `将停止当前运行的服务：<b>${esc(services.join('、') || '当前没有运行中的服务')}</b>。`,
    gameRunning ? '<span class="danger">游戏 / SMAPI 也会关闭；未存档的进度会丢失。</span>' : '',
    'QQ 客户端不会自动关闭，但 OneBot 会下线。',
    '注意：关闭浏览器窗口不会退出面板服务；要清理进程请用这个按钮。',
  ].filter(Boolean).join('<br><br>');
  const result = await confirmDialog({
    title: '退出并停止全部',
    body,
    checkbox: '我确认停止全部运行中的进程（包括正在运行的游戏）',
    confirmText: '退出并停止',
    danger: true,
  });
  if (!result.ok) return;
  try {
    await api('/api/shutdown', { method: 'POST', body: { confirm: 'QUIT' } });
    toast('正在停止面板托管进程并关闭控制台…', 'warn');
    $$('button').forEach((btn) => { btn.disabled = true; });
    setTimeout(() => window.close(), 1200);
  } catch (err) {
    toast('关闭失败：' + err.message, 'bad');
  }
}

/* ---------------------------------------------------------------- events */
function markDirty(kind) {
  state.dirty[kind] = true;
}

function updateNow() {
  $('#side-clock').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function bindDirtyEvents() {
  $('#persona-text').addEventListener('input', () => {
    personaCount();
    markDirty('persona');
  });
  const voiceFields = ['#voice-enabled', '#voice-chance', '#voice-maxchars', '#voice-id', '#voice-hint', '#voice-cfgscale', '#voice-suppress', '#voice-tts'];
  voiceFields.forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('input', () => markDirty('voice'));
    el.addEventListener('change', () => markDirty('voice'));
  });
  const qqFields = ['#qq-masters', '#qq-bots', '#qq-onebot-api', '#qq-onebot-token', '#qq-group-keyword', '#qq-line-gap', '#qq-dry-run', '#qq-silent', '#qq-quote'];
  qqFields.forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('input', () => markDirty('qq'));
    el.addEventListener('change', () => markDirty('qq'));
  });
}

function bindEvents() {
  $$('.nav-item, #side-logs').forEach((item) => item.addEventListener('click', () => switchPage(item.dataset.page)));
  $('#caps').addEventListener('click', (event) => {
    const card = event.target.closest('[data-page]');
    if (card) switchPage(card.dataset.page);
  });
  $('#ext-grid')?.addEventListener('click', (event) => {
    const add = event.target.closest('[data-ext-add]');
    if (add) {
      toast('插件目录还在早期；当前按 README 的模块约定接入。');
      return;
    }
    const card = event.target.closest('[data-page]');
    if (card) switchPage(card.dataset.page);
  });
  $('#plugin-refresh').addEventListener('click', () => loadPlugins(true));
  document.addEventListener('click', async (event) => {
    const open = event.target.closest('[data-open-target]');
    if (open) {
      await openFolderTarget(open.dataset.openTarget);
      return;
    }
    const page = event.target.closest('[data-plugin-page]');
    if (page) {
      switchPage(page.dataset.pluginPage);
      return;
    }
    const toggle = event.target.closest('[data-mod-folder]');
    if (toggle) {
      await toggleStardewMod(toggle.dataset.modFolder, toggle.dataset.modEnabled !== '1');
      return;
    }
    const unload = event.target.closest('[data-model-unload]');
    if (unload) {
      await unloadLocalModel(unload.dataset.modelUnload);
      return;
    }
    const memory = event.target.closest('[data-memory-delete]');
    if (memory) {
      await deleteMemory(memory.dataset.memoryFile, memory.dataset.memoryDelete);
      return;
    }
    const qqOpen = event.target.closest('[data-qq-open]');
    if (qqOpen) {
      const [account, isGroup, sessionId] = qqOpen.dataset.qqOpen.split('|');
      await openQQSession(account, isGroup === '1', sessionId);
    }
  });
  $('#services').addEventListener('click', (event) => {
    const terminal = event.target.closest('[data-svc-terminal]');
    if (terminal) {
      openTerminal(terminal.dataset.svcTerminal);
      return;
    }
    const btn = event.target.closest('[data-svc-action]');
    if (btn) {
      handleServiceAction(btn.dataset.svc, btn.dataset.svcAction);
    }
  });
  $('#core-start-btn').addEventListener('click', () => runAction({ action: 'core.start', target: 'core' }));
  $('#core-stop-btn').addEventListener('click', async () => {
    const result = await confirmDialog({
      title: '停止核心',
      body: '将按 陪玩核心 → 发声桥 → Breeze 的顺序停止。会中断 QQ 回复和语音，配置不会丢。',
      checkbox: '我确认要停止核心链路',
      confirmText: '停止核心',
      danger: true,
    });
    if (result.ok) runAction({ action: 'core.stop', target: 'core', confirm: 'STOP' });
  });
  $('#refresh-btn').addEventListener('click', () => refreshCurrent(false));
  $('#model-refresh').addEventListener('click', () => loadLocalModels(true));
  $('#data-refresh').addEventListener('click', () => loadData(true));
  $('#data-backup').addEventListener('click', backupData);
  $('#qq-admin-close').addEventListener('click', hideQQAdmin);
  $('#qq-select-all').addEventListener('change', (event) => {
    for (const box of document.querySelectorAll('#qq-message-list [data-qq-hash]')) box.checked = event.target.checked;
    updateQQSelection();
  });
  $('#qq-message-list').addEventListener('change', updateQQSelection);
  $('#qq-delete-selected').addEventListener('click', () => deleteQQMessages(false));
  $('#qq-delete-all').addEventListener('click', () => deleteQQMessages(true));
  $('#activity-enter').addEventListener('click', enterStardewMode);
  $('#activity-leave').addEventListener('click', leaveStardewMode);
  $('#auto-toggle').addEventListener('change', (event) => { state.auto = event.target.checked; });

  $('#persona-save').addEventListener('click', savePersona);
  $('#persona-revert').addEventListener('click', async () => {
    state.dirty.persona = false;
    await loadPersona(true);
    toast('已从磁盘重新读取人设', 'ok');
  });
  $('#persona-reload').addEventListener('click', async () => {
    try {
      const res = await api('/api/persona/reload', { method: 'POST' });
      toast(`已重载 ${res.reload?.length ?? ''} 字`, 'ok');
      await loadPersona(true);
    } catch (err) {
      toast('重载失败：' + err.message, 'bad');
    }
  });
  $('#persona-restore').addEventListener('click', () => restoreBackup('persona'));

  $('#voice-chance').addEventListener('input', voicePercent);
  $('#voice-cfgscale').addEventListener('input', cfgScaleText);
  $('#voice-enabled').addEventListener('change', () => {
    $('#voice-enabled-text').textContent = $('#voice-enabled').checked ? '开启' : '关闭';
    markDirty('voice');
  });
  $('#voice-save').addEventListener('click', saveVoice);
  $('#voice-revert').addEventListener('click', async () => {
    state.dirty.voice = false;
    await loadGateway(true);
    toast('已从磁盘重新读取语音配置', 'ok');
  });
  $('#voice-restore').addEventListener('click', () => restoreBackup('voice'));
  $('#voice-preview').addEventListener('click', previewVoice);

  $('#qq-token-reveal').addEventListener('click', () => {
    const input = $('#qq-onebot-token');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('#qq-token-reveal').textContent = show ? '隐藏' : '显示';
  });
  $('#qq-save').addEventListener('click', saveQQ);
  $('#qq-revert').addEventListener('click', async () => {
    state.dirty.qq = false;
    await loadQQ(true);
    toast('已从磁盘重新读取 QQ 配置', 'ok');
  });
  $('#qq-restore').addEventListener('click', () => restoreBackup('qq'));
  $('#qq-preflight').addEventListener('click', qqPreflight);
  $('#qq-attach').addEventListener('click', qqAttach);
  $('#qq-unload').addEventListener('click', qqUnload);
  $('#qq-snow-start').addEventListener('click', () => runAction({ action: 'service.start', target: 'snowluma' }));
  $('#qq-snow-stop').addEventListener('click', async () => {
    const result = await confirmDialog({
      title: '停止 SnowLuma',
      body: 'QQ 客户端不会被关闭；OneBot 会下线，重新挂接需要再做一次。',
      checkbox: '我确认要断开 QQ 挂接',
      confirmText: '停止',
      danger: true,
    });
    if (result.ok) runAction({ action: 'service.stop', target: 'snowluma', confirm: 'STOP-SNOWLUMA' });
  });
  $('#qq-guard-start').addEventListener('click', () => runAction({ action: 'service.start', target: 'guard' }));
  $('#qq-guard-stop').addEventListener('click', async () => {
    const result = await confirmDialog({
      title: '停止 QQ 守卫',
      body: '停止后会少一层账号保护：挂接了非小号账号时不会自动 unload。',
      checkbox: '我确认要停止守卫',
      confirmText: '停止',
      danger: true,
    });
    if (result.ok) runAction({ action: 'service.stop', target: 'guard' });
  });

  $('#sd-actions').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-tool]');
    if (!btn) return;
    const tool = btn.dataset.tool;
    let args = {};
    if (tool === 'stardew_set_auto_combat') {
      args = { companion: $('#sd-companion').value || 'Companion1', enabled: btn.dataset.enabled === 'true' };
    }
    await runStardewTool(tool, args);
  });
  $('#sd-mode-apply').addEventListener('click', () => {
    runStardewTool('stardew_set_mode', { companion: $('#sd-companion').value, mode: $('#sd-mode').value });
  });
  $('#sd-smapi-log').addEventListener('click', () => openTerminal('stardew_smapi'));
  $('#sd-bridge-start').addEventListener('click', () => runAction({ action: 'service.start', target: 'stardew_mcp' }));
  $('#sd-bridge-stop').addEventListener('click', () => runAction({ action: 'service.stop', target: 'stardew_mcp' }));
  $('#sd-backup').addEventListener('click', () => runAction({ action: 'stardew.backup', target: 'stardew' }));
  $('#sd-open-backup').addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      await api('/api/open-folder', { method: 'POST', body: { target: 'saves' } });
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  $('#log-source').addEventListener('change', loadLogs);
  $('#log-lines').addEventListener('change', loadLogs);
  $('#log-refresh').addEventListener('click', loadLogs);
  $('#log-auto').addEventListener('change', () => { if ($('#log-auto').checked) loadLogs(); });
  $('#term-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-term-source]');
    if (tab) selectTerminal(tab.dataset.termSource);
  });
  $('#log-open').addEventListener('click', async () => {
    try {
      await api('/api/open-folder', { method: 'POST', body: { target: 'logs' } });
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  $('#shutdown-btn').addEventListener('click', shutdownPanel);
  $('#confirm-ok').addEventListener('click', () => settleConfirm(true));
  $('#confirm-cancel').addEventListener('click', () => settleConfirm(false));
  $('#confirm-cancel-x').addEventListener('click', () => settleConfirm(false));
  $('#confirm-check').addEventListener('change', (event) => {
    const wrap = $('#confirm-check-wrap');
    if (!wrap.classList.contains('hidden')) $('#confirm-ok').disabled = !event.target.checked;
  });
  $('#confirm').addEventListener('click', (event) => {
    if (event.target === $('#confirm')) settleConfirm(false);
  });
  $('#job-close').addEventListener('click', () => {
    $('#job-modal').classList.add('hidden');
    state.activeJobId = null;
  });
  $('#job-close-btn').addEventListener('click', () => {
    $('#job-modal').classList.add('hidden');
    state.activeJobId = null;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('#confirm').classList.contains('hidden')) settleConfirm(false);
      else if (!$('#job-modal').classList.contains('hidden')) {
        $('#job-modal').classList.add('hidden');
        state.activeJobId = null;
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.auto) loadOverview(true);
  });
  window.addEventListener('beforeunload', (event) => {
    if (state.dirty.persona || state.dirty.voice || state.dirty.qq) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  bindDirtyEvents();
}

/* ---------------------------------------------------------------- polling */
async function loadOverview(force = false) {
  if (state.loading.overview) return;
  state.loading.overview = true;
  try {
    const data = await api('/api/overview' + (force ? '?fresh=1' : ''));
    state.overview = data;
    renderShell(data);
    const caps = data.capabilities || {};
    if (state.page === 'overview') renderOverview(data);
    if (state.page === 'persona') {
      const persona = caps.persona || {};
      $('#persona-chip').className = 'chip ' + (persona.hostUp ? 'green' : 'grey');
      $('#persona-chip').textContent = persona.hostUp ? '核心在线' : '核心离线';
      $('#persona-host').textContent = persona.hostUp
        ? `陪玩核心在线：保存后会立即热重载（当前关系 L${persona.level ?? '?'}）。`
        : '陪玩核心离线：保存仍会写盘，但下次启动才生效。';
    }
    if (state.page === 'voice') {
      renderVoiceStatus(state.gateway);
    }
    if (state.page === 'qq') {
      renderQQStatus(caps.qq || {});
    }
    if (state.page === 'stardew') {
      renderSDCaps(caps.stardew || {});
      const gpu = data.gpu;
      const breeze = caps.voice?.breezeUp;
      $('#sd-gpu-note').textContent = gpu && breeze && gpu.percent >= 80
        ? `显存已用 ${gpu.usedMB}/${gpu.totalMB} MB；启动游戏前建议先到总览停止 Breeze。`
        : '';
    }
    if (['extensions', 'qq', 'stardew'].includes(state.page)) {
      if (state.plugins) renderPlugins();
    }
  } catch (err) {
    $('#top-status').className = 'status-pill bad';
    $('#top-status').innerHTML = '<span class="dot bad"></span><span>控制台连不上</span>';
    if (state.page === 'overview') {
      const el = $('#overview-error');
      el.textContent = '读取状态失败：' + err.message;
      el.classList.remove('hidden');
    }
  } finally {
    state.loading.overview = false;
  }
}

async function tick() {
  if (!state.auto || document.hidden) return;
  await loadOverview(false);
}

/* ---------------------------------------------------------------- sidebar */
function initSidebar() {
  const toggle = document.getElementById('sidebar-toggle');
  if (!toggle) return;
  const key = 'control.sidebar.collapsed';
  function apply(collapsed) {
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? '展开侧边栏' : '收起侧边栏';
    toggle.setAttribute('title', label);
    toggle.setAttribute('aria-label', label);
  }
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(key) === '1';
  } catch (_) {}
  apply(collapsed);
  toggle.addEventListener('click', () => {
    const next = !document.body.classList.contains('sidebar-collapsed');
    apply(next);
    try {
      localStorage.setItem(key, next ? '1' : '0');
    } catch (_) {}
  });
}

async function init() {
  updateNow();
  state.clockTimer = setInterval(updateNow, 1000);
  initSidebar();
  bindEvents();
  await loadOverview(true);
  const page = (location.hash || '#overview').replace('#', '');
  await switchPage(PAGE_META[page] ? page : 'overview');
  setInterval(tick, 4000);
  setInterval(() => {
    if (!document.hidden && state.page === 'logs' && $('#log-auto')?.checked) loadLogs();
  }, 2000);
}

document.addEventListener('DOMContentLoaded', init);
