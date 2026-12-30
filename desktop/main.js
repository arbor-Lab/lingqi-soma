const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell, WebContentsView, ipcMain, globalShortcut, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

// Two modes: as a packaged app the program files (tools, plugins, search) travel
// inside resources/program, and the backend is the frozen sidecar next to them;
// in development the shell runs from the checkout and starts the panel with Python.
const PACKAGED = app.isPackaged
const ROOT = process.env.COMPANIONBOT_ROOT
  || (PACKAGED ? path.join(process.resourcesPath, 'program') : path.resolve(__dirname, '..'))
const PORT = Number(process.env.COMPANIONBOT_PORT || 8123)
const HOST = '127.0.0.1'
// Program files are read-only; the backend's python is named in its config.json
// (control/config.json until migration, <data dir>/config.json afterwards).
const CONTROL = path.join(ROOT, 'control')
const ICON = path.join(CONTROL, 'assets', 'companionbot.png')

/** The frozen panel backend, or null in development. */
function backendSidecar() {
  if (process.env.COMPANIONBOT_BACKEND) return process.env.COMPANIONBOT_BACKEND
  if (!PACKAGED) return null
  const exe = path.join(process.resourcesPath, 'backend', 'companionbot-backend', 'companionbot-backend.exe')
  return fs.existsSync(exe) ? exe : null
}

function backendPython() {
  if (process.env.COMPANIONBOT_PYTHON) return process.env.COMPANIONBOT_PYTHON
  const candidates = []
  if (process.env.COMPANIONBOT_DATA) candidates.push(path.join(process.env.COMPANIONBOT_DATA, 'config.json'))
  candidates.push(path.join(ROOT, 'data', 'config.json'), path.join(CONTROL, 'config.json'))
  const roaming = process.env.APPDATA ? path.join(process.env.APPDATA, 'CompanionBot', 'config.json') : null
  if (roaming) candidates.push(roaming)
  for (const file of candidates) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8')).python
      if (value) return value
    } catch {}
  }
  return 'pythonw.exe'
}
const PYTHON = backendPython()

// The data dir, resolved like control/paths.py: COMPANIONBOT_DATA, else the config's
// dataDir, else flat around the program while the config sits in control/.
function dataDir() {
  if (process.env.COMPANIONBOT_DATA) return process.env.COMPANIONBOT_DATA
  // A portable copy (program next to a data\ folder, or the packaged app) keeps
  // everything together; otherwise the user's roaming profile is the home.
  if (PACKAGED) {
    const portable = path.join(path.dirname(process.execPath), 'data')
    if (fs.existsSync(portable)) return portable
    return process.env.APPDATA ? path.join(process.env.APPDATA, 'CompanionBot') : path.join(path.dirname(process.execPath), 'data')
  }
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(CONTROL, 'config.json'), 'utf8'))
    if (cfg.dataDir) return cfg.dataDir.replace('${root}', ROOT)
    return ROOT
  } catch {}
  if (fs.existsSync(path.join(ROOT, 'data'))) return path.join(ROOT, 'data')
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'CompanionBot') : ROOT
}
const DATA_DIR = dataDir()
const LOG_DIR = path.join(DATA_DIR, 'logs')
// Written by the backend (control/server.py) in the data dir.
const TOKEN_FILE = path.join(DATA_DIR, 'control', '.session-token')

let mainWindow = null
let tray = null
let backend = null
let backendLog = null
let owned = false
let quitting = false
let allowQuit = false
let quitAction = null
let quitPromptOpen = false

// --- 内置浏览器（抖音）--------------------------------------------------------
// 抖音页面直接跑在应用窗口里（WebContentsView），同时开一个 CDP 端口让陪玩核心的
// dsh-connector-douyin 用 connectOverCDP 接管它——自动化照旧，画面是原生的，不用截流。
const CDP_PORT = Number(process.env.COMPANIONBOT_CDP_PORT || 9555)
const DOUYIN_URL = 'https://www.douyin.com/?recommend=1&from_nav=1'
let douyinView = null
let douyinVisible = false
// 面板会把这个矩形（抖音页里那块占位区）报上来，视图就贴在它上面；
// 拿不到时退回「铺满窗口」。
let douyinRect = null

