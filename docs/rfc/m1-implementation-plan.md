# M1 实施规划：自建 Node.js/TypeScript 核心运行时

| 字段 | 内容 |
| --- | --- |
| 状态 | Draft（只规划，不写代码） |
| 日期 | 2026-12-29 |
| 依据 | RFC-0001 v2（`tmp/rfc-0001.md`）、ADR-0001（`tmp/adr-0001.md`，方案 A 已决） |
| 关联产出 | `docs/rfc/repo-boundary.md`、`docs/rfc/schemas/manifest.schema.json`、`docs/rfc/schemas/event.schema.json`、`docs/rfc/manifest-merge-assessment.md`、`docs/rfc/compat-assessment.md`、`examples/channel-stdio/` |
| 范围 | 仅覆盖 M1 核心构建的实施规划；不涉及 M2/M3 业务插件迁移与 M4 仓库清理（MIT `LICENSE`、删根 `index.js`、`tests/` 手工脚本移 `tools/manual/` 均落点于 M4） |

---

## 1. 现状盘点

### 1.1 `dsh-pet` 实际职责与对外接口

`dsh-plugins/dsh-pet/` 是当前真正的代理运行时核心，运行在 `@deepseek-ai/dsh`（Cordis）宿主进程内（由 `start_pet.ps1` 拉起，监听 `127.0.0.1:6710` 与 DSH GUI `1120`）：

- **会话与 Agent 推理循环**（`dsh-plugins/dsh-pet/lib/agent.js`）：
  - 维护单一长期会话（`sessionId` 持久化在 `<data>/pet/pet-state.json`，见 `dsh-plugins/dsh-pet/lib/state.js`），通过 `this.queue` 串行化全部推理轮次。
  - 跟踪当前交互面 `this.surface`（`'qq' | 'douyin' | 'panel'`），按交互面动态拼接 `surfaceNote()`、`liveStateText()`、`chatStyleText()`。
  - 模型切换检测：`<data>/pet/session-model.json` 记录当前会话绑定的 `provider/model`；模型变更时强制轮换 `sessionId`（`alignSession()`，见 `dsh-plugins/dsh-pet/lib/model.js`、`agent.js:180-198`）。
  - 工具调用限制与面板审批：静态禁用列表 `DENY_TOOLS`（`agent.js:6-27`）；内置对话走 `tool_policy.js` 三级分类（`forbidden / readonly / approval`）与 `pendingApprovals` 挂起等待用户点击确认（`agent.js:358-435`）。
  - 思考日志：从消息块的 `thinking/reasoning` 提取摘要写入 `<data>/logs/thoughts.log`（`captureReasoning()`，`agent.js:69-80`）。
- **消息防抖、回复后处理与人性化**（`dsh-plugins/dsh-pet/lib/pet.js`、`lib/humanize.js`、`lib/util.js`）：
  - 入站消息按会话键防抖合并（默认 `debounceMs: 1200`，`pet.js:51,474`）。
  - 清理 Markdown/前缀（`cleanReply()`，`pet.js:68-76`）、提取 `[表情:标签]`（`takeStickerTag()`，`pet.js:88-96`）、按长度分布拆分为多条气泡（`splitLines()`，`util.js:174-275`）、对短句施加保守的口语化微调（`createHumanizer()`：`stripPeriod` / `repeatHead` / `dropOneChar` / `cutTail` / 去重复口头禅，`humanize.js:1-80`）。
- **配置聚合与热重载**（`dsh-plugins/dsh-pet/lib/pet.js:109-149`）：
  - 合并读取 `qq.json`、`voice.json`、`brain.json`（及旧 `companion.json` 回退）与 `secrets.json` 中的 `QQ_ONEBOT_TOKEN`，以共享可变对象 `gw` 通过 `ctx.provide('petConfig', ...)` 暴露。
- **内置耦合的非核心逻辑**：
  - 表情包库管理、标签提示词、自动偷图与冷却/小时配额（`dsh-plugins/dsh-pet/lib/stickers.js`、`lib/sticker_filter.js`、`pet.js:56-66`）。
  - 主动游戏事件入口 `onGameEvent(kind, note)`，内置 10 分钟全局冷却（`600000ms`，`pet.js:613-685`）。
