# DSH / AstrBot 插件市场兼容性评估

| 字段 | 内容 |
| --- | --- |
| 状态 | Draft（M0 增补评估，待评审） |
| 日期 | 2026-12-29 |
| 依据 | RFC-0001 v2、ADR-0001（方案 A：自建 Node/TS 核心，剥离 `@deepseek-ai/dsh`） |
| 范围 | 仅技术评估与路线建议，不修改任何现有代码 |

---

## 1. 结论摘要

- **DSH 兼容垫片（shim）**：仅建议作为 **M1–M2 迁移期的短期过渡手段**，覆盖范围限定在“提示词注入 + 工具注册”两个浅层接口（可低成本保住 `dsh-relationship` 及部分通用工具插件）；**不建议作为长期对外兼容 DSH 插件市场的承诺**，因为现有插件大量依赖 Cordis 进程内共享对象（`ctx.get('pet')` / `ctx.get('petConfig')`），与 RFC-0001 v2 的进程外边界直接冲突。
- **AstrBot 兼容宿主**：**具有更高的长期生态性价比**。由于 RFC-0001 v2 已确立 stdio JSON-RPC 进程外插件契约，AstrBot 兼容层本身可以做成一个**标准的外部宿主插件（Python 子进程 + `astrbot.api` 垫片）**，零侵入核心。对 AstrBot 市场中占比最高的“命令类 + LLM 工具类 + 通用消息处理类”插件预计可覆盖 **75%–85%**，但必须配齐独立 venv 隔离与 RFC §10 权限护栏。
- **推荐优先级**：**先建自研核心（M1）与自有契约试金石（M2–M3） → 在 M3.5 以独立插件形式落地 AstrBot 兼容宿主（优先做命令 + LLM 工具 + 通用消息）**；DSH 垫片仅在 M1–M2 必要时做极薄过渡层，M3 后废弃。

---

## 2. DSH 兼容垫片（shim）评估

### 2.1 现有 `dsh-plugins/` 实际使用的 DSH/Cordis API 面清单（共 9 项）

经全量代码实查（覆盖全部 7 个 `dsh-plugins/*` 及 `control/dsh_patch.py`、`control/model_config.py`、`control/data_admin.py`），现有代码实际依赖的 DSH/Cordis API 面共 **9 项**：

