# 记忆与会话：清空、备份与备份管理设计文档

日期：2026-12-06  
方案选择：**方案 A**（新增 `control/data_backup.py` 引擎 + `dsh-pet` 轻量热同步改造）

---

## 1. 背景与问题根因

实测「记忆与会话」页原有的「开启新会话（清空上下文）」存在三处结构性缺陷：

1. **只换指针不清理实际会话数据**：`control/data_admin.py` 的 `reset_active_session()` 仅重写 `pet-state.json` 的 `sessionId`，既没有清理 `~/.dsh/sessions/<workspace_key>/` 下真正的 DSH 会话日志（`session.v4.jsonl.zstd`），也没有清理 `~/.dsh/storages/session_projcache/sessions/` 中的会话缓存 JSON，更没有清理内置聊天记录 `panel-chat.json`。页面上旧会话依旧全部存在，用户感知为“没清掉”。
2. **核心运行时发生双重轮换**：`control/server.py` 的 `/api/data/session/reset`（以及切换人设时的 `/api/personas/activate`）先在本地调用 `DATA.reset_active_session()` 生成 UUID #1 写入 `pet-state.json`，紧接着又调用 `dsh-pet` 的 `POST /reset-session`，后者无视磁盘上的 UUID #1，在内存中再轮换出 UUID #2 并覆盖 `pet-state.json`。
3. **备份不完整且无管理闭环**：现有 `DATA.backup()` 漏掉了 `~/.dsh/sessions/<workspace_key>/` 真实会话文件与 `panel-chat.json`；所有破坏性操作都在 `backup/control/data/` 下静默生成无清单的散落目录，既不在清空前询问用户是否需要备份，也没有任何查看、备注、恢复、删除或清理旧备份的界面。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
- 将原「开启新会话（清空上下文）」升级为完整的**「清空」+「备份」+「备份管理」**闭环。
- 统一管理 CompanionBot 的 **5 类核心数据**：对话会话、内置聊天记录、长期记忆、好感与关系、QQ 消息库。
- 「清空」采用**两步弹窗**（第一步勾选清空范围 → 第二步专门弹窗询问清空前是否备份）。
- 所有备份写入统一 `manifest.json` 元数据，支持按类/全量备份、按类/全量恢复（恢复前默认自动备份当前状态）、修改备注、筛选、打开目录、单条/批量删除与一键清理旧自动备份。
- 根除双重轮换 bug，实现会话/聊天/记忆的**秒级热切换**，以及涉及内存驻留状态（好感关系 / QQ 库恢复）时的**自动短暂重启防覆写**。

### 非目标（Non-Goals）
- 不改造 `settings_store.py` 既有的 `persona` / `gateway` 单文件配置备份体系（保持各自独立，互不干扰）。
- 不改造星露谷游戏存档备份（`stardew.backup`）。
- 不做跨机器云同步或定时自动计划备份。
- 不支持读取或编辑 DSH 会话压缩日志（`session.v4.jsonl.zstd`）内部的单条消息。

### 反目标（Anti-Goals）
- **禁止静默丢数据**：清空前必须有显式第二步备份提醒；恢复前默认先备份当前状态；系统永远不自动静默删除手动备份。
- **禁止热写被旧内存覆盖**：`dsh-relationship` 在进程内存中缓存 `relationship.json`，若未重启 `pet` 直接改写磁盘会被下一轮对话覆写，必须杜绝。
- **禁止破坏既有接口兼容**：`DataAdmin.reset_active_session()`、`DataAdmin.backup()` 及现有 `control/tests/` 13 个单元测试必须全部继续通过。

---

## 3. 项目约束