app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT))
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
app.commandLine.appendSwitch('remote-allow-origins', '*')
// 抖音会识别「自动化浏览器」并让推荐流停在「加载中」；内嵌页面也需要这个豁免
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
// 注意：不要再用 appendSwitch('disable-features', ...) —— 同名开关会覆盖 Electron/Chromium
// 自己传的那一份，把它们的默认特性列表整段顶掉。
// 内嵌页面不降温靠 WebContentsView 的 backgroundThrottling: false 就够了。

/**
 * userData 兜底。
 *
 * 实测：默认 userData 目录（%APPDATA%\<app名>）如果建不出来（权限、杀软、受限环境），
 * Electron 不会报错，而是在随后的 profile 初始化里直接 0xC0000005 闪退。
 * 这里先确保目录存在且可写，不行就退到临时目录，让应用还能起来。
 */
function ensureUserData() {
  const target = app.getPath('userData')
  try {
    fs.mkdirSync(target, { recursive: true })
    fs.accessSync(target, fs.constants.W_OK)
    return target
  } catch (err) {
    const fallback = path.join(app.getPath('temp'), 'CompanionBot-userdata')
    try {
      fs.mkdirSync(fallback, { recursive: true })
      app.setPath('userData', fallback)
      console.log(`userData 不可写（${target}），已回退到 ${fallback}`)
    } catch {}
    return fallback
  }
}
ensureUserData()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })
}

function logPath(name) {
  fs.mkdirSync(LOG_DIR, { recursive: true })
  return path.join(LOG_DIR, name)
}

function readToken() {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  } catch {
    return ''
  }
}

