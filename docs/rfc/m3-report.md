# M3 验收报告：QQ OneBot 渠道接口 + 星露谷陪玩插件

| 字段 | 内容 |
| --- | --- |
| 状态 | **Completed（6/6 项验收判据通过，含既有/结构性边界如实记录）** |
| 日期 | 2026-12-30 |
| 依据 | `tmp/m3-task.md`、`tmp/rfc-0001.md`、M2 范式 `docs/rfc/m2-report.md` |
| 核心改动 | **零改动**（未修改 `packages/core`、`packages/protocol`、`packages/astrbot-wrapper`、`control/`、`desktop/` 或 `dsh-plugins/`） |
| Git 基线 | `main` @ `beb103d`，`git status --porcelain` **59 行**（与基线一致，`D LICENSE` 及既有脏工作区未动，未 commit/push） |

---

## 1. 执行摘要与编排分派

本批次按 `/swarm` 编排完成两项互相隔离的原生 RFC-0001 v2 插件交付与独立只读核验：

| 角色 / 成员 | 工作面 | 允许写范围 | 交付与结果 |
| --- | --- | --- | --- |
| `qq-builder` | 工作面 A：`official.channel-qq` | `packages/plugin-channel-qq/**`、`tmp/m3-qq-verify*` | 零依赖 OneBot v11 HTTP + 最小 RFC 6455 WS 接口插件、单测 5/5、E2E 全过、AstrBot 包装产物生成 |
| `stardew-builder` | 工作面 B：`official.stardew` | `packages/plugin-stardew/**`、`tmp/m3-stardew-verify*` | 零依赖只读星露谷状态插件（文件/HTTP 双源）、虚构样例数据、单测 6/6、E2E 全过、AstrBot 包装产物生成 |
| `inspector` | 独立只读核验与报告 | 仅 `docs/rfc/m3-report.md`（及清理 `py_compile` 产生的 `__pycache__`） | 复跑全部 E2E、全量回归与新单测、耦合与敏感内容扫描、AstrBot 幂等性/语法校验、端口与进程核验 |

---

## 2. 新增文件清单

### 2.1 `packages/plugin-channel-qq/`（`official.channel-qq`）

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `packages/plugin-channel-qq/package.json` | 309 | `private: true`，`type: module`，零外部依赖 |
| `packages/plugin-channel-qq/manifest.json` | 1453 | `category: "channel"`，`secretsDelivery: "rpc"`，`managedProcesses: []`，`channel.receive`（`event-source`）+ `channel.send`（`action`，`exposeAsTool: false`，`supportedParts: ["text", "image"]`，`supportsReplyTo: true`） |
| `packages/plugin-channel-qq/src/main.mjs` | 7849 | stdio JSON-RPC 2.0 服务端；在 `rl.on('line')` 内即时兑现插件→核心 `secrets.get` 响应，避免死锁 |
| `packages/plugin-channel-qq/src/onebot-client.mjs` | 32611 | 纯 Node 内置模块（`http`/`https`/`crypto`/`url`）；OneBot HTTP + 最小 RFC 6455 WS + 可选轮询、入站归一化、`handled` 标记、`redactToken()` 脱敏、优雅降级 |
| `packages/plugin-channel-qq/tests/channel-qq.test.mjs` | 17525 | 5 组单测 |
| `packages/plugin-channel-qq/astrbot/metadata.yaml` | 280 | AstrBot 包装元数据 |
| `packages/plugin-channel-qq/astrbot/main.py` | 5538 | AstrBot `Star` 桥接脚本（纯 Python 标准库） |