- **前端三文件白名单**：只能编辑 `control/static/index.html`、`control/static/app.js`、`control/static/styles.css`，不得新建 `.js` / `.css`。
- **严格 CSP**：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'`；禁止外链、内联 `<script>`、`eval`；仅用内联 SVG 图标与系统字体栈。
- **桌面固定视口 1360×900**：无需移动端断点；遵循 `AGENTS.md` 交互验收（hover/active/disabled 三态、async 防重提交、字段旁报错、Tab/focus 环、空/长文本/失败兜底）。
- **无 Git 安全网**：修改前须先手工备份到 `backup/control/<说明>-20261206/` 与 `backup/dsh-pet-<说明>-20261206/`。
- **插件实时生效**：`C:\Users\Arbor\.dsh\profiles\companion\node_modules\dsh-pet` 为指向 `D:\AI_Assistant\dsh-plugins\dsh-pet` 的 Junction，修改源码即刻作用于 DSH；后端源码变更在源码模式下即时生效，若需同步到打包版 `CompanionBot.exe` 需运行 `packaging\build_backend.ps1`。

---

## 4. 方案对比与决策

| 方案 | 说明 | 权衡 |
|---|---|---|
| **方案 A（已选定）** | 新增 `control/data_backup.py` 承载 5 类数据快照、清单、清空、恢复与清理引擎（`data_admin.py` 委托调用）；同时为 `dsh-pet` 的 `POST /reset-session` 增加可选 `{ sessionId }` 参数实现单次热同步 | 模块职责清晰，避免 `data_admin.py`（已 674 行）继续膨胀；PyInstaller 通过 `--paths control` 自动打包无需改 spec；满足会话/聊天/记忆秒级热切 |
| 方案 B | 全部逻辑直接追加进 `control/data_admin.py` + 改 `dsh-pet` | 不增新文件，但单文件将突破 1100 行，耦合重 |
| 方案 C | 仅改 `control/` 不改 `dsh-pet`，运行中清/恢复会话一律重启 `pet` | 不碰 Node 插件，但每次清会话需等 5~8 秒重启，违背热切换体验 |

---

## 5. 详细设计

### 5.1 统一 5 类数据域（Scopes）

所有备份、清空、恢复操作统一使用以下 5 个规范化的 `scope` 键：

| Scope ID | 中文名 | 涉及磁盘路径 | 清空（Clear）行为 | 备份（Backup）内容 | 恢复（Restore）行为 |
|---|---|---|---|---|---|
| `sessions` | 对话会话 | 1. `~/.dsh/sessions/<workspace_dir_name(workspace)>/`<br>2. `~/.dsh/storages/session_projcache/sessions/`（仅属于本工作区或当前 `pet-state.json` 指向的会话 JSON）<br>3. `<data>/pet/pet-state.json`<br>4. `<data>/pet/session-model.json` | 删除本工作区在 `~/.dsh/sessions/<ws_key>/` 下的所有会话子目录及匹配的 `session_projcache` JSON；保留 `pet-state.json` 其他字段并将 `sessionId` 轮换为新 UUID（更新 `rotatedAt`/`updatedAt`）；清理 `session-model.json` 中的旧 sessionId 绑定 | `sessions/workspace/<sid>/...`（真实会话目录）<br>`sessions/projcache/*.json`<br>`sessions/pet-state.json`<br>`sessions/session-model.json` | 若 `pet` 运行中先短暂停止 `pet`；清理当前工作区冲突会话后拷回 `workspace/` 与 `projcache/` 文件，恢复 `pet-state.json` 与 `session-model.json`，再重启 `pet` 加载恢复后的会话（避免 DSH 内存 `ctx.sessions`/文件锁冲突） |
| `panel_chat` | 内置聊天记录 | `<data>/pet/panel-chat.json` | 保留 `policy` 字段，将 `messages` 置为空数组 `[]`（若核心运行中同时调 `/chat/clear`） | `panel-chat/panel-chat.json` | 原子写回 `panel-chat.json` |
| `memory` | 长期记忆 | `~/.dsh/fish-memory/ws_<workspace_key>.json`（当前工作区记忆文件）<br>`~/.dsh/fish-memory-config.json` | 仅清空 CompanionBot 工作区对应记忆文件中的 `memories` 列表并记录 `deleted` 审计条目（保留配置 `fish-memory-config.json` 及桌面版 DSH 其它工作区的记忆文件不动） | `fish-memory/ws_<workspace_key>.json`（及若存在其它本面板展示的记忆文件一并纳入快照）<br>`fish-memory-config.json` | 仅原子覆盖写回备份快照中实际包含的 `fish-memory/*.json`（及配置）；不盲目清空其它工作区的 `ws_*.json` |
| `relationship` | 好感与关系 | `<data>/pet/relationship.json`<br>`relationship-profile.json`<br>`affection.json`<br>`activity.json`<br>`play-mode-state.json` | 删除 `relationship.json`、`affection.json`、`activity.json`、`play-mode-state.json`（保留用户自定义人设关系配置 `relationship-profile.json` 不删，同时将 `pet-state.json` 中的旧版遗留 `level/turnsTotal/turnsAtLevel/experiences` 字段复位），使 `dsh-relationship` 重启后回到初始状态（L1 / 40 分） | `relationship/` 下上述全部存在的 JSON 文件 | 原子恢复 `relationship/` 下的 JSON 文件（缺失的运行时状态文件如 `relationship.json` 若快照中不存在则移除） |
| `qq` | QQ 消息库 | `<root>/qq/SnowLuma/data/<account>/messages.db` | 若 `snowluma` 运行中先停服；对所有存在的 `messages.db` 在 SQLite 事务内执行 `DELETE FROM messages`（保留表结构与账号目录），完成后自动重启 `snowluma` | `qq/<account>/messages.db`（通过 `sqlite3.backup()` 在线一致性热备） | 若 `snowluma` 运行中先停服；逐账号原子替换恢复 `messages.db`（并清理对应 `-wal` / `-shm` 副文件），完成后自动重启 `snowluma` |