- **对外 HTTP 接口（`127.0.0.1:6710`，见 `dsh-plugins/dsh-pet/lib/http.js` 共 23 个路由）**：
  - 核心与诊断：`GET /health`、`GET /state`、`POST /reload-persona`、`POST /reload-config`、`POST /reset-session`、`GET /debug/messages`、`POST /debug/ensure`
  - 面板内置对话：`GET /chat/state`、`POST /chat/send`、`POST /chat/approve`、`POST /chat/policy`、`POST /chat/clear`
  - 渠道/扩展专属路由：`POST /event`（转发给 QQ OneBot 连接器）、`GET /game`、`GET /stickers`、`POST /stickers/sync`、`POST /reload-stickers`、`POST /stickers/update`、`POST /stickers/delete`、`POST /douyin/start|stop|restart|browse`

### 1.2 `dsh-local-router` 实际职责与对外接口

`dsh-plugins/dsh-local-router/` 负责本地模型任务路由、单卡显存仲裁与视觉描述线路切换：

- **对外服务接口**（`dsh-plugins/dsh-local-router/index.js:126-181`）：通过 `ctx.provide('local', { available, plan, status, describe })` 向同进程插件暴露。
- **配置来源**（`dsh-plugins/dsh-local-router/index.js:40-71`）：读 `<data>/brain.json`（`local` 节）、`<data>/vision.json`（`mode: 'off'|'api'|'local'`）、`<data>/secrets.json`（`VISION_API_KEY`）和 `<data>/pet/play-mode.json`。
- **单卡显存互斥仲裁**（`dsh-plugins/dsh-local-router/lib/models.mjs` `ModelArbiter`）：用 Promise 链串行化 Ollama 调用；切换模型前查 `/api/ps`，对非目标驻留模型发 `POST /api/generate { model, keep_alive: 0 }` 强制卸载，防止 8B 文本模型与 7B 视觉模型同时驻留导致 OOM。
- **显存感知两档本地规划器**（`dsh-plugins/dsh-local-router/lib/planner.js` `LocalPlanner`）：结合 `nvidia-smi` 空闲显存（`lib/vram.js`）与 `play-mode.json`，在 `qwen3:8b`（高档）与 `qwen3:4b`（低档）间自动切换，为星露谷生成有界低风险动作列表。
- **视觉帧描述**（`dsh-plugins/dsh-local-router/lib/vision.mjs`、`lib/vision-api.mjs`）：按 `vision.json` 路由至本地 Ollama（`qwen2.5vl:7b`，经 `ModelArbiter` 互斥）或云端 OpenAI/Anthropic Vision API。

### 1.3 依赖的 DSH / Cordis API 面（共 9 项，代码实查）

| # | DSH / Cordis API | 代码出处（相对路径） | 实际用途 |
| --- | --- | --- | --- |
| 1 | `export const name / inject` + `apply(ctx, config) => dispose` + `cordis.patch.yml` | 全部 7 个 `dsh-plugins/*/index.js`；`dsh-plugins/dsh-pet/index.js:6-12` | 插件生命周期挂载与依赖拓扑 |
| 2 | `ctx.provide / ctx.get / ctx.removeService` | `dsh-plugins/dsh-pet/lib/pet.js:81,148,155,288,1012`；`dsh-plugins/dsh-local-router/index.js:181`；其余 5 个插件入口 | 进程内共享服务对象（`pet`、`petConfig`、`local`、`qq`、`douyin`、`stardew`、`voice`、`relationship`） |
| 3 | `ctx.systemPrompt.variable / section / getSectionOrder / suppressRuntimeContext` | `dsh-plugins/dsh-pet/lib/agent.js:309-347`；`dsh-plugins/dsh-relationship/index.js:48-49` | 动态拼装人格、实时状态、聊天风格与好感度系统提示词 |
| 4 | `ctx.tools.register(defineTool(...))` + `@deepseek-ai/dsh-tools` + `tools.restrict({deny})` | `dsh-plugins/dsh-pet/lib/agent.js:353`；`dsh-plugins/dsh-relationship/index.js:57-90`；`dsh-plugins/dsh-connector-douyin/lib/tools.mjs:39-58` | 注册 LLM 工具与静态禁用高危/冗余工具 |
| 5 | `ctx.agents.get / resume / create` + `agentCtx.on('tools/pre-execute' \| 'tools/result' \| 'agent/error')` | `dsh-plugins/dsh-pet/lib/agent.js:266-291,358-453` | 会话级 Agent 实例生命周期与工具执行前后拦截（用于面板审批） |
| 6 | `ctx.sessions.get(sessionId)` | `dsh-plugins/dsh-pet/lib/agent.js:478`；`dsh-plugins/dsh-pet/lib/pet.js:655,823` | 读取会话消息历史与调试信息 |
| 7 | `ctx.agentDefaultModel` + `dsh-llm-deepseek-api-key` / `dsh-llm-pi-ai` | `dsh-plugins/dsh-pet/lib/model.js:15`；`control/model_config.py:16-66`；`control/dsh_patch.py` | 注入用户配置的模型路由与环境变量密钥 `COMPANIONBOT_MODEL_API_KEY` |
| 8 | `@deepseek-ai/dsh-mcp-client`（经 `dsh --patch` 挂载） | `control/dsh_patch.py:42-60` | 挂载星露谷 stdio MCP Server |
| 9 | `dsh-fish-memory`（DSH profile npm 插件） | `control/data_admin.py:43-44`；`control/plugin-configs/dsh-fish-memory.plugin-config.json` | 长期记忆存储与检索注入（位于 `~/.dsh/fish-memory/`） |

