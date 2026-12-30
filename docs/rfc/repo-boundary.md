# M-1 仓库边界清单（CompanionBot 开源化盘点）

| 字段 | 内容 |
| --- | --- |
| 状态 | Draft（待评审确认） |
| 日期 | 2026-12-29 |
| 依据 | RFC-0001 v2（第 2.4、13、14 节）、ADR-0001（方案 A：自建 Node/TS 核心，剥离 `@deepseek-ai/dsh`） |
| 范围 | 仅盘点与分类，**不执行任何移动、删除或改名** |

分类枚举固定为六类：**开源核心** / **插件** / **示例内容** / **私有数据** / **第三方发行包** / **待定**。
处理建议固定为四类：**保留** / **移出** / **改示例** / **补许可证核对**（可组合说明）。

---

## 1. 仓库根目录与主要目录总览

| 路径 | 分类 | 分类理由 | 处理建议 |
| --- | --- | --- | --- |
| `control/` | 开源核心（过渡期控制面） | 含 `server.py`、前端 `static/`（`index.html`、`app.js`、`styles.css`、`memory-graph.js`）、`connector_manifest.py`、`plugin_config.py`、`extensions_registry.py`、`data_backup.py`、`tests/` 等。按 ADR-0001 在迁移期承担控制台界面与进程托管职责，但当前混入了 QQ/抖音/星露谷/表情包专属路由（`qq_status.py`、`douyin_status.py`、`stardew_status.py`、`stickers_admin.py`）与 DSH 补丁（`dsh_patch.py`）。 | **保留**（M1–M3 逐步拆出插件专属路由/状态模块与 `dsh_patch.py`，仅留通用宿主与声明式配置/托管能力）；`control/config.example.json` 保留为模板，`control/shots/` 已在 `.gitignore` 中保持不入库。 |
| `desktop/` | 开源核心（桌面壳） | Electron 桌面壳（`main.js`、`preload.js`、`package.json`）。但当前 `main.js` L75–96 硬编码了抖音内嵌 `WebContentsView` 与 CDP 9555，属于渠道专属耦合。 | **保留**（M3 剥离硬编码抖音视图，改为按 RFC §12.2 通用定制面板容器）；**补许可证核对**（Electron / electron-builder）。 |
| `docs/` | 开源核心（文档） | 含项目规格与架构文档（`docs/rfc/`、`docs/companionbot-overview-spec.md`、`docs/superpowers/`）。需注意排查文档中是否残留个人昵称、路径或账号信息。 | **保留**（M4 发布前做隐私脱敏扫描）。 |
| `examples/` | 示例内容 | M0 起新增的官方最小插件示例（如 `examples/channel-stdio/`），用于验证契约与给插件作者参考。 | **保留**。 |
| `qq/`（含 `qq/SnowLuma/`） | 第三方发行包 | 内含 QQ OneBot v11 第三方运行时发行包 `SnowLuma`（含独立 `node.exe`、SQLite 数据与登录态），属于非官方平台接入实现；RFC §2.4 明确核心不得内置第三方平台登录与逆向协议。已在 `.gitignore` 忽略 `/qq/SnowLuma/`。 | **移出**（永不进入开源核心仓库；如社区需要，由第三方独立以渠道插件文档指引用户自装）；**补许可证核对**（若在外部文档引用）。 |
| `breeze/` | 第三方发行包 | 内含 `breeze-tts-2-v0.1.7-windows-x64-vulkan` 预编译二进制引擎。体积大且为第三方闭源/独立许可证发行物，已在 `.gitignore` 忽略。 | **移出**（通过外部下载脚本或语音插件文档引导用户按需安装）；**补许可证核对**。 |
| `models/` | 第三方发行包 | 内含模型权重与音色文件（如 `breeze-tts-2-q8_0.gguf`、`voices/`）。体积巨大且模型权重受各自模型协议约束，已在 `.gitignore` 忽略。 | **移出**（开源仓不得包含模型权重，改由文档说明下载源）；**补许可证核对**。 |
| `speaker/` | 插件（语音输出桥） | 内含 `say_server.py`，负责将 TTS 音频输出到本机扬声器或转码供渠道发语音条。属于语音执行端而非核心运行时。 | **移出**（M2/M3 随语音插件独立，作为语音插件的托管进程或内置示例插件）；**补许可证核对**（核对音频/转码依赖）。 |
| `stardew/` | 插件（游戏陪玩桥） | 内含 `mcp_bridge.py`、`src/`（含 `StardewValley-MCP-main`）、`server_mods/`、`deploy_and_launch.ps1`、`restart_game.ps1` 等星露谷专属脚本与 Mod 桥接代码。RFC §1 明确具体游戏必须是插件。 | **移出**（独立为 `stardew` 外部插件仓库或 `plugins/` 可选包；`server_mods/` 属第三方/构建物已在 `.gitignore` 忽略）；**补许可证核对**（重点核对 `stardew/src/StardewValley-MCP-main` 上游许可证）。 |
| `dist/` | 第三方发行包 / 构建产物 | Electron/PyInstaller 打包输出（`CompanionBot/`、`installer/`），已在 `.gitignore` 忽略。 | **移出**（永不入库，由 M4 CI 自动构建发布）。 |
| `packaging/` | 开源核心（构建脚本） | 含 `build_backend.ps1`、`build_portable.ps1`、`README.md`、`test-backend*.cmd`。其中 `packaging/build/`、`packaging/dist/`、`packaging/program/`、`packaging/companionbot-backend.spec` 为产物（已忽略）。 | **保留**（仅保留构建脚本，剥离其中的 `SnowLuma` / `breeze` / `dsh` 硬编码打包项）。 |
| `tests/` | 开源核心（测试与验证脚本） | 含 `tests/behavior/`（含 `baseline.last.json`）及若干手工集成验证脚本（`pet_channel_test.ps1`、`stardew_control_test*.ps1`、`local_planner_test.mjs`、`ob_check.ps1`、`sl_status.ps1`、`qwen_tool_test*.ps1`、`voice_analyze.py` 等）。部分脚本硬编码了 QQ/Stardew/DSH 路径或个人行为基线。 | **待定**（需区分：通用行为/契约测试**保留**，渠道/游戏专属测试随插件**移出**，含个人测试数据的基线**改示例**；待 M1 新核心建立后逐一清理）。 |
| `tools/` | 混合（开源核心脚本 + 第三方发行包 + 插件工具） | 含通用环境脚本（`cb_env.ps1`）、QQ 专属脚本（`qq_attach.ps1`、`qq_preflight.ps1`、`qq_uin_guard.ps1`、`qq_harden_snowluma.ps1`、`onebot_load.ps1`、`snowluma_auth.ps1`）、DSH/Pet 脚本（`pet_health.ps1`、`pet_profile_setup.ps1`、`pet_reset.ps1`）、星露谷脚本（`sd.ps1`、`backup_save.ps1`、`xnb_dump.py`）、语音脚本（`register_voices.ps1`）以及第三方二进制工具（`dotnet6/`、`electron/`、`ffmpeg/`、`smapi/`、`rcedit-x64.exe`、`exe-icon-check.png`）。 | 拆分处理：`dotnet6/`、`electron/`、`ffmpeg/`、`smapi/`、`rcedit-x64.exe` 归**第三方发行包**→**移出**（多数已 `.gitignore`，注意 `rcedit-x64.exe` 与 `exe-icon-check.png` 目前未忽略需移出）；QQ/Stardew/Voice 专属脚本归**插件**→**移出**；`pet_*` 归 DSH 遗留→M1 后**移出**；通用脚本→**保留**。 |
| `backup/` | 私有数据 | 手工代码与数据备份目录，内含 `data-persona-20261206/`、`personas-20261225.json` 等个人人格与历史快照，已在 `.gitignore` 忽略。 | **移出**（永不进入开源仓库，仅留本机）。 |
| `tmp/` | 私有数据 / 临时工作区 | 临时草案、评审文档、任务书与中间输出（如 `rfc-0001*.md`、`adr-0001.md`），已在 `.gitignore` 忽略。 | **移出**（定稿文档迁入 `docs/rfc/` 后，`tmp/` 不入库）。 |
| `.agents/` | 私有数据 / 本地开发工具配置 | 本地 AI 代理技能配置（已 `.gitignore`）。 | **移出**（不入开源库）。 |
| `.pnpm-store/` | 第三方发行包 / 缓存 | pnpm 本地包缓存（已 `.gitignore`）。 | **移出**（不入开源库）。 |
| 根目录启动脚本（`start_all.ps1`、`start_breeze.ps1`、`start_control.cmd`、`start_control.vbs`、`start_pet.ps1`） | 开源核心（过渡期脚本） | 串联启动控制面、Breeze、Speaker 与 DSH Pet。`start_breeze.ps1` 与 `start_pet.ps1` 强耦合具体引擎与 DSH。 | **保留**（过渡期）；M1/M4 替换为新核心启动入口，具体引擎启动脚本迁出。 |
| `AGENTS.md` | 开源核心（协作约束） | 项目开发规范与前端约束文档。 | **保留**（M1–M4 随架构演进同步更新）。 |
| `index.js`（根目录空文件） | 待定 | 根目录 0 字节空文件，无实际引用痕迹。 | **待定**（需仓库维护者确认是否历史残留，若无用则在 M4 清理）。 |
| `LICENSE` | 开源核心（法律文件） | 当前 git 工作区处于已删除状态（既有脏状态，本任务不触碰）。 | **待定**（需项目负责人按 RFC §14.1 在 MIT / Apache-2.0 中拍板定版，M4 补齐）。 |

