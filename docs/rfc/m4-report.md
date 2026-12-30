# M4 开源地基执行报告（第 0–3 批）

| 字段 | 内容 |
| --- | --- |
| 状态 | **Completed（第 0–3 批全部执行，全量测试零回归，未推送）** |
| 日期 | 2026-12-30 |
| 依据 | `tmp/m4-task.md`、`docs/rfc/repo-boundary.md` |
| 基线 | `main` @ `beb103d`（执行前领先 `origin/main` 10 提交，脏工作区 59 行） |
| 推送状态 | **未执行任何 `git push`**（本地领先 `origin/main` 数量见 §6） |

---

## 1. 批次 0：回滚备份核验

执行前确认 `pre-m4-backup` 与 `pre-m4-backup-branch` 均不存在，`D:\AI_Assistant-private` 不存在，随后建立完整回滚点：

| 备份产物 | 值 / 大小 | 说明 |
| --- | --- | --- |
| Git Tag `pre-m4-backup` | `beb103d` | 基线提交快照 |
| Git 分支 `pre-m4-backup-branch` | `beb103d` | 基线分支备份 |
| `tmp/pre-m4-dirty.patch` | 1,020,519 bytes | 全部已跟踪脏改动（含移出前 `dsh-plugins/` 修改）的二进制补丁 |
| `tmp/pre-m4-untracked.txt` | 286 行 | 全部未跟踪文件清单（UTF-8） |