### 1.4 `control/server.py` 与核心的边界

- `control/server.py`（2629 行，仅绑 `127.0.0.1:8123`，`X-Control-Token` 鉴权）是 **Python 控制面**，**不执行推理循环、不持有事件总线**。
- 它通过以下 3 种方式与运行时交互：
  1. **HTTP 代理到 `127.0.0.1:6710`**（`control/server.py:400-521, 1251-1779`）：转发 `/health`、`/state`、`/reload-persona`、`/reload-config`、`/reset-session`、`/chat/*`、`/douyin/*`、`/stickers/*`。
  2. **共享数据目录文件读写**（`control/paths.py`、`settings_store.py`、`model_config.py`、`data_admin.py`、`data_backup.py`、`providers_config.py`）：直接读写 `<data>/model.json`、`persona.txt`、`personas.json`、`secrets.json`、`connector.json`、`extensions.json`、`dashboard.json`、`vision.json`、`voice_providers.json` 等。
  3. **进程托管与健康检查**（`control/services.py`、`connector_manifest.py`、`winjob.py`）：拉起、探测与回收 `breeze`、`speaker`、`pet`、`snowluma`、`stardew_mcp`、`guard`、`ollama`。
- **M1 边界约定**：M1 期间不重写 `control/server.py` 与 `control/static/app.js`；新核心在 6710 端口上提供兼容控制面路由（核心 + `/chat/*` 路由），使现有面板无需大改即可接入验证。

---

## 2. 行为对齐清单

### 2.1 M1 必须保住的行为（以代码实查为准）