> 注：备份时若 `legacy` 目录（`history.jsonl` / `memory.json` / `state.json`）存在且为兼容旧接口 `DATA.backup()` 调用，可作为附加只读归档一并留存，但不纳入前端 5 项清空范围。

### 5.2 统一备份目录与 `manifest.json` 规范

存储根目录保持 `DATA.backup_root = layout.path("backup") / "control" / "data"`，每份备份为一个独立目录 `<backup_id>/`：

- **目录命名**：`YYYYMMDD-HHMMSS-<kind>[-<4位随机防碰撞>]`（例如 `20261206-140512-manual`、`20261206-140600-before-clear`）。
- **`manifest.json`（v1）结构**：
  ```json
  {
    "version": 1,
    "id": "20261206-140512-manual",
    "at": "2026-12-06T14:05:12+08:00",
    "kind": "manual",
    "note": "换人设前备份",
    "scopes": ["sessions", "panel_chat", "memory", "relationship", "qq"],
    "stats": {
      "sessions": { "dshCount": 6, "activeId": "e7ae858e-...", "model": "deepseek/deepseek-chat" },
      "panel_chat": { "messages": 12 },
      "memory": { "entries": 42, "files": 1 },
      "relationship": { "score": 68, "level": 3 },
      "qq": { "accounts": 1, "messages": 310 }
    },
    "fileCount": 18,
    "bytes": 2941820,
    "files": ["sessions/pet-state.json", "..."]
  }
  ```
- **`kind` 枚举**：
  - `manual`：手动备份（永久保留，不受一键清理旧自动备份影响）
  - `before-clear`：清空前备份（自动类）
  - `before-restore`：恢复前自动保险备份（自动类）
  - `auto-delete`：单条删除记忆 / 单条删除会话 / QQ 弹窗删除消息触发的轻量化备份（自动类）
  - `legacy`：历史遗留无 `manifest.json` 的目录（列表扫描时通过子目录特征自动推断 `scopes`、时间与体积，支持查看、删除、改备注——改备注时自动补写 `manifest.json`）。**豁免于一键清理旧自动备份**（防止误删升级前的手动“备份全部”目录）；若该旧目录缺少 `sessions/workspace/` 真实会话日志（仅有旧版 `dsh-sessions/` projcache 元数据），则在恢复弹窗中禁用 `sessions` 勾选并注明“旧版备份不含完整会话日志”，同时允许正常恢复 `memory`/`relationship`/`qq`。

