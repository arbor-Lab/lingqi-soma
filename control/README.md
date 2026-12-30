# CompanionBot

CompanionBot 是一个本地、开源的 AI companion bot 控制台：把 Breeze、发声桥、陪玩核心、QQ 通道、星露谷桥、QQ 守卫的**启停**、**参数调整**和**面板内终端**收拢到一个页面里，集中配置 bot 的人设、语音、游戏和 QQ 能力。

- 地址：`http://127.0.0.1:8123/`（只监听本机）
- 启动：双击根目录的 `start_control.cmd`，或无黑框的 `start_control.vbs`
- 关闭窗口不会退出面板，CompanionBot 会留在右下角托盘；双击托盘图标重新打开
- 不打开、不登录 QQ；不碰桌面 DSH（1097）
- 独立于 DSH 运行，可以管理陪玩核心自身
- 由面板启动或接管的进程都会挂到 Windows Job Object 上：**面板进程退出 / 崩溃 / 被结束，这些进程一并结束**

## 程序目录与数据目录

程序运行时**不往程序目录写任何东西**。用户的东西全在一个数据目录里，换机器时只需带走它：

| 位置 | 放什么 | 运行时可写 |
|---|---|---|
| 程序目录 | 面板代码、插件源码、星露谷脚本 | 否 |
| 数据目录 | `config.json`、`connector.json`、`qq.json` / `voice.json` / `brain.json`、`secrets.json`、人设、关系状态、模型选择、日志、缓存、备份、会话工作目录 | 是 |
| 外部目录 | DSH 的 profile 与会话（`~/.dsh`）、Steam 游戏目录、Ollama 模型 | 由各自的程序管理 |

数据目录按下面的顺序确定（`control/paths.py` 的 `bootstrap`）：

