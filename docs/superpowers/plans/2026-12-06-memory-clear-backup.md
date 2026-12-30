# Memory Clear, Backup & Backup Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the broken "开启新会话（清空上下文）" action with a complete 5-scope Clear (with 2-step backup prompt), Manual Backup, and Backup Management (list, filter, note, restore, delete, prune) workflow while fixing the `dsh-pet` double-rotation bug.

**Architecture:** Extract all 5-scope backup, manifest, scoped clear, scoped restore, and auto-prune logic into a new `control/data_backup.py` module delegated from `control/data_admin.py`; add optional `{ sessionId }` hot-sync support to `dsh-plugins/dsh-pet`'s `POST /reset-session` so clearing sessions hot-switches in-place without double rotation; add smart runtime coordination (`pet`/`snowluma` stop-mutate-start vs. hot-sync) and REST endpoints in `control/server.py`; upgrade `#page-memory` in `control/static/{index.html,styles.css,app.js}` with `.seg-tabs` and dedicated Clear (2-step), Backup, and Restore modals.

**Tech Stack:** Python 3.13/3.14 standard library (`http.server`, `sqlite3`, `shutil`, `unittest`), Node.js ESM (`node:test`), vanilla HTML/CSS/ES-module JS (no build step, no external dependencies).

**Spec:** `docs/superpowers/specs/2026-12-06-memory-clear-backup-design.md`

## Global Constraints