> 回滚指引：`git checkout pre-m4-backup-branch` 或 `git reset --hard pre-m4-backup`，再按需应用 `tmp/pre-m4-dirty.patch` 并从 `D:\AI_Assistant-private\` 移回文件。

---

## 2. 批次 1–3 提交清单（分主题提交）

| 批次 | 提交哈希 | 文件数 / 内容摘要 | Commit Message |
| --- | :---: | --- | --- |
| 1a | `9f176c6` | 26 文件：`control/` 核心 Python 模块、前端三件套 + `memory-graph.js`、图标与全部 `control/tests/` | `feat(control): add memory backup, annotations, persona parser, graph UI and tests` |
| 1b | `5c0f625` | 5 文件：`desktop/{main,preload}.js`、`packaging/build_{backend,portable}.ps1`、`AGENTS.md` | `feat(desktop,packaging): update Electron shell, build scripts and AGENTS.md` |
| 1c | `167f49b` | `packages/protocol` 与 `packages/core` 源码及配置（**不含 `dist/` 与 `node_modules/`**） | `feat(core,protocol): add RFC-0001 v2 protocol and self-built Node/TS core runtime` |
| 1d | `ddc105d` | `packages/plugin-{relationship,voice,channel-qq,stardew}`、`packages/astrbot-{wrapper,host}` | `feat(plugins,astrbot): add official plugins, AstrBot wrapper generator and compatibility host` |
| 1e | `3bc01d7` | 32 文件：`docs/`、`examples/`、`tests/behavior/baseline.last.json` | `docs,examples: add RFC specs, milestone reports, plugin examples and behavior baseline` |
| 2 | `a7d09b6` | 从索引移除 `dsh-plugins/`、`stardew/src/StardewValley-MCP-main/`、`speaker/`、`start_{all,breeze,pet}.ps1`；新增 `stardew/README.md` 上游引用说明 | `chore(repo): move private/third-party dsh-plugins, vendored stardew MCP, speaker and start scripts out of repo` |
| 3 | `c52bb00` | 新增 MIT `LICENSE`、`README.md`（占位名（后定名灵栖 Soma））、`.github/workflows/ci.yml`；更新 `.gitignore`；删除根目录 0 字节 `index.js`；`git mv tests/* -> tools/manual/*`（17 文件） | `chore(repo): add MIT LICENSE, README, CI workflow, gitignore rules and move manual scripts to tools/manual` |
| 报告 | 见 `git log -1` | 新增 `docs/rfc/m4-report.md` | `docs(rfc): add M4 open-source foundation report` |

> 批注：`dsh-plugins/`（含抖音自动化修改）在批次 1 **未入库**，直接于批次 2 完整移至仓外私有目录并 `git rm --cached`，避免向公开仓提交平台自动化代码；其变更已保存在 `tmp/pre-m4-dirty.patch` 与 `D:\AI_Assistant-private\dsh-plugins\`。

---

## 3. 批次 2：移出清单与本地保留核对

所有移出项均**保留在本地 `D:\AI_Assistant-private\`**，未删除任何用户文件（仅删除任务书明确允许的 0 字节空 `index.js`）：

| 原路径 | 本地保留路径 | 移出前文件数 | 移出后文件数 | 一致性 |
| --- | --- | ---: | ---: | :---: |
| `dsh-plugins/` | `D:\AI_Assistant-private\dsh-plugins\` | 2670 | 2670 | 1:1 一致 |
| `stardew/src/StardewValley-MCP-main/` | `D:\AI_Assistant-private\stardew\src\StardewValley-MCP-main\` | 3786 | 3786 | 1:1 一致 |
| `speaker/` | `D:\AI_Assistant-private\speaker\` | 2 | 2 | 1:1 一致 |
| `start_all.ps1`、`start_breeze.ps1`、`start_pet.ps1` | `D:\AI_Assistant-private\start_*.ps1` | 3 | 3 | 1:1 一致 |

原位保留并加入 `.gitignore`（永不入库）：
- `tools/rcedit-x64.exe`（`/tools/*.exe`）
- `tools/exe-icon-check.png`（`/tools/exe-icon-check.png`）
- `desktop/build/`（`/desktop/build/`）
- `packages/*/dist/`（`/packages/*/dist/`）

---

## 4. 敏感与隐私核查结果（提交前只读扫描）

| 检查目标 | 结果与说明 |
| --- | --- |
| `control/plugin-configs/` | 共 2 个 JSON 配置模板（`_template.plugin-config.json`、`dsh-fish-memory.plugin-config.json`），零密钥/账号/人格内容。 |
| `control/shots/` | 共 21 张本地截图，已在 `.gitignore` 中排除，未暂存未提交。 |
| `AGENTS.md` | 仅含开发规范与 `__CONTROL_TOKEN__` 占位符说明，零真实密钥/私人信息，已保留。 |
| `tools/manual/behavior/baseline.last.json`（原 `tests/behavior/baseline.last.json`） | 使用合成测试角色 `"小测"`、合成 QQ 号 `"10001"`/`"20002"` 与 `"fake-model"`，无真实密钥/API Key/真实人格；仅含 1 处测试临时目录路径（`C:\Users\Arbor\AppData\Local\Temp\...`）。 |
| `packages/*/node_modules/`、`packages/*/dist/`、`__pycache__` | 批次 1c/1d 提交前逐批断言阻断，**0 文件入库**。 |
| **推送前提醒（未改业务代码）** | 以下 4 处既有源码/文档含默认示例角色名 `许霁宁`，且历史验收文档（`docs/rfc/m3-report.md`、`docs/rfc/m35-report.md`、`docs/superpowers/plans/2026-12-06-memory-clear-backup.md`）含本机工具路径 `C:\Users\Arbor\...`：`control/static/app.js:10118`、`control/static/memory-graph.js:513,929-930,1594`、`control/tests/test_persona_parser.py:222,224,240,248`、`docs/companionbot-overview-spec.md:31`。因本任务严禁修改业务代码逻辑，特此列明供推送公开仓前拍板是否替换为中性占位名。 |

---

## 5. 移出后遗留引用断裂（只记录，不改业务代码）

对 `control/`、`packaging/`、`desktop/`、`stardew/` 做只读引用扫描，以下位置引用了批次 2 移出的路径：

| 文件 | 命中数 | 说明 |
| --- | ---: | --- |
| `control/connector_manifest.py` | 3 | 引用旧 `dsh-plugins/` 清单路径 |
| `control/douyin_status.py` | 1 | 引用旧 `dsh-plugins/` 路径 |
| `control/dsh_patch.py` | 1 | 引用旧 `stardew/src/StardewValley-MCP-main` |
| `control/migrate_to_data_dir.py` | 2 | 历史迁移脚本引用旧路径 |
| `control/paths.py` | 1 | 常量指向旧路径 |
| `control/plugin_config.py` | 1 | 引用旧路径 |
| `control/plugin_status.py` | 3 | 引用旧 `dsh-plugins/` / `speaker/` / `start_*` 路径 |
| `control/tests/test_douyin_status_ui.py` | 1 | 在临时 `self.root` 下造假目录，**不影响单测通过** |
| `control/tests/test_plugins.py` | 1 | 在临时 `self.root` 下造假目录，**不影响单测通过** |
| `stardew/mcp_bridge.py` | 2 | 引用旧 `StardewValley-MCP-main`（已在 `stardew/README.md` 说明） |

此外，`packaging/program/stardew/src/StardewValley-MCP-main/mcp-server/{build,node_modules}`（位于被忽略的 `packaging/program/` 产物目录内）在只读扫描时报告目录不存在/悬空链接，不影响源码仓与测试，下次重新打包或清理产物目录时处理即可。

---

## 6. 全量回归测试结果（移出与整理后）

运行环境：Node `v24.12.0`（`--max-old-space-size=256 --v8-pool-size=1 --test-concurrency=1`）、Python `3.14`（`pythoncore-3.14-64\python.exe`，`PYTHONDONTWRITEBYTECODE=1`）。

| 套件 | 退出码 | 结果 | 耗时 |
| --- | :---: | --- | ---: |
| `tsc --noEmit` (`packages/protocol`) | 0 | 零错误 | — |
| `tsc --noEmit` (`packages/core`) | 0 | 零错误 | — |
| `packages/protocol` | 0 | **8/8 pass** | 48.5ms |
| `packages/core` | 0 | **46/46 pass** | 3249.7ms |
| `packages/plugin-relationship` | 0 | **7/7 pass** | 69.4ms |
| `packages/plugin-voice` | 0 | **3/3 pass** | 104.8ms |
| `packages/astrbot-wrapper` | 0 | **1/1 pass** | 108.1ms |
| `packages/plugin-channel-qq` | 0 | **5/5 pass** | 123.7ms |
| `packages/plugin-stardew` | 0 | **6/6 pass** | 272.8ms |
| `packages/astrbot-host` | 0 | **6/6 pass** | 1240.7ms |
| Python `control/tests` | 0 | **169/169 OK** | 19.949s |
| `__pycache__` 检查 (`packages/`、`examples/`) | — | `PYCACHE_DIRS=0` | — |

---

## 7. 最终仓库状态与待用户拍板项

- **工作区干净**：批次 3 完成后 `git status --porcelain` 为 **0 行**（本报告提交后再次核验）。
- **领先 `origin/main`**：执行前 10 提交 + 批次 1 五提交 + 批次 2 一提交 + 批次 3 一提交 + 本报告一提交 = **共 18 提交，全部仅在本地，未执行 `git push`**。
- **待用户后续拍板**：
  1. 是否确认将默认示例角色名 `许霁宁` 及历史文档本机绝对路径在单独脱敏提交中清理后再推送 `origin/main`。
  2. 正式项目名称已定为「灵栖 Soma」（仓库名 lingqi-soma），README 占位符已替换。
  3. 确认何时执行 `git push` 及是否清理本地 `pre-m4-backup` / `pre-m4-backup-branch`。

