# M3.5 验收报告：AstrBot 兼容宿主（`packages/astrbot-host`）

| 字段 | 内容 |
| --- | --- |
| 状态 | **Completed（6/6 项验收判据通过，覆盖面与边界如实记录）** |
| 日期 | 2026-12-30 |
| 依据 | `tmp/m35-task.md`、`tmp/rfc-0001.md` §6.5、`docs/rfc/compat-assessment.md` |
| 核心改动 | **零改动**（未修改 `packages/core`、`packages/protocol`、`packages/astrbot-wrapper`、`packages/plugin-*`、`control/`、`desktop/`、`dsh-plugins/` 或用户配置） |
| 新增依赖 | **零新增依赖**（Node 侧纯内置模块；Python 垫片与运行器纯标准库） |
| Git 基线 | `main` @ `beb103d`，`git status --porcelain` **59 行**（`D LICENSE` 及既有脏工作区未动，未 commit/push） |

---

## 1. 交付范围与文件清单

### 1.1 `packages/astrbot-host/`（正向兼容宿主）

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `packages/astrbot-host/package.json` | 445 | `private: true`，`type: "module"`，零外部依赖 |
| `packages/astrbot-host/src/index.mjs` | 353 | 统一导出安装器、YAML 解析器与策略/消息桥接函数 |
| `packages/astrbot-host/src/yaml-subset.mjs` | 9646 | 手写严格最小 YAML 子集解析器；不支持的语法（`---`/`...`/`&`/`*`/`!`/`\|`/`>`/嵌套 map/Tab 缩进/重复键）显式抛 `YamlSubsetError` |
| `packages/astrbot-host/src/installer.mjs` | 15107 | 解析 `metadata.yaml`、`_conf_schema.json`（含 `key/token/secret/password` 自动标 `format: "secret"`）、`requirements.txt`（只读解析缺失与风险指令，`autoInstall: false`）、静态扫描 `main.py` 装饰器，生成并通过 `validateManifest()` 校验 RFC-0001 v2 manifest；预留 `venv` 接口位（`created: false`） |
| `packages/astrbot-host/src/policy-bridge.mjs` | 2767 | `executeAstrBotActionWithPolicy()` 接入核心 `PolicyEngine` 三级审批与基线 deny；`attachAstrBotMessageBridge()` 高优先级订阅 `channel.message.received`，命中返回 `{ handled: true }` 防双重回复 |
| `packages/astrbot-host/python/runner.py` | 24709 | stdio JSON-RPC 2.0 单插件子进程宿主：启动即捕获真实 `stdout` 并重定向 `sys.stdout -> sys.stderr`；独立读线程即时兑现 `secrets.get` 响应防死锁；纵深防御屏蔽 `subprocess`/`os.system`/`os.popen`；`asyncio.wait_for` 超时熔断 |
| `packages/astrbot-host/python/astrbot/__init__.py` | 112 | 垫片根包 |
| `packages/astrbot-host/python/astrbot/api/__init__.py` | 1143 | 统一导出与绑定 `stderr` 的 `logger` |
| `packages/astrbot-host/python/astrbot/api/all.py` | 123 | `astrbot.api.all` 重导出 |
| `packages/astrbot-host/python/astrbot/api/star.py` | 2362 | `Star`、`Context`、`AstrBotConfig`、`register`、`SecretDeniedError` |
| `packages/astrbot-host/python/astrbot/api/event/__init__.py` | 8105 | `AstrMessageEvent`、`MessageChain`、`MessageEventResult`、`EventMessageType`、`filter` 装饰器（`command`/`llm_tool`/`event_message_type`/`regex`） |
| `packages/astrbot-host/python/astrbot/api/message_components.py` | 3588 | `Plain`/`Image`/`Record`/`File`/`At`/`Reply` 及 RFC-0001 `MessagePart[]` 双向转换 |
| `packages/astrbot-host/tests/astrbot-host.test.mjs` | 16285 | 6 组串行单测（YAML 子集、安装器/清单校验、命令运行与防重、LLM 工具审批、护栏拦截、超时与崩溃熔断） |