- **Static whitelist:** Only `control/static/index.html`, `control/static/app.js`, and `control/static/styles.css` are served (`server.py` `_read_static` whitelist). Never add new `.js` or `.css` files.
- **Strict CSP:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'`. No CDN, external fonts, inline `<script>`, `import` from external URLs, or `eval`. Inline SVG icons and system font stack only.
- **Token placeholder:** Preserve `<meta name="control-token" content="__CONTROL_TOKEN__">` in `index.html`; never hardcode a token.
- **Fixed desktop viewport:** 1360×900 desktop only. Existing DOM `id`/`class` names must not break existing JS references. Only localized edits to `app.js` and `index.html` (never rewrite whole files).
- **No git repo:** Back up every modified directory to `backup/` before editing (`backup\control\memory-clear-backup-20261206\` and `backup\dsh-pet-reset-session-20261206\`).
- **Backward compatibility:** All 13 existing `control/tests/test_*.py` suites, `DataAdmin.reset_active_session()`, and `DataAdmin.backup()` must continue to pass.
- **PyInstaller compatibility:** `packaging/build_backend.ps1` uses `--paths control`, so static imports (`from data_backup import DataBackupManager`) are auto-bundled.
- **Frontend skill rule (`AGENTS.md`):** Before editing `control/static/*`, read `.agents/skills/ui-ux-pro-max/SKILL.md` and `.agents/skills/frontend-design/SKILL.md`.
- **Windows PowerShell 5.1:** Use `;` (never `&&`) in commands; verify `http://127.0.0.1:8123/` is running source `control/server.py` (not packaged `companionbot-backend.exe`) before visual screenshots with `control\shoot.ps1`.

## Review Focus

1. **Backup failure aborts clear:** When `clear_scopes(..., backup_mode="selected"|"all")` encounters an I/O error during backup creation, it raises and leaves all source session/chat/memory/relationship/QQ files untouched. *(Pinned in Task 3)*
2. **Path traversal & malformed `backup_id` rejection:** `get_backup`, `update_note`, `delete_backups`, `restore_backup`, and `POST /api/data/backups/open` reject `../`, absolute paths, slashes, empty strings, and nonexistent IDs with `ValueError` / HTTP 400 or 404. *(Pinned in Task 2 & Task 4)*
3. **Legacy & manual backup protection:** `prune_auto_backups(keep=20)` never deletes `kind == "manual"` or `kind == "legacy"` directories, and `restore_backup` rejects restoring `"sessions"` from a legacy backup lacking `sessions/workspace/`. *(Pinned in Task 2 & Task 3)*
4. **Cross-workspace `fish-memory` isolation:** When `~/.dsh/fish-memory/` contains another workspace's `ws_--D-OtherProject--.json`, clearing or restoring `"memory"` only touches CompanionBot's `ws_<workspace_key>.json` (and files present in the snapshot) and never empties or overwrites unrelated workspace files. *(Pinned in Task 3)*
5. **`dsh-pet` `POST /reset-session` malformed/blank `sessionId` handling:** Passing `{ sessionId: "   " }` or `{}` falls back to a freshly generated UUID rather than corrupting `pet-state.json` with an empty string; passing a valid UUID adopts it verbatim without generating a second UUID. *(Pinned in Task 1)*

---

### Task 0: Pre-Edit Backups, Baseline Tests & Before Screenshot

**Files:**
- Backup copy: `backup/control/memory-clear-backup-20261206/` (copy of `control/*.py` and `control/static/*`)
- Backup copy: `backup/dsh-pet-reset-session-20261206/` (copy of `dsh-plugins/dsh-pet/lib/{http,pet,state}.js`)

**Interfaces:**
- Consumes: none
- Produces: rollback safety snapshots + baseline test pass confirmation + `control/shots/` before screenshot

- [ ] **Step 1: Snapshot `control/` and `dsh-plugins/dsh-pet/lib/` into `backup/`**

Run in PowerShell:
```powershell
New-Item -ItemType Directory -Force "backup\control\memory-clear-backup-20261206\static","backup\dsh-pet-reset-session-20261206" | Out-Null
Copy-Item "control\data_admin.py","control\server.py" "backup\control\memory-clear-backup-20261206\"
Copy-Item "control\static\index.html","control\static\app.js","control\static\styles.css" "backup\control\memory-clear-backup-20261206\static\"
Copy-Item "dsh-plugins\dsh-pet\lib\http.js","dsh-plugins\dsh-pet\lib\pet.js","dsh-plugins\dsh-pet\lib\state.js" "backup\dsh-pet-reset-session-20261206\"
```
Expected: all 8 files copied with exit code 0.

- [ ] **Step 2: Run baseline Python & Node tests**

Run:
```powershell
python -m unittest discover -s control\tests -p "test_*.py"
```
Expected: all existing tests pass (`OK`).

---

### Task 1: `dsh-pet` Single-Rotation Hot-Sync Support

**Files:**
- Modify: `dsh-plugins/dsh-pet/lib/state.js:25-32`
- Modify: `dsh-plugins/dsh-pet/lib/pet.js:891-897`
- Modify: `dsh-plugins/dsh-pet/lib/http.js:87`
- Test: `dsh-plugins/dsh-pet/tests/reset_session.test.mjs`

**Interfaces:**
- Consumes: existing `PetState`, `createControlServer` in `dsh-plugins/dsh-pet/lib/`
- Produces:
  - `PetState.prototype.rotateSession(nextId?: string): string` — adopts trimmed non-empty `nextId` (length 1..128, no path separators) when provided, else generates `randomUUID()`.
  - `POST /reset-session` accepting optional JSON body `{ sessionId?: string }`, calling `handlers.resetSession(body)` and returning `{ ok: true, oldSessionId: string, sessionId: string }`.

- [ ] **Step 1: Write the failing test in `dsh-plugins/dsh-pet/tests/reset_session.test.mjs`**

Test cases (using `node:test` + `node:assert/strict` + temp dir):
1. `PetState.rotateSession('custom-session-123')` returns `'custom-session-123'`, updates `state.sessionId`, persists `sessionId` and `rotatedAt` to disk.
2. `PetState.rotateSession('   ')` and `PetState.rotateSession('')` and `PetState.rotateSession('../bad')` ignore invalid input and generate a non-empty UUID different from previous `sessionId`.
3. `createControlServer` `POST /reset-session` with JSON body `{"sessionId":"synced-id-42"}` forwards `{ sessionId: 'synced-id-42' }` to `handlers.resetSession` and returns `200` with that `sessionId`; `POST /reset-session` with empty body `{}` still succeeds with `200`.

- [ ] **Step 2: Run test to verify it fails**

Run:
```powershell
node --test dsh-plugins\dsh-pet\tests\reset_session.test.mjs
```
Expected: FAIL because `rotateSession` ignores its argument and `/reset-session` does not parse the request body.

- [ ] **Step 3: Implement `rotateSession(nextId)` and `/reset-session` body forwarding**

1. In `dsh-plugins/dsh-pet/lib/state.js`: update `rotateSession(nextId = '')` so if `typeof nextId === 'string'` and `/^[A-Za-z0-9._-]{1,128}$/.test(nextId.trim())`, use `nextId.trim()`; otherwise `randomUUID()`. Save and return `this.data.sessionId`.
2. In `dsh-plugins/dsh-pet/lib/pet.js`: update `resetSession: async (body = {}) =>` to pass `body && body.sessionId` into `state.rotateSession(body.sessionId)`, then `await agent.dispose().catch(() => {})`, log, and return `{ ok: true, oldSessionId: prev, sessionId: next }`.
3. In `dsh-plugins/dsh-pet/lib/http.js`: at line 87 for `post('/reset-session')`, parse optional JSON body via `readBody(req)` (default `{}` on empty/invalid JSON) and call `handlers.resetSession(body)`.

- [ ] **Step 4: Run all `dsh-pet` tests to verify pass**

Run:
```powershell
node --test dsh-plugins\dsh-pet\tests\reset_session.test.mjs
```
Expected: PASS (all cases green).

---

### Task 2: `control/data_backup.py` — 5-Scope Backup Engine, Manifest & Legacy Management

**Files:**
- Create: `control/data_backup.py`
- Test: `control/tests/test_data_backup.py`

**Interfaces:**
- Consumes: `DataAdmin` instance attributes (`root`, `fish_dir`, `fish_config`, `dsh_session_dir`, `pet_dir`, `pet_state`, `relationship`, `workspace_dir`, `qq_data`, `legacy`, `backup_root`, `invalidate()`, `_dsh_sessions()`, `_pet_session()`), `paths.workspace_dir_name`
- Produces:
  - Constants: `VALID_SCOPES = ("sessions", "panel_chat", "memory", "relationship", "qq")`, `AUTO_KINDS = ("before-clear", "before-restore", "auto-delete")`, `ALL_KINDS = ("manual", "before-clear", "before-restore", "auto-delete", "legacy")`
  - Class `DataBackupManager(admin)` with methods:
    - `workspace_sessions_dir() -> Path` (`~/.dsh/sessions/<workspace_dir_name(workspace_dir)>`)
    - `workspace_memory_file() -> Path` (`~/.dsh/fish-memory/ws_<workspace_dir_name(workspace_dir)>.json`)
    - `create_backup(scopes: list[str] | tuple[str, ...] | None = None, kind: str = "manual", note: str = "", include_legacy_archive: bool = False) -> dict`
    - `list_backups(kind: str | None = None) -> dict` returning `{"backups": list[dict], "total": int, "autoCount": int, "legacyCount": int, "root": str}`
    - `get_backup(backup_id: str) -> dict` (validates `backup_id` strictly against `^[A-Za-z0-9._-]+$` and `resolve()` inside `backup_root`)
    - `resolve_backup_dir(backup_id: str) -> Path`
    - `update_note(backup_id: str, note: str) -> dict` (persists `note`, upgrading legacy dirs by writing `manifest.json`)
    - `delete_backups(backup_ids: list[str]) -> dict` returning `{"deleted": list[str], "count": int}`
    - `prune_auto_backups(keep: int = 20) -> dict` returning `{"deleted": list[str], "deletedCount": int, "keptAutoCount": int}`

- [ ] **Step 1: Write failing unit tests in `control/tests/test_data_backup.py` (backup/list/note/delete/prune/legacy/security)**

Create `control/tests/test_data_backup.py` with isolated temp workspace/home/data dirs (monkeypatching `USERPROFILE` or overriding paths on a `DataAdmin` instance) covering:
1. `test_create_full_backup_writes_manifest_and_all_five_scopes`: seeds DSH workspace session dir (`~/.dsh/sessions/<ws_key>/<sid>/session.v4.jsonl.zstd`), matching `projcache/*.json`, `pet-state.json`, `session-model.json` (`provider: "deepseek"`, `model: "deepseek-chat"`), `panel-chat.json`, `fish-memory/ws_<ws_key>.json` + `fish-memory-config.json`, `relationship.json` + `relationship-profile.json`, and a real SQLite `qq/10001/messages.db`. Calls `create_backup(scopes=VALID_SCOPES, kind="manual", note="换人设前")`. Asserts `manifest.json` exists with `version == 1`, `kind == "manual"`, `note == "换人设前"`, `scopes == list(VALID_SCOPES)`, `stats["sessions"]["model"] == "deepseek/deepseek-chat"`, `sessions/workspace/<sid>/session.v4.jsonl.zstd` copied, `panel-chat/panel-chat.json` copied, `qq/10001/messages.db` readable via `sqlite3`, and `bytes > 0`.
2. `test_create_partial_backup_selected_scopes_only`: calls `create_backup(scopes=["sessions", "panel_chat"], kind="before-clear")` and asserts only those two scopes exist in manifest and directory.
3. `test_legacy_backup_scan_and_non_restorable_sessions`: creates a pre-manifest directory `20261125-100000/` containing `pet-state.json`, `dsh-sessions/old.json`, `fish-memory/ws_x.json`, `relationship.json` (no `manifest.json`, no `sessions/workspace/`). Asserts `list_backups()` classifies it as `kind == "legacy"`, infers `scopes`, sets `restorableScopes` containing `"memory"` and `"relationship"` but **excluding** `"sessions"`, and sets `nonRestorableReasons["sessions"]`.
4. `test_update_note_on_manifest_and_legacy_dir`: updates note on both a `manual` backup and a `legacy` backup; asserts trimmed note persists on re-list (max 120 chars).
5. `test_delete_backups_single_and_batch`: creates 3 backups, deletes 2 in one call, asserts directories removed and remaining 1 intact.
6. `test_prune_auto_backups_protects_manual_and_legacy`: creates 2 `manual` backups, 1 `legacy` backup, and 5 `before-clear`/`auto-delete` backups with distinct timestamps. Calls `prune_auto_backups(keep=2)`. Asserts exactly the 3 oldest auto backups are deleted, both `manual` and `legacy` remain untouched, and `keptAutoCount == 2`.
7. `test_path_traversal_and_invalid_backup_id_rejected`: verifies `get_backup`, `resolve_backup_dir`, `update_note`, and `delete_backups` all raise `ValueError` for `"../outside"`, `"a/b"`, `""`, `"C:\\Windows"`, and `"nonexistent-id"`.

- [ ] **Step 2: Run test to verify it fails**

Run:
```powershell
python -m unittest control\tests\test_data_backup.py -v
```
Expected: FAIL with `ModuleNotFoundError: No module named 'data_backup'`.

- [ ] **Step 3: Implement `control/data_backup.py` (backup creation, manifest, list, legacy scan, note, delete, prune)**

Implement `DataBackupManager` in `control/data_backup.py`:
- Derive `workspace_sessions_dir()` using `paths.workspace_dir_name(str(self.admin.workspace_dir.resolve()))` under `self.dsh_home / "sessions" / ws_key` (where `self.dsh_home = self.admin.fish_dir.parent`, so test overrides on `fish_dir`/`dsh_session_dir` stay isolated from the real user profile!).
- Use atomic `.tmp` + `replace()` for all `manifest.json` writes.
- Use `sqlite3.connect(f"file:{db}?mode=ro", uri=True)` + `source.backup(dest)` for online QQ DB backups (with `shutil.copy2` fallback).
- For `sessions` backup: copy every workspace session directory under `workspace_sessions_dir()` into `sessions/workspace/<name>/`, matching workspace/active `projcache` JSONs into `sessions/projcache/`, `pet-state.json` and `session-model.json` into `sessions/`. Read `session-model.json` to populate `stats["sessions"]["model"]` as `f"{provider}/{model}"` when available.
- For `list_backups(kind=None)`: sort by `at` descending; compute `total`, `autoCount` (`kind in AUTO_KINDS`), `legacyCount` (`kind == "legacy"`), and attach `restorableScopes` + `nonRestorableReasons` to every entry.
- For `backup_id` generation: `YYYYMMDD-HHMMSS-<kind>` with `-{4hex}` suffix if directory already exists.

- [ ] **Step 4: Run tests to verify pass**

Run:
```powershell
python -m unittest control\tests\test_data_backup.py -v
```
Expected: PASS (all 7 tests green).

---

### Task 3: `control/data_backup.py` Scoped Clear & Restore + `control/data_admin.py` Integration

**Files:**
- Modify: `control/data_backup.py`
- Modify: `control/data_admin.py:42-69, 259-320, 412-587, 588-674`
- Test: `control/tests/test_data_backup.py`

**Interfaces:**
- Consumes: Task 2 `DataBackupManager` methods
- Produces:
  - `DataBackupManager.clear_scopes(scopes: list[str], backup_mode: str = "none", note: str = "", new_session_id: str | None = None, before_clear: Callable[[str], None] | None = None) -> dict`
    - `backup_mode in ("none", "selected", "all")`
    - When `before_clear` is provided, invokes `before_clear(resolved_new_session_id)` strictly AFTER backup succeeds and BEFORE deleting any source files (allowing `server.py` to hot-sync `dsh-pet` and dispose the active agent handle before unlinking session files).
    - Returns `{"cleared": dict, "scopes": list[str], "backup": dict | None, "oldSessionId": str, "sessionId": str}`
  - `DataBackupManager.restore_backup(backup_id: str, scopes: list[str] | None = None, auto_backup: bool = True) -> dict`
    - Returns `{"id": str, "restored": dict, "scopes": list[str], "preBackup": dict | None, "sessionId": str}`
  - `DataAdmin.backups: DataBackupManager`
  - `DataAdmin.reset_active_session(new_session_id: str | None = None) -> dict` (non-destructive single rotation, writes `auto-delete` manifest if needed or lightweight backup, backward-compatible return keys)
  - `DataAdmin.delete_dsh_session(session_id: str) -> dict` (deletes BOTH `projcache` JSON and `~/.dsh/sessions/<ws_key>/<bare_id>/`, writes `auto-delete` manifest)
  - `DataAdmin.snapshot()` & `summary_counts()` include `counts["backups"]` and `roots["dshWorkspaceSessions"]`.

- [ ] **Step 1: Append failing tests for clear, restore, isolation, failure-abort, and `DataAdmin` integration to `control/tests/test_data_backup.py`**

Add tests:
1. `test_clear_scopes_sessions_and_panel_chat_removes_real_dsh_dirs_and_rotates`: clears `["sessions", "panel_chat"]` with `backup_mode="selected"`, verifies `~/.dsh/sessions/<ws_key>/` is empty, matching `projcache` JSONs removed, `pet-state.json` rotated to new UUID (preserving unrelated fields), `session-model.json` cleared, `panel-chat.json` has `messages == []` while keeping `policy`, and a `before-clear` backup with `scopes == ["sessions", "panel_chat"]` was created.
2. `test_clear_scopes_backup_mode_all_backs_up_all_five`: clears `["sessions"]` with `backup_mode="all"` and asserts created `before-clear` backup has all 5 scopes.
3. `test_clear_scopes_backup_failure_aborts_without_data_loss`: monkeypatches `create_backup` to raise `OSError("disk full")`; asserts `clear_scopes(["sessions", "memory"], backup_mode="selected")` raises and leaves sessions and memory files completely intact.
4. `test_clear_and_restore_memory_isolates_other_workspaces`: seeds `ws_<ws_key>.json` (CompanionBot) AND `ws_--D-OtherProject--.json` (Desktop DSH). Backs up, clears `["memory"]`, asserts CompanionBot file has `memories == []` while `ws_--D-OtherProject--.json` is untouched; then restores `["memory"]`, asserts CompanionBot memories are back and `ws_--D-OtherProject--.json` is still untouched.
5. `test_clear_and_restore_relationship_and_qq`: clears `["relationship", "qq"]` with `backup_mode="selected"`, verifies `relationship.json`/`affection.json`/`activity.json`/`play-mode-state.json` deleted while `relationship-profile.json` is kept, `pet-state.json` legacy counters (`turnsTotal`/`level`/`experiences`) reset, and QQ `messages` table has 0 rows (table schema intact). Then calls `restore_backup(id, scopes=["relationship", "qq"], auto_backup=True)`, verifies `before-restore` backup created, `relationship.json` and QQ rows restored, and any `-wal`/`-shm` cleaned up.
6. `test_restore_partial_scopes_only_touches_selected`: restores only `["memory"]` from a 5-scope backup, verifies `panel-chat.json` and `pet-state.json` remain unchanged.
7. `test_restore_rejects_sessions_on_legacy_backup_without_workspace_logs`: asserts `restore_backup(legacy_id, scopes=["sessions"])` raises `ValueError` and does NOT delete current `~/.dsh/sessions/<ws_key>/` files.
8. `test_data_admin_delete_dsh_session_removes_real_dir_and_writes_manifest`: calls `admin.delete_dsh_session(old_sid)` and verifies both `projcache` file and `~/.dsh/sessions/<ws_key>/<old_sid>/` are removed and backup directory has `manifest.json` with `kind == "auto-delete"`.

- [ ] **Step 2: Run tests to verify new tests fail**

Run:
```powershell
python -m unittest control\tests\test_data_backup.py -v
```
Expected: FAIL (`clear_scopes` / `restore_backup` not defined yet).

- [ ] **Step 3: Implement `clear_scopes` & `restore_backup` in `control/data_backup.py` and wire `control/data_admin.py`**

1. In `control/data_backup.py`:
   - `clear_scopes`: validate non-empty `scopes` subset of `VALID_SCOPES` and `backup_mode in ("none", "selected", "all")`. If `backup_mode != "none"`, run `create_backup(scopes=VALID_SCOPES if backup_mode == "all" else scopes, kind="before-clear", note=note)` FIRST (any exception aborts before any deletion). Then execute each selected scope's clear logic per Spec §5.1, call `self.admin.invalidate()`, return summary dict.
   - `restore_backup`: load backup via `get_backup(backup_id)`; default `scopes` to `entry["restorableScopes"]`; reject any scope not in `entry["restorableScopes"]` with clear `ValueError` (specifically explaining legacy missing `sessions/workspace/`). If `auto_backup=True`, create a `before-restore` backup of the target `scopes` first. Restore each scope atomically per Spec §5.1 (for `qq`, unlink `-wal` and `-shm` alongside target DB before atomic replace). Call `self.admin.invalidate()`, return summary dict including restored `sessionId` (if `"sessions"` restored).
2. In `control/data_admin.py`:
   - Add `self.panel_chat = self.pet_dir / "panel-chat.json"`, `self.session_model = self.pet_dir / "session-model.json"`, and `self.backups = DataBackupManager(self)` in `__init__`.
   - Delegate `backup()` to `self.backups.create_backup(scopes=VALID_SCOPES, kind="manual", include_legacy_archive=True)` (preserving return keys `path`, `files`, `count`, `at`, plus `id`).
   - Update `delete_memory()`, `clear_all_memories()`, `delete_dsh_session()`, `delete_qq_messages()` so their auto-backups write `manifest.json` (`kind="auto-delete"`); in `delete_dsh_session()`, also remove `~/.dsh/sessions/<ws_key>/<bare_id>/` (after copying it into the backup under `sessions/workspace/<bare_id>/`).
   - Update `reset_active_session(new_session_id=None)` to stay non-destructive single-rotation (using `new_session_id` if provided) and write a `manifest.json` (`kind="auto-delete"`) for its backup.
   - Add `counts["backups"]` and `roots["dshWorkspaceSessions"]` to `summary_counts()` and `snapshot()`.

- [ ] **Step 4: Run full Python test suite to verify pass**

Run:
```powershell
python -m unittest discover -s control\tests -p "test_*.py" -v
```
Expected: ALL tests pass (all 13 existing test files + `test_data_backup.py`).

---

### Task 4: `control/server.py` — API Endpoints, Smart Runtime Sync & Persona-Switch Double-Rotation Fix

**Files:**
- Modify: `control/server.py:1166-1193, 1624-1659, 1790-1810`
- Test: `control/tests/test_data_backup_api.py`

**Interfaces:**
- Consumes: `DATA.backups.*`, `SERVICES.stop(sid)`, `SERVICES.start(sid)`, `SERVICES.port_up(port)`, `STORE.post_json(url, payload)`, `_pet_health()`, `model_config.view(LAYOUT)`
- Produces:
  - Helper `_run_with_runtime_sync(scopes: list[str], action: str, mutate_fn) -> tuple[dict, dict]`
  - HTTP endpoints (all require `X-Control-Token`):
    - `POST /api/data/clear` — body `{ confirm: "CLEAR_DATA", scopes: [...], backupMode: "none"|"selected"|"all", note?: str }`
    - `GET /api/data/backups` — query `?kind=all|manual|before-clear|before-restore|auto-delete|legacy`, returns `{ ok, backups, total, autoCount, legacyCount, currentModel, root }`
    - `POST /api/data/backups/create` — body `{ scopes: [...], note?: str }`
    - `POST /api/data/backups/restore` — body `{ id: str, scopes?: [...], autoBackup?: bool, confirm: "RESTORE_DATA" }`
    - `POST /api/data/backups/note` — body `{ id: str, note: str }`
    - `POST /api/data/backups/delete` — body `{ ids: [...], confirm: "DELETE_BACKUP" }`
    - `POST /api/data/backups/prune` — body `{ keep?: int, confirm: "PRUNE_BACKUP" }`
    - `POST /api/data/backups/open` — body `{ id: str }`
  - Fixed `POST /api/data/session/reset` and `POST /api/personas/<id>/activate` (`resetSession=True`) passing `{"sessionId": res["sessionId"]}` to `dsh-pet /reset-session` (single rotation).

- [ ] **Step 1: Write failing API & runtime-sync tests in `control/tests/test_data_backup_api.py`**

Start an in-process `server.py` handler test harness (or reuse `test_control.py`'s `ThreadingHTTPServer` pattern with temp `DATA`, mocked `SERVICES`, mocked `STORE.post_json`, mocked `_pet_health`, mocked `os.startfile`) covering:
1. `test_clear_sessions_and_panel_chat_hot_syncs_pet_without_restart`: with `_pet_health` online, `POST /api/data/clear` (`scopes=["sessions","panel_chat"]`, `backupMode="selected"`, `confirm="CLEAR_DATA"`) calls `POST /reset-session` with the exact new `sessionId` BEFORE deleting old session files, calls `POST /chat/clear`, does NOT call `SERVICES.stop("pet")`, and returns `runtimeSync.hotSynced` containing `"sessions"` and `"panel_chat"`.
2. `test_clear_relationship_and_qq_stops_and_restarts_services_with_qq_warning`: with both `pet` and `snowluma` online, `POST /api/data/clear` (`scopes=["relationship","qq"]`, `backupMode="none"`, `confirm="CLEAR_DATA"`) calls `SERVICES.stop("pet")` and `SERVICES.stop("snowluma")` before mutating and `SERVICES.start(...)` after, returning `runtimeSync.restarted` containing `"pet"` and `"snowluma"` and a QQ reconnect warning in `runtimeSync.warnings`.
3. `test_restore_sessions_restarts_pet_when_online`: with `pet` online, `POST /api/data/backups/restore` (`scopes=["sessions"]`, `autoBackup=True`, `confirm="RESTORE_DATA"`) stops `pet`, restores files, starts `pet`, and returns `preBackup` + `runtimeSync.restarted == ["pet"]`.
4. `test_backup_crud_and_prune_endpoints`: exercises `POST /api/data/backups/create`, `GET /api/data/backups` (verifying `currentModel` string), `POST /api/data/backups/note`, `POST /api/data/backups/prune`, `POST /api/data/backups/delete`, and `POST /api/data/backups/open` (including 400 on `../bad`).
5. `test_session_reset_and_persona_activate_pass_session_id_single_rotation`: verifies both `POST /api/data/session/reset` and `POST /api/personas/<id>/activate` (`resetSession: true`) pass `{"sessionId": <generated_id>}` to `POST /reset-session` so `res["sessionId"]` matches `pet-state.json` with zero double-rotation.
6. `test_missing_confirm_returns_400`: verifies `clear`, `restore`, `delete`, `prune` reject missing/wrong `confirm` with HTTP 400.

- [ ] **Step 2: Run test to verify it fails**

Run:
```powershell
python -m unittest control\tests\test_data_backup_api.py -v
```
Expected: FAIL (HTTP 404 for new endpoints).

- [ ] **Step 3: Implement `_run_with_runtime_sync` and all endpoints in `control/server.py`**

1. Implement `_run_with_runtime_sync(scopes, action, mutate_fn)`:
   - Check `pet_up = _pet_health() is not None` and `qq_up = _safe(lambda: SERVICES.port_up(SERVICES.ports.get("snowluma", 5099)), False)`.
   - `need_pet_restart = pet_up and ("relationship" in scopes or (action == "restore" and "sessions" in scopes))`.
   - `need_qq_restart = qq_up and ("qq" in scopes)`.
   - For `action == "clear"` and `"sessions" in scopes` and `pet_up` and not `need_pet_restart`: pre-generate `new_sid = str(uuid.uuid4())`, pass `new_session_id=new_sid` and `before_clear=lambda sid: STORE.post_json(.../reset-session, {"sessionId": sid})` into `DATA.backups.clear_scopes(...)` so `POST /reset-session` runs strictly after any backup succeeds and right before deleting old session dirs (backup failure aborts cleanly without mutating live `pet`).
   - Stop `pet` / `snowluma` as needed before `mutate_fn` in a `try ... finally` that restarts whichever services were stopped (appending any restart error to `warnings`, and always appending the QQ reconnect notice when `snowluma` was restarted).
   - After `mutate_fn`, if `action == "clear"` and `"panel_chat" in scopes` and `pet_up` and not `need_pet_restart`, call `POST /chat/clear`.
2. Add the 8 endpoints under `do_GET` / `do_POST` in `control/server.py`, mapping `ValueError` -> `ApiError(400, str(exc))`, calling `invalidate_overview()`, and writing concise audit `log(...)` entries.
3. Update `/api/data/session/reset` and `/api/personas/<id>/activate` (`resetSession=True`) to pass `{"sessionId": res["sessionId"]}` in `STORE.post_json(.../reset-session, ...)`.
4. Ensure `GET /api/data/backups` includes `currentModel` formatted from `model_config.view(LAYOUT)` (`f"{v['provider']}/{v['model']}"` when configured, else `""`).

- [ ] **Step 4: Run full Python test suite to verify pass**

Run:
```powershell
python -m unittest discover -s control\tests -p "test_*.py" -v
```
Expected: ALL tests pass.

---

### Task 5: Frontend UI (`control/static/{index.html,styles.css,app.js}`) + Visual & Functional Verification

**Files:**
- Modify: `control/static/index.html:740-776, 1195-1219`
- Modify: `control/static/styles.css` (append new classes under existing CSS variable system; adjust `.data-summary` to 4 columns)
- Modify: `control/static/app.js` (top bar `memory` branch, `renderData`, tab state, Backup Management renderer, 2-step Clear modal, Manual Backup modal, Restore modal, note edit, batch delete, prune, event bindings)
- Test: `control/tests/test_memory_backup_ui.py`

**Interfaces:**
- Consumes: Task 4 HTTP endpoints (`/api/data/clear`, `/api/data/backups*`) + existing `api()`, `esc()`, `toast()`, `confirmDialog()`, `modalFocusIn()`, `modalFocusOut()`, `pluginRow()`, `chip()`, `fmtDateTime()`, `openFolder()`
- Produces:
  - `#page-memory` with 4-stat summary (`人格会话`, `长期记忆`, `QQ 会话`, `数据备份`), `.seg-tabs` (`#memory-tabs`: `sessions` | `memory` | `backups`), `#memory-backups-card` with filter chips (`#backup-filter-tabs`), batch select/delete, prune auto backups.
  - 3 modals in `index.html` (placed before `#confirm` so `#confirm` remains highest z-index): `#data-clear-modal` (Step 1 scope checkboxes + runtime restart/QQ warning banner → Step 2 backup reminder with optional note + "改为备份全部 5 类" toggle + 3 footer buttons), `#data-backup-modal`, `#data-restore-modal` (per-scope checkboxes, legacy disabled `sessions`, auto-backup checkbox, restart & cross-model warning banners).
  - Top bar on `memory` page: `备份` (`data-top-action="data-backup"`), `清空` (`data-top-action="data-clear"`), overflow menu with `打开记忆目录`, `打开 DSH 会话目录`, `打开 QQ 数据目录`, `打开备份目录` (`openTarget: 'data_backup'`).
  - `#session-reset-btn` renamed to `清空` (opens 2-step Clear modal pre-checked to `["sessions", "panel_chat"]`); `#memory-clear-btn` opens 2-step Clear modal pre-checked to `["memory"]`.

- [ ] **Step 1: Read required frontend skills (`AGENTS.md`)**

Read `.agents/skills/ui-ux-pro-max/SKILL.md` and `.agents/skills/frontend-design/SKILL.md` before editing any file in `control/static/`.

- [ ] **Step 2: Capture before screenshot on source server (`AGENTS.md`)**

Verify `http://127.0.0.1:8123/api/ping` is running `control\server.py` (not `companionbot-backend.exe`), starting `start_control.ps1 -NoOpen` if needed, then capture:
```powershell
.\control\shoot.ps1 -Label before
```

- [ ] **Step 3: Write failing frontend contract test `control/tests/test_memory_backup_ui.py`**

Verify static contracts without browser:
1. `index.html` retains `<meta name="control-token" content="__CONTROL_TOKEN__">`, has no inline `<script>` or external CDN/font URLs, defines `#memory-tabs`, `#memory-backups-card`, `#data-clear-modal`, `#data-backup-modal`, `#data-restore-modal`, and keeps `#confirm` as the last modal.
2. `app.js` references all new endpoints (`/api/data/clear`, `/api/data/backups`, `/api/data/backups/create`, `/api/data/backups/restore`, `/api/data/backups/note`, `/api/data/backups/delete`, `/api/data/backups/prune`, `/api/data/backups/open`), contains no `eval(` or external imports, and parses cleanly with `node --check control\static\app.js`.
3. `styles.css` contains no `@import url(http` or `outline: none` without `:focus-visible` ring.

- [ ] **Step 4: Run contract test to verify it fails**

Run:
```powershell
python -m unittest control\tests\test_memory_backup_ui.py -v
```
Expected: FAIL (new modal IDs and endpoints not yet in `index.html`/`app.js`).

- [ ] **Step 5: Implement localized edits to `index.html`, `styles.css`, and `app.js`**

1. **`control/static/index.html`**:
   - In `#page-memory`: add `#memory-tabs` `.seg-tabs` bar (`对话会话`, `长期记忆`, `备份管理`); wrap session card (`#sessions-card`) and add `#memory-backups-card` (with filter tabs `#backup-filter-tabs`, toolbar buttons `#backup-create-btn`, `#backup-batch-delete-btn`, `#backup-prune-btn`, `#backup-select-all`, list `#data-backup-list`, empty/error container, and path footer `#backup-root-note`). Rename `#session-reset-btn` label to `清空`.
   - Before `#confirm`: add `#data-clear-modal` (Step 1 `#clear-step-1` + Step 2 `#clear-step-2` with step indicator, inline error `#clear-modal-msg`, runtime notice `#clear-runtime-warn`), `#data-backup-modal` (with `#backup-modal-msg`), and `#data-restore-modal` (with `#restore-runtime-warn`, `#restore-model-warn`, `#restore-modal-msg`).
   - Bump static cache-busting query versions on `styles.css` and `app.js`.
2. **`control/static/styles.css`**:
   - Change `.data-summary` to `repeat(4, minmax(0, 1fr))`.
   - Add scoped styles using existing CSS variables (`--card`, `--card-2`, `--border`, `--accent`, `--danger`, `--warn`, `--muted`, `--mono`, `--radius`) for `.memory-tabs-bar`, `.scope-grid` / `.scope-card` (checkbox cards with hover/checked/disabled states and visible `:focus-visible` ring), `.backup-toolbar`, `.backup-row` (ellipsis on long notes, tabular numbers for sizes/timestamps), `.step-bar`, and `.warn-banner`.
3. **`control/static/app.js`**:
   - Add state fields: `memoryTab: 'sessions'`, `backupsData: null`, `backupFilter: 'all'`, `backupSelected: new Set()`, `clearModal: { step: 1, scopes: new Set(), busy: false }`, `restoreModal: { backup: null, scopes: new Set(), busy: false }`.
   - Update `renderTopActions` for `page === 'memory'`: `备份` + `清空` buttons and `打开备份目录` menu item.
   - Update `renderData(data)`: 4-stat summary (`人格会话`, `长期记忆`, `QQ 会话`, `数据备份`), tab badge counts, active tab visibility (`#sessions-card`, `#memory-card`/`#memory-disabled-card`, `#memory-backups-card`).
   - Implement `loadBackups(force)`, `renderBackups()`, `openClearModal(initialScopes)`, `openBackupModal()`, `openRestoreModal(backupId)`, `editBackupNote(backupId)`, `deleteBackups(ids)`, `pruneAutoBackups()`, `openBackupDir(backupId)`.
   - Ensure every async button disables during request with loading text (`清空执行中…` / `备份中…` / `恢复中…`), shows inline errors inside the modal (`#clear-modal-msg` etc.) when validation or API fails, displays `runtimeSync.warnings` cleanly after clear/restore, and refreshes `loadData(true)`, `loadBackups(true)`, and `loadOverview(true)` after mutations.
   - Rewire `#session-reset-btn` -> `openClearModal(['sessions', 'panel_chat'])` and `#memory-clear-btn` -> `openClearModal(['memory'])`; add `Escape` key closing for the 3 new modals.

- [ ] **Step 6: Verify syntax, all automated tests, and visual after-screenshot**

Run:
```powershell
node --check control\static\app.js
python -m unittest discover -s control\tests -p "test_*.py" -v
node --test dsh-plugins\dsh-pet\tests\reset_session.test.mjs
.\control\shoot.ps1 -Label after -Compare before
```
Expected: JS syntax clean, all Python & Node tests PASS, and `shoot.ps1` before/after comparison confirms clean 1360×900 layout, contrast, tabs, modals, and zero console/network errors.

---

### Post-Implementation Note (Optional Packaging)

After all tests and visual checks pass on the source server, ask the user whether they also want to run `powershell -File packaging\build_backend.ps1` to rebuild the packaged `companionbot-backend.exe` sidecar.