1. 环境变量 `COMPANIONBOT_DATA`；
2. 配置里的 `dataDir`（可以写 `${root}\data` 这类占位符）；
3. 程序目录旁有 `data\` 文件夹 → 便携模式（例如放在 U 盘上）；
4. 都没有 → `%APPDATA%\CompanionBot`。

配置文件优先从数据目录读，找不到再退回 `control\config.json`（仅限尚未迁移的旧布局）。
配置值里可以用 `${root}`、`${data}`、`${home}`、`${appdata}`、`${temp}`、`${env:NAME}` 这些占位符。
**源码里不写任何本机绝对路径**；解释器、Node、DSH CLI、游戏目录这些因机器而异的值都在数据目录的 `config.json` 里。

这套布局规则有五份实现，必须保持一致，改任何一份都要同步其余四份：

| 实现 | 给谁用 |
|---|---|
| `control/paths.py` | 面板与所有 Python 脚本（`Layout` / `bootstrap`） |
| `tools/cb_env.ps1` | 所有 PowerShell 脚本（`Get-CbSettings` / `Resolve-CbPath`；纯 ASCII，兼容 PowerShell 5.1） |
| `dsh-plugins/*/lib/locations.js` | dsh-pet、dsh-relationship、dsh-connector-qq、dsh-voice、dsh-connector-stardew 各一份相同副本 |
| `desktop/main.js` 里的 `dataDir()` | 桌面壳 |

### 从旧布局迁移

旧版本把配置和数据直接放在程序目录里。升级后先停掉所有服务，再执行：

```powershell
python control\migrate_to_data_dir.py            # 只列出要做的事，不动文件
python control\migrate_to_data_dir.py --apply    # 执行；重复执行是空操作
python control\migrate_to_data_dir.py --apply --portable     # 改为迁到程序目录旁的 data\（便携模式）
python control\migrate_to_data_dir.py --apply --dsh-command "<DSH 的 dsh.cmd>"
```

迁移脚本做的事：先写好并验证新配置，再搬人设、关系状态、密钥、日志、备份，最后把 DSH 的会话目录、
记忆文件和会话索引（含每个会话记录文件头里的工作目录）一起改到新的工作目录——**会话和记忆是按工作目录分库的，
只搬文件不改这些记录，她会「失忆」**。被改写的原文件都归档到 `<程序目录>\backup\migration-<时间>\`。
脚本需要 Python 3.14（改写会话记录用到标准库的 `compression.zstd`）。

## 页面

侧栏顶部：总览、模型接入、人格设定、语音能力、视觉能力、本地模型、数据管理、插件管理；侧栏底部：QQ、Stardew、抖音；终端在底部工具区。默认白色主题，侧栏顶部按钮可收起为 72px 图标栏，收起后底部仍保留真实 QQ / Stardew / 抖音图标。

| 页面 | 内容 |
|---|---|
| 总览 | 能力摘要（模型接入 / QQ / 语音 / 视觉 / 星露谷 / 抖音）、全部进程、告警、**显存预算可视化**（本地模型 / Breeze / 游戏 / 其他 / 空闲 + 自动游玩模式）、关系状态 |

「启动核心」启动 Breeze、发声桥、陪玩核心、QQ 通道和 QQ 守卫；星露谷不随核心启动，由星露谷页的「进入星露谷模式」单独启动。

| 模型接入 | **陪玩用哪个模型**：接口类型、API Key、接口地址、模型名（可从接口拉取列表）、推理强度、高级（上下文窗口 / 输出上限）、连接测试 |
| 人格设定 | 人设正文编辑 + 历史版本 |
| 语音能力 | 语音总开关、音色、概率、单句上限、语气提示、cfg_scale、试听 |
| 视觉能力 | API 视觉 / 本地 Ollama 视觉；接口、模型、Key、本地模型检测与真实图片测试 |
| QQ 连接 | QQ 自动预检/挂接/卸载/守卫/SnowLuma 启停 + QQ 参数 + **QQ 插件 / SnowLuma 运行时** |
| 抖音能力 | 网页版私信 / 原生作品卡片；开启/停止、收件人、轮询、自动回复、CDP、状态日志 |
| 星露谷能力 | 桥/游戏状态、快捷动作、进入星露谷模式、存档备份、SMAPI 终端 + **星露谷 Mods 管理** |
| 本地模型 | Ollama 运行时、版本/端点、已安装模型、显存驻留与卸载 |
| 数据管理 | 记忆条目查看/单条删除（先备份）、当前陪玩会话、DSH 会话元数据、QQ 消息库会话、全量数据备份 |
| 插件管理 | **Bot 插件**（dsh-pet / dsh-relationship / dsh-fish-memory / dsh-voice / dsh-local-router / dsh-connector-qq / dsh-connector-stardew / dsh-connector-douyin）|
| 终端与日志 | 面板内终端：陪玩核心 / Breeze / 发声桥 / SnowLuma / 星露谷桥 / SMAPI / QQ 守卫 / 控制台 / 存档备份，2 秒自动刷新 |

## 桌面壳（Electron）

`desktop/` 是 CompanionBot 的 Electron 壳，复用同一套 HTML 前端和 Python 后端；不再需要 Edge `--app`。

```powershell
cd desktop
npm install
npm start
```

也可以把 Electron 运行时解压到 `tools\electron\`，然后双击 `desktop\start.cmd` 或 `desktop\start.vbs`（无控制台）。

- 8123 已有面板时直接连接；端口空时 Electron 自己启动 `control/server.py`。
- 关闭窗口收进托盘；托盘可打开/退出；退出确认提供「只退出应用 / 一并退出」。只退出应用保留后端，一并退出调用 `/api/shutdown`。
- 依赖 Node.js + Electron；当前是开发壳，正式安装包还需要 PyInstaller 打包 Python sidecar。

## 启动流程与进度卡

- **启动核心**：按清单顺序启动 Breeze、发声桥、陪玩核心，然后启动 QQ 通道和 QQ 守卫；星露谷不在核心启动范围内。QQ 客户端仍是 external，由用户自己打开和登录。
- **QQ 挂接**：点一次「挂接（自动预检）」，后端先跑 qq_preflight.ps1，通过后立即 qq_attach.ps1；挂接已完成时按钮变灰，需先卸载。
- **进入星露谷模式**：不再弹二次确认，直接启动星露谷桥和游戏；QQ 对话保留，活动模式按互斥规则处理。
- **进度卡**：这些长任务显示在窗口右下角。运行中是带图标的小圆角方块；成功后变成绿色对勾并淡出；失败会展开保留，显示错误，点击卡片可关闭。进程控制台仍保持隐藏，错误文本由进度卡呈现。

## 抖音能力

抖音和 QQ、星露谷一样是独立能力页，但它是**插件拥有的浏览器通道**，不是面板托管的独立进程：

- 配置文件：数据目录的 douyin.json，页面和「插件管理 → dsh-connector-douyin → 配置」共用同一份。
- 参数：enabled / recipient / pollMs / autoReply / cdpUrl / watchMode；页面提供「开启抖音 / 停止抖音」按钮，直接调用陪玩核心的 /douyin/start|stop，不用重启整个核心。
- **刷抖音 / 看视频**：抖音页的「让她刷抖音」调用插件 browseFeed()，切回内置浏览器的推荐流并逐条下翻；看视频方式（auto / off）只决定问到视频时看不看画面；选 auto 时，本地还是 API 由「视觉能力」页决定。local-router 的 `describe()` 按 vision.json 的 mode 分派到 Ollama 或 API，Douyin 不需要知道线路。
- 浏览器：系统 Edge + Playwright；douyin-profile/ 保存登录态。cdpUrl 留空时优先接管桌面版「内置抖音」，没有内置页面时再启动专用 Edge；也可以点「打开内置抖音」。
- 修改参数后需要「重启陪玩核心」；开启/停止是运行时操作，直接控制插件浏览器通道。
- 状态来自陪玩核心 /health 的 douyin 服务：就绪 / 已登录 / 未登录 / 最近错误 / 收发计数；页面显示最近日志。
- 配置层：dsh-connector-douyin/plugin.config.json，面板会自动生成与能力页同字段的表单。

## 文本溢出

进程详情、能力卡、插件描述、KV 值等只在**文字实际超出显示框**时启用单行省略、`title` 完整提示和悬停横向滚动；没有溢出时不会显示多余 tooltip，也不会滚动。窗口 resize 后会重新判断。

## 启停与生命周期

```text
双击 start_control.cmd          # 启动面板 + 托盘 + 打开 Edge app 窗口
双击 start_control.vbs          # 同上，但无控制台黑框
powershell -File control\start_control.ps1 -NoOpen   # 只起服务和托盘，不开浏览器
control\stop_control.ps1        # 停止面板 + 全部面板托管进程
```

- **退出按钮**在侧栏底部：`退出应用`；托盘右键也有「退出 CompanionBot」。两者都会先查询 `/api/exit-info`，弹窗显示还有几个托管进程在运行。
- 确认框有两个动作：**只退出应用**关闭窗口/托盘，但保留后端和所有托管进程（下次打开会重新接管）；**一并退出**先停止全部托管进程和游戏，再关闭应用。
- **关闭窗口只会收进托盘**，不等于退出；需要退出时走上面的按钮/菜单。
- `stop_control.ps1` 走 `/api/shutdown`，语义等同「一并退出」；脚本会等面板真正下线后再返回。
- 如果面板进程被任务管理器结束、崩溃或强制关闭，Job Object 会兜底结束所有托管进程。

### 哪些进程会被托管

| 进程 | 是否托管 | 说明 |
|---|---|---|
| Breeze TTS | 是 | 面板启动或启动时接管 |
| 发声桥 | 是 | 同上 |
| 陪玩核心（DSH companion） | 是 | 停止只允许 `--profile companion`，不会碰桌面 DSH |
| SnowLuma | 是 | QQ 客户端本身不托管、不自动关闭 |
| 星露谷桥 | 是 | 停止前校验命令行 |
| QQ 守卫 | 是 | 停止前校验 lock PID |
| SMAPI / 游戏 | 默认是 | `adoptGame: true`；启动游戏/启动面板时接管 |
| QQ 客户端 | 否 | 手动登录，面板只读 |

启动时会把**已经在跑**的这些进程接管进面板的 Job（`adoptExisting: true`、`adoptGame: true`）。
如果某个进程因权限/其他 Job 约束接管失败，总览会给出「未纳入面板托管」提示；这时由独立的 watchdog 兜底（见下）。

> 当前如果在跑的是**别的会话/DSH 任务先启动**的陪玩核心、SnowLuma 或游戏，Windows 可能拒绝把它们并入面板 Job（页面显示「未托管」）。面板另起一个 `lifecycle_watchdog.py` 监视面板 PID：面板进程死掉（包括强杀/崩溃）后 2–3 秒内会显式停止这些服务并关闭游戏。正常点「一并退出」或 `stop_control.ps1` 也会停掉它们；只有 watchdog 也没起来/也被杀时，未托管进程才可能留下。

### Watchdog 兜底（未托管进程）

- 面板启动时在**数据目录**的 `control\` 下写 `lifecycle.json`（面板 PID、创建时间、随机 token），并启动独立的 `control/lifecycle_watchdog.py`。
- watchdog 每 1 秒检查面板 PID；面板消失后再等 `--grace`（默认 3 秒）确认，然后调用 `stop_all_for_exit()` 并关闭游戏/SMAPI。
- 新面板启动会写新的 lifecycle token；旧 watchdog 看到 token 变化会直接退出，避免误杀新面板刚启动的进程。
- 日志：数据目录的 `logs\lifecycle_watchdog.log`；锁：数据目录的 `control\lifecycle_watchdog.lock`。
- 当前 `未托管` 的陪玩核心、SnowLuma、游戏同样由 watchdog 兜底；Job 内的四个服务由 Job 兜底，双保险。
- 如果 watchdog 也被杀或启动失败，未托管进程在面板被强杀时可能留下；Job 内的进程仍会结束。

### 退出时的游戏风险

- **合并退出**（以及 `stop_control.ps1`）会停止由面板托管的 SMAPI/游戏；**未存档的进度会丢失**。
- **只退出应用**不会停止游戏或任何服务：后端、Job Object 和游戏继续运行，只是桌面窗口/托盘关闭；下次打开应用会自动接管现有后端。
- 确认框会明确列出当前托管进程数量和名称，并分别说明两种动作的影响。

## 参数生效方式

| 参数 | 存储 | 生效 |
|---|---|---|
| 人格正文 | 数据目录的 `persona.txt` | 保存后 `POST /reload-persona` 即时生效 |
| 语音开关/概率/单句上限/音色/语气提示/cfg_scale/免语音进程 | 数据目录的 `voice.json` | 保存后 `POST /reload-config` 即时生效 |
| 抑制进程 / TTS 地址 | 同上 | 同上 |
| 主人/小号 QQ、Token、群口令、dry-run、引用、分条间隔 | 同上 | 同上；小号变更时自动重启守卫 |
| 星露谷跟随/停留/农场/挖矿/钓鱼/自动战斗/模式 | MCP 工具 | 立即执行（要求游戏在跑且 `bridge_data` 新鲜） |
| 启动游戏 / 存档备份 | 现有脚本 | 后台任务，弹窗显示输出 |
| 接口类型 / API Key / 接口地址 / 模型名 / 推理强度 / 上下文窗口 / 输出上限 | 数据目录的 `model.json` 与 `secrets.json`（见下节） | 保存后自动重启陪玩核心；**换模型会开启新会话**（见下节） |

### 模型接入（用户自填 API）

陪玩不登录任何账号，用哪个模型完全由你在面板里填的 API 决定。这是唯一的配置入口。

| 接口类型 | 留空时的地址 | DSH 用的适配器 | 请求协议 |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `dsh-llm-deepseek-api-key`（路由 `deepseek-official`） | Messages：`POST <地址>/v1/messages`，密钥放 `x-api-key` |
| OpenAI 兼容 | `https://api.openai.com/v1` | `dsh-llm-pi-ai` 自定义路由 `companion` | Chat Completions：`POST <地址>/chat/completions`，`Authorization: Bearer` |
| Anthropic | `https://api.anthropic.com` | `dsh-llm-pi-ai` 的 `anthropic` 路由 | Messages，同 DeepSeek |

- **密钥只存在数据目录的 `secrets.json`**（键 `MODEL_API_KEY`）。接口从不返回它，页面每次加载都是空的，“留空”表示沿用已保存的密钥。它不会写进任何 DSH 配置文件、profile 或日志。
- **怎么到达宿主**：`start_pet.ps1` 启动时把它放进环境变量 `COMPANIONBOT_MODEL_API_KEY`，启动后立刻从自己的环境里移除；覆盖层里只写变量名（`apiKeyEnv`），由 DSH 自己解析。
- **“测试连接”发的就是宿主会发的那个请求**（同一个地址、同一种协议、同一个密钥头），所以测试通过等于陪玩能回话。
- **推理强度的可选项随接口类型变化**：DeepSeek 的适配器只认 `关闭 / 低 / 高 / 最大`，另外两类是 `关闭 / 最低 / 低 / 中 / 高`。
- **换模型会开启新会话**。DSH 把会话开始时用的模型记在会话上，之后一直沿用，改默认值只影响新会话（实测：旧会话续接时连显式指定都盖不掉，会报 `UNKNOWN_MODEL`）。所以插件把当前会话用的模型记在 `<数据目录>\pet\session-model.json`，发现变了就开新会话。长期记忆在 fish-memory 里，不受影响；丢的只是那一段对话的上下文。从旧版本升级上来时没有这份记录，第一次对话同样会开新会话。
- **没配置时不回复**。`model.json` 不存在就是“未配置”：陪玩核心能启动，`/health` 报 `modelReady=false`，收到的消息记一条 `turn 失败: 尚未配置模型…`，不会退回到 DSH 自带的出厂默认（那是一条读 `DEEPSEEK_API_KEY` 的官方路由，对普通用户等于必然失败）。
- 模型或密钥有变化时总览会告警：模型未配置、缺少 API Key、陪玩核心还在用旧模型（改了配置但没重启）。
- DSH 自带网页界面（1120）里也有一个模型页，**不是本产品的配置入口**：在那里存的密钥不会被陪玩使用，面板也不会显示。

接口：`GET /api/model`（当前配置、是否已有密钥、宿主正在用的模型）；`PUT /api/model`（`{model, apiKey?, clearKey?}`，保存后宿主在运行则自动排一次重启）；`POST /api/model/list`（`{kind, baseUrl?, apiKey?}` 拉取模型列表）；`POST /api/model/test`（`{kind, baseUrl?, model, apiKey?}`，`apiKey` 留空用已存的）。

配置写入前会备份到 数据目录的 `backup/control/`（每类保留 30 份），并在页面上提供历史版本还原。文件被外部修改时保存会返回 409，避免覆盖。

### 连接器清单（`connector.json`）

面板里每个服务卡（Breeze、发声桥、陪玩核心、SnowLuma、星露谷桥、QQ 守卫、QQ 客户端、本地模型 Ollama）都来自一份清单，**不是源码里的硬编码表**。清单在数据目录：`%APPDATA%\CompanionBot\connector.json`（便携模式则是 `data\connector.json`），首次打开面板时由程序自带的默认清单写出。

- 字段含义与占位符见 `docs/TODO.md` 的 2.7 节；代码在 `control/connector_manifest.py`，`control/services.py` 全部按清单工作。
- **增删一个连接器不用改 `control/` 任何文件**：把条目写进 `connector.json`（或手改端口、启动脚本、健康检查、日志路径），点服务卡上方的「重载清单」，或重启面板即可。
- **停用 / 启用**：服务卡上的按钮（`POST /api/connectors/toggle`）只改清单里的 `enabled`；停用后不启动、不参与「启动核心」、卡片上的启动/停止按钮变灰。`external: true` 的服务（QQ 客户端）面板不接管，拒绝启停。
- 端口：清单里每个服务声明 `ports[{key, default}]`，实际值从 `config.json` 的 `ports.<key>` 读，缺省用默认值。改端口只改配置，启动命令与健康检查里的 `{key}` 占位符会自动跟着变。
- 依赖：`requires` 里写的服务没起来时不允许启动（例如陪玩核心要 Breeze + 发声桥）。停用某个依赖会让依赖它的服务一起变成不可启动。
- 本地模型（Ollama）也是清单里的一条 `external: true`：面板只检测 `/api/tags` 与显存驻留，**不替你启停 Ollama**；Ollama 没装时卡片显示红色但不阻塞任何事。规划能力在插件 `dsh-local-router` 里，`brain.json` 的 `local.enabled` 默认 `false`，打开后才接管“本地优先”决策。
- 插件启停：插件页每行的「停用/启用」调 `POST /api/plugins/toggle`，实际执行的是 `dsh plugin --profile <profile> add|remove`（面板只是它的图形化包装，不自造机制）。**改完要重启陪玩核心才生效**，面板会提示。

## 终端

- 所有日志都在面板内查看：Breeze、发声桥、陪玩核心、SnowLuma、星露谷桥、SMAPI、QQ 守卫、控制台、存档备份。
- SMAPI 控制台窗口已隐藏（`deploy_and_launch.ps1` 加 `-WindowStyle Hidden`），输出进 `logs/stardew_smapi.out.log`，在「终端与日志 → SMAPI」里看。
- Breeze/发声桥/陪玩核心/SnowLuma 本来就用隐藏窗口启动；面板终端显示它们的日志。
- 总览的每张服务卡、星露谷页面的「SMAPI 终端」按钮会直接跳到对应终端标签。
- 终端默认 2 秒自动刷新；可以关掉自动刷新或切换错误日志（`_err`）。

## 安全边界

- **不自动打开/登录 QQ**。QQ 面板做只读预检、挂接和卸载；挂接按钮会**先自动预检再挂接**，不再需要先单独点预检。
- 挂接仍走现有的 `tools/qq_preflight.ps1` → `tools/qq_attach.ps1`，脚本内部会复核 UIN，不符立即 unload。
- 停止服务前必须通过命令行校验；端口被未识别进程占用时**整个停止动作中止**，不会误杀。
- 陪玩核心停止只允许 `--profile companion`；桌面 DSH（1097）不在候选范围内。
- 正常操作不提供「杀游戏」按钮；只有退出面板时才关闭 SMAPI/游戏，且有明确确认和损失提示。
- 停止 SnowLuma 单独确认，且不会关闭 QQ 客户端；重新挂接需要再做一次。
- `dry-run` 打开时只写日志、不发 QQ；页面顶部有提示。
- 面板只绑定 `127.0.0.1`，所有 API（除 `/api/ping`）需要会话 token；`index.html` 中注入 token。
- 模型 API Key 只存数据目录的 `secrets.json`，只经环境变量交给宿主，任何接口都不回显；“测试连接”直接从面板进程发到你填的地址，不经过第三方。
- Job Object 由面板进程持有；面板进程退出时操作系统关闭句柄，成员进程被一并结束。

## 插件配置（统一 schema）

「插件管理」页里每个插件行的**配置**按钮由一份清单驱动，不再需要为每个插件手写面板代码：

- 插件可在包根放 `plugin.config.json`（和 `package.json` 同级）；第三方插件也可以把清单放在 `control/plugin-configs/<名字>.plugin-config.json`。
- 清单声明字段（`fields`：`number/integer/boolean/string/textarea/select/stringlist`，可带 `min/max/step/unit/group/description`）、JSON 存储位置（`store.path`，`~` 表示用户目录，`store.root` 表示要写哪个子对象）以及可选的热重载地址（`reload.url`）。
- 面板读取清单后自动生成表单；保存时只写入清单声明的字段，文件里其它内容原样保留，写入前备份到 数据目录的 `backup/plugin-config/<时间戳>/`。
- `store.mirror` 可以附带同步到同格式的其它 JSON（例如 fish-memory 每个工作区各自的 policy），只在对应文件里已经有该 `root` 对象时才写。
- 字段带 `secret: true` 时不会把已保存的值回显，留空表示不改。
- `reload` 会在保存后 POST 一次（例如 dsh-pet 的 `/reload-config`）；失败只提示，不影响已经写入的值。

当前接入：

| 插件 | 清单 | 说明 |
|---|---|---|
| `dsh-fish-memory` | `control/plugin-configs/dsh-fish-memory.plugin-config.json` | 半衰期、注入条数/字数、门槛、重复窗口等 13 项；写入 `~/.dsh/fish-memory-config.json` 的 `policy` 并同步各工作区。四项权重必须合计 100%，面板不做自动配平，所以未开放 |
| `dsh-pet` | QQ 页 | QQ/语音参数在 QQ 页编辑（数据目录的 `qq.json` / `voice.json`；OneBot token 在 `secrets.json`），插件行放的是跳转入口 |
| 新插件 | 复制 `control/plugin-configs/_template.plugin-config.json` | 模板文件以下划线开头，不会被当成线上清单 |

新增插件时优先声明 `plugin.config.json`；面板只按清单读写，不会去猜配置结构。旧的 `extensions/<name>/routes.py` 写法仍然可以继续用于复杂页面（日志、图表等），但简单的可调参数不需要再写前后端代码。

## 目录

```text
control/
  paths.py              程序目录 / 数据目录 / 占位符解析（布局规则的唯一 Python 实现）
  dsh_patch.py          启动陪玩核心前生成 DSH 的 --patch 覆盖层（星露谷 MCP 等机器相关条目）
  model_config.py       模型接入：model.json / secrets.json 读写、校验、覆盖层补丁、拉取模型列表、连接测试
  migrate_to_data_dir.py  把旧布局（数据放在程序目录）迁到数据目录
  server.py             HTTP 服务、路由、鉴权、静态文件、退出停服序列
  jobs.py               后台任务
  services.py           进程注册表 + 启停 + health + 托管接管
  winjob.py             Windows Job Object（KILL_ON_JOB_CLOSE）
  lifecycle_watchdog.py 面板死亡兜底：监视 PID，停服/关游戏
  plugin_status.py      Bot 插件 / SnowLuma / 星露谷 Mods 扫描与 Mod 切换
  plugin_config.py      插件配置清单发现、schema 校验、JSON 读写与备份
  plugin-configs/       插件配置清单（dsh-fish-memory 等）与 _template 模板
  settings_store.py     人设/陪玩配置读写、校验、备份、mtime 锁
  qq_status.py          SnowLuma / OneBot / QQ / 守卫 / 一致性
  stardew_status.py     桥 / 游戏 / bridge_data / 工具 / 启动 / 备份 / SMAPI 托管
  logs_api.py           日志白名单尾部
  winproc.py            tasklist 快速枚举 QQ 进程
  static/               index.html / app.js / styles.css
  assets/               companionbot.ico / companionbot.png
  tray.ps1              右下角托盘：重开窗口 / 打开终端 / 退出 CompanionBot
  tests/                单元测试与 smoke_api.py
  start_control.ps1 / stop_control.ps1
  requirements.txt      面板唯一的第三方依赖（psutil）
```

数据目录（默认 `%APPDATA%\CompanionBot`）：

```text
config.json          面板端口、解释器路径、游戏目录、端口表、托管开关、dataDir
qq.json              主人 / 小号 QQ、OneBot 地址、群口令、发送节奏
voice.json           语音开关 / 概率 / 音色 / 语气提示
brain.json           本地大脑（阶段 4 独立成模块）
secrets.json         OneBot token、模型 API Key
connector.json       面板的服务清单（端口、启停命令、健康检查）
model.json           陪玩用哪个模型：接口类型、模型名、可选的地址 / 推理强度 / 上下文窗口 / 输出上限（没有这个文件 = 未配置）
secrets.json         API Key（键 MODEL_API_KEY），只由面板写，不回显
persona.txt          人设正文（另有 persona_full.txt 备查）
pet\                 关系档位与好感度状态、当前会话所用的模型（session-model.json）
qq\                  SnowLuma / OneBot 的凭据文件
logs\                全部日志
backup\              配置的历史版本与全量数据备份
cache\ voice\        运行期缓存与合成出的语音
workspace\           陪玩 agent 的会话工作目录
dsh\patch.json       每次启动陪玩核心前生成的 DSH 覆盖层
control\             面板自己的运行时文件（会话 token、lifecycle、runtime.json、watchdog 锁）
```

`config.json` 里的四个生命周期开关：

```json
"adoptExisting": true,
"adoptGame": true,
"stopServicesOnExit": true,
"watchdog": true
```

- `adoptExisting`：启动面板时接管已经在跑的服务进程。
- `adoptGame`：启动面板时接管正在跑的 SMAPI/游戏。
- `stopServicesOnExit`：退出面板时显式停服/关游戏（调试可设 `false`）。
- `watchdog`：启动独立的 lifecycle watchdog（默认 `true`）。

## 开源与扩展

CompanionBot 的界面是单页静态 HTML/CSS/JS，没有前端构建依赖；本地后端是 Python 标准库 HTTP 服务。当前按「基础底座 + 插件」组织，划分参考 AstrBot 管理面板的「插件 / 可视化配置 / 日志」思路：

- **能力页面**：人格、语音、QQ、星露谷各自独立；QQ 插件在 QQ 页，星露谷 Mods 在星露谷页。
- **Bot 插件**：读取 DSH profile、本地 `dsh-plugins/` 和 profile 依赖（当前包括 `dsh-pet`、`dsh-relationship`、`dsh-fish-memory`、`dsh-connector-qq`、`dsh-voice`、`dsh-connector-stardew`、`dsh-connector-douyin`、`dsh-local-router`）；关系插件的分数/心情会直接显示。每行可以「停用/启用」，实际改的是 profile 的 bundle 列表（`dsh plugin add|remove`），重启陪玩核心后生效。
- **数据管理**：记忆来自 .dsh/fish-memory，会话来自 pet-state、DSH 会话元数据和 QQ 消息库；会话只读，避免破坏正在进行的对话。
- **本地模型**：Ollama 自动检测（版本、端点、模型、显存驻留），在侧栏「本地模型」页统一管理。
- **视觉能力**（侧栏「视觉能力」页）：API 视觉支持 OpenAI 兼容 / Anthropic，Key 存 `secrets.json` 的 `VISION_API_KEY`；本地视觉走 Ollama，配置写入 `brain.json → local.vision*`，与文字模型共用显存并由 local-router 互斥。页面可拉取 Ollama 模型列表并用真实测试图验证。抖音看视频时读取同一份 `vision.json` 的 mode，选择本地或 API。
- **显存预算**：总览把 nvidia-smi 总占用拆成「本地模型 / Breeze / 星露谷 / 其他 / 空闲」，叠加**自动游玩模式**、3GB 空闲目标与 Ollama 驻留信息；Breeze/游戏为实测估算，nvidia-smi 不提供单进程显存。
- **活动模式**：启动默认只做 QQ 对话；在星露谷页点「进入星露谷模式」才启动桥和游戏，QQ 对话保留；娱乐能力互斥，后续新增的娱乐能力沿用这一套。游玩模式不再手动开关，星露谷运行即自动进入并声明；如果启动面板时游戏已经在跑，会接管为星露谷模式并声明。

插件管理相关接口：`GET /api/plugins` 返回本地扫描结果（Bot / QQ / Mods）；`GET /api/plugins/config` 返回各插件的配置清单、schema 和当前值；`POST /api/plugins/config` 接收 `{id, values}` 写入清单声明的 JSON 并备份；`POST /api/plugins/stardew/toggle` 接收 `{folder, enabled, confirm:"TOGGLE"}`，游戏运行中会拒绝；`POST /api/open-folder` 支持 `bot_plugins / snowluma / stardew_mods / stardew_mods_disabled / dsh_profile / ollama`；`GET /api/localmodels` 和 `POST /api/localmodels/unload` 管理 Ollama 模型。总览的 `/api/overview` 额外返回 `gpu.utilization / gpu.tempC`、`ollama` 和 `activity` 快照。

| 能力 | 入口与配置 |
|---|---|
| 人格 | 数据目录的 `persona.txt`，保存后 `/reload-persona` |
| 语音 | 数据目录的 `voice.json` + Breeze / 发声桥 |
| QQ | SnowLuma / OneBot / 守卫 / `qq_status.py` |
| 游戏 | Stardew MCP / `stardew_status.py` |

简单的可调参数优先用 `plugin.config.json`（见上节，面板自动生成表单）；需要日志、图表或复杂交互时再按下面的模块约定写代码：

1. 在 `services.py` 注册进程（端口、命令行标记、health、启停），或在独立 `*_status.py` 里提供状态和配置 API。
2. 在 `server.py` 增加只读/写入路由，并沿用会话 token 和 mtime 备份保护。
3. 在 `static/index.html` 加一个页面 section，在 `static/app.js` 的 `PAGE_META` 和事件绑定里注册导航；样式复用 `.panel / .field / .btn`。
4. 如果需要长期运行的新进程，交给 `Services` 启动，让它进入 Job Object 和 watchdog 的保护范围。

插件目录/自动发现目前还没有定版；可调参数已经可以通过 `plugin.config.json` 自动生成表单，复杂能力仍先做成独立模块。扩展时不要绕过停止校验、token 鉴权和 `stop_control.ps1` 的生命周期。

## 自检

```powershell
# 单元测试：逐个运行，全部是纯逻辑或在临时目录里跑
python control\tests\test_paths.py
python control\tests\test_dsh_patch.py
python control\tests\test_model_config.py
python control\tests\test_migrate_to_data_dir.py
python control\tests\test_control.py
python control\tests\test_winjob.py
python control\tests\test_lifecycle_watchdog.py
python control\tests\test_plugins.py
python control\tests\test_plugin_config.py
python control\tests\test_settings_store.py
python control\tests\test_stardew_adopt.py

# 面板已启动时的只读冒烟
python control\tests\smoke_api.py
```

## 常见问题

**8123 被占用**：面板启动失败，数据目录的 `logs\control.log` 会写原因。先 `netstat -ano | findstr 8123` 看占用；改数据目录 `config.json` 的 `panel.port` 后重启。

**陪玩核心起来了但不回话**：先看 `GET http://127.0.0.1:6710/health`。
- `modelReady` 为 `false`：还没配置模型，或模型文件无法识别。到「模型接入」填好 API Key 和模型，保存后会自动重启陪玩核心。
- `personaReady` 为 `false`：数据目录里没有 `persona.txt` 或它是空的。到「人格设定」写好人设即可（插件不会退回到任何默认人设）。
- 两者都为 `true`：到「模型接入」点“测试连接”，再在终端里看陪玩核心的错误输出；密钥失效、余额不足、模型名不对都会在那里写明服务端的原话。

**换了模型之后她不记得刚才聊的**：这是设计行为。DSH 把模型记在会话上，换模型必须开新会话；长期记忆不受影响，丢的只是换之前那一段对话。

**面板说陪玩核心是旧插件**：`/health` 没有 `voice` 字段。到总览重启一次陪玩核心，加载新版 `dsh-pet`。

**语音试听没声音**：先确认 Breeze 8080 和发声桥 8090 在线；Breeze 首次加载模型需要 10–20 秒。

**QQ 预检 REFUSE**：说明当前 QQ 不是「恰好一个小号实例」。不要强行挂接；按提示关掉多余实例、登录小号后重试。

**停止 SnowLuma 后**：QQ 客户端还在，但 OneBot 下线；重新在 SnowLuma WebUI 或面板里挂接。

**启动游戏前**：Breeze 常驻占显存；页面会提示。可以在总览先停 Breeze，再启动游戏。

**退出面板后什么都没了**：这是「一并退出」的设计行为。面板托管 Breeze/发声桥/陪玩核心/SnowLuma/星露谷桥/QQ 守卫，并默认托管 SMAPI/游戏。若只想关闭界面、继续让服务在后台跑，请选「只退出应用」；下次打开会自动接管。

**某个进程显示「未托管」**：它可能是在别的 Job 里、或权限不足，面板 Job 接管失败。`lifecycle_watchdog.py` 会在面板进程死亡后兜底停掉它和游戏；如果 watchdog 也失败，未托管进程在强杀面板时可能留下。重启该服务可让它被面板启动并加入 Job。

**面板不自动启动**：按之前的决定，没有做开机自启；每次开机仍需手动启动面板（或继续用 `start_all.ps1`，面板启动后会接管这些进程）。

## 已知限制

- 星露谷的 `AlwaysOnServer` / mod 配置表单本期不做（需要重启游戏，风险高）。
- 星露谷的「AI 主动进游戏搭话」（阶段二）由 dsh-pet 的 game 模块负责，本面板只做手动状态/快捷动作。
- 模型接入只用本机的假端点做过端到端验证（三种类型的覆盖层组合都经 DSH 校验，DeepSeek 与 OpenAI 兼容两条路径跑过真实请求）。**尚未用真实密钥对接 DeepSeek / OpenAI / Anthropic 官方服务，Anthropic 路径没有跑过宿主请求**；官方服务的报错文案可能和面板的归类不完全对应。
- QQ/SnowLuma 的破坏性停止/启动没有在真机上做验收（避免中断当前挂接）；代码路径与其它服务一致。
- 不做远程访问、多用户鉴权、开机自启。
