# M2 验收报告：原生关系插件试金石 + AstrBot 包装生成器

| 字段 | 内容 |
| --- | --- |
| 状态 | Completed（待复核） |
| 日期 | 2026-12-29 |
| 依据 | `tmp/m2-task.md`、`tmp/rfc-0001.md`（§6.5、§7–§9）、`tmp/adr-0001.md`、`docs/rfc/m1-implementation-plan.md` |
| 核心改动 | **零改动**（未修改 `packages/core`、`packages/protocol` 或任何既有业务代码与旧 `dsh-plugins/dsh-relationship/`） |

---

## 1. 改动文件清单

### 1.1 原生关系插件（`packages/plugin-relationship/`）
- `packages/plugin-relationship/manifest.json`（`id: official.relationship`，`apiVersion: 1.0`，`category: extension`，`entry.transport: stdio`，`permissions: []`）
- `packages/plugin-relationship/package.json`（`private: true`，`type: module`，零依赖）
- `packages/plugin-relationship/src/relationship-state.mjs`（纯状态演化模块 + 中性默认文案 + `dataDir/relationship.json` 原子落盘与内存态降级）
- `packages/plugin-relationship/src/main.mjs`（stdio JSON-RPC 2.0 服务端，冻结 7 个核心→插件方法，stderr 仅日志、stdout 纯 JSON-RPC）
- `packages/plugin-relationship/README.md`
- `packages/plugin-relationship/tests/relationship.test.mjs`（7 个单测用例）
- `packages/plugin-relationship/astrbot/metadata.yaml`（由 `@companionbot/astrbot-wrapper` 生成）
- `packages/plugin-relationship/astrbot/main.py`（由 `@companionbot/astrbot-wrapper` 生成）

### 1.2 AstrBot 包装生成器（`packages/astrbot-wrapper/`）
- `packages/astrbot-wrapper/package.json`（`private: true`，`type: module`，零依赖）
- `packages/astrbot-wrapper/src/generate.mjs`（零依赖 CLI 与函数库，幂等生成 `metadata.yaml` + Python 标准库 `main.py`）
- `packages/astrbot-wrapper/README.md`
- `packages/astrbot-wrapper/tests/generate.test.mjs`（生成器单测，含幂等性与 `py_compile`）

### 1.3 验证脚本与报告
- `tmp/m2-verify.mjs`（可复跑 M2 集成、可删除性与 AstrBot 产物校验脚本；临时沙箱测后自动删除）
- `docs/rfc/m2-report.md`（本报告）

---

## 2. 四项验收判据逐项结论与证据

| # | 验收判据 | 结论 | 实测命令与证据摘要 |
| :---: | --- | :---: | --- |
| 1 | 原生插件被 `PluginHost` 真实拉起，`context.get` 返回关系状态且 `priority=80` 正确，状态演化单测全过 | **达成** | ① `packages/plugin-relationship/tests/relationship.test.mjs`：**7/7 pass**（81.9ms）；② `tmp/m2-verify.mjs` 经 `packages/core` 的 `PluginHost` + `FeatureRegistry` 真实拉起 `official.relationship`，断言 `priority=80`、`maxChars=600`，`context.get` 初始返回 `关系状态：L2（熟人），好感度 40/100，心情：平静，累计对话 0 轮，共同经历 0 件。`，经 `action.execute(relationship.adjust, +5)` 演化后变为 `L3（亲近），好感度 45/100`，`stop()` 后进程退出、注册表清空 |
| 2 | 可删除性：移除/不加载插件后核心照常对话，核心零引用关系插件 | **达成** | ① `tmp/m2-verify.mjs` `[M2-2]` 在空 `FeatureRegistry`（零关系插件）下经 `ContextAssembler` + `runTurnLoop` + Mock OpenAI 完成对话（`无关系插件也能正常对话！`）；② `Select-String -Pattern 'official\.relationship\|plugin-relationship\|relationship'` 扫描 `packages/core/src` 与 `packages/protocol/src` 全部文件，命中数 **0** |
| 3 | AstrBot 包装产物结构校验通过（`metadata.yaml` 字段、`main.py` 语法、桥接协议一致），生成器有单测 | **达成** | ① `packages/astrbot-wrapper/tests/generate.test.mjs`：**1/1 pass**（154.6ms，验证幂等性、必填字段、全部 RPC 字面量、无绝对路径与 `python -m py_compile`）；② `tmp/m2-verify.mjs` `[M2-3]` 对已生成的 `packages/plugin-relationship/astrbot/{metadata.yaml,main.py}` 逐项校验并通过 `py_compile` |
| 4 | 全部既有测试不回归 + 新增测试全过 + 双包 `tsc --noEmit` 零错 | **达成** | ① `tsc --noEmit`：`packages/protocol` exit 0、`packages/core` exit 0；② `packages/protocol`：**8/8 pass**；③ `packages/core`：**46/46 pass**；④ 新增测试：`plugin-relationship` **7/7 pass** + `astrbot-wrapper` **1/1 pass**；⑤ Python `control/tests`：**169/169 OK** |

