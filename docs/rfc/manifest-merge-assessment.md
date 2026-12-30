# 现有声明式清单合并演进评估

| 字段 | 内容 |
| --- | --- |
| 状态 | Draft（M0 评估文档） |
| 日期 | 2026-12-29 |
| 评估对象 | `control/connector_manifest.py`、`control/plugin_config.py` → `docs/rfc/schemas/manifest.schema.json` |
| 依据 | RFC-0001 v2（第 2.1、6.2、7、8、12 节）、ADR-0001 |

> 本文仅做技术评估与映射设计，不修改任何现有代码。

---

## 1. 现状概览

仓库中已经存在两套较为成熟的声明式机制，恰好分别覆盖了新 `manifest.json` 中的两块子域：

1. **`control/connector_manifest.py`（托管服务清单）**：
   - 位于 `<data>/connector.json`，统一声明外部本地服务的启动命令、端口、进程命令行特征（`markers`）、健康探测（`health` / `stateRule` / `detector`）、就绪超时（`ready`）、日志路径与依赖关系（`requires`）。
   - 配合 `control/services.py` 与 `control/winjob.py` 实现了安全启停、防误杀校验与 Windows Job Object 托管。
   - `control/providers_config.py` 也已复用 `upsert_service` / `remove_service` 动态注册自定义语音/本地算力启动器。
2. **`control/plugin_config.py`（插件配置表单清单）**：
   - 扫描 `control/plugin-configs/*.plugin-config.json`、`dsh-plugins/*/plugin.config.json`、`node_modules/*/plugin.config.json`。
   - 声明 `store`（目标 JSON 文件路径、`root` 子键、`mirror` 镜像 glob）、`fields`（7 种类型：`number / integer / boolean / string / textarea / select / stringlist`，支持 `min/max/step/default/group/unit/secret/options`）和 `reload`（HTTP 热重载）或 `restartHint`。
   - 面板据此自动生成表单、校验字段、写入前自动备份并触发热重载。

---

## 2. 字段映射表

### 2.1 `control/connector_manifest.py` → `manifest.json` 的 `managedProcesses[]`

| 旧字段 (`connector.json`) | 新位置 (`manifest.schema.json`) | 映射说明 |
| --- | --- | --- |
| `id` | `managedProcesses[].id` | 直接映射，规范为小写 `[a-z0-9][a-z0-9_-]*` |
| `name` | `managedProcesses[].name` | 直接映射 |
| `ports[]` (`key`, `default`, `required`) | `managedProcesses[].ports[]` | 结构完全兼容，新 schema 限定端口范围 `1024–65535` |
| `markers[]` | `managedProcesses[].markers[]` | 直接映射，保留防误杀进程校验语义 |
| `health` (`kind`, `portKey`, `path`, `okWhen`) | `managedProcesses[].health` | 直接映射（`http` / `port` / `none`） |
| `start` (`kind`, `script`, `args`, `exe`, `command`, `cwd`, `nodeExe`) | `managedProcesses[].command[]` + `cwd` | **收敛**：不再区分 `powershell/python/node/exe/command` 5 种启动分支，统一为参数数组 `command[]`（禁止 shell 字符串） |
| `ready.seconds` | `managedProcesses[].readyTimeoutSec` | 简化为正整数超时秒数；探测方式直接复用 `health` 定义 |
| `plugin` / `managedBy` | **移除** | `managedProcesses` 内嵌于所属插件的 `manifest.json`，归属关系天然确定 |
| `group`、`subtitle`、`note`、`degradedNote`、`links` | 留给 UI 展示层或插件 `health()` 返回的可读说明 | 不进核心托管进程最小契约 |
| `enabled` | 移交核心插件启用状态管理 | 不再混在服务清单中手工改写 |
| `external: true`（如 `qq_client`） | **不纳入 `managedProcesses`** | 只读探测外部桌面应用属于插件自身 `health()` / `sense` 逻辑，核心不托管 |
| `detector`（`guard-lock` / `qq-client`）、`requires`、`logs` / `logTail`、`stateRule` | 见第 3 节缺口分析 | 需裁剪或由核心统一管理 |

### 2.2 `control/plugin_config.py` → `manifest.json` 的 `configSchema`（JSON Schema）

| 旧字段 (`plugin.config.json`) | 新位置 (`config.schema.json` / `manifest.json`) | 映射说明 |
| --- | --- | --- |
| `id`、`title`、`description` | `manifest.json` 顶层 `id` / `name` / `description` | 配置清单不再独立声明插件身份，直接归属插件 `manifest.json` |
| `fields[].key` | `properties.<key>` | 转为标准 JSON Schema 属性 |
| `fields[].type` (`number/integer/boolean/string/textarea/select/stringlist`) | `type` + `enum` / `items` / `x-ui` | `textarea` → `type: "string"` + UI 提示；`select` → `enum` + `x-enumLabels`；`stringlist` → `type: "array", items: {type: "string"}` |
| `fields[].min / max / step` | `minimum` / `maximum` / `multipleOf` | 直接映射标准 JSON Schema 关键字 |
| `fields[].default / title / description` | `default` / `title` / `description` | 直接映射 |
| `fields[].secret: true` | `format: "secret"` + `manifest.secretsDelivery` | 按 RFC §8/§12.3 由核心掩码存储，按 `rpc` 或 `env` 注入 |
| `fields[].group / unit` | `x-group` / `x-unit`（UI 扩展关键字） | 标准 JSON Schema 忽略 `x-*` 扩展，前端据此分组与显示单位 |
| `store` (`path`, `root`, `mirror`) | **废弃** | RFC §6.3/§12 规定插件配置由核心统一存储于 `data/plugins/<plugin-id>/` 并管理备份，插件不再指定任意磁盘路径或 glob 镜像 |
| `reload` (HTTP URL) / `restartHint` | 生命周期方法 `onConfigChanged(config)` | RFC §8 规定核心通过 stdio JSON-RPC 通知插件配置变更，由插件决定热更新或返回“需重启” |

