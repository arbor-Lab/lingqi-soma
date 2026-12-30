# AGENTS.md — CompanionBot 项目约定

本文件是给 AI 代理（DSH / Claude Code / Codex 等）的项目约束。改代码前先读对应章节。

## 前端改造：先读这一节

- 前端位置：`control\static\index.html`（骨架）、`app.js`（全部逻辑）、`styles.css`（全部样式）
- 后端：`control\server.py`，`http.server`，仅绑 `127.0.0.1`，默认端口 8123
- 技术形态：手写 vanilla JS，无框架、无构建步骤、无 npm 依赖

### 已装 skill 与调用方式

- **`ui-ux-pro-max`**（141 条 UX 规则 / 194 套行业配色 / 74 组字体配对，纯本地 CSV + 标准库，无网络）
  动前端前先 `Read .agents\skills\ui-ux-pro-max\SKILL.md`。
  - 查具体规则：`python .agents\skills\ui-ux-pro-max\scripts\search.py "<query>" --domain ux`
  - 出设计系统 + 预览页：
    `python .agents\skills\ui-ux-pro-max\scripts\search.py "<产品类型> <风格> <关键词>" --design-system --preview -p "CompanionBot" --output-dir "D:\AI_Assistant\tmp\ds"`
    生成 `preview.html`（含 WCAG 对比度、字体层级、按钮三态）。**先给用户看预览，确认后再改代码。**
- **`frontend-design`**（Anthropic 官方，负责审美方向与"反 AI 味"）：`Read .agents\skills\frontend-design\SKILL.md`。
- **未装 `ui-styling`**：它依赖 shadcn/Tailwind，与本项目 CSP 冲突，不要自行引入。
- `--design-system` 默认给响应式断点建议，本项目是 1360×900 桌面固定视口，这些建议直接忽略。
- 它生成的 `preview.html` 引用 Google Fonts，作为 file:// 独立预览页可以显示；
  但**这些外链字体不能搬进 `control\static`**，CSP 会拦。

### 不可违反（违反即 404、白屏或功能全失）

1. **静态文件白名单只有四个。** `server.py` 的 `_read_static` 里是
   `allowed = {"index.html", "app.js", "styles.css", "memory-graph.js"}`，其他文件名一律返回 404。
   因此**不允许随意拆文件**：新样式写进 `<style>` 块，新脚本追加到现有文件，不要私自新建 `.css` / `.js`。
2. **CSP 严格。** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'`。
   禁止 CDN、外链字体、内联 `<script>`、`import`、`eval`。允许内联 `<style>` 和 `style=""`。
3. **`__CONTROL_TOKEN__` 是占位符，不是值。** 在 `index.html` 第 6 行
   `<meta name="control-token" content="__CONTROL_TOKEN__">`，服务端返回时替换成真实 token，
   `app.js` 读它并给所有请求带 `X-Control-Token`。保留占位符，永远不要写死真实 token。
4. **预览必须走 `http://127.0.0.1:8123/`。** 用 `file://` 双击打开没有 token，所有接口 401。
   面板启动：`D:\AI_Assistant\start_control.cmd`（或 `control\start_control.ps1 -NoOpen`）。

### 改动纪律

- `app.js` 156KB、`index.html` 67KB：**只做局部 Edit，禁止整文件重写**。
- 已有 DOM `id` / `class` 不得改名，`app.js` 里有全局引用；确需改名必须全量同步。
- 改动前留底到 `backup\control\<说明>-<YYYYMMDD>\`，沿用 `backup\` 下既有命名习惯。
- 项目根**有 git，但工作区可能很脏**；改前先看 `git status` 确认现状，不要顺手清理或还原既有改动，同时保留 `backup\` 留底习惯。
- 改完跑测试：`python -m unittest discover -s control\tests -p "test_*.py"`
- 预览截图用 `control\shoot.ps1`，输出存 `control\shots\`，不要丢进 `tmp\`：
  - 改前：`.\shoot.ps1 -Label before`
  - 改后：`.\shoot.ps1 -Label after -Compare before`（自动开左右对比页）
  - 要看整页：加 `-Tall`（1360×2600）
  - 坑：不要给 `--screenshot` 叠加 `--virtual-time-budget`，Edge 158 会退出码 0 但不写文件。

### 交付形态：源码与产物分开

- `control\` 是**打包源**。`dist\`、`resources\app\`、`CompanionBot.exe` 是构建产物。
- 不要手改产物目录，改了也会被下次打包覆盖。改完源码再重新打包。
- 用户看到的是 exe 里的前端，只改 `control\static` 不会影响已发行版本。

### 预览前先确认是哪个实例在跑

8123 上默认是 `resources\backend\companionbot-backend\companionbot-backend.exe`（打包后端，
自带一份冻结的前端）。此时改 `control\static` 在面板上看不到任何变化，极易误判成"改失败"。

- 查实例：`Invoke-RestMethod http://127.0.0.1:8123/api/ping` 取 `pid`，
  再看 `Get-CimInstance Win32_Process -Filter "ProcessId=<pid>"` 的 `CommandLine`。
- 要从源码预览：先退出面板，再跑 `start_control.cmd`。它启动 `control\server.py`，
  而 `STATIC_DIR = HERE / "static"`，读的就是源码目录。
- 要更新发行版：`powershell -File packaging\build_backend.ps1` 重新打包后端。

### 设计约束

- **桌面固定视口 1360×900，无移动端。** 不要求响应式断点、44px 最小触控区、viewport meta 检查。
- 字体只用系统字体栈（如 `-apple-system, "Segoe UI", "Microsoft YaHei", sans-serif`），
  需要自托管字体时只能内联 `@font-face` + `static` 内联 base64 或省略。
- 图标只用内联 SVG，不用 emoji 当图标，不用图标字体。
- 色调跟现有 `styles.css` 的 CSS 变量体系走，不要另起一套颜色。

### 交互验收（每次改完自查）

- 可点元素有 hover / active / disabled 三态，视觉可区分
- async 操作期间按钮禁用，且有 loading 反馈；重复点击不会重复提交
- 错误提示贴在出错的字段旁，不能只弹一个全局 toast
- Tab 键可走通全部交互元素，focus 环可见（不允许 `outline: none` 裸奔）
- 空列表、超长文本、接口失败三种状态都有兜底 UI

## 常见错误做法（不要这样改）

| 错误做法 | 后果 |
|---|---|
| 引入 Tailwind / GSAP / Google Fonts CDN | CSP 拦截，样式和脚本全不生效 |
| 新建 `control/static/theme.css` | 白名单外，404 |
| 把 `<style>` 换成外链 `<link href="theme.css">` | 404 |
| 用 `file://` 打开 index.html 截图 | 无 token，接口全 401，页面空白 |
| 让 AI 重写整个 `app.js` | 156KB 业务逻辑被砍，几十个功能失效 |
| 改 `resources\app\` 里的前端 | 打包后失效 |

## 项目结构速览

| 路径 | 作用 |
|---|---|
| `control\` | 控制面板：Python 后端 + 三文件前端 |
| `control\tests\` | 后端 unittest（13 个测试文件） |
| `control\shots\` | 面板截图，含 before/after |
| `dsh-plugins\` | 自研 Cordis 插件（pet / voice / relationship / 连接器） |
| `desktop\` | Electron 壳 |
| `breeze\`、`speaker\`、`stardew\`、`qq\` | 各服务与被控端 |
| `packaging\`、`dist\` | 打包配置与产物 |
| `backup\` | 手工备份，无 git 时的唯一回滚手段 |
| `tmp\` | 临时文件，可清理 |
