// 面板页与 Electron 主进程之间的桥。
//
// 只暴露「打开/关闭内置抖音」这一件事：面板是本地 HTTP 页面，能力越小越好，
// 不把 ipcRenderer 或 fs 直接交给页面。
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('companionbotDesktop', {
  isDesktop: true,
  app: {
    /** mode: 'app' 只退出界面，保留后端；'all' 停止托管进程后退出 */
    exit: (mode) => ipcRenderer.invoke('app:exit', mode),
    /** 原生弹出菜单：返回被点击项的 id，取消返回 null */
    popupMenu: (opts) => ipcRenderer.invoke('app:popup-menu', opts),
  },
  window: {
    setTheme: (theme) => ipcRenderer.invoke('window:set-theme', theme),
    getAlwaysOnTop: () => ipcRenderer.invoke('window:get-always-on-top'),
    setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:set-always-on-top', flag),
  },
  douyin: {
    /** 显示/隐藏内置抖音；不传参数表示切换 */
    toggle: (visible) => ipcRenderer.invoke('douyin:toggle', visible),
    /** 真关闭：销毁内嵌页（停声音、停 JS），下次打开懒重建 */
    close: () => ipcRenderer.invoke('douyin:close'),
    /** 登录探测：true 已登录 / false 未登录 / null 无内嵌页 */
    login: () => ipcRenderer.invoke('douyin:login'),
    /** 切换/设置静音状态 */
    setMuted: (muted) => ipcRenderer.invoke('douyin:mute', muted),
    /** 刷新内置抖音页 */
    reload: () => ipcRenderer.invoke('douyin:reload'),
    /** 返回抖音推荐首页 */
    goHome: () => ipcRenderer.invoke('douyin:home'),
    state: () => ipcRenderer.invoke('douyin:state'),
    cdpPort: () => ipcRenderer.invoke('douyin:cdp'),
    /** 把占位区的矩形报给主进程，内嵌页面就贴在那个位置 */
    setRect: (rect) => ipcRenderer.invoke('douyin:rect', rect),
    /** 托盘/全局快捷键请求切换页面内嵌 webview（主进程不再开满窗视图） */
    onToggleRequest: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const handler = () => {
        try { callback() } catch {}
      }
      ipcRenderer.on('douyin:toggle-request', handler)
      return () => ipcRenderer.removeListener('douyin:toggle-request', handler)
    },
    /** 订阅显示状态（主进程每次切换或页面加载完会推一次） */
    onState: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const handler = (_event, state) => {
        try {
          callback(state)
        } catch {}
      }
      ipcRenderer.on('douyin:state', handler)
      return () => ipcRenderer.removeListener('douyin:state', handler)
    },
  },
})