| # | 现有行为（代码实查） | 现状证据 | 新核心对应模块 | 可执行验证方法 |
| --- | --- | --- | --- | --- |
| 1 | **单一长期会话 + 跨渠道归并 + 串行排队 + 轮换重置** | `dsh-pet/lib/state.js`、`agent.js:52,266-295`、`http.js:85-92` | `packages/core/src/session/` | 单元测试验证 `sessionId` 持久化、并发 2 条消息串行返回不交错；`POST /reset-session` 后上下文清空且生成新 `sessionId` |
| 2 | **模型未配置拦截 + 模型切换自动新会话** | `dsh-pet/lib/model.js`、`agent.js:180-198` | `packages/core/src/brain/` + `session/` | 删除 `model.json` 时发送消息返回明确“尚未配置模型”提示；修改 `model.json` 后下一轮自动更新 `session-model.json` 并轮换会话 |
| 3 | **对话输出形态（非流式整轮 + 面板轮询 `/chat/state`）** | `dsh-pet/lib/agent.js:565-626`、`http.js:94-116`（注：现状**无** token 级 SSE 流式推送到前端/渠道） | `packages/core/src/brain/`（内部支持 SSE 流式读取）+ `control-bridge/`（对外保持 `/chat/state` 轮询状态机） | Mock OpenAI SSE/JSON 响应均能正确聚合完整回复；`POST /chat/send` → 轮询 `GET /chat/state` 经历 `running → done` 并返回 `reply` |
| 4 | **多步工具调用闭环（MCP Tools + 步数/超时上限）** | `dsh-pet/lib/agent.js:353-453`、`control/dsh_patch.py:42-60` | `packages/core/src/runtime/turn-loop.ts` + `mcp-client/` | 接入 Mock MCP 工具或 `examples/channel-stdio` 动作，验证 Brain 连续 2 步调工具后输出最终回复；超步数/超时能中止并留痕 |
| 5 | **权限三级审批 + 作用域 + 配额 + 审计日志** | `dsh-pet/lib/tool_policy.js`（`forbidden/readonly/approval`）、`agent.js:358-435` | `packages/core/src/policy/` + `audit/` | 单元测试：`actuator.shell` 默认 `deny`；`readonly` 自动放行；`ask-on-call` 挂起至 `waiting_approval`，经 `POST /chat/approve` 放行或拒绝后回传 Brain；超作用域/日配额被拒并写 JSONL 审计日志 |
| 6 | **人格加载、热重载与动态系统提示词组装** | `dsh-pet/lib/agent.js:199-256,305-349`、`persona_examples.txt` | `packages/core/src/context/` | 修改 `persona.txt` 后调用 `POST /reload-persona`，验证下轮发给 Mock Brain 的 `system` 提示词已更新；按 `priority` 从大到小合并 `context-provider` 且超 `maxChars` 自动截断 |
| 7 | **消息防抖合并与回复后处理管线（清理/拆气泡/人性化）** | `dsh-pet/lib/pet.js:68-76,474`、`lib/humanize.js`、`lib/util.js:174-275` | `packages/core/src/pipeline/` | 1200ms 内连续喂入 3 条消息合并为 1 轮推理；移植 `dsh-pet/tests/humanize.test.mjs` 与 `splitlines.test.mjs` 用例全部通过 |
| 8 | **多模型角色路由与单卡显存互斥仲裁** | `dsh-local-router/lib/models.mjs`（`ModelArbiter`）、`lib/planner.js`、`index.js:50-71` | `packages/core/src/brain/router.ts` + `arbiter.ts` | Mock Ollama `/api/ps` 与 `/api/generate` 验证并发请求 `planner` 与 `vision` 时先 `keep_alive: 0` 卸载前者再调用后者；`vision.json` `off/local/api` 三模式切换正常 |
| 9 | **长期记忆最小实现（SQLite + FTS5 全文检索 + 标注/遗忘 + 一次性迁移）** | `control/data_admin.py:43-44`、`control/memory_annotations.py`（已决：自研 SQLite+FTS5，不适配 `dsh-fish-memory`） | `packages/core/src/memory/` | 单元测试 `memory.write / search / get / delete / annotate`；跑通一次性脚本将样例 `fish-memory` JSON 导入 SQLite 并检索命中 |
| 10 | **主动性节流与配额框架** | `dsh-pet/lib/pet.js:613-685`（10 分钟冷却）；`dsh-connector-douyin/lib/autonomy.mjs`（日配额与最小间隔） | `packages/core/src/scheduler/` | 单元测试：连续触发 2 次主动事件在冷却窗口内第 2 次被节流；超日配额返回 `rejected` |
| 11 | **进程外插件宿主（stdio JSON-RPC 2.0 + 生命周期 + 密钥按需注入 + 事件消费标记）** | RFC-0001 v2 §6.2、§7–§9、`examples/channel-stdio/` | `packages/core/src/plugin-host/` + `event-bus/` | 拉起 `examples/channel-stdio/src/main.py` 跑通 `initialize → start → event.emit → context.get → action.execute → health → stop`；验证 `handled: true` 阻止重复触发 Brain；进程崩溃退避重启与连续失败停用 |

### 2.2 明确 M1 不保、推迟到后续阶段的行为

| 行为 | 推迟阶段 | 原因与落点 |
| --- | :---: | --- |
| 语音调用桥、好感度状态机独立进程外迁移 | **M2** | M2 作为首个无复杂 UI 试金石迁移（`dsh-voice` / `dsh-relationship`）；M1 期间若需验证关系注入，仅用示例或极薄上下文插件测试 |
| QQ OneBot 渠道、抖音 Playwright/IM 渠道与 Electron 内嵌 `WebContentsView` 解耦、星露谷陪玩与 SMAPI Mod 管理、表情包画廊迁出 | **M3** | 强耦合平台协议、桌面壳与专属前端路由；M1 双跑期间由旧 DSH 路径继续服务（见第 5 节） |
| AstrBot 兼容宿主（`official.host-astrbot`）与 DSH 浅层过渡垫片 | **M3.5** | 按 `docs/rfc/compat-assessment.md`，依赖 M1 的事件消费标记 `handled: true` 与权限审批框架稳定后再做 |
| MIT `LICENSE` 落位、删除根目录空 `index.js`、`tests/` 手工脚本移至 `tools/manual/`、清理 `qq/SnowLuma` / `breeze` 打包耦合与 README 重写 | **M4** | 属于开源地基与仓库卫生清理（按 `docs/rfc/repo-boundary.md` 与 RFC §15 已决项） |
| 屏幕视觉、麦克风听写、键鼠控制、桌宠渲染、向量记忆插件 | **M5 / 远期** | RFC §2.2 明确列为远期能力，契约预留但 M1 不实现 |

---

## 3. 新核心模块拆分

### 3.1 Monorepo 目录布局