### 5.3 模块拆分与核心热同步

#### 1. 新增 `control/data_backup.py`
封装 `DataBackupManager`，接收 `DataAdmin` 实例的各路径引用，提供纯文件层操作（带路径穿越校验与原子写入）：
- `create_backup(scopes, kind="manual", note="", extra_meta=None) -> dict`
- `list_backups(kind=None) -> list[dict]`（按时间倒序，过滤非法目录）
- `get_backup(backup_id) -> dict`（校验 `backup_id` 仅含安全字符且在 `backup_root` 内）
- `update_note(backup_id, note) -> dict`
- `delete_backups(backup_ids) -> dict`（支持单条与批量删除）
- `prune_auto_backups(keep=20) -> dict`（仅统计 `kind in ("before-clear", "before-restore", "auto-delete")` 的系统自动备份，按时间倒序保留最新 `keep` 份，删除更旧条目，绝不删 `manual` 与 `legacy`）
- `clear_scopes(scopes, backup_mode="none", backup_scopes=None, note="") -> dict`（`backup_mode` 为 `"none" | "selected" | "all"`；先执行备份，备份失败则中止清空）
- `restore_backup(backup_id, scopes=None, auto_backup=True, note="") -> dict`（若 `auto_backup=True`，先对当前将被覆盖的类别打一份 `before-restore` 快照，再按类恢复）

`control/data_admin.py` 实例化 `self.backups = DataBackupManager(self)`：
- 保留 `backup()`、`reset_active_session()`、`clear_all_memories()`、`delete_memory()`、`delete_dsh_session()`、`delete_qq_messages()` 对外签名与返回兼容字段，内部统一写入 `manifest.json`；
- `delete_dsh_session()` 同步修复为同时清理 `~/.dsh/sessions/<ws_key>/<bare_id>/` 真实目录与 `projcache` JSON；
- `snapshot()` 与 `summary_counts()` 增加 `counts.backups`（备份总数）以及 `roots.dshWorkspaceSessions` 路径信息。

#### 2. `dsh-plugins/dsh-pet` 轻量热同步改造
修改 3 处极小代码（总计约 15 行）：
- `dsh-plugins/dsh-pet/lib/http.js`：`POST /reset-session` 解析可选 JSON 请求体 `{ sessionId }` 并传给 `handlers.resetSession(body)`。
- `dsh-plugins/dsh-pet/lib/state.js`：`rotateSession(nextId)` 支持传入可选合法非空字符串 `nextId`（不传时沿用 `randomUUID()`）。
- `dsh-plugins/dsh-pet/lib/pet.js`：`resetSession: async (body = {}) => { ... state.rotateSession(body.sessionId); await agent.dispose() ... }`，同时返回 `{ ok: true, oldSessionId, sessionId }`。

#### 3. `control/server.py` 智能按需联动
抽取统一辅助函数 `_run_with_runtime_sync(scopes, action, mutate_fn) -> dict`：
- **前置停服判断**：
  - 当 `"qq" in scopes`（无论 `clear` 还是 `restore`）且 `snowluma` 运行中：先 `SERVICES.stop("snowluma")`（若 `guard` 也在运行则记录状态），执行完数据库清空/恢复后再自动 `SERVICES.start("snowluma")`（并在回执 `warnings` 中提示「SnowLuma 已重启，QQ 附着连接已断开，请到 QQ 连接页重新连接」）。
  - 当 `"relationship" in scopes`（无论 `clear` 还是 `restore`）且 `pet` 运行中，**或**当 `action == "restore"` 且 `"sessions" in scopes` 且 `pet` 运行中：先 `SERVICES.stop("pet")`（防止 `dsh-relationship` 旧内存回写，以及规避 DSH 内存 `ctx.sessions`/文件锁冲突），执行完文件操作后再自动 `SERVICES.start("pet")`。