### 2.2 `packages/plugin-stardew/`（`official.stardew`）

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `packages/plugin-stardew/package.json` | 281 | `private: true`，`type: module`，零外部依赖 |
| `packages/plugin-stardew/manifest.json` | 1273 | `category: "extension"`，`managedProcesses: []`，`stardew.context`（`context-provider`，`priority: 60`，`maxChars: 600`）+ `stardew.state.get`（`action`，`exposeAsTool: true`） |
| `packages/plugin-stardew/src/main.mjs` | 5228 | stdio JSON-RPC 2.0 服务端；实现冻结方法集，未知动作返回 `rejected` |
| `packages/plugin-stardew/src/state-reader.mjs` | 14374 | 纯 Node 内置模块（`fs`/`http`/`https`/`path`）；支持 `stateFile` / `stateUrl`、1 MiB 上限、`maxChars` 截断、分节查询 `all\|player\|farm\|crops\|quests` 与优雅降级 |
| `packages/plugin-stardew/tests/fixtures/sample-state.json` | 726 | 纯虚构游戏状态样例（`"Starlight Farm"`，Spring Day 14 Year 1，Sunny） |
| `packages/plugin-stardew/tests/stardew.test.mjs` | 12705 | 6 组单测 |
| `packages/plugin-stardew/astrbot/metadata.yaml` | 209 | AstrBot 包装元数据 |
| `packages/plugin-stardew/astrbot/main.py` | 6365 | AstrBot `Star` 桥接脚本（含 `get_stardew_context` 与 `@filter.llm_tool(name="stardew_state_get")`） |

### 2.3 验证脚本与报告

| 文件 | 大小 (Bytes) | 说明 |
| --- | ---: | --- |
| `tmp/m3-qq-verify.mjs` | 10494 | `official.channel-qq` 真实 `PluginHost` + Mock OneBot HTTP/WS E2E 验证脚本 |
| `tmp/m3-stardew-verify.mjs` | 7530 | `official.stardew` 真实 `PluginHost` + `ContextAssembler` 优先级/双源/降级 E2E 验证脚本 |
| `tmp/m3-task.md` | 4532 | M3 任务书（既有输入） |
| `docs/rfc/m3-report.md` | 本文件 | M3 独立验收报告 |

---

## 3. 六项完成标准验收证据