| # | DSH / Cordis API 面 | 实际出处文件 | 覆盖方式（映射到 RFC-0001 v2） | 工作量 | 风险 |
| --- | --- | --- | --- | --- | --- |
| 1 | **插件入口与注入声明** (`export const name / inject`, `apply(ctx, config) => dispose`) + `cordis.patch.yml` | 全部 7 个 `dsh-plugins/*/index.js`；`dsh-pet/index.js:6-12`、`dsh-relationship/index.js:10`、`dsh-connector-douyin/index.js:49` | **需模拟语义**：由 Node/TS 垫片加载 ESM 模块并按拓扑顺序调用 `apply()`，映射到 `initialize / start / stop` | 小 | 低；但无法自动推断 RFC 权限与 `configSchema` |
| 2 | **Cordis 进程内服务注册与互调** (`ctx.provide`, `ctx.get`, `ctx.removeService`) | `dsh-pet/lib/pet.js:81,148,155,288,1012`；`dsh-connector-qq/lib/qq.js:88,306,404`；`dsh-connector-douyin/index.js:385,854,965`；`dsh-connector-stardew/index.js:66,84`；`dsh-voice/lib/voice.js:31,133`；`dsh-local-router/index.js:181`；`dsh-relationship/index.js:35` | **无法干净覆盖**：这是进程内直接传可变对象引用（如 `gw` 配置对象、`pet.onGameEvent`、`local.describe`），直接违背 RFC §5.3“插件间不得直接通信”与 §6.2 进程外隔离 | 大 | **高**：若在垫片里模拟完整 Cordis 服务总线，等于把整个旧耦合搬进新核心，可删除性测试失效 |
| 3 | **系统提示词动态注入** (`ctx.systemPrompt.variable`, `section`, `getSectionOrder`, `suppressRuntimeContext`) | `dsh-relationship/index.js:48-49`；`dsh-pet/lib/agent.js:309-347` | **直接映射**：`variable` + `section` 映射为 RFC §9.4 `context-provider`（`order` 换算为 `priority`） | 小 | 低；`suppressRuntimeContext` 仅 `dsh-pet` 自用，M1 吸收进核心后无需垫片 |
| 4 | **LLM 工具注册与限制** (`ctx.tools.register(defineTool(...))`, `@deepseek-ai/dsh-tools`, `tools.restrict({deny})`) | `dsh-relationship/index.js:57-90`；`dsh-connector-douyin/lib/tools.mjs:8-58`；`dsh-pet/lib/agent.js:353` | **直接映射**：垫片提供轻量 `defineTool` 与 `ctx.tools.register`，桥接为 RFC §6.4/§9.6 的 MCP Tool / `action` | 小 | 低；`dsh-connector-douyin/lib/tools.mjs` 已验证不依赖 `@deepseek-ai/dsh-tools` 包也能注册 |
| 5 | **Agent 生命周期与工具拦截钩子** (`ctx.agents.get / resume / create`, `agentCtx.on('tools/pre-execute' \| 'tools/result' \| 'agent/error')`) | `dsh-pet/lib/agent.js:266-291,358,437,453` | **不覆盖（由核心吸收）**：这些仅在 `dsh-pet` 内部使用；新核心按 ADR-0001 自建推理循环与 RFC §10 权限拦截，无需暴露 DSH 内部事件名 | 大 | **高**：若试图对外部 DSH 插件模拟完整 `ctx.agents` 语义，等同重写一个 DSH 克隆 |
| 6 | **会话存储读取** (`ctx.sessions.get(sessionId)`) | `dsh-pet/lib/agent.js:478`；`dsh-pet/lib/pet.js:655,823` | **不覆盖（由核心吸收）**：仅 `dsh-pet` 使用，新核心自建会话存储与 RFC §5.4 跨渠道归并 | 中 | 中；外部 DSH 插件若依赖私有会话结构将无法通用 |
| 7 | **默认模型与厂商适配器** (`ctx.agentDefaultModel`, `dsh-llm-deepseek-api-key`, `dsh-llm-pi-ai`) | `dsh-pet/index.js:11`、`dsh-pet/lib/model.js:15`、`control/model_config.py` | **直接替代（非垫片）**：RFC §12.1 已冻结 OpenAI 兼容协议 + Provider 角色路由，不再兼容 DSH 专属模型插件 | 中 | 低；主流模型均支持 OpenAI 兼容协议 |
| 8 | **MCP 客户端挂载** (`@deepseek-ai/dsh-mcp-client` 经 `dsh --patch`) | `control/dsh_patch.py:42-60`、`dsh-pet/lib/agent.js:14-26` | **直接替代（核心原生支持）**：按 RFC §6.4 新核心内置标准 MCP Client，直接连 `stardew/mcp_bridge.py` 等任意 MCP Server | 小 | 低 |
| 9 | **长期记忆插件** (`dsh-fish-memory` npm 包及 `~/.dsh/fish-memory*`) | `control/data_admin.py:43-44`、`control/plugin-configs/dsh-fish-memory.plugin-config.json` | **无法通用覆盖**：强绑定 DSH profile 与 `~/.dsh/` 磁盘布局；需按 RFC §12.2 最小记忆接口重写或做一次性数据导入 | 中–大 | 中；许可证与上游变更不可控 |

### 2.2 对现有 7 个 `dsh-plugins` 的覆盖结论与定位建议