- **轻量热同步（`pet` 未被停服且在线，主要覆盖 `clear` 时的 `sessions`/`panel_chat`/`memory`）**：
  - 若 `"sessions" in scopes` 且 `action == "clear"`：先调 `POST http://127.0.0.1:<pet>/reset-session` 传入本次新生成的 `sessionId`（先释放旧 `agent` 句柄并切换内存 `PetState`），再清理旧会话文件，彻底根除双重轮换与文件占用。
  - 若 `"panel_chat" in scopes` 且 `action == "clear"`：调用 `POST http://127.0.0.1:<pet>/chat/clear`（`restore` 时 `panel-chat.json` 由 `pet` 每次按需从磁盘读取，写盘即刻生效）。
  - `"memory"`：`dsh-fish-memory` 按需读盘，无需重启进程。
- **切人设与聊天页「开启新会话」定位**：`/api/personas/activate`（当 `resetSession=True`）与 `/api/data/session/reset`（聊天页顶部按钮）均保持**仅无损轮换新 `sessionId`**（不删除历史会话文件、避免未经两步提醒静默删历史），并改为把本地新生成的 `sessionId` 传给 `POST /reset-session` 彻底修掉双重轮换 bug；真正删除会话统一走「记忆与会话 → 清空」两步弹窗。
- **返回联动回执**：响应体返回 `runtimeSync: { hotSynced: [...], restarted: [...], warnings: [...] }`，前端 toast 清晰告知用户（例如“已清空并热切换会话”、“已恢复好感与关系，已自动重启核心服务”或“SnowLuma 已重启，请到 QQ 连接页重新附着”）。

### 5.4 HTTP API 契约

全部走现有 `X-Control-Token` 鉴权与 `127.0.0.1` 绑定：

| Method & Path | 请求体 / 参数 | 说明 |
|---|---|---|
| `POST /api/data/clear` | `{ confirm: "CLEAR_DATA", scopes: [...], backupMode: "none"\|"selected"\|"all", note?: string }` | 两步清空最终执行入口；返回 `{ ok, cleared, backup, sessionId, runtimeSync }` |
| `GET /api/data/backups` | `?kind=all\|manual\|before-clear\|before-restore\|auto-delete\|legacy` | 返回 `{ ok, backups: [...], total, autoCount, legacyCount, currentModel, root }` |
| `POST /api/data/backups/create` | `{ scopes: [...], note?: string }` | 手动备份（至少选 1 类）；返回 `{ ok, backup }` |
| `POST /api/data/backups/restore` | `{ id, scopes: [...], autoBackup: true, confirm: "RESTORE_DATA" }` | 按类/全量恢复；返回 `{ ok, restored, preBackup, runtimeSync }` |
| `POST /api/data/backups/note` | `{ id, note }` | 修改备份备注（兼容旧无 manifest 目录） |
| `POST /api/data/backups/delete` | `{ ids: [...], confirm: "DELETE_BACKUP" }` | 单条或批量删除备份 |
| `POST /api/data/backups/prune` | `{ keep: 20, confirm: "PRUNE_BACKUP" }` | 一键清理旧自动备份（仅清理 `kind != "manual"`） |
| `POST /api/data/backups/open` | `{ id }` | 用系统资源管理器打开指定备份目录（校验路径在 `DATA.backup_root` 内） |

保留既有端点兼容：`/api/data/backup`（委托给 `create_backup` 全量 5 类）、`/api/data/session/reset`（修复双重轮换后保留）、`/api/data/memory/clear`、`/api/data/session/delete`、`/api/data/memory/delete`。

### 5.5 前端交互与页面布局（`control/static/`）

遵守三文件约束与现有视觉变量体系：

1. **顶栏操作（`renderTopActions` 中 `page === 'memory'`）**：
   - 主按钮组：**「备份」**（打开手动备份弹窗）、**「清空」**（danger 风格，打开两步清空弹窗）
   - 更多菜单（`⋯`）：`打开记忆目录`、`打开 DSH 会话目录`、`打开备份目录`