按已决项（官方插件采用 monorepo，第三方插件各自仓库）与 `docs/rfc/repo-boundary.md` 边界，新核心落在 `packages/`，官方插件预留 `plugins/`（M2 起填充）：

```text
packages/
├── core/                        # 自建 Node.js / TypeScript 核心运行时（MIT）
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts             # 启动入口、配置加载与优雅退出
│       ├── config/              # 核心配置、插件配置存储、secrets.json 安全读写
│       ├── event-bus/           # 内存事件总线（含 handled: true 防双重回复）
│       ├── plugin-host/         # manifest 校验、stdio JSON-RPC 2.0 进程托管、生命周期、secrets.get
│       ├── registry/            # 功能注册表（event-source / action / context-provider / provider）
│       ├── mcp-client/          # 标准 MCP Client 聚合（RFC §6.4）
│       ├── brain/               # OpenAI 兼容 Provider、角色路由、Ollama ModelArbiter 算力仲裁
│       ├── memory/              # Memory 最小接口 + SQLite FTS5 实现 + fish-memory 迁移 CLI
│       ├── context/             # Persona 内容包加载 + context-provider 组装（priority 降序 + maxChars）
│       ├── session/             # 跨渠道会话归并、SQLite/JSON 持久化、模型切换轮换
│       ├── pipeline/            # 入站防抖合并、串行队列、回复后处理（clean / split / humanize）
│       ├── policy/              # 权限模型（作用域 + 配额 + auto-allow/ask-on-call/deny）与 JSONL 审计
│       ├── scheduler/           # 主动性节流与配额框架、turn-loop 多步工具闭环
│       └── control-bridge/      # 127.0.0.1:6710 兼容控制面 HTTP API（供现有 control/server.py 调用）
└── protocol/                    # 共享 TypeScript 类型与 Schema 校验器（直接消费 docs/rfc/schemas/*.json）
    ├── package.json
    └── src/
        ├── manifest.ts          # 对齐 docs/rfc/schemas/manifest.schema.json
        ├── event.ts             # 对齐 docs/rfc/schemas/event.schema.json
        └── rpc.ts               # 冻结 JSON-RPC 2.0 方法签名与错误码

plugins/                         # 官方内置插件 monorepo 落点（M2 起迁入，M1 保持空目录或仅放占位）
examples/channel-stdio/          # 已有 M0 示例插件，直接作为 M1 集成测试对象
```

### 3.2 核心模块职责与 RFC 契约对应关系

| 模块 | 核心职责 | 对齐的 RFC / M0 产出 |
| --- | --- | --- |
| `packages/protocol` | 强类型定义与运行时 Schema 校验；加载 `docs/rfc/schemas/manifest.schema.json` 与 `event.schema.json`，严格校验 `apiVersion`（主版本相等且 `plugin.minor <= core.minor`） | RFC §7、§9.1–§9.2、§11.4 |
| `plugin-host` | 按 `manifest.json` 启动 stdio 子进程；实现 9 个冻结 RPC 方法：核心调插件 `initialize` / `start` / `stop` / `health` / `onConfigChanged` / `context.get` / `action.execute`，插件调核心 `event.emit`（通知）/ `secrets.get`（校验密钥归属后按需返回，或按 `secretsDelivery: "env"` 注入）；崩溃退避重启与超时熔断；托管进程 `managedProcesses[]` 拉起与退出回收 | RFC §6.2、§7、§8、§9；`docs/rfc/manifest-merge-assessment.md`；`examples/channel-stdio/` |
| `event-bus` | 内存发布/订阅总线（不做持久化重放）；支持中间件/插件同步或优先级拦截器返回 `{ handled: true }`，**标记已消费的事件不再触发 Brain 推理**（防止 M3.5 AstrBot 命令插件与 Brain 双重回复） | RFC §5.2 第 2 项、`docs/rfc/compat-assessment.md` §4.1 |
| `context` | 读取 `<data>/persona.txt` / `personas.json` / `persona_examples.txt`；每轮并发调用已启用的 `context-provider`（单次超时保护、失败跳过），按 **`priority` 数值从大到小排序**（数值越大越优先），单片段超 `maxChars` 截断并告警，总量超预算先丢弃低优先级片段 | RFC §9.4（v2 已定序） |
| `brain` | v1 统一采用 OpenAI 兼容协议（Chat Completions + Tool Calling + SSE 流式解析）；支持 `main / planner / vision / tts` 角色路由；内置 `ModelArbiter`（移植自 `dsh-local-router/lib/models.mjs`），对本地 Ollama 模型做串行显存互斥卸载 | RFC §12.1；`dsh-local-router/lib/models.mjs` |
| `memory` | 实现 RFC §12.2 最小接口：`memory.write`、`memory.search`、`memory.get`、`memory.delete` + 标注（对齐 `control/memory_annotations.py`）；官方默认后端为 **SQLite + FTS5 全文检索**（存 `<data>/core/memory.db`）；向量检索保留为可选 `provider` 插件接口；提供独立一次性迁移命令将 `~/.dsh/fish-memory/*.json` 导入 SQLite | RFC §12.2、§15 已决项 |
| `policy` | 运行时校验 manifest 权限、资源作用域（`paths` / `allowTargets`）、核心侧计数配额（日上限/最小间隔）与三级审批（`auto-allow` / `ask-on-call` / `deny`，`actuator.shell` 不可调松）；`ask-on-call` 挂起待面板 `/chat/approve` 确认；全部高风险调用脱敏写入 `<data>/logs/audit.jsonl` | RFC §10.1–§10.3；`dsh-pet/lib/tool_policy.js` |
| `session` & `pipeline` | 默认按 `(personaId, peerId)` 跨渠道归并会话（可配置按渠道隔离）；入站消息 1200ms 防抖合并；串行队列执行 `turn-loop`；输出经可插拔后处理管线（`cleanReply` → 气泡拆分 → `humanize`） | RFC §5.2 第 4/6 项、§5.4 |
| `control-bridge` | 仅绑 `127.0.0.1`，实现与 `dsh-pet/lib/http.js` 兼容的核心端点（`/health`、`/state`、`/reload-persona`、`/reload-config`、`/reset-session`、`/chat/*`、`/debug/messages`），让 `control/server.py` 无缝切换 | `dsh-pet/lib/http.js`、`control/server.py` |