- **垫片可直接覆盖（1 个）**：`dsh-relationship`（仅依赖 `systemPrompt` + `tools.register` + `ctx.provide('relationship')`，且 `onTurn/addExperience` 可转为核心事件监听）。
- **本身应被 M1 核心吸收，无需垫片（2 个）**：`dsh-pet`（核心运行时本身）、`dsh-local-router`（算力仲裁与多模型路由归核心，Ollama/API 改为 Provider）。
- **必须按 RFC 新契约重写，垫片无法干净覆盖（4 个）**：`dsh-connector-qq`、`dsh-connector-douyin`、`dsh-connector-stardew`、`dsh-voice`。它们均通过 `ctx.get('pet')`、`ctx.get('petConfig')`、`ctx.get('local')` 与核心紧耦合，且渠道消息收发需要接入 RFC §9.2/§9.3 归一化协议与 §10 权限/配额治理。
- **定位建议**：**DSH 垫片只做 M1–M2 过渡期的极薄内部工具（仅模拟 `systemPrompt` + `tools.register`），不做面向第三方 DSH 插件市场的长期承诺。** 原因：① DSH 本身是强耦合 Cordis 的进程内架构，且生态体量远小于 MCP 与 AstrBot；② 长期维护 DSH 内部 API 兼容会把 ADR-0001“彻底剥离 `@deepseek-ai/dsh`”的目标架空。

---

## 3. AstrBot 兼容宿主评估

### 3.1 AstrBot 公开插件格式拆解

| AstrBot 插件组成 | 作用 | 与 RFC-0001 v2 的天然契合度 |
| --- | --- | --- |
| `metadata.yaml` | 声明 `name`、`author`、`version`、`desc`、`repo`、`category`、`astrbot_version`、`dependencies` | **高**：可直接自动翻译为本项目的插件元数据与 `manifest.json`（缺失的权限与平台字段由宿主按保守默认值补齐） |
| `main.py` 中的 `Star` 基类与装饰器 | 继承 `Star(context, config)`；通过 `@filter.command`（斜杠指令）、`@filter.llm_tool`（解析类型注解与 Docstring 生成 Tool Schema）、`@filter.event_message_type` / 正则过滤（消息监听）、`terminate()`（清理）注册能力 | **高**：指令、LLM 工具、消息回调都能映射到本项目的 `event-source` / `action`（MCP Tool）与 `channel.send` |
| `_conf_schema.json` | 声明插件配置项（`string / text / int / float / bool / list` 等）并生成 WebUI 表单 | **高**：可直接转换为标准 JSON Schema Draft 2020-12（加 `x-ui` 扩展），复用本项目配置表单 |
| `requirements.txt` | 声明第三方 Python 依赖，安装时由 pip 安装 | **中（需强隔离）**：必须装入插件独立虚拟环境，严禁污染系统或核心 Python 环境 |
| GitHub 托管的市场分发 | AstrBot 市场本质是插件索引 JSON + GitHub 仓库克隆/压缩包下载 | **高**：可作为独立“AstrBot 市场导入器”接入，无需修改核心插件发现机制 |

### 3.2 兼容宿主架构方案

将 AstrBot 兼容层实现为一个**标准的外部进程外插件（如 `official.host-astrbot`）**，遵循 RFC-0001 v2 全部契约，核心零特殊代码：

```text
Node/TS 核心 Runtime
   │  stdio JSON-RPC 2.0 (RFC-0001 v2)
   ▼
AstrBot 兼容宿主进程（Python，每个插件或按组独立 venv）
   ├── astrbot.api 垫片层（Star / Context / AstrBotConfig / filter / AstrMessageEvent / MessageChain）
   ├── 元数据转换器（metadata.yaml + _conf_schema.json → 动态功能声明与配置 Schema）
   └── 加载并运行 AstrBot 插件（main.py）
```

**核心事件与能力映射表**：