---

## 3. 关键缺口与不兼容点

1. **存储所有权反转（`plugin_config.py`）**：
   - 旧模式是“面板替插件去改写插件私有文件（甚至跨目录 glob `mirror`，如 `dsh-fish-memory.plugin-config.json` 改写 `~/.dsh/fish-memory/*.json`）”。
   - 新契约是“核心拥有配置存储，启动时通过 `initialize` 传入、变更时通过 `onConfigChanged` 推送”。对于 M1 过渡期的第三方遗留插件（如未改写的 `dsh-fish-memory`），仍需保留旧适配器直到替换。
2. **自定义探测与 Windows 耦合（`connector_manifest.py`）**：
   - `detector: "guard-lock"`（读 `qq_guard.lock`）和 `detector: "qq-client"`（枚举 QQ 进程）是 QQ 专属硬编码，新核心不应保留任何插件专属 `detector`。
   - `{root}` / `{profile}` / `{ollama}` 等模板占位符在跨平台新核心中需收敛为极少数受控变量（如 `${pluginDir}`、`${dataDir}`、`${port:<key>}`），并在启动前由核心解析，不允许拼 shell 命令。
   - `services.py` 的 `stateRule` 有 4 种组合规则（`health` / `all-ports-and-health` / `first-port` / `health-status-ok`），新契约建议简化为“主端口 + HTTP 健康检查”或由插件自身 `health()` 汇总上报，避免核心维护复杂状态机。
3. **JSON Schema 与表单 UI 元数据**：
   - 纯 JSON Schema Draft 2020-12 没有原生的“字段分组（`group`）”“单位后缀（`unit`）”“多行文本框（`textarea`）”“选项中文标签（`options[].label`）”。
   - 需在 M1 约定一套极小的 `x-ui` 扩展规范（`x-group`、`x-unit`、`x-widget: "textarea"`、`x-enumLabels`），保证校验完全符合 Draft 2020-12，同时 UI 体验不低于现有 `plugin_config.py`。
4. **日志路径管理**：
   - 旧 `connector.json` 手工配置 `logs.out` / `logs.err` / `logTail`；新核心应统一按 `<data>/logs/plugins/<plugin-id>/<process-id>.log` 自动分配与轮转，无需插件声明文件名。
5. **动态用户自定义 Provider 启动器**：
   - `control/providers_config.py` 允许用户在界面上动态新增自定义 TTS/Ollama 启动器并写入 `connector.json`。在新架构下，这类“用户运行时新增的托管进程”属于对应 `provider` 插件的动态配置项，不应修改插件自身的只读 `manifest.json`，而应由核心提供受控的托管进程注册表或交由内置 Provider 管理器处理。

---

## 4. 迁移建议（M1–M3 分阶段演进）

1. **M1（双轨期，不破坏现有面板）**：
   - Node/TS 新核心按 `manifest.schema.json` 实现新插件加载、配置存储、`onConfigChanged` 推送与 `managedProcesses` 托管。
   - 保留 `control/connector_manifest.py` 与 `control/plugin_config.py` 服务尚未迁移的旧服务/旧插件，两者通过只读桥接向控制台暴露状态。
   - 在 M1 同步冻结 `x-ui` 表单扩展约定，复用 `plugin_config.py` 的前端表单渲染逻辑（支持从 JSON Schema 生成表单，兼容现有 `styles.css` 与 CSP 约束）。
2. **M2（试金石验证）**：
   - 迁移首个无复杂 UI 的后端（如 `dsh-voice` + `speaker`），实测把 `speaker/say_server.py` 从 `connector.json` 迁入插件 `manifest.json` 的 `managedProcesses`，并把配置从 `voice.json` 迁入 `config.schema.json`。
   - 验收：删除该插件后，`connector.json` 与面板均无残留条目。
3. **M3（全面收敛与退役）**：
   - 随 QQ / 抖音 / 星露谷迁出核心仓库，移除 `connector_manifest.py` 中的 `guard-lock`、`qq-client`、`snowluma`、`stardew_mcp` 默认项；`dsh-fish-memory` 替换完成后退役 `plugin_config.py` 的 `store.mirror` 机制。
   - 最终只保留单一事实来源：插件只读 `manifest.json` + 核心托管的 `<data>/plugins/<plugin-id>/config.json` 与 `secrets.json`。