function request(method, route, body) {
  return new Promise((resolve, reject) => {
    const token = readToken()
    const payload = body ? Buffer.from(JSON.stringify(body)) : null
    const req = http.request({
      host: HOST,
      port: PORT,
      path: route,
      method,
      timeout: 3000,
      headers: {
        ...(token ? { 'X-Control-Token': token } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let data = null
        try { data = JSON.parse(text) } catch {}
        if (res.statusCode >= 400) reject(new Error(data?.error || `HTTP ${res.statusCode}`))
        else resolve(data ?? text)
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function healthy() {
  try {
    await request('GET', '/api/ping')
    return true
  } catch {
    return false
  }
}

function ensureConfig() {
  // A fresh install has no config: start from the template that ships with the panel,
  // so the owner only has to fill in the model API and the persona.
  const target = path.join(DATA_DIR, 'config.json')
  if (fs.existsSync(target)) return
  const candidates = [
    path.join(ROOT, 'control', 'config.example.json'),
    path.join(process.resourcesPath || '', 'backend', 'companionbot-backend', '_internal', 'config.example.json'),
  ]
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      fs.mkdirSync(DATA_DIR, { recursive: true })
      fs.copyFileSync(file, target)
      return
    } catch {}
  }
}

/** First run: say what to do instead of dropping the owner into an empty panel. */
async function firstRunHint() {
  let persona = null
  let model = null
  try { persona = await request('GET', '/api/persona') } catch {}
  try { model = await request('GET', '/api/model') } catch {}
  const missing = []
  if (model && !(model.configured || model.model || model.ready)) missing.push('「模型接入」里填一次 API Key 与模型，点测试连接再保存')
  if (persona && !(persona.text || '').trim()) missing.push('「人设」里写下这个角色的性格与说话方式')
  if (!missing.length) return
  await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '第一次使用 CompanionBot',
    message: '还有两步就能聊起来',
    detail: [
      ...missing.map((item, index) => `${index + 1}. ${item}`),
      `${missing.length + 1}. 「QQ」页做预检 → 由你本人登录小号 → 挂接（面板不会自动登录任何账号）`,
      '',
      '密钥只保存在数据目录，不会写进程序目录。',
    ].join('\n'),
    buttons: ['知道了'],
  })
}

function startBackend() {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
  ensureConfig()
  const logFile = logPath('desktop-backend.log')
  backendLog = fs.openSync(logFile, 'a')
  const sidecar = backendSidecar()
  const command = sidecar || PYTHON
  const args = sidecar ? [] : [path.join(ROOT, 'control', 'server.py')]
  backend = spawn(command, args, {
    cwd: ROOT,
    windowsHide: true,
    // “只退出应用”时后端必须活过 Electron 进程；一并退出会走 /api/shutdown。
    detached: true,
    env: {
      ...process.env,
      COMPANIONBOT_PORT: String(PORT),
      COMPANIONBOT_ROOT: ROOT,
      COMPANIONBOT_DATA: DATA_DIR,
      ...(sidecar ? { COMPANIONBOT_CONTROL: path.join(ROOT, 'control') } : {}),
    },
    stdio: ['ignore', backendLog, backendLog],
  })
  backend.on('exit', () => {
    backend = null
    if (!quitting) {
      dialog.showErrorBox('CompanionBot 后端已退出', `请查看日志：${logFile}`)
      app.quit()
    }
  })
  owned = true
}

async function waitHealthy(timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await healthy()) return true
    if (!backend && !owned) return false
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}

async function stopBackend(force = false) {
  if (!owned && !force) return
  try {
    await request('POST', '/api/shutdown', { confirm: 'QUIT' })
  } catch {}
  const started = Date.now()
  while (backend && Date.now() - started < 8000) {
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  if (backend) {
    try { backend.kill() } catch {}
  }
  if (force && !backend) {
    while (Date.now() - started < 8000) {
      if (!(await healthy())) break
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  if (backendLog !== null) {
    try { fs.closeSync(backendLog) } catch {}
    backendLog = null
  }
}

async function exitInfo() {
  try {
    const info = await request('GET', '/api/exit-info')
    return {
      count: Number(info.count) || 0,
      services: Array.isArray(info.services) ? info.services : [],
      gameRunning: Boolean(info.gameRunning),
    }
  } catch {
    return { count: 0, services: [], gameRunning: false }
  }
}

async function askExitChoice() {
  const info = await exitInfo()
  const names = (info.services || []).map((item) => item.name).filter(Boolean)
  const detailLines = [
    info.count
      ? `还有 ${info.count} 个托管进程在运行：\n${names.join('、')}`
      : '当前没有运行中的托管进程。',
    info.gameRunning ? '游戏 / SMAPI 也在运行。' : '',
    '',
    '只退出应用：关闭桌面窗口，后端和这些进程继续在后台运行，下次打开会重新连接。',
    '一并退出：先停止以上全部进程再关闭应用。QQ 客户端不会自动关闭。',
  ].filter((line, index, all) => line || (index > 0 && all[index - 1]))
  const { response } = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : null, {
    type: 'question',
    title: '退出 CompanionBot',
    message: info.count ? `还有 ${info.count} 个进程在运行` : '没有其他进程在运行',
    detail: detailLines.join('\n'),
    buttons: ['取消', '只退出应用', '一并退出'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  })
  if (response === 1) return 'app'
  if (response === 2) return 'all'
  return null
}


function requestEmbeddedDouyinToggle() {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  mainWindow.webContents.send('douyin:toggle-request')
  return true
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开 CompanionBot', click: () => showWindow() },
    {
      label: '内置抖音（Ctrl+Shift+D）',
      click: () => requestEmbeddedDouyinToggle(),
    },
    { label: '打开数据目录', click: () => shell.openPath(DATA_DIR) },
    { type: 'separator' },
    { label: '退出 CompanionBot', click: () => { app.quit() } },
  ])
}

/** 托盘菜单要跟着内置抖音的显示状态变，所以每次切换后重建一次。 */
function refreshTray() {
  if (!tray) return
  try {
    tray.setContextMenu(trayMenu())
  } catch {}
}

function makeTray() {
  const image = fs.existsSync(ICON) ? nativeImage.createFromPath(ICON).resize({ width: 20, height: 20 }) : nativeImage.createEmpty()
  tray = new Tray(image)
  tray.setToolTip('CompanionBot')
  tray.setContextMenu(trayMenu())
  tray.on('double-click', () => showWindow())
  tray.on('click', () => showWindow())
}

function showWindow() {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// --- 内置抖音页 ---------------------------------------------------------------

function douyinState() {
  let url = ''
  let title = ''
  let bounds = null
  let created = false
  let muted = true
  try {
    created = Boolean(douyinView && !douyinView.webContents.isDestroyed())
    url = created ? douyinView.webContents.getURL() : ''
    title = created ? douyinView.webContents.getTitle() : ''
    muted = created ? Boolean(douyinView.webContents.isAudioMuted()) : true
    bounds = created && douyinVisible ? douyinView.getBounds() : null
  } catch {}
  return { visible: douyinVisible, created, muted, cdpPort: CDP_PORT, url, title, bounds, rect: douyinRect }
}

function broadcastDouyinState() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('douyin:state', douyinState())
}

function ensureDouyinView() {
  if (douyinView && !douyinView.webContents.isDestroyed()) return douyinView
  douyinView = new WebContentsView({
    webPreferences: {
      // 登录态存在应用自己的 userData 里，和 Edge 的 profile 无关
      partition: 'persist:douyin',
      contextIsolation: true,
      nodeIntegration: false,
      // 内嵌页面不许被当成后台页降温：视频和私信长连接都要保持活着
      backgroundThrottling: false,
    },
  })
  // Electron 默认 UA 是 `companionbot-desktop/1.0.0 Chrome/1xx`，没有常见的浏览器标识，
  // 抖音会因此只给个空壳（推荐流一直停在「加载中」）。这里换成普通 Edge UA。
  const chrome = process.versions.chrome || '140.0.0.0'
  const major = String(chrome).split('.')[0]
  douyinView.webContents.setUserAgent(
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `Chrome/${chrome} Safari/537.36 Edg/${major}.0.0.0`,
  )
  douyinView.webContents.setAudioMuted(true)
  douyinView.webContents.loadURL(DOUYIN_URL).catch(() => {})
  douyinView.webContents.setWindowOpenHandler(({ url }) => {
    // 只把 http(s) 外链交给系统浏览器；自定义协议（bitbrowser: 之类）直接丢弃，
    // 否则 Windows 会弹「获取打开此链接的应用」对话框（2026-11-30 用户反馈）。
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  douyinView.webContents.on('did-finish-load', () => broadcastDouyinState())
  douyinView.webContents.on('page-title-updated', () => broadcastDouyinState())
  return douyinView
}

function layoutDouyin() {
  if (!douyinView || !mainWindow || mainWindow.isDestroyed()) return
  if (!douyinVisible) {
    // 隐藏画面时保持挂在 contentView 上并移出可视区，避免 removeChildView 停掉合成器与 rAF，
    // 导致后台通道点击超时、CSS 动画停在首帧或抽帧超时。
    douyinView.setBounds({ x: -10000, y: 0, width: 1280, height: 820 })
    return
  }
  const [width, height] = mainWindow.getContentSize()
  if (!douyinRect) {
    douyinView.setBounds({ x: 0, y: 0, width, height })
    return
  }
  // 面板报来的是 CSS 像素；夹到窗口范围内，避免滚动时越界
  const x = Math.max(0, Math.min(Math.round(douyinRect.x), Math.max(0, width - 40)))
  const y = Math.max(0, Math.min(Math.round(douyinRect.y), Math.max(0, height - 40)))
  const w = Math.max(120, Math.min(Math.round(douyinRect.width), width - x))
  const h = Math.max(120, Math.min(Math.round(douyinRect.height), height - y))
  douyinView.setBounds({ x, y, width: w, height: h })
}

function setDouyinRect(rect) {
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) {
    douyinRect = null
  } else {
    douyinRect = {
      x: Number(rect.x),
      y: Number(rect.y),
      width: Number(rect.width),
      height: Number(rect.height),
    }
  }
  if (douyinView) layoutDouyin()
  return douyinState()
}

function setDouyinVisible(visible) {
  if (!mainWindow || mainWindow.isDestroyed()) return douyinState()
  const view = ensureDouyinView()
  const want = Boolean(visible)
  if (!mainWindow.contentView.children.includes(view)) {
    mainWindow.contentView.addChildView(view)
  }
  if (want && !douyinVisible) {
    douyinVisible = true
    layoutDouyin()
    view.webContents.focus()
  } else if (!want && douyinVisible) {
    douyinVisible = false
    layoutDouyin()
  } else if (!want) {
    layoutDouyin()
  }
  refreshTray()
  broadcastDouyinState()
  return douyinState()
}

function toggleDouyin() {
  return setDouyinVisible(!douyinVisible)
}

/**
 * 真关闭：摘掉图层并销毁 guest webContents，声音与 JS 全部释放。
 * 不再拉起独立 Edge；下次打开画面或开启通道时自动懒重建（登录态在 persist:douyin 分区里不丢）。
 */
function closeDouyinView() {
  if (!douyinView) return douyinState()
  const view = douyinView
  douyinView = null
  douyinVisible = false
  douyinRect = null
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.contentView.children.includes(view)) {
      mainWindow.contentView.removeChildView(view)
    }
  } catch {}
  try {
    if (!view.webContents.isDestroyed()) view.webContents.close()
  } catch {}
  refreshTray()
  broadcastDouyinState()
  return douyinState()
}

/**
 * 登录探测：页面出现「扫码登录/密码登录/验证码登录/登录后查看」即视为未登录，
 * 门槛文案与连接器 isLoggedIn 一致，但只读 innerText、不点页面。
 * 返回 true=已登录 / false=未登录 / null=无内嵌页或探测失败。
 */
async function probeDouyinLogin() {
  if (!douyinView || douyinView.webContents.isDestroyed()) return null
  try {
    return await douyinView.webContents.executeJavaScript(
      `(() => { const t = document.body ? document.body.innerText : ''; return !/扫码登录|密码登录|验证码登录|登录后查看/.test(t); })()`,
    )
  } catch {
    return null
  }
}

function titleBarColors(theme) {
  return theme === 'dark'
    ? { color: '#12151c', symbolColor: '#f3f4f6', height: 34 }
    : { color: '#f4f5f7', symbolColor: '#111827', height: 34 }
}

function createWindow() {
  // BrowserWindow 的尺寸单位是 DIP。高 DPI（例如 175%）下固定 1360×900
  // 会大于屏幕逻辑工作区，窗口右侧/底部跑到屏幕外，看起来就是“只显示一半”。
  const display = screen.getPrimaryDisplay()
  const work = display.workAreaSize
  // 某些 Windows/Electron 组合下 workAreaSize 返回的是物理像素（而不是 DIP）；
  // 用 scaleFactor 折算，避免 1360 DIP 在 175% 屏幕上变成 2380 物理像素跑到屏幕外。
  const scale = Number(display.scaleFactor) || 1
  const workWidth = Math.floor(work.width / scale)
  const workHeight = Math.floor(work.height / scale)
  const width = Math.max(720, Math.min(1360, workWidth - 24))
  const height = Math.max(520, Math.min(900, workHeight - 24))
  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(900, width),
    minHeight: Math.min(560, height),
    center: true,
    show: false,
    title: 'CompanionBot',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    backgroundColor: '#f4f5f7',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarColors('light'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 面板里的「内置抖音」用 <webview> 真嵌进页面（跟随布局与滚动、可被 CSS 裁剪）
      webviewTag: true,
      // 面板通过它控制内置抖音视图（没有这个 preload 时面板会退回提示文案）
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  const url = `http://${HOST}:${PORT}/?desktop=1`
  mainWindow.loadURL(url)
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('resize', () => layoutDouyin())
  mainWindow.on('maximize', () => layoutDouyin())
  mainWindow.on('unmaximize', () => layoutDouyin())
  mainWindow.on('restore', () => layoutDouyin())
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
  mainWindow.on('closed', () => { mainWindow = null })
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith(`http://${HOST}:${PORT}/`)) return { action: 'allow' }
    if (/^https?:/i.test(target)) shell.openExternal(target)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!target.startsWith(`http://${HOST}:${PORT}/`)) {
      event.preventDefault()
      shell.openExternal(target)
    }
  })
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.companionbot.desktop')
  Menu.setApplicationMenu(null)

  // 面板 → 内置抖音：显示/隐藏、查状态、拿 CDP 端口
  ipcMain.handle('douyin:state', () => douyinState())
  ipcMain.handle('douyin:toggle', (_event, visible) => {
    if (visible === undefined) return toggleDouyin()
    return setDouyinVisible(Boolean(visible))
  })
  // 真关闭（销毁 guest）与登录探测：面板「收起即真收起」、未登录提醒用
  ipcMain.handle('douyin:close', () => closeDouyinView())
  ipcMain.handle('douyin:login', () => probeDouyinLogin())
  ipcMain.handle('douyin:mute', (_event, muted) => {
    const view = ensureDouyinView()
    const next = muted === undefined ? !view.webContents.isAudioMuted() : Boolean(muted)
    view.webContents.setAudioMuted(next)
    broadcastDouyinState()
    return douyinState()
  })
  ipcMain.handle('douyin:reload', () => {
    if (douyinView && !douyinView.webContents.isDestroyed()) {
      douyinView.webContents.reload()
    }
    return douyinState()
  })
  ipcMain.handle('douyin:home', () => {
    const view = ensureDouyinView()
    view.webContents.loadURL(DOUYIN_URL).catch(() => {})
    return douyinState()
  })
  // 面板 → 退出流程。app 只关界面；all 先停后端和托管进程。
  ipcMain.handle('app:exit', (_event, mode) => {
    quitAction = mode === 'all' ? 'all' : 'app'
    setImmediate(() => app.quit())
    return { ok: true, action: quitAction }
  })
  // 面板 → 窗口主题与置顶
  ipcMain.handle('window:set-theme', (_event, theme) => {
    const next = theme === 'dark' ? 'dark' : 'light'
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setTitleBarOverlay(titleBarColors(next))
      } catch {}
      try {
        mainWindow.setBackgroundColor(next === 'dark' ? '#0f1115' : '#ffffff')
      } catch {}
    }
    return { ok: true, theme: next }
  })
  ipcMain.handle('window:get-always-on-top', () => (
    Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop())
  ))
  ipcMain.handle('window:set-always-on-top', (_event, flag) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    const next = Boolean(flag)
    mainWindow.setAlwaysOnTop(next, 'floating')
    return mainWindow.isAlwaysOnTop()
  })
  // 原生弹出菜单：浮在 WebContentsView 之上，点击「⋯」不需要隐藏内嵌页面
  ipcMain.handle('app:popup-menu', (_event, opts) => {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    const rawItems = Array.isArray(opts?.items) ? opts.items : []
    if (!rawItems.length) return null
    return new Promise((resolve) => {
      let settled = false
      const done = (val) => {
        if (settled) return
        settled = true
        resolve(val)
      }
      const template = rawItems.map((it) => {
        if (it?.type === 'separator') return { type: 'separator' }
        return {
          label: String(it?.label || ''),
          enabled: it?.enabled !== false,
          click: () => done(it?.id ?? null),
        }
      })
      const menu = Menu.buildFromTemplate(template)
      const popupOpts = {
        window: mainWindow,
        callback: () => setImmediate(() => done(null)),
      }
      if (Number.isFinite(opts?.x) && Number.isFinite(opts?.y)) {
        popupOpts.x = Math.round(opts.x)
        popupOpts.y = Math.round(opts.y)
      }
      try {
        menu.popup(popupOpts)
      } catch {
        done(null)
      }
    })
  })
  // 应用内画面（screencast）走的就是这个端口
  ipcMain.handle('douyin:cdp', () => CDP_PORT)
  // 面板把「抖音页里那块占位区」的位置报上来，视图就嵌在那里，而不是铺满窗口
  ipcMain.handle('douyin:rect', (_event, rect) => setDouyinRect(rect))

  if (await healthy()) {
    // A panel is already running (for example the current Edge-based setup).
    owned = false
  } else {
    startBackend()
    if (!await waitHealthy()) {
      dialog.showErrorBox('CompanionBot 启动失败', `后端没有在 ${HOST}:${PORT} 就绪。\n请检查 ${PYTHON} 和 logs/desktop-backend.log。`)
      app.quit()
      return
    }
  }

  createWindow()
  makeTray()
  // 内置抖音随时可以呼出：即使焦点在内嵌页面里，也能用同一个快捷键收起来
  globalShortcut.register('CommandOrControl+Shift+D', () => requestEmbeddedDouyinToggle())
  mainWindow.webContents.once('did-finish-load', () => {
    firstRunHint().catch(() => {})
    broadcastDouyinState()
  })

  mainWindow.on('closed', () => {
    if (!owned) app.quit()
  })
})

app.on('before-quit', async (event) => {
  if (allowQuit) return
  if (quitting || quitPromptOpen) {
    event.preventDefault()
    return
  }
  event.preventDefault()
  if (!quitAction) {
    quitPromptOpen = true
    try {
      quitAction = await askExitChoice()
    } finally {
      quitPromptOpen = false
    }
    if (!quitAction) return
  }
  quitting = true
  try { globalShortcut.unregisterAll() } catch {}
  if (quitAction === 'all') {
    await stopBackend(true)
  } else {
    // 只退出界面：不调用 /api/shutdown，后端与 Job Object 里的服务继续运行。
    // 下一次启动时 healthy() 会直接接管它。
    if (backendLog !== null) {
      try { fs.closeSync(backendLog) } catch {}
      backendLog = null
    }
    backend = null
  }
  if (tray) tray.destroy()
  allowQuit = true
  app.exit(0)
})

app.on('window-all-closed', () => {
  // Keep the process alive in the tray. Quit is handled by the tray menu.
})

app.on('activate', () => {
  showWindow()
})