| 方向 | 本项目（RFC-0001 v2） | AstrBot 垫片映射 |
| --- | --- | --- |
| 渠道消息入站 | `channel.message.received`（§9.2：`channelId`、`conversationId`、`sender`、`parts[]`、`replyTo`） | 构造 `AstrMessageEvent`：`message_str`（提取 `text` part）、`message_obj.message`（`parts` → `Plain / Image / Record / File` 链）、`get_sender_id()`、`get_sender_name()`、`unified_msg_origin`（由 `channelId + conversationId` 拼装） |
| 插件回复出站 | `action.execute` / `channel.send`（§9.3：`target` + `parts[]`） | 拦截 `yield event.plain_result(...)` / `image_result(...)` / `chain_result(...)`，转为 `channel.send` 请求回传核心（经核心权限、配额与回复后处理管线） |
| LLM 工具暴露 | `action` + MCP Tool Schema（§6.4 / §9.6） | 扫描 `@filter.llm_tool` 方法签名与 Docstring，自动生成 JSON Schema 并在 `initialize` 时声明为可暴露给 Brain 的 `action`；Brain 调用时路由进对应 Python 方法并同步返回结果 |
| 命令触发 | 核心收到消息事件后转发给兼容宿主 | 宿主匹配 `@filter.command` 规则；命中后直接执行并返回回复，必要时向核心返回“已消费，不再触发 Brain 推理”的标记（需在 M1 明确事件拦截/消费语义） |
| 配置与密钥 | `configSchema` + `onConfigChanged` + `secrets.get`（§8 / §12） | `_conf_schema.json` 映射为 JSON Schema；`AstrBotConfig` 封装核心下发的配置字典；含 `key/token/secret` 字段强制标 `format: "secret"` |
| LLM 主动调用 | `context.llm_generate(...)`（部分插件在代码里调大模型） | 垫片通过核心 RPC 转发给核心 Brain Provider（受核心配额与审计约束），不让插件直连外部 API Key |

### 3.3 插件类型覆盖分级与预计覆盖率

| 插件类别 | 典型例子 | 预计覆盖率 | 理由 |
| --- | --- | :---: | --- |
| **LLM 工具类**（`@filter.llm_tool`） | 查天气、联网搜索、百科、计算、外部 API 调用 | **90%+** | 纯函数输入输出 + Docstring Schema，与 RFC §6.4 MCP Tool 模型天然同构 |
| **命令类**（`@filter.command`） | `/help`、`/draw`、`/news`、签到、随机抽签、群聊小游戏 | **85%+** | 只需 `AstrMessageEvent` 的文本、发送者、会话 ID 与 `plain_result / image_result` 输出 |
| **通用消息处理类**（`@filter.event_message_type` / 正则） | 关键词自动回复、复读机、内容摘要、简单中间件 | **70%–80%** | 基本消息链映射完整；少数依赖特定平台事件顺序或拦截其他插件管线的会失效 |
| **平台专属类** | 调用 OneBot/NapCat 专属 API（群禁言、戳一戳、精华消息、好友列表）、微信/Telegram 原生客户端对象 | **10%–20%** | 依赖 `event.bot` 原生平台 SDK，RFC §9.2 故意屏蔽平台细节（`platformMeta` 为只读），无法通用模拟 |
| **深耦合 AstrBot 内部 API 类** | 直接读写 AstrBot 内部 SQLite/JSON 数据库、操作 WebUI 路由、替换 AstrBot 内部 Provider/Pipeline/PersonaManager | **<5%（明确不支持）** | 耦合 AstrBot 私有实现细节，强行兼容会拖垮维护成本 |

### 3.4 安全风险与必须的护栏清单

AstrBot 市场插件为 GitHub 开源 Python 代码，默认假设在受信任宿主机直接运行，**直接引入存在高危供应链与越权风险**，必须配套以下 5 条硬护栏（直接套用 RFC §10）：

1. **独立虚拟环境与依赖安装护栏**：
   - 每个 AstrBot 插件（或兼容宿主）必须安装到独立的隔离 venv（`<data>/plugins/astrbot/<plugin-id>/.venv`），不得写入全局或核心 Python 环境。
   - 安装 `requirements.txt` 前解析并向用户展示完整依赖清单；禁止执行 `git+` / 本地路径 / 自定义 `--index-url` 依赖（除非用户显式二次确认）；默认开启 `--only-binary` 优先或超时限制，防止恶意 `setup.py` 无限驻留。