---

## 2. 人格与个人数据盘点

| 路径 / 位置 | 分类 | 分类理由 | 处理建议 |
| --- | --- | --- | --- |
| `<data>/persona.txt`、`<data>/persona_examples.txt`、`<data>/personas.json` | 私有数据 | 用户自写的人格设定、聊天示例与多人格配置（运行时位于 `%APPDATA%\CompanionBot` 或便携 `data/` 目录）。 | **移出 / 改示例**（个人人格严禁入库；M4 提供 1–2 份虚构的开源示例人格包放入 `examples/personas/`）。 |
| `<data>/secrets.json`、`<data>/control/.session-token` | 私有数据 | 模型 API Key、Vision Key、Voice Key、OneBot Token 与会话令牌（已 `.gitignore`）。 | **移出**（永不入库）。 |
| `<data>/model.json`、`qq.json`、`douyin.json`、`voice.json`、`brain.json`、`vision.json`、`connector.json`、`extensions.json`、`dashboard.json`、`ui-prefs.json` | 私有数据 | 本机运行配置、账号/好友 UID、自定义服务路径与面板偏好。 | **移出 / 改示例**（仅保留无隐私字段的 `*.example.json` 模板）。 |
| `<data>/pet/`（`pet-state.json`、`relationship.json`、`relationship-profile.json`、`panel-chat.json`、`play-mode.json`） | 私有数据 | 会话状态、个人好感度记录与互动经历。 | **移出**（永不入库）。 |
| `<data>/stickers/` 与 `<data>/douyin-profile/` | 私有数据 | 个人收藏/偷图表情包库（可能涉及第三方版权素材）与浏览器登录态 Cookie。 | **移出**（永不入库；如示例需要，仅放少量明确 CC0/自制示例图）。 |
| `~/.dsh/fish-memory/`、`~/.dsh/fish-memory-config.json`、`~/.dsh/storages/session_projcache/` | 私有数据 | 长期记忆条目与历史聊天会话记录（由 `control/data_admin.py` 读取）。 | **移出**（永不入库；M1 自建记忆存储后提供数据迁移脚本）。 |