2. **页面主体（`#page-memory`）**：
   - 顶部 4 格统计卡（`#data-summary`）：**人格会话** / **长期记忆** / **QQ 会话** / **数据备份**（原“旧版历史”为已退役只读数据，改展“数据备份”更有日常价值）。
   - 分段 Tab 栏（复用 `.seg-tabs`）：**`对话会话`** | **`长期记忆`** | **`备份管理`**（带各自数量角标）。
   - **对话会话 Tab**：展示核心人格会话（当前会话 + 历史会话，支持单条删除）与 QQ 会话（「管理消息」弹窗）；右上角提供快捷「清空」按钮（默认打开两步清空弹窗并预勾「对话会话 + 内置聊天记录」）。
   - **长期记忆 Tab**：保留检索框与列表；右上角原有「清空全部」按钮统一改为打开两步清空弹窗（预勾「长期记忆」）。
   - **备份管理 Tab**：
     - 头部工具栏：来源筛选芯片（`全部` / `手动备份` / `清空前` / `恢复前` / `单条删除`，当存在旧版无清单目录时自动追加 `旧版` 芯片）+ 右侧操作组：**「立即备份」**、**「批量删除」**（选中 ≥1 条时启用并显示数量）、**「清理旧自动备份」**（保留最近 20 份自动备份，不含手动与旧版；若不足 20 份则禁用并提示）。
     - 备份列表行：复选框 + 备份时间 + 来源标签 chip + 备注（空时灰字显示“无备注”）+ 包含类别小标签（如 `会话` `聊天` `记忆` `关系` `QQ`）+ 条数摘要与体积 + 行内按钮：**「恢复」**、**「备注」**、**「目录」**、**「删除」**。
     - 空列表、超长备注截断（`text-overflow: ellipsis` + `title`）、接口失败与 async 按钮禁用均配齐兜底 UI。
3. **三个专用弹窗（复用现有 `.modal-backdrop` / `.modal` 样式与 `modalFocusIn/Out` 无障碍焦点管理）**：
   - **清空弹窗（两步式，单 modal 内平滑切步，支持“上一步”返回）**：
     - **Step 1 — 选择清空范围**：5 项复选框卡片（每项显示当前条数/状态与简短影响说明）；默认勾选「对话会话 + 内置聊天记录」；至少勾选 1 项才能点「下一步」，未勾选时在列表旁显示行内校验提示。若勾选了 `relationship` 且核心运行中，或勾选了 `qq` 且 SnowLuma 运行中，下方显示橙色提示条（说明将自动短暂重启对应服务；若含 QQ 则同时提示「QQ 附着连接会断开，完成后请到 QQ 连接页重连」）。
     - **Step 2 — 清空前备份提醒**：清晰列出即将清空的几项摘要，醒目提示“清空后数据无法直接找回，是否先备份？”；内含可选备注输入框 + 复选框「改为备份全部 5 类数据（默认仅备份本次要清空的项）」；底部三按钮：**「返回上一步」**、**「直接清空（不备份）」**（红字警告样式）、**「备份并清空（推荐）」**（主按钮）。
   - **手动备份弹窗**：5 项复选框（默认全选，显示当前数据量）+ 备注输入框（placeholder 如“例如：换人设前 / 重大对话节点”）+ 「开始备份」。
   - **恢复备份弹窗**：展示该备份的时间、备注与来源；列出该备份实际包含的类别复选框（默认全选，支持按类局部勾选；若为旧版无 `sessions/workspace/` 备份，则 `sessions` 置灰不可选并注明原因）；默认勾选「恢复前先自动备份当前状态（推荐）」；若选中了 `sessions` 或 `relationship` 且核心运行中、或选中了 `qq` 且 SnowLuma 运行中，显示橙色提示条说明重启影响（含 QQ 需重连提示）；若选中了 `sessions` 且 `stats.sessions.model` 与当前配置模型不一致，追加一条非阻塞提示“该会话备份基于 `<旧模型>`，当前模型为 `<现模型>`，下次对话可能按新模型另开空白会话”；底部「取消」/「确认恢复」。