---

## 4. 批次拆分（共 6 批，含回退决策点）

每批控制在“一次独立派单可完成并独立验收”的粒度，严格按依赖顺序推进，不跨批堆叠：

| 批次 | 目标 | 改动范围（文件/目录级） | 可执行验收标准 | 依赖 |
| :---: | --- | --- | --- | :---: |
| **B1** | 工程骨架、协议校验器、配置/密钥与内存事件总线 | 新增 `packages/protocol/**`、`packages/core/package.json`、`packages/core/tsconfig.json`、`packages/core/src/config/**`、`packages/core/src/event-bus/**` 及单元测试 | ① TypeScript 编译零错；② 校验 `examples/channel-stdio/manifest.json` 通过、改坏 `kind` 或 `apiVersion: "1.9"` 报错；③ 事件总线单测验证 `handled: true` 能阻断后续默认消费者；④ `secrets.json` 读写测试通过且不泄露到日志 | 无 |
| **B2** | 进程外插件宿主（stdio JSON-RPC 2.0）、功能注册表与托管进程框架 | 新增 `packages/core/src/plugin-host/**`、`packages/core/src/registry/**` 及集成测试 | ① 核心直接拉起 `examples/channel-stdio/src/main.py`，自动完成 `initialize → start → 注入文本收 event.emit → context.get → action.execute(channel.send) → health → stop` 全闭环；② 模拟插件崩溃触发退避重启与连续失败停用；③ `secrets.get` 拒绝跨插件读取 | B1 |
| **B3** | Brain 适配（OpenAI 兼容 + 角色路由 + 显存仲裁）、MCP Client、多步工具闭环与权限三级审批 | 新增 `packages/core/src/brain/**`、`packages/core/src/mcp-client/**`、`packages/core/src/policy/**`、`packages/core/src/scheduler/turn-loop.ts` 及单测 | ① Mock OpenAI Server 跑通普通回复、SSE 解析与 2 步 Tool Calling 闭环；② 权限单测：`actuator.shell` 恒 `deny`、超 `allowTargets`/日配额拒执行、`ask-on-call` 挂起经审批后继续并写 `audit.jsonl`；③ Mock Ollama 验证 `ModelArbiter` 互斥卸载逻辑 | B1, B2 |
| **B4** | Memory 最小实现（SQLite + FTS5 + 一次性迁移）、Persona 与 Context 组装 | 新增 `packages/core/src/memory/**`、`packages/core/src/context/**` 及单测 | ① SQLite + FTS5 单测覆盖 `write / search / get / delete / annotate` 及中文分词/子串检索；② 迁移脚本导入虚构样例 `fish-memory` JSON 并全部可检索；③ 多 `context-provider` 按 `priority` 数值降序合并、超 `maxChars` 截断、超时片段跳过不阻塞 | B1, B2 |
| **B5** | 会话管理、防抖/人性化管线、主动性节流与 `control-bridge`（6710 兼容层） | 新增 `packages/core/src/session/**`、`packages/core/src/pipeline/**`、`packages/core/src/scheduler/proactive.ts`、`packages/core/src/control-bridge/**`、`packages/core/src/index.ts` 及集成测试 | ① 移植 `humanize.test.mjs`、`splitlines.test.mjs` 全部通过；② 1200ms 防抖与串行排队单测通过；③ 仅启用新核心监听独立端口（如 6711）跑通 `/health`、`/state`、`/reload-persona`、`/reset-session`、`/chat/send`、`/chat/state`、`/chat/approve`、`/chat/policy` 全链路；④ 现有 `python -m unittest discover -s control/tests -p "test_*.py"` 全绿 | B3, B4 |
| **B6** | **双跑对照与基线验收（回退决策点）** | 新增切换配置支持（仅配置/启动脚本级小改，或先用独立启动脚本）、端到端对照测试脚本与验收报告 `docs/rfc/m1-acceptance-report.md` | ① 新核心接管内置面板对话 + `examples/channel-stdio` + 真实用户配置模型 API，连续完成 20 轮含工具审批、记忆写入检索、人格重载、会话重置的实测；② 逐项核对第 2.1 节 11 项行为对齐清单；③ 输出与旧 DSH 路径的延迟/稳定性/体验对照结论 | B5 |

