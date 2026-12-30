# `@companionbot/astrbot-wrapper` — AstrBot 反向包装生成器

本工具验证 RFC-0001 v2 §6.5 的“反向发布（双市场）”能力：从任意符合 RFC-0001 v2 的原生插件 `manifest.json` 确定性地生成 AstrBot 包装壳（`metadata.yaml` + `main.py`），零外部依赖。

## 用法

```powershell
& "$env:LOCALAPPDATA\Programs\Strata\node\node.exe" packages/astrbot-wrapper/src/generate.mjs `
  --manifest packages/plugin-relationship/manifest.json `
  --out packages/plugin-relationship/astrbot
```

## 字段映射规则（`manifest.json` → `metadata.yaml`）

| 原生 `manifest.json` | AstrBot `metadata.yaml` | 规则 |
| --- | --- | --- |
| `id`（如 `official.relationship`） | `name` | `astrbot_plugin_` + 小写下划线化（`astrbot_plugin_official_relationship`） |
| `id` 前缀（`.` 之前） | `author` | 取 `id.split('.')[0]`，无点号则回退 `community` |
| `name` | `display_name` | 直接映射 |
| `description`（缺失则回退 `name`） | `desc` | 直接映射 |
| `version` | `version` | 直接映射 SemVer |
| `license`（可选） | `license` | 存在时保留 |
| `--repo` 参数（可选） | `repo` | 默认空字符串，不硬编码本机路径 |

## 桥接协议（`main.py` → 原生插件）

- `main.py` 仅使用 Python 标准库（`json`、`os`、`subprocess`、`threading`），`astrbot.api` 导入带 `try/except ImportError` 守卫，无 AstrBot 环境也可通过 `python -m py_compile`。
- 子进程按 `manifest.entry.command` 启动原生插件，默认 `cwd` 指向包装目录的上一级（可通过 `config["native_plugin_dir"]` 覆盖，绝不硬编码本机绝对路径）。
- 桥接方法与原生冻结协议一致：`initialize`、`start`、`stop`、`health`、`onConfigChanged`、`context.get`、`action.execute`；`exposeAsTool: true` 的 action 自动生成 `@filter.llm_tool` 包装方法；`terminate()` 优雅发送 `stop` 并回收子进程。

## 未实测边界声明

- 本阶段仅做生成产物结构校验、`python -m py_compile` 语法检查与协议字面量核对，**未在本机安装或拉起真实 AstrBot 宿主进行实测**。