2. **默认最小权限 + RFC §10 三级审批**：
   - AstrBot 的 `metadata.yaml` 不含权限声明；宿主在安装时强制为所有 AstrBot 插件生成保守权限清单：
     - `actuator.shell`、`actuator.input`、`sense.screen`：**永久 `deny`**；
     - `identity.send-as-user`：默认带作用域与日配额限制，外发消息必须经核心 `channel.send` 计数；
     - `network.outbound`、`memory.write`：安装时显式提示用户授权；
     - 所有 `@filter.llm_tool` 默认按 RFC §10.2 归为 `ask-on-call`（仅显式标记只读的允许用户调为 `auto-allow`）。
3. **来源审核与风险告知**：
   - 仅允许从官方审核索引或用户手动确认的 GitHub URL 安装，安装前展示仓库地址、作者、Star/提交时间与 `requirements.txt` 摘要，并重申 RFC §10.3 第 5 条（安装即运行第三方代码，权限模型不替代 OS 沙箱）。
4. **进程资源与超时熔断**：
   - 宿主子进程纳入核心进程管理（Windows Job Object / 退出自动回收），限制单次命令/工具调用超时（如 30s），崩溃后按 RFC §8 退避停用，防止单个 AstrBot 插件死循环拖垮核心。
5. **凭据隔离**：
   - AstrBot 插件无权读取核心的 `secrets.json` 或其他插件数据目录；其自身 `_conf_schema.json` 中的密钥项由核心按 RFC §8 仅向该插件按需注入，审计日志自动脱敏。

---

## 4. 推荐路线、排期与“明确不做”边界

### 4.1 优先级与排期建议

| 路线 | 优先级 | 建议排期 | 前置条件 | 验收标准 |
| --- | :---: | --- | --- | --- |
| **路线 1：DSH 极薄过渡垫片**（仅内部使用） | 低（按需） | **M1.5 – M2**（随 M3 废弃） | M1 核心的 `context-provider` 与 MCP Tool 注册表就绪 | 能在不改 `dsh-relationship` 核心业务逻辑的前提下跑通好感度注入与 4 个工具调用；M3 完成后可整体删除且核心零残留 |
| **路线 2：AstrBot 兼容宿主插件**（`official.host-astrbot`） | **高（生态主力）** | **M3.5**（在 M3 渠道接口化之后、M4 开源发布前或 M5 首批生态） | ① M1 核心支持 `event-source` / `action` / `context-provider` / 权限审批；② M1 明确“事件拦截/命令消费”语义；③ M2/M3 跑通至少 1 个渠道插件与 1 个工具插件 | ① 独立 venv 安装并运行 3 个真实 AstrBot 社区插件（1 个命令类 + 1 个 LLM 工具类 + 1 个消息处理类）；② 触发权限拦截与审计日志；③ 删除 `official.host-astrbot` 后核心零改动、界面无残留 |

> **补充建议**：在 M1 设计事件总线时，预留一个轻量机制——**命令/中间件事件消费标记（`handled: true`）**，避免未来接入 AstrBot 命令插件时出现“插件已经回复了 `/weather`，核心 Brain 又重复回复一次”的双重响应问题。

### 4.2 明确不做的范围（避免承诺过度）

1. **不做完整 DSH / Cordis 兼容层**：不模拟 `ctx.agents`、`ctx.sessions`、`ctx.provide/get` 进程内互调、不承诺兼容外部 DSH 插件市场。
2. **不做 AstrBot 平台专属 SDK 透传**：不模拟 OneBot/NapCat/微信/Telegram 原生 `bot` 对象（如群管、禁言、戳一戳、好友列表操作）。
3. **不做 AstrBot 内部框架对象兼容**：不支持直接读写 AstrBot 数据库、挂载 AstrBot WebUI 前端路由、替换 AstrBot 内部 Provider/PersonaManager 的深耦合插件。
4. **不承诺 OS 级恶意代码沙箱**：通过独立 venv + 权限声明 + 三级审批 + 配额 + 审计日志控制风险，但不宣称能抵御恶意 Python 代码逃逸。