### 回退决策点（B6）与量化判据（遵循 ADR-0001 后果第 4 条）

- **决策点位置**：**B6 完成后、进入 M2 之前**。
- **通过标准**：第 2.1 节 11 项行为对齐全部通过；连续 20 轮面板实测零未捕获崩溃、工具审批与记忆检索准确率不低于旧路径、单轮核心自身开销（不含外部 LLM RTT）< 150ms。
- **触发回退 ADR-0001 重审的判据（满足任一条即暂停 M2，回到 ADR-0001 重评，禁止长期双轨）**：
  1. 多步工具调用闭环或面板审批挂起/恢复机制出现系统性死锁或模型兼容性缺陷，在合理修复周期（1 周内）无法稳定。
  2. SQLite + FTS5 记忆检索在中文日常对话上的召回体验明显倒退，且不引入重型向量/外部服务无法弥补。
  3. 端到端体验基线（会话连贯性、人格一致性、防抖/人性化发送、内存占用）明显劣于旧 DSH 路径，修复代价超出预期。

---

## 5. 双跑与切换

### 5.1 新旧核心并行期间的数据共存与迁移

| 数据域 | 旧 DSH 路径（保持只读或独立） | 新核心路径 | 并行策略 |
| --- | --- | --- | --- |
| 配置文件 | `<data>/model.json`、`persona.txt`、`personas.json`、`persona_examples.txt`、`secrets.json`、`vision.json`、`brain.json` | **只读共享同一份配置**（新核心不覆盖旧格式，专有配置写 `<data>/core/config.json`） | 单一配置源，避免用户填两遍 API Key 与人格 |
| 长期记忆 | `~/.dsh/fish-memory/*.json`（旧路径继续读写） | `<data>/core/memory.db`（SQLite + FTS5） | 切换前运行一次性迁移工具 `core migrate-memory --from ~/.dsh/fish-memory --to <data>/core/memory.db`（只读源目录，不删旧文件） |
| 短期会话 | `~/.dsh/storages/session_projcache/` + `<data>/pet/pet-state.json` | `<data>/core/sessions.db` + `<data>/core/state.json` | **隔离存储**，绝不共用 `pet-state.json` 或改写 DSH session 目录，防止格式冲突 |
| 审计与日志 | `<data>/logs/pet_qq.log`、`thoughts.log` | `<data>/logs/core.log`、`audit.jsonl`、`core-thoughts.log` | 独立日志文件，便于双跑排障对照 |

### 5.2 切换开关机制

1. **B5–B6 影子/并行验证阶段**：
   - 旧 DSH 核心继续占 `6710`；新核心通过独立启动命令与环境变量 `COMPANIONBOT_CORE_PORT=6711` 启动，验证所有核心接口与 `examples/channel-stdio`，**零影响现有 QQ/抖音/星露谷运行**。
2. **B6 验收后的切换开关**：
   - 在 `<data>/config.json` 增加显式开关 `"runtimeEngine": "dsh" | "core"`（默认 `"dsh"`，由用户手动开启 `"core"`）。
   - 当 `"runtimeEngine": "core"` 时，控制面 `services.py` / `connector.json` 将 `pet` 服务指向新 Node/TS 核心（监听 `6710`），不再拉起 `dsh.cmd`；B6 阶段先切换内置面板对话与核心服务，QQ/抖音/星露谷仍待 M2–M3 迁移完成才全面切离 DSH。