| # | 完成标准 | 结论 | 复核命令 / 检查方法与实测结果 |
| :---: | --- | :---: | --- |
| 1 | 真实 `PluginHost` E2E（QQ 入站/防重/`channel.send`；星露谷状态注入与 priority 排序） | **PASS** | `$env:NODE_OPTIONS="--max-old-space-size=128 --v8-pool-size=1"; node --max-old-space-size=256 --v8-pool-size=1 tmp/m3-qq-verify.mjs` → **exit 0**，`ALL_M3_QQ_E2E_PASSED`：`[PASS] (1)` Mock WS 入站到达 Core `EventBus` 且通过 `validateEvent`；`[PASS] (2)` 高优先级拦截器 `{ handled: true }` 阻断 `isDefault` 消费者（`skippedDefaultCount === 1`）；`[PASS] (3)` `channel.send` 带 `Authorization: Bearer <secret>` 抵达 Mock HTTP 且 `health ok`；`[PASS] (5)` 完整清理。<br>`tmp/m3-stardew-verify.mjs` → **exit 0**：`[M3-SD-1]` `official.relationship`（`priority: 80`）排在 `official.stardew`（`priority: 60`）之前；`[M3-SD-2]` 文件模式分节查询与只读拒绝通过；`[M3-SD-3]` HTTP 源模式通过（`source=http farm=Lantern HTTP Farm`）；`[M3-SD-5]` 完整清理。 |
| 2 | 后端未配置/不可达优雅降级（两插件） | **PASS** | 两 E2E 均验证未配置/缺失文件/不可达端点下 `health.status === "degraded"`、`channel.send` 与 `stardew.state.get` 返回结构化 `failed`、`context.get` 返回安全空文本 `""`，插件持续运行无崩溃且无 token 泄漏。<br>静态复核：`official.channel-qq/manifest.json` 含 `supportedParts: ["text", "image"]`、`supportsReplyTo: true`；`official.stardew/manifest.json` 含 `priority: 60`、`maxChars: 600`；`plugin-channel-qq/src/main.mjs` 在 `rl.on('line')` 中直接 resolve `secrets.get` 响应，避免 stdin 死锁，`redactToken()` 防止 token 出现在错误/日志中。 |
| 3 | 可删除性与零核心耦合 | **PASS** | ① 核心零新耦合：在 `packages/core/src` 与 `packages/protocol/src` 扫描 `official.channel-qq`/`plugin-channel-qq`/`onebot`/`stardew`/`official.stardew`/`plugin-stardew`/`snowluma` 均 **0 命中**（广义正则 `qq\|onebot\|stardew\|snowluma\|douyin` 命中的 11 行全部为 M1 既有通用测试夹具或回复前缀清洗正则，详见 §4.1）；② 插件目录敏感/捆绑检查：仅 4 处声明“不含 SnowLuma/登录态”的说明性文字，零 SnowLuma 本体、零登录态、零抖音自动化、零游戏二进制/素材、零硬编码密钥；③ 零新依赖：`plugin-channel-qq`、`plugin-stardew` 均无 `dependencies`/`devDependencies`，`protocol` 与 `core` 依赖未变；④ 零插件核心运行：`FeatureRegistry` 空表 + `ContextAssembler.assemble({ sources: [] })` 输出 `sources=0 sections=0 warnings=0 skipped=0 has_prompt=true`（**exit 0**）。 |
| 4 | AstrBot 包装产物校验 | **PASS（渠道型如实注明限制）** | ① 两个插件均存在 `astrbot/{metadata.yaml,main.py}`，纯 Python 标准库，无本机绝对路径（`D:\`/`C:\`/`/Users/`）与密钥；② `python -m py_compile` 均 **exit 0**，执行后立即删除 `__pycache__`（核验 `PYCACHE_COUNT=0`）；③ 内存调用 `renderMetadataYaml()` 与 `renderMainPy()` 比对磁盘产物：两插件均为 `meta_match=true main_match=true`（完全幂等）；④ `packages/plugin-stardew/astrbot/main.py` 暴露 `def get_stardew_context(self, conversation_id: str = "") -> dict:`（L131）与 `@filter.llm_tool(name="stardew_state_get")`（L138）。渠道型限制见 §4.2。 |
| 5 | 全部既有测试不回归 + 新增单测全过 | **PASS** | 全部串行小堆（`--max-old-space-size=256 --v8-pool-size=1 --test-concurrency=1`）执行并通过，详细明细见下表 §3.1。 |
| 6 | Git 基线、端口释放、进程/缓存清理与报告 | **PASS** | `git rev-parse --short HEAD` = `beb103d`，分支 `main`，`git status --porcelain` = **59 行**（未动 `D LICENSE` 及既有脏文件；`packages/protocol`、`packages/core`、`control/`、`desktop/`、`dsh-plugins/` 无新增改动）；端口 `6710` / `8123` `FREE`，`6711` 无 `LISTENING`（仅测试刚退出后的 2 个 `TimeWait` PID=0 短暂残留）；残留 M3 `node.exe` 进程 **0**；`packages/plugin-*/astrbot/__pycache__` **0**；`tmp/m3-*` 无残留临时目录。 |

### 3.1 全量类型检查与测试结果明细

Node.js 版本：`C:\Users\Arbor\AppData\Local\Programs\Strata\node\node.exe`（v24.12.0），参数：`--max-old-space-size=256 --v8-pool-size=1`（测试追加 `--test --test-concurrency=1`）。

| 检查项 / 测试套件 | 命令目标 | 退出码 | 结果 | 耗时 |
| --- | --- | :---: | --- | ---: |
| TypeScript 检查 (`protocol`) | `tsc -p packages\protocol\tsconfig.json --noEmit` | 0 | 零错误 | — |
| TypeScript 检查 (`core`) | `tsc -p packages\core\tsconfig.json --noEmit` | 0 | 零错误 | — |
| `packages/protocol` | `packages\protocol\dist\tests\*.test.js` | 0 | **8/8 pass** | 49.0ms |
| `packages/core` | `packages\core\dist\tests\*.test.js` | 0 | **46/46 pass** | 3322.2ms |
| `packages/plugin-relationship` | `packages\plugin-relationship\tests\*.test.mjs` | 0 | **7/7 pass** | 68.1ms |
| `packages/plugin-voice` | `packages\plugin-voice\tests\*.test.mjs` | 0 | **3/3 pass** | 104.2ms |
| `packages/astrbot-wrapper` | `packages\astrbot-wrapper\tests\*.test.mjs` | 0 | **1/1 pass** | 113.1ms |
| `packages/plugin-channel-qq`（新增） | `packages\plugin-channel-qq\tests\*.test.mjs` | 0 | **5/5 pass** | 137.5ms |
| `packages/plugin-stardew`（新增） | `packages\plugin-stardew\tests\*.test.mjs` | 0 | **6/6 pass** | 259.5ms |
| Python `control/tests` | `C:\Users\Arbor\AppData\Local\Python\pythoncore-3.14-64\python.exe -m unittest discover -s control\tests -p "test_*.py"` | 0 | **169/169 OK** | 20.516s |

---

## 4. 偏差、如实局限与后续建议

### 4.1 广义耦合扫描命中的 11 行 M1 既有代码

在 `packages/core/src` 与 `packages/protocol/src` 上执行广义正则 `qq|onebot|stardew|snowluma|douyin`（忽略大小写）：
- **`packages/protocol/src`**：0 命中。
- **`packages/core/src`**：11 命中，**全部为 M1 既有文件，M3 零修改、零引用 `official.channel-qq` / `official.stardew` / `onebot` / `stardew` / `snowluma`**：
  - `packages/core/src/pipeline/reply-pipeline.ts:16`：通用输出清洗正则 `.replace(/^[（(]?\s*(QQ|qq)\s*[^）)]*[）)]?\s*[:：]\s*/, '')`（剥离模型偶发泄露的前缀）。
  - `packages/core/src/tests/b5-session-bridge.test.ts:78-79`：跨渠道合并键测试中的字符串字面量 `'qq'` 与 `'douyin'`。
  - `packages/core/src/tests/policy-and-mcp.test.ts:45,61-62,71-72,87-88,127`：策略引擎单测中的模拟插件/动作 ID `'test.qq'`、`'test.douyin'`、`'douyin.like'`、`'douyin.comment'`。

### 4.2 AstrBot 包装器的渠道型局限

- `official.stardew` 属于 `context-provider` + `exposeAsTool: true` 动作，完美适配 `@companionbot/astrbot-wrapper`（`get_stardew_context` + `@filter.llm_tool(name="stardew_state_get")` 齐全）。
- `official.channel-qq` 属于 `channel` 渠道插件；`@companionbot/astrbot-wrapper` 面向 AstrBot `Star` 插件而非 AstrBot `Platform` 渠道事件流：
  - 不会自动注册 `event-source`（`channel.receive`）入站事件监听；
  - `channel.send` 为 `exposeAsTool: false`，不会暴露为 `@filter.llm_tool`；
  - 生成器当前的同步单行 `_rpc_call` 不处理插件主动发出的 `event.emit` 通知或双向 `secrets.get` RPC 请求（因此在包装器下调用时，`secrets.get` 会安全超时降级为无 token）。
- 本机未安装真实 AstrBot 运行时，故两插件的包装结论均仅限于结构、语法（`py_compile`）与幂等性校验。

### 4.3 环境差异记录（Python `PATH`）

- 本机 `PATH` 上的 `python` 指向 `C:\Users\Arbor\miniconda3\python.exe`（3.13.12），缺少 `psutil` 及 Python 3.14 标准库 `compression.zstd`，直接调用会报 12 个导入/环境错误与 7 个关联失败。
- 使用系统默认 Python 3.14（`py -3.14` / `C:\Users\Arbor\AppData\Local\Python\pythoncore-3.14-64\python.exe`）运行 `control/tests` 完整通过 **169/169 OK**。

### 4.4 后续建议（非本批次阻塞项）

1. 若后续需要在 AstrBot 中真实运行 `official.channel-qq`，应编写独立的 AstrBot `Platform` 适配器（支持双向异步 JSON-RPC 与 `event.emit` / `secrets.get` 转发）。
2. `packages/core/src/pipeline/reply-pipeline.ts` 与既有测试中的通用 `'qq'` / `'douyin'` 字符串可按需在独立重构任务中泛化为配置项/中性占位符，本批次严守范围未改动。
3. 本批次未连真实 QQ/抖音、未启动真实星露谷游戏、未打包发行产物；接入真实 OneBot 后端与本地模组 HTTP 端点前，建议由用户在本地配置 `qq.onebot.token`（经 `SecretsStore`）及仅限回环地址的白名单。