---

## 3. DSH 相关依赖与 `dsh-plugins/` 去留归类

依据 ADR-0001（方案 A：自建 Node/TS 核心，剥离 `@deepseek-ai/dsh`），所有 DSH 宿主耦合项在 M1–M3 期间逐步退役或按新契约重写：

| 路径 / 依赖 | 分类 | 分类理由 | 处理建议 |
| --- | --- | --- | --- |
| `@deepseek-ai/dsh`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-mcp-client`、`dsh-llm-deepseek-api-key`、`dsh-llm-pi-ai` | 第三方发行包（上游运行时依赖） | 上游 DeepSeek Harness / Cordis 宿主及内置适配器（被 `control/dsh_patch.py`、`control/model_config.py`、`dsh-relationship/package.json` 引用）。按 ADR-0001 彻底剥离。 | **移出**（M1 用自建 Node/TS 核心 + 标准 OpenAI 兼容协议 + 标准 MCP SDK 替代）；**补许可证核对**（在过渡期确认是否允许随开发文档引用）。 |
| `dsh-fish-memory`（DSH profile npm 插件）+ `control/plugin-configs/dsh-fish-memory.plugin-config.json` | 待定（第三方插件 / 需替代） | 当前作为 DSH profile 依赖提供长期记忆检索与衰减，核心不拥有其源码。按 RFC §12.2 记忆最小接口需由自研核心或独立开源记忆插件承接。 | **待定**（需架构负责人拍板：M1 是直接自研轻量开源记忆实现替换 `dsh-fish-memory`，还是确认 `dsh-fish-memory` 开源许可证后做适配器）；**补许可证核对**。 |
| `dsh-plugins/dsh-pet/` | 开源核心（M1 重写源） | 现网实际的核心运行时（人格、会话、防抖、回复队列、人性化拆分 `humanize.js`、工具策略 `tool_policy.js`、控制 HTTP 6710），但强耦合 Cordis 生命周期，且内部混入了表情包逻辑（`stickers.js`、`sticker_filter.js`）。 | **保留并拆解**（M1 将核心逻辑迁移重写至自建 Node/TS 核心，剥离 Cordis 依赖；表情包逻辑拆出为独立插件；迁移完成后原目录退役）。 |
| `dsh-plugins/dsh-local-router/` | 开源核心（M1 吸收） / 插件 | 含本地文本规划（`planner.js`）、单卡显存互斥仲裁（`models.mjs` `ModelArbiter`）与视觉路由（`vision.mjs`、`vision-api.mjs`）。按 RFC §5.2 第 7 项与 §12.1，算力仲裁与角色路由归入核心，具体模型引擎（Ollama/API）作为 Provider 插件。 | **保留并拆解**（M1 将 `ModelArbiter` 与路由策略迁入核心；Ollama/Vision 适配改为 Provider 插件）。 |
| `dsh-plugins/dsh-relationship/` | 插件 | 好感度与关系状态机（L1–L5、衰减、4 个工具、动态 Prompt 注入）。RFC §12 第 4 项明确关系层做成可选插件，经 `context-provider` + `action` 接入。 | **保留并迁移**（M2 候选试金石：去掉 `@deepseek-ai/dsh-tools` 与 Cordis 依赖，改为 stdio JSON-RPC 插件）。 |
| `dsh-plugins/dsh-voice/` | 插件 | 语音触发概率、选句与调用发声桥逻辑。 | **保留并迁移**（M2 候选试金石：按新契约改为 `action` / `provider` 插件，配合 `speaker/` 托管进程）。 |
| `dsh-plugins/dsh-connector-qq/` | 插件（外部渠道） | OneBot v11 收发适配器，本身不含逆向登录实现（登录在外部 SnowLuma），但强绑定 QQ/OneBot 协议。 | **移出**（M3 按渠道契约重写后移至独立插件仓库或 `plugins-community` 示例，核心仓仅保留渠道接口与 `examples/channel-stdio`）。 |
| `dsh-plugins/dsh-connector-douyin/` | 插件（外部渠道 + 含平台自动化） | 含 `douyin-im` 长连接收信、Playwright 网页端发信/刷视频/分享卡片、`open_cli.mjs` 及 `vendor/`、`data/`。涉及第三方平台网页自动化与登录态，RFC §2.4 第 2 项明确不得进入开源核心仓库。 | **移出**（严禁进入开源核心仓库；由作者或社区以独立第三方插件维护，用户自担合规风险）；同时注意其目录下的 `dev-test.mjs`、`hidden-test.mjs`、`verify-*.mjs`、`data/`、`vendor/` 属私有调试/第三方包（已在 `.gitignore`）。 |
| `dsh-plugins/dsh-connector-stardew/` | 插件（游戏陪玩） | 读 `bridge_data.json`、发边缘事件、写动作文件、调 `restart_game.ps1`。RFC §1 明确具体游戏必须是插件。 | **移出**（M3 随 `stardew/` 一并独立为星露谷插件包，核心仓不保留星露谷专属代码）。 |

---

## 4. 待定项汇总（需拍板，本清单不代做决定）

1. **核心许可证定版（`LICENSE`）**：需项目负责人（Zheng）在 **MIT** 与 **Apache-2.0** 之间拍板；同时需补核 `stardew/src/StardewValley-MCP-main`、`breeze`、`SnowLuma`、`dsh-fish-memory` 等第三方组件许可证（若仅移出不入库则只需核对文档引用边界）。
2. **`dsh-fish-memory` 的替代路径**：需项目负责人拍板在 M1 是自建最小关键词+时间线记忆实现（对齐 RFC §12.2），还是核实 `dsh-fish-memory` 许可证后复用其存储格式。
3. **官方插件仓库形态（单仓 monorepo vs 多仓）**：QQ / 星露谷 / 关系 / 语音 / 表情包在移出“核心目录”后，是放在独立仓库（如 `companionbot-plugin-*`），还是在同仓库下用 `plugins/` 目录（但抖音等平台自动化插件坚决不进公开仓）？需项目负责人拍板。
4. **根目录空文件 `index.js` 与 `tests/` 下遗留手工脚本的去留**：需维护者确认 `index.js` 是否可删，以及 `tests/` 中哪些脚本需随插件迁出、哪些转为 M1 核心契约测试。