### 1.2 自写虚构样例插件（`examples/`）

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `examples/astrbot-sample-command/metadata.yaml` | 225 | `sample_command`（块序列 `tags`） |
| `examples/astrbot-sample-command/_conf_schema.json` | 268 | 含 `reply_prefix` 与 `api_token`（触发 `format: "secret"`） |
| `examples/astrbot-sample-command/requirements.txt` | 127 | 声明虚构依赖 `fictional-astrbot-dep>=1.0.0`（仅报告缺失，不安装） |
| `examples/astrbot-sample-command/main.py` | 2262 | `SampleCommandPlugin(Star)`：`/ping`、`/echo` 及探针 `probe_shell`/`probe_secret`/`probe_crash`/`probe_timeout` |
| `examples/astrbot-sample-llm-tool/metadata.yaml` | 237 | `sample_llm_tool`（行内数组 `tags`） |
| `examples/astrbot-sample-llm-tool/_conf_schema.json` | 174 | 含 `default_unit`（`enum: ["C", "F"]`） |
| `examples/astrbot-sample-llm-tool/requirements.txt` | 65 | 仅注释，零外部依赖 |
| `examples/astrbot-sample-llm-tool/main.py` | 2593 | `SampleLlmToolPlugin(Star)`：`fictional_weather`、`safe_calc` 及探针 `probe_shell_tool`/`probe_secret_tool` |

### 1.3 验证脚本与报告

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `tmp/m35-verify.mjs` | 9014 | 覆盖全部 6 项验收的端到端实测脚本（临时安装目录与子进程在 `finally` 清理） |
| `docs/rfc/m35-report.md` | 本文件 | M3.5 验收报告 |

---

## 2. 六项验收标准与实测证据

### 2.1 E2E 验收命令与原始输出摘要

命令：
```powershell
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:NODE_OPTIONS = "--max-old-space-size=128 --v8-pool-size=1"
C:\Users\Arbor\AppData\Local\Programs\Strata\node\node.exe --max-old-space-size=256 --v8-pool-size=1 tmp/m35-verify.mjs
```
退出码：`0`

原始输出（核心证据行）：
```text
[M3.5-1] MANIFEST_OK {"cmdId":"astrbot.sample-command","cmdFeatures":["command.ping","command.echo","command.probe-shell","command.probe-secret","command.probe-crash","command.probe-timeout","astrbot.message.handle","astrbot.events"],"cmdSecretFields":["api_token"],"cmdMissingReqs":["fictional-astrbot-dep>=1.0.0"],"cmdVenvCreated":false,"toolId":"astrbot.sample-llm-tool","toolFeatures":["tool.fictional-weather","tool.safe-calc","tool.probe-shell-tool","tool.probe-secret-tool"]}
[M3.5-2] RUNTIME_OK {"commandReply":"[ECHO] hello m35","skippedDefaultCount":1,"weather":"mistvale: 14.0C, Light fog (fictional)","calc":"56"}
[M3.5-4] GUARDRAILS_OK {"policyShell":"hard_baseline_deny","runnerShell":"permission_denied","cmdSecret":"secret_denied","toolSecret":"secret_denied","auditEntries":3}
[M3.5-3] CIRCUIT_BREAKER_OK {"timeoutErrorCode":"timeout","cmdFinalState":"disabled","cmdFeaturesRemoved":true,"siblingState":"running","siblingCalc":"3"}
[M3.5-5] ZERO_PLUGIN_CORE_OK {"sections":0,"hasPrompt":false,"plainDelivered":1}
ALL_M35_E2E_PASSED
```

### 2.2 逐项验收对照表

