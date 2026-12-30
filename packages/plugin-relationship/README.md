# `official.relationship` — CompanionBot 原生关系插件

本插件是将 `dsh-plugins/dsh-relationship` 按 RFC-0001 v2 协议重写的首个官方原生插件（零外部依赖，stdio JSON-RPC 2.0）。

## 状态演化规则

| 规则项 | 默认值 | 说明 |
| --- | --- | --- |
| 档位阈值 | `25 / 45 / 70 / 90` | 0–100 分数对应 `L1`–`L5` |
| 初始分数 | `40` | L2 区间 |
| 对话加分 | 每 `30` 轮 `+1` | 仅显式调用 `relationship.on-turn` 计数 |
| 共同经历 | 每件 `+2` | 通过 `relationship.experience` 记录（上限 100） |
| 模型加减分 | 单次钳制在 `[-5, +5]` | 通过 `relationship.adjust` 调整；**`reason` 必填**，缺失或 `delta=0` 时返回 `rejected` |
| 每日衰减 | 离开 1 天 `-1`，最多按 3 天计，下限 `5` | 每天最多结算一次 |
| 生闷气 / 消气 | 单次 `delta <= -5` 或分数 `< 40` 触发，持续 `120` 分钟 | `relationship.forgive` 立即消气并 `+3` |

## 声明的功能（`manifest.json`）

- `relationship.context`（`context-provider`，`priority: 80`，`maxChars: 600`）：注入实时关系状态（档位、档名、分数、心情、轮数、可选称呼、互动指引、最近原因）。
- `relationship.adjust`（`action`，`exposeAsTool: true`）
- `relationship.experience`（`action`，`exposeAsTool: true`）
- `relationship.forgive`（`action`，`exposeAsTool: true`）
- `relationship.on-turn`（`action`，`exposeAsTool: false`）

## 配置与数据文件

- **配置注入**：`initialize(context)` 或 `onConfigChanged({ config })` 可传入 `profile: { levelName, address, guide }`；`address` 为空字符串时，`render()` 自动省略称呼段。
- **数据落盘**：仅写入核心分配的 `<dataDir>/relationship.json`（原子写）；若 `dataDir` 缺失或不可写，自动退化为内存态并在 `health()` 返回 `status: "degraded"` 说明。绝不读写 `dataDir` 之外的任何文件。

## 与旧 `dsh-relationship` 的差异

1. 彻底移除 Cordis（`ctx.systemPrompt` / `ctx.tools` / `ctx.provide`）与 `@deepseek-ai/dsh-tools` 依赖，改为标准 stdio JSON-RPC 2.0 进程外插件。
2. `adjust()` 将原先允许空原因收紧为必填 `reason`；`render()` 输出包含明确分数/档位/轮数的中性状态段，同时遵守 `maxChars: 600` 上限。
3. 移除对旧 `pet-state.json` / `affection.json` 与 `personas.json` 的外部路径读取，严格遵守数据目录隔离。

## 测试

```powershell
& "$env:LOCALAPPDATA\Programs\Strata\node\node.exe" --max-old-space-size=256 --v8-pool-size=1 --test packages/plugin-relationship/tests/relationship.test.mjs
```