---

## 6. 测试与验收计划

1. **后端单元测试（`control/tests/`）**：
   - 新增 `control/tests/test_data_backup.py`，覆盖：5 类数据完整备份与 `manifest.json` 校验、真实 `~/.dsh/sessions/<ws_key>/` 备份/清空/恢复、按类清空（含 `none`/`selected`/`all` 三种备份模式）、按类局部恢复 + 恢复前自动备份、修改备注、单条与批量删除、`prune_auto_backups` 绝不删 `manual`、无 `manifest.json` 旧目录兼容、路径穿越防护、并发/失败回滚（备份失败不执行清空）。
   - 全量运行 `python -m unittest discover -s control\tests -p "test_*.py"` 确保既有 13 个测试文件 + 新测试全绿。
2. **插件测试（`dsh-plugins/dsh-pet`）**：
   - 补充测试验证 `PetState.rotateSession(customId)` 与 `POST /reset-session` 传入指定 `sessionId` 不再双重轮换。
3. **前端交互与视觉验收**：
   - 按 `AGENTS.md` 规定先用 `control\shoot.ps1 -Label before` 截改前图，改完后核实 `http://127.0.0.1:8123` 跑的是源码实例，再用 `shoot.ps1 -Label after -Compare before` 对比确认布局、三态、focus 环、空态与弹窗视觉。
   - 实测完整链路：手动备份 → 改备注 → 两步清空（备份并清空 / 直接清空）→ 验证 `~/.dsh/sessions/<ws_key>/`、`projcache`、`panel-chat.json` 均已清空且无双重轮换 → 局部恢复与全量恢复 → 批量删除与清理旧自动备份。

---

## 7. 工程安全决策与留给实施阶段的细节

### 工程安全决策（审查后补齐，供审阅核对）
- **`sessions` 恢复走短暂停启 `pet`，`sessions` 清空保持热切换**：清空会话是切到一个全新的未占用 `sessionId`，先调 `POST /reset-session` 释放旧句柄再删旧目录即可安全秒级热切；而恢复会话要覆写既有 `.jsonl.zstd` 与 `projcache`，为规避 DSH 内存 `ctx.sessions` 缓存与 Windows 文件锁，恢复 `sessions` 时自动短暂停启 `pet`。
- **跨模型会话恢复提醒**：`manifest.json` 记录备份时的 `provider/model`；若恢复 `sessions` 时与当前 `model.json` 模型不一致，弹窗内给出非阻塞提示（因为 `dsh-pet` 会在模型变更时另开空白会话），不强行拦阻。
- **旧版无 `manifest.json` 目录保护**：历史 `legacy` 备份豁免于「一键清理旧自动备份」（防止误删升级前的手动备份）；且若旧备份缺少 `sessions/workspace/` 真实日志目录，恢复弹窗自动置灰 `sessions` 勾选项，避免把当前真实会话清掉却无文件可还原。
- **长期记忆按工作区隔离**：清空与恢复 `memory` 时只操作 CompanionBot 自身工作区的 `ws_<workspace_key>.json`（以及备份快照中明确包含的文件），不误伤桌面版 DSH 或其他工作区的记忆文件。

### 留给实施阶段的细节（Builder's Discretion）

- 备份列表备注编辑采用轻弹窗（复用输入 dialog）还是行内输入框切换，由实现时按与现有面板风格最协调的方式决定。
- 统计卡数值刷新节流与防抖细节、备份 ID 防碰撞后缀格式、CSS class 具体命名按 `styles.css` 现有变量与命名风格落地。
- 是否在全部验证通过后同步运行 `packaging\build_backend.ps1` 重新打包 `CompanionBot.exe` 后端，待实现完成后确认。