| # | 验收标准 | 结论 | 证据 |
| :---: | --- | :---: | --- |
| 1 | 两样例经安装器生成 manifest 并通过协议校验 | **PASS** | `astrbot.sample-command` 与 `astrbot.sample-llm-tool` 均通过 `validateManifest()`（`validation.ok === true`）；`actuator.shell`/`actuator.input`/`sense.screen` 均声明为 `deny`，`identity.send-as-user` 默认 `ask-on-call`（`dailyQuota: 50`）；`api_token` 被标 `format: "secret"`；`fictional-astrbot-dep>=1.0.0` 仅报告缺失且 `autoInstall: false`；`venv.created === false`（`mode: "interface-only"`）。 |
| 2 | 核心 `plugin-host` 真实拉起兼容宿主：命令回复 & LLM 工具注册调用 | **PASS** | `astrbot.sample-command` 经 `attachAstrBotMessageBridge` 收到归一化 `channel.message.received`（`/echo hello m35`）后回复 `[ECHO] hello m35` 并返回 `{ handled: true }`，阻断默认消费者（`skippedDefaultCount: 1`）；`astrbot.sample-llm-tool` 注册 `tool.fictional-weather` 与 `tool.safe-calc`（`exposeAsTool: true`），经 `PolicyEngine` 审批后返回 `mistvale: 14.0C, Light fog (fictional)` 与 `56`；单测同时覆盖 `/ping`、`你好呀` 透传默认 Brain 及 `ask-on-call` 用户拒绝路径（`user_rejected`）。 |
| 3 | 插件崩溃/超时被熔断，核心照常对话 | **PASS** | `command.probe-timeout`（180ms 注入）返回 `{ status: "failed", errorCode: "timeout" }`，宿主进程保持 `running`；`command.probe-crash`（`os._exit(42)`）触发第 1 次重启恢复，第 2 次崩溃后 `PluginHost`（`maxConsecutiveCrashes: 2`）熔断将其置为 `disabled` 并注销 `command.ping` 等全部 features；同宿主下的兄弟插件 `astrbot.sample-llm-tool` 持续 `running` 且 `tool.safe-calc(1+2)` 正常返回 `3`。 |
| 4 | 权限护栏：shell 与读 secrets 均被拒 | **PASS** | 核心侧 `PolicyEngine` 拒绝 `actuator.shell`（`hard_baseline_deny`）并落盘审计日志（`auditEntries: 3`）；绕过策略直调时 Python 宿主纵深防御拒绝 `command.probe-shell` 与 `tool.probe-shell-tool`（`permission_denied`）；`command.probe-secret` 与 `tool.probe-secret-tool` 请求未声明密钥均被核心 `PluginInstance` 以 JSON-RPC `-32004` 拒绝（`secret_denied`），返回体与日志不含测试密钥原文。 |
| 5 | 可删除性：移除宿主后核心照常对话；core/protocol 源码扫 `astrbot` 0 命中 | **PASS** | 忽略大小写扫描 `packages/core/src` 与 `packages/protocol/src` 匹配 `astrbot`：**`CORE_PROTOCOL_ASTRBOT_HITS=0`**；零插件状态下 `ContextAssembler.assemble({ sources: [] })` 与 `EventBus` 正常交付（`plainDelivered: 1`）。 |
| 6 | 全量既有测试不回归 + 新增单测全过 + `tsc` 双包零错 | **PASS** | 全部串行小堆执行并通过，详见 §2.3。 |

### 2.3 全量类型检查与回归测试明细

| 套件 | 执行环境与目标 | 退出码 | 结果 | 耗时 |
| --- | --- | :---: | --- | ---: |
| `tsc --noEmit` (`protocol`) | `packages/protocol/tsconfig.json` | 0 | 零错误 | — |
| `tsc --noEmit` (`core`) | `packages/core/tsconfig.json` | 0 | 零错误 | — |
| `packages/protocol` | `dist/tests/*.test.js` | 0 | **8/8 pass** | 51.5ms |
| `packages/core` | `dist/tests/*.test.js` | 0 | **46/46 pass** | 3377.5ms |
| `packages/plugin-relationship` | `tests/*.test.mjs` | 0 | **7/7 pass** | 76.5ms |
| `packages/plugin-voice` | `tests/*.test.mjs` | 0 | **3/3 pass** | 109.2ms |
| `packages/astrbot-wrapper` | `tests/*.test.mjs` | 0 | **1/1 pass** | 115.1ms |
| `packages/plugin-channel-qq` | `tests/*.test.mjs` | 0 | **5/5 pass** | 130.6ms |
| `packages/plugin-stardew` | `tests/*.test.mjs` | 0 | **6/6 pass** | 273.9ms |
| `packages/astrbot-host`（新增） | `tests/*.test.mjs` | 0 | **6/6 pass** | 1238.5ms |
| Python `py_compile` | `packages/astrbot-host/python/**`、`examples/astrbot-sample-*/main.py` | 0 | **全部通过，`PYCACHE_COUNT=0`** | — |
| Python `control/tests` | `pythoncore-3.14-64\python.exe -m unittest discover -s control\tests -p "test_*.py"` | 0 | **169/169 OK** | 22.247s |