### 5.3 回滚方式与数据损失边界

- **回滚步骤（< 1 分钟）**：
  1. 停止新核心进程；
  2. 将 `<data>/config.json` 中 `"runtimeEngine"` 改回 `"dsh"`（或删掉该键）；
  3. 照常通过面板启动旧 `pet`（DSH）服务即可恢复。
- **数据损失边界**：
  - **零损失**：人格文件、模型配置、密钥、旧 `fish-memory` 与旧 DSH 历史会话（全过程未被新核心修改）。
  - **预期边界内不回流**：切换至新核心期间新产生的短期会话（`<data>/core/sessions.db`）和新增记忆（`<data>/core/memory.db`）不会自动反向写回旧 DSH 格式（若需保留，可用导出脚本导出为文本/JSON 备份）。

---

## 6. 风险与未知

以下事项在当前只读规划阶段无法直接确认，严禁假设为既定事实，须在对应批次开工前按“确认方法”核实：

| # | 未知 / 风险项 | 影响范围 | 确认方法 |
| --- | --- | --- | --- |
| 1 | **本机开发/运行环境的 Node.js 版本与路径** | B1 选型（是否可用 Node 22+ 原生 `node:sqlite` 与原生 ESM/TS 运行，以及打包分发是否自带 `node.exe`） | 此前执行 `node --version` 提示 `node` 不在默认 PATH；需检查 `<data>/config.json` 的 `node` 字段、定位本机 Node 安装路径并执行 `<node.exe> -v` 确认主版本。 |
| 2 | **SQLite 驱动与中文 FTS5 分词方案** | B4 `memory` 模块（若用 `node:sqlite` 无 C++ 编译依赖但需 Node ≥ 22.5；若用 `better-sqlite3` 需处理 Windows 原生模块打包；SQLite 默认 `unicode61` tokenizer 对无空格中文检索召回有限） | 确认 Node 版本后决定驱动；在 B4 前用少量虚构中文记忆样例测试 `unicode61` + `LIKE` 混合或 `trigram` tokenizer 的召回率与体积。 |
| 3 | **现有 `~/.dsh/fish-memory/*.json` 真实数据 Schema** | B4 一次性迁移工具（当前仅看到 `control/plugin-configs/dsh-fish-memory.plugin-config.json` 中的 `policy` 配置，未读真实用户记忆条目字段结构） | 由用户在脱敏环境下检查 1 条真实记忆 JSON 的键名结构，或读 `control/data_admin.py` 中解析 `fish-memory` 的代码段确认所有字段名。 |
| 4 | **DeepSeek / Anthropic 原生 Messages 协议差异** | B3 `brain` 适配（`control/model_config.py:72-74` 显示现有 `deepseek` 与 `anthropic` 走 Messages 协议且有 `reasoningEffort` 差异，而 RFC §12.1 规定 v1 统一 OpenAI 兼容协议） | 确认用户当前及目标 DeepSeek/Anthropic 端点是否全部支持 OpenAI 兼容 `/v1/chat/completions`（含 `reasoning_content` 与 Tool Calling）；若需兼容 Anthropic 原生协议，需明确是放进 B3 内置适配还是作为独立 Provider 插件。 |
| 5 | **`tests/behavior/baseline.last.json` 的作用与运行方式** | B6 回归验收（目前仅见文件在 `tests/behavior/`，未读其测试驱动脚本） | 读 `tests/behavior/` 目录下全部脚本与说明，确认其是否可复用为 B6 自动化体验基线测试。 |
| 6 | **MCP 官方 TypeScript SDK 依赖引入审批** | B3 `mcp-client`（M0 约束不引入新依赖；M1 引入 `@modelcontextprotocol/sdk` 与 `typescript` 需明确依赖白名单与许可证核对） | M1 B1 开工前由项目负责人（Zheng）确认 `packages/core` 允许引入的最小 MIT/Apache-2.0 npm 依赖清单（建议控制在 `typescript`、`@modelcontextprotocol/sdk`、`ajv` 或轻量校验器等极少数包）。 |
| 7 | **主动性调度策略归属（RFC §15.1 未决项）** | B5 `scheduler`（核心只做节流与配额框架，还是内置默认定时触发规则） | 由项目负责人确认：M1 是否先只实现节流/冷却/配额框架（对齐现有 `pet.js` 与 `autonomy.mjs` 行为），具体触发策略留给插件或 M2 之后决定。 |