---

## 3. 状态规则移植对照表（`dsh-relationship` → `official.relationship`）

| 旧规则（`dsh-plugins/dsh-relationship/README.md`） | 新实现位置（`packages/plugin-relationship/`） | 说明 / 差异 |
| --- | --- | --- |
| 0–100 分数对应 L1–L5，阈值 `25/45/70/90`，初始 `40` | `src/relationship-state.mjs`：`DEFAULT_CONFIG`、`levelOf()`、`floorOf()` | 完全一致 |
| 对话每 30 轮 `+1`（显式计数） | `src/relationship-state.mjs`：`onTurn()`；RPC：`action.execute(relationship.on-turn)` | 完全一致 |
| 共同经历每件 `+2`（上限 100） | `src/relationship-state.mjs`：`addExperience()`；RPC：`action.execute(relationship.experience)` | 完全一致 |
| 模型加减分单次 `±5` 以内，必须写原因 | `src/relationship-state.mjs`：`adjust(delta, reason)`；RPC：`action.execute(relationship.adjust)` | 超限钳制至 `[-5, +5]`；**收紧为 `reason` 必填**（为空直接返回 `rejected`） |
| 每日衰减：离开 1 天 `-1`，最多按 3 天，下限 `5`，每日一次 | `src/relationship-state.mjs`：`applyDecay()` | 完全一致 |
| 生闷气：单次 `-5` 及以上或分数 `< 40`，持续 `120` 分钟；`forgive` `+3` 并立即消气 | `src/relationship-state.mjs`：`sulk()`、`currentMood()`、`forgive()` | 完全一致 |
| `snapshot()` / `render()` 中性默认文案、可由配置注入 `profile`、`address` 为空不出现称呼段 | `src/relationship-state.mjs`：`DEFAULT_PROFILE`、`resolveProfile()`、`snapshot()`、`render(600)`；RPC：`context.get(relationship.context)` | `render()` 显式包含档位、档名、分数、心情、轮数、经历与最近原因，且受 `maxChars=600` 约束 |
| 数据文件位于 `<dataDir>/relationship.json`，不越界读写 | `src/relationship-state.mjs`：`save()`（原子写）；`dataDir` 缺失/不可写时退化为内存态并在 `health()` 报 `degraded` | 移除旧 `pet-state.json` / `affection.json` / `personas.json` 外部路径读取 |

---

## 4. AstrBot 字段映射与桥接核对表

| 原生 `manifest.json` | 生成产物 | 映射结果（`official.relationship`） |
| --- | --- | --- |
| `id` (`official.relationship`) | `metadata.yaml` `name` / `author` | `name: astrbot_plugin_official_relationship`、`author: official` |
| `name` / `description` | `metadata.yaml` `display_name` / `desc` | `display_name: Relationship`、`desc: 0-100 relationship score ...` |
| `version` / `license` | `metadata.yaml` `version` / `license` | `version: 0.1.0`、`license: MIT` |
| `entry.command` (`["node", "src/main.mjs"]`) | `main.py` `NATIVE_ENTRY_COMMAND` | 子进程相对 `os.path.dirname(__file__)/..` 启动，无本机绝对路径 |
| 冻结 RPC 方法 | `main.py` `_rpc_call(...)` | 逐项对齐：`initialize`、`start`、`stop`、`health`、`onConfigChanged`、`context.get`、`action.execute` |
| `context-provider` (`relationship.context`) | `main.py` `get_relationship_context()` | 调 `_rpc_call("context.get", {"feature": "relationship.context"})` |
| `exposeAsTool: true` actions | `main.py` `@filter.llm_tool` | 生成 `tool_relationship_adjust`、`tool_relationship_experience`、`tool_relationship_forgive` |

---

## 5. 未实测边界、工作区与进程核对

- **未实测边界**：未在本机安装或拉起真实 AstrBot 运行时，因此 `packages/plugin-relationship/astrbot/` 的兼容性结论仅限于 `metadata.yaml` 结构、`python -m py_compile` 语法检查与协议字面量核对。
- **构建产物说明**：`packages/protocol` 与 `packages/core` 均已通过 `tsc --noEmit`，未修改两包源码，既有 `dist/` 产物保持不变；未打包 `dist/` 发行包。
- **工作区与进程**：
  - `git status --porcelain` 保持基线 **59 行**（仅在既有未跟踪 `packages/`、`docs/`、`tmp/` 目录下新增文件，未改动任何既有业务代码与旧 `dsh-plugins/dsh-relationship/`，未碰 `LICENSE` 删除状态，未 commit）。
  - 全部验证子进程已在 `finally` 块中回收；未占用端口 `6711` / `6710` / `8123`。