Node 均使用 `C:\Users\Arbor\AppData\Local\Programs\Strata\node\node.exe`（v24.12.0），参数 `--max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1`。

---

## 3. 覆盖面与未覆盖面（如实说明，不编造兼容率）

本批次仅在两个自写虚构样例上完成端到端验收，**未下载或实测任何外部 AstrBot 社区插件，因此不提供社区插件实测兼容率数字**。

### 3.1 已实现面

- **元数据与安装器**：`metadata.yaml` 最小严格 YAML 子集（标量、引号、布尔/数字/null、行内数组、单层块序列；非支持语法显式报错）、`_conf_schema.json` → JSON Schema Draft 2020-12（含密钥字段标 `format: "secret"`）、`requirements.txt` 只读缺失与风险指令报告、`main.py` 静态装饰器扫描。
- **插件生命周期与通信**：`Star`、`Context`、`AstrBotConfig`、`register`、`initialize`/`start`/`stop`(`terminate()`)/`health`/`onConfigChanged`/`context.get`/`action.execute`、插件→核心 `event.emit` 与 `secrets.get`（独立读线程防死锁）。
- **消息与装饰器**：`AstrMessageEvent`、`MessageChain`、`MessageEventResult`、`Plain`/`Image`/`Record`/`File`/`At`/`Reply` 与 RFC-0001 `MessagePart[]` 互转；`@filter.command`（含别名与 `handled: true` 防双重回复）、`@filter.llm_tool`（同步/异步返回）、`@filter.regex`、`@filter.event_message_type`。
- **隔离与护栏**：每个插件独立子进程、`stdout` 隔离、`actuator.shell`/`actuator.input`/`sense.screen` 默认 `deny`、Core `PolicyEngine` 审批与审计、Python 运行时 `subprocess`/`os.system`/`os.popen` 纵深拦截、`secrets.get` 未授权拒绝、单次动作超时与连续崩溃熔断。

### 3.2 未实现 / 明确不承诺面

- **平台专属原生 API**：不模拟 `event.bot`（OneBot/NapCat/微信/Telegram 原生群管、禁言、戳一戳、好友列表等）。
- **AstrBot 内部框架对象**：不支持直接读写 AstrBot 内部 SQLite/JSON 数据库、WebUI 路由挂载、替换 AstrBot 内部 Provider/Pipeline/PersonaManager、或 `context.llm_generate(...)` 主动调用大模型。
- **依赖自动安装与真实独立 venv**：`requirements.txt` 只解析报告，`venv` 仅保留接口配置位（`mode: "interface-only"`, `created: false`）；不执行 `pip install`、不联网。
- **完整 YAML 规范**：锚点/别名、标签、块标量、多文档、嵌套 map 不支持且会直接报错。
- **OS 级沙箱**：Python 运行时的 `subprocess`/`os.system`/`os.popen` 包装仅属纵深防御，不构成针对恶意原生扩展/ctype/系统调用的 OS 级沙箱（亦无法阻止像测试探针 `os._exit` 这样的进程自杀，而是依赖 `PluginHost` 崩溃熔断隔离）。
- **跨进程 LLM 工具参数自动 JSON Schema 生成**：当前 `scanMainPy` 从 `@filter.llm_tool` 提取名称与首行 docstring；完整参数类型注解 → OpenAI JSON Schema 推断尚未落地。

---

## 4. 基线与清理核验

| 检查项 | 实测结果 |
| --- | --- |
| `git rev-parse --abbrev-ref HEAD` | `main` |
| `git rev-parse --short HEAD` | `beb103d` |
| `git status --porcelain` | **59 行**（与基线一致，` D LICENSE` 未动，新增内容均落在既有未跟踪的 `packages/`、`examples/`、`docs/`、`tmp/` 内） |
| 端口监听 (`6710` / `6711` / `8123`) | `PORT_6710_LISTEN=0`、`PORT_6711_LISTEN=0`、`PORT_8123_LISTEN=0` |
| 残留进程 (`astrbot-host\|m35-verify\|astrbot-sample`) | `LEFTOVER_PROCS=0` |
| `__pycache__` 目录 (`packages/`、`examples/`) | `PYCACHE_DIRS=0` |
