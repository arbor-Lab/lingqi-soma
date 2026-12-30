#!/usr/bin/env python3
"""5-scope backup engine, manifest v1, and legacy backup management for CompanionBot.

Pure standard library implementation designed for PyInstaller compatibility
(sibling imports from ``control/``). Handles backup creation across the five
canonical scopes (``sessions``, ``panel_chat``, ``memory``, ``relationship``,
``qq``), manifest reading/upgrading, legacy directory inference, note editing,
batch deletion, and auto-backup pruning.
"""

from __future__ import annotations

import json
import re
import secrets
import shutil
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path

from paths import workspace_dir_name

VALID_SCOPES = ("sessions", "panel_chat", "memory", "relationship", "qq")
AUTO_KINDS = ("before-clear", "before-restore", "auto-delete")
ALL_KINDS = ("manual", "before-clear", "before-restore", "auto-delete", "legacy")
CREATE_KINDS = ("manual", "before-clear", "before-restore", "auto-delete")
BACKUP_MODES = ("none", "selected", "all")
RELATIONSHIP_FILES = (
    "relationship.json",
    "relationship-profile.json",
    "affection.json",
    "activity.json",
    "play-mode-state.json",
)
RELATIONSHIP_STATE_FILES = (
    "relationship.json",
    "affection.json",
    "activity.json",
    "play-mode-state.json",
)
RELATIONSHIP_THRESHOLDS = (25, 45, 70, 90)
LEGACY_ARCHIVE_FILES = ("history.jsonl", "memory.json", "state.json")
LEGACY_SESSIONS_REASON = "旧版备份仅含会话元数据，不含完整会话日志"
AUTO_DELETE_SESSIONS_REASON = "单条删除或切换会话产生的轻量备份不含完整会话快照，不可整库恢复"

_BACKUP_ID_RE = re.compile(r"[A-Za-z0-9._-]+")
_LEGACY_STAMP_RE = re.compile(r"^(\d{8})-(\d{6})(?:$|[-_])")
_MAX_NOTE_LEN = 120


def _read_json(path: Path):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _atomic_copy_file(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".tmp")
    try:
        shutil.copy2(src, tmp)
        tmp.replace(dest)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _clear_dir_contents(path: Path) -> int:
    if not path.is_dir():
        return 0
    removed = 0
    for child in list(path.iterdir()):
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()
        removed += 1
    return removed


def _is_within_dir(target: Path, parent: Path) -> bool:
    try:
        resolved_parent = parent.resolve()
        resolved_target = target.resolve()
        resolved_target.relative_to(resolved_parent)
        return resolved_target != resolved_parent
    except (OSError, ValueError):
        return False


def _clean_note(note) -> str:
    return str(note or "").strip()[:_MAX_NOTE_LEN]


def _bare_session_id(value: str) -> str:
    text = str(value or "").strip()
    if text.startswith("session-"):
        return text[len("session-"):]
    return text


def _read_model_string(path: Path) -> str:
    data = _read_json(path)
    if not isinstance(data, dict):
        return ""
    provider = str(data.get("provider") or "").strip()
    model = str(data.get("model") or "").strip()
    if provider and model:
        return f"{provider}/{model}"
    return ""


def _compute_relationship_stats(path: Path) -> dict:
    data = _read_json(path)
    if not isinstance(data, dict) or not data:
        return {"score": None, "level": None}
    score = data.get("score")
    if isinstance(score, (int, float)) and not isinstance(score, bool):
        level = 1 + sum(1 for edge in RELATIONSHIP_THRESHOLDS if score >= edge)
    else:
        level = None
    return {"score": score, "level": level}


def _count_sqlite_messages(db: Path) -> int:
    if not db.is_file():
        return 0
    con = None
    try:
        con = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True, timeout=2)
        cur = con.execute("select count(*) from messages")
        row = cur.fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    except (sqlite3.Error, OSError, ValueError):
        return 0
    finally:
        if con is not None:
            con.close()


def _backup_sqlite_db(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    source = None
    output = None
    try:
        source = sqlite3.connect(f"{src.resolve().as_uri()}?mode=ro", uri=True, timeout=3)
        output = sqlite3.connect(str(dest))
        source.backup(output)
    except sqlite3.Error:
        if output is not None:
            output.close()
            output = None
        if source is not None:
            source.close()
            source = None
        if dest.exists():
            try:
                dest.unlink()
            except OSError:
                pass
        shutil.copy2(src, dest)
    finally:
        if output is not None:
            output.close()
        if source is not None:
            source.close()


class DataBackupManager:
    """Manages 5-scope backups, manifests, legacy scans, notes, deletion, and pruning."""

    def __init__(self, admin):
        self.admin = admin

    # -------------------------------------------------------------- path helpers
    def workspace_key(self) -> str:
        return workspace_dir_name(str(self.admin.workspace_dir.resolve()))

    def workspace_sessions_dir(self) -> Path:
        dsh_home = self.admin.fish_dir.parent
        return dsh_home / "sessions" / self.workspace_key()

    def workspace_memory_file(self) -> Path:
        return self.admin.fish_dir / f"ws_{self.workspace_key()}.json"

    def _panel_chat_path(self) -> Path:
        return Path(getattr(self.admin, "panel_chat", self.admin.pet_dir / "panel-chat.json"))

    def _session_model_path(self) -> Path:
        return Path(getattr(self.admin, "session_model", self.admin.pet_dir / "session-model.json"))

    def _memory_annotations_path(self) -> Path:
        return self.admin.layout.path("memory_annotations")

    # --------------------------------------------------------------- validation
    @staticmethod
    def _validate_scopes(scopes) -> list[str]:
        if scopes is None:
            return list(VALID_SCOPES)
        if isinstance(scopes, (str, bytes)):
            raise ValueError("scopes 必须是包含有效类别的列表")
        try:
            raw_list = list(scopes)
        except TypeError:
            raise ValueError("scopes 必须是包含有效类别的列表") from None
        chosen: set[str] = set()
        for item in raw_list:
            if not isinstance(item, str) or item not in VALID_SCOPES:
                raise ValueError(f"无效的数据类别：{item!r}")
            chosen.add(item)
        ordered = [scope for scope in VALID_SCOPES if scope in chosen]
        if not ordered:
            raise ValueError("至少需要选择一个数据类别")
        return ordered

    def _next_backup_id(self, kind: str, now: datetime) -> str:
        base = f"{now.strftime('%Y%m%d-%H%M%S')}-{kind}"
        candidate = base
        while (self.admin.backup_root / candidate).exists():
            candidate = f"{base}-{secrets.token_hex(2)}"
        return candidate

    def resolve_backup_dir(self, backup_id: str) -> Path:
        if not isinstance(backup_id, str) or not backup_id or backup_id in (".", ".."):
            raise ValueError("备份 ID 不合法")
        if not _BACKUP_ID_RE.fullmatch(backup_id):
            raise ValueError("备份 ID 包含非法字符")
        try:
            root_resolved = self.admin.backup_root.resolve()
            candidate = (root_resolved / backup_id).resolve()
            if candidate == root_resolved:
                raise ValueError("备份路径非法")
            candidate.relative_to(root_resolved)
            if candidate.parent != root_resolved or candidate.name != backup_id:
                raise ValueError("备份路径非法")
        except (OSError, ValueError):
            raise ValueError("备份路径非法") from None
        if not candidate.is_dir():
            raise ValueError(f"备份不存在：{backup_id}")
        return candidate

    # ------------------------------------------------------------ restorability
    @staticmethod
    def _restorability(entry_dir: Path, kind: str, scopes: list[str]) -> tuple[list[str], dict[str, str]]:
        restorable: list[str] = []
        reasons: dict[str, str] = {}
        for scope in scopes:
            if scope == "sessions":
                if kind == "auto-delete":
                    reasons["sessions"] = AUTO_DELETE_SESSIONS_REASON
                    continue
                if kind == "legacy":
                    ws_dir = entry_dir / "sessions" / "workspace"
                    if not ws_dir.is_dir():
                        reasons["sessions"] = LEGACY_SESSIONS_REASON
                        continue
            restorable.append(scope)
        return restorable, reasons

    def _enrich_entry(self, entry_dir: Path, manifest: dict) -> dict:
        restorable, reasons = self._restorability(entry_dir, manifest["kind"], manifest["scopes"])
        enriched = dict(manifest)
        enriched["path"] = str(entry_dir)
        enriched["count"] = int(manifest["fileCount"])
        enriched["restorableScopes"] = restorable
        enriched["nonRestorableReasons"] = reasons
        return enriched

    # ------------------------------------------------------------ create backup
    def create_backup(
        self,
        scopes=None,
        kind: str = "manual",
        note: str = "",
        include_legacy_archive: bool = False,
    ) -> dict:
        normalized_scopes = self._validate_scopes(scopes)
        if not isinstance(kind, str) or kind not in CREATE_KINDS:
            raise ValueError(f"不支持的备份类型：{kind!r}")
        clean_note = _clean_note(note)

        now = datetime.now().astimezone()
        now_iso = now.isoformat(timespec="seconds")
        self.admin.backup_root.mkdir(parents=True, exist_ok=True)
        backup_id = self._next_backup_id(kind, now)
        target = self.admin.backup_root / backup_id
        target.mkdir(parents=True, exist_ok=True)

        copied_files: list[str] = []
        copied_seen: set[str] = set()
        stats: dict[str, dict] = {}

        def record_rel(rel_posix: str) -> None:
            if rel_posix not in copied_seen:
                copied_seen.add(rel_posix)
                copied_files.append(rel_posix)

        def copy_file(src: Path, rel: str) -> bool:
            if not src.is_file():
                return False
            rel_posix = Path(rel).as_posix()
            dest = target / rel_posix
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            record_rel(rel_posix)
            return True

        try:
            if "sessions" in normalized_scopes:
                session_ids: set[str] = set()
                ws_dir = self.workspace_sessions_dir()
                if ws_dir.is_dir():
                    for child in sorted(ws_dir.iterdir()):
                        if child.is_dir():
                            bare = _bare_session_id(child.name)
                            if bare:
                                session_ids.add(bare)
                    for item in sorted(ws_dir.rglob("*")):
                        rel_sub = item.relative_to(ws_dir).as_posix()
                        if item.is_dir():
                            (target / "sessions" / "workspace" / rel_sub).mkdir(parents=True, exist_ok=True)
                        elif item.is_file():
                            copy_file(item, f"sessions/workspace/{rel_sub}")

                for row in self.admin._dsh_sessions(persona_only=True):
                    bare = _bare_session_id(str(row.get("id") or ""))
                    if bare:
                        session_ids.add(bare)
                    src = Path(row["path"])
                    copy_file(src, f"sessions/projcache/{src.name}")

                copy_file(self.admin.pet_state, "sessions/pet-state.json")
                model_path = self._session_model_path()
                copy_file(model_path, "sessions/session-model.json")

                pet = self.admin._pet_session()
                stats["sessions"] = {
                    "dshCount": len(session_ids),
                    "activeId": str((pet or {}).get("id") or ""),
                    "model": _read_model_string(model_path),
                }

            if "panel_chat" in normalized_scopes:
                panel_chat = self._panel_chat_path()
                copy_file(panel_chat, "panel-chat/panel-chat.json")
                payload = _read_json(panel_chat)
                messages = payload.get("messages") if isinstance(payload, dict) else None
                msg_count = len(messages) if isinstance(messages, list) else 0
                stats["panel_chat"] = {"messages": msg_count}

            if "memory" in normalized_scopes:
                mem_candidates: list[Path] = []
                seen_mem: set[str] = set()
                ws_mem = self.workspace_memory_file()
                for candidate in ([ws_mem] if ws_mem.is_file() else []) + list(self.admin._memory_files()):
                    key = str(candidate.resolve()).lower()
                    if key not in seen_mem and candidate.is_file():
                        seen_mem.add(key)
                        mem_candidates.append(candidate)

                mem_entries = 0
                mem_files = 0
                for path in mem_candidates:
                    if copy_file(path, f"fish-memory/{path.name}"):
                        mem_files += 1
                        payload = _read_json(path)
                        memories = payload.get("memories") if isinstance(payload, dict) else None
                        if isinstance(memories, list):
                            mem_entries += len(memories)
                copy_file(self.admin.fish_config, "fish-memory-config.json")
                copy_file(self._memory_annotations_path(), "memory-annotations.json")
                stats["memory"] = {"entries": mem_entries, "files": mem_files}

            if "relationship" in normalized_scopes:
                for name in RELATIONSHIP_FILES:
                    copy_file(self.admin.pet_dir / name, f"relationship/{name}")
                if hasattr(self.admin, "relationship_snapshot"):
                    rel_snap = self.admin.relationship_snapshot()
                    stats["relationship"] = {
                        "score": rel_snap.get("score"),
                        "level": rel_snap.get("level"),
                    }
                else:
                    stats["relationship"] = _compute_relationship_stats(self.admin.relationship)

            if "qq" in normalized_scopes:
                accounts = 0
                total_messages = 0
                if self.admin.qq_data.is_dir():
                    for account_dir in sorted(self.admin.qq_data.iterdir()):
                        if not account_dir.is_dir():
                            continue
                        db = account_dir / "messages.db"
                        if not db.is_file():
                            continue
                        rel_posix = f"qq/{account_dir.name}/messages.db"
                        dest = target / rel_posix
                        _backup_sqlite_db(db, dest)
                        record_rel(rel_posix)
                        accounts += 1
                        total_messages += _count_sqlite_messages(dest)
                stats["qq"] = {"accounts": accounts, "messages": total_messages}

            if include_legacy_archive:
                for name in LEGACY_ARCHIVE_FILES:
                    copy_file(self.admin.legacy / name, f"legacy/{name}")

            copied_files.sort()
            total_bytes = 0
            for rel in copied_files:
                file_path = target / rel
                if file_path.is_file():
                    total_bytes += file_path.stat().st_size

            manifest = {
                "version": 1,
                "id": backup_id,
                "at": now_iso,
                "kind": kind,
                "note": clean_note,
                "scopes": normalized_scopes,
                "stats": stats,
                "fileCount": len(copied_files),
                "bytes": total_bytes,
                "files": copied_files,
            }
            _atomic_write_json(target / "manifest.json", manifest)
        except Exception:
            shutil.rmtree(target, ignore_errors=True)
            raise
        self.admin.invalidate()
        return self._enrich_entry(target, manifest)

    # ------------------------------------------------------ scan & legacy parse
    @staticmethod
    def _collect_backup_files(entry_dir: Path) -> tuple[list[str], int]:
        rel_files: list[str] = []
        total_bytes = 0
        for item in sorted(entry_dir.rglob("*")):
            if not item.is_file():
                continue
            rel = item.relative_to(entry_dir).as_posix()
            if rel == "manifest.json" or item.name.endswith(".tmp"):
                continue
            rel_files.append(rel)
            try:
                total_bytes += item.stat().st_size
            except OSError:
                pass
        return rel_files, total_bytes

    @staticmethod
    def _infer_legacy_timestamp(entry_dir: Path) -> str:
        match = _LEGACY_STAMP_RE.match(entry_dir.name)
        if match:
            try:
                dt = datetime.strptime(match.group(1) + match.group(2), "%Y%m%d%H%M%S")
                return dt.astimezone().isoformat(timespec="seconds")
            except (ValueError, OSError):
                pass
        try:
            return datetime.fromtimestamp(entry_dir.stat().st_mtime).astimezone().isoformat(timespec="seconds")
        except OSError:
            return ""

    def _infer_legacy_manifest(self, entry_dir: Path) -> dict:
        rel_files, total_bytes = self._collect_backup_files(entry_dir)
        scopes: list[str] = []
        stats: dict[str, dict] = {}

        # 1. sessions
        ws_dir = entry_dir / "sessions" / "workspace"
        projcache_dir = entry_dir / "sessions" / "projcache"
        old_dsh_dir = entry_dir / "dsh-sessions"
        pet_state_path = (
            entry_dir / "sessions" / "pet-state.json"
            if (entry_dir / "sessions" / "pet-state.json").is_file()
            else entry_dir / "pet-state.json"
        )
        session_model_path = (
            entry_dir / "sessions" / "session-model.json"
            if (entry_dir / "sessions" / "session-model.json").is_file()
            else entry_dir / "session-model.json"
        )
        root_session_jsons = [
            p for p in entry_dir.glob("session-*.json") if p.is_file()
        ]
        has_sessions = (
            ws_dir.is_dir()
            or (projcache_dir.is_dir() and any(projcache_dir.glob("*.json")))
            or (old_dsh_dir.is_dir() and any(old_dsh_dir.glob("*.json")))
            or pet_state_path.is_file()
            or session_model_path.is_file()
            or bool(root_session_jsons)
        )
        if has_sessions:
            scopes.append("sessions")
            session_ids: set[str] = set()
            if ws_dir.is_dir():
                for child in ws_dir.iterdir():
                    if child.is_dir():
                        bare = _bare_session_id(child.name)
                        if bare:
                            session_ids.add(bare)
            for sdir in (projcache_dir, old_dsh_dir):
                if sdir.is_dir():
                    for f in sdir.glob("*.json"):
                        if f.is_file():
                            bare = _bare_session_id(f.stem)
                            if bare:
                                session_ids.add(bare)
            for f in root_session_jsons:
                bare = _bare_session_id(f.stem)
                if bare:
                    session_ids.add(bare)
            pet_data = _read_json(pet_state_path) if pet_state_path.is_file() else None
            active_id = str(pet_data.get("sessionId") or "") if isinstance(pet_data, dict) else ""
            stats["sessions"] = {
                "dshCount": len(session_ids),
                "activeId": active_id,
                "model": _read_model_string(session_model_path) if session_model_path.is_file() else "",
            }

        # 2. panel_chat
        panel_chat_path = (
            entry_dir / "panel-chat" / "panel-chat.json"
            if (entry_dir / "panel-chat" / "panel-chat.json").is_file()
            else entry_dir / "panel-chat.json"
        )
        if panel_chat_path.is_file():
            scopes.append("panel_chat")
            payload = _read_json(panel_chat_path)
            messages = payload.get("messages") if isinstance(payload, dict) else None
            stats["panel_chat"] = {"messages": len(messages) if isinstance(messages, list) else 0}

        # 3. memory
        mem_files: list[Path] = []
        fish_dir = entry_dir / "fish-memory"
        if fish_dir.is_dir():
            mem_files.extend(sorted(p for p in fish_dir.glob("*.json") if p.is_file()))
        known_root_non_mem = set(RELATIONSHIP_FILES) | {
            "pet-state.json",
            "session-model.json",
            "panel-chat.json",
            "fish-memory-config.json",
            "memory-annotations.json",
            "qq-delete-manifest.json",
            "manifest.json",
        }
        for p in sorted(entry_dir.glob("*.json")):
            if not p.is_file() or p.name in known_root_non_mem or p.name.startswith("session-"):
                continue
            payload = _read_json(p)
            if isinstance(payload, dict) and isinstance(payload.get("memories"), list):
                mem_files.append(p)
        fish_cfg = entry_dir / "fish-memory-config.json"
        mem_ann = entry_dir / "memory-annotations.json"
        if mem_files or fish_cfg.is_file() or mem_ann.is_file():
            scopes.append("memory")
            mem_entries = 0
            for p in mem_files:
                payload = _read_json(p)
                memories = payload.get("memories") if isinstance(payload, dict) else None
                if isinstance(memories, list):
                    mem_entries += len(memories)
            stats["memory"] = {"entries": mem_entries, "files": len(mem_files)}

        # 4. relationship
        rel_dir = entry_dir / "relationship"
        has_rel = any(
            (rel_dir / name).is_file() or (entry_dir / name).is_file()
            for name in RELATIONSHIP_FILES
        )
        if has_rel:
            scopes.append("relationship")
            rel_json = (
                rel_dir / "relationship.json"
                if (rel_dir / "relationship.json").is_file()
                else entry_dir / "relationship.json"
            )
            stats["relationship"] = _compute_relationship_stats(rel_json)

        # 5. qq
        qq_dbs: list[Path] = []
        qq_dir = entry_dir / "qq"
        if qq_dir.is_dir():
            qq_dbs.extend(sorted(p for p in qq_dir.glob("*/messages.db") if p.is_file()))
        qq_dbs.extend(sorted(p for p in entry_dir.glob("*-messages.db") if p.is_file()))
        if qq_dbs:
            scopes.append("qq")
            msg_total = sum(_count_sqlite_messages(db) for db in qq_dbs)
            stats["qq"] = {"accounts": len(qq_dbs), "messages": msg_total}

        return {
            "version": 1,
            "id": entry_dir.name,
            "at": self._infer_legacy_timestamp(entry_dir),
            "kind": "legacy",
            "note": "",
            "scopes": scopes,
            "stats": stats,
            "fileCount": len(rel_files),
            "bytes": total_bytes,
            "files": rel_files,
        }

    def _load_manifest(self, entry_dir: Path) -> dict:
        manifest_path = entry_dir / "manifest.json"
        if manifest_path.is_file():
            data = _read_json(manifest_path)
            if isinstance(data, dict) and isinstance(data.get("scopes"), list):
                raw_kind = str(data.get("kind") or "legacy")
                kind = raw_kind if raw_kind in ALL_KINDS else "legacy"
                raw_scopes = [s for s in VALID_SCOPES if s in data.get("scopes", [])]
                raw_files = data.get("files")
                if isinstance(raw_files, list):
                    files = [str(f).replace("\\", "/") for f in raw_files]
                    file_count = int(data.get("fileCount")) if isinstance(data.get("fileCount"), int) else len(files)
                    if isinstance(data.get("bytes"), int):
                        total_bytes = int(data["bytes"])
                    else:
                        _, total_bytes = self._collect_backup_files(entry_dir)
                else:
                    files, total_bytes = self._collect_backup_files(entry_dir)
                    file_count = len(files)
                return {
                    "version": int(data.get("version") or 1),
                    "id": entry_dir.name,
                    "at": str(data.get("at") or self._infer_legacy_timestamp(entry_dir)),
                    "kind": kind,
                    "note": _clean_note(data.get("note")),
                    "scopes": raw_scopes,
                    "stats": data.get("stats") if isinstance(data.get("stats"), dict) else {},
                    "fileCount": file_count,
                    "bytes": total_bytes,
                    "files": files,
                }
        return self._infer_legacy_manifest(entry_dir)

    # ------------------------------------------------------------ read & manage
    def get_backup(self, backup_id: str) -> dict:
        entry_dir = self.resolve_backup_dir(backup_id)
        manifest = self._load_manifest(entry_dir)
        return self._enrich_entry(entry_dir, manifest)

    def list_backups(self, kind: str | None = None) -> dict:
        filter_kind = None
        if kind is not None:
            cleaned = str(kind).strip()
            if cleaned and cleaned != "all":
                if cleaned not in ALL_KINDS:
                    raise ValueError(f"无效的备份筛选类型：{cleaned!r}")
                filter_kind = cleaned

        entries: list[dict] = []
        if self.admin.backup_root.is_dir():
            root_resolved = self.admin.backup_root.resolve()
            for child in self.admin.backup_root.iterdir():
                if not child.is_dir():
                    continue
                if child.name in (".", "..") or not _BACKUP_ID_RE.fullmatch(child.name):
                    continue
                try:
                    resolved = child.resolve()
                    if resolved == root_resolved:
                        continue
                    resolved.relative_to(root_resolved)
                    if resolved.parent != root_resolved or resolved.name != child.name:
                        continue
                except (OSError, ValueError):
                    continue
                manifest = self._load_manifest(resolved)
                entries.append(self._enrich_entry(resolved, manifest))

        entries.sort(key=lambda item: (item.get("at") or "", item.get("id") or ""), reverse=True)
        total = len(entries)
        auto_count = sum(1 for item in entries if item.get("kind") in AUTO_KINDS)
        legacy_count = sum(1 for item in entries if item.get("kind") == "legacy")
        filtered = [item for item in entries if item.get("kind") == filter_kind] if filter_kind else entries
        return {
            "backups": filtered,
            "total": total,
            "autoCount": auto_count,
            "legacyCount": legacy_count,
            "root": str(self.admin.backup_root),
        }

    def update_note(self, backup_id: str, note: str) -> dict:
        entry_dir = self.resolve_backup_dir(backup_id)
        manifest = self._load_manifest(entry_dir)
        manifest["note"] = _clean_note(note)
        _atomic_write_json(entry_dir / "manifest.json", manifest)
        self.admin.invalidate()
        return self._enrich_entry(entry_dir, manifest)

    def delete_backups(self, backup_ids: list[str]) -> dict:
        if isinstance(backup_ids, (str, bytes)):
            raise ValueError("backup_ids 必须是列表")
        try:
            raw_ids = list(backup_ids)
        except TypeError:
            raise ValueError("backup_ids 必须是列表") from None
        if not raw_ids:
            raise ValueError("至少需要指定一个要删除的备份 ID")

        # Validate ALL IDs before deleting any directory.
        targets: list[tuple[str, Path]] = []
        seen: set[str] = set()
        for bid in raw_ids:
            resolved = self.resolve_backup_dir(bid)
            key = str(resolved).lower()
            if key not in seen:
                seen.add(key)
                targets.append((resolved.name, resolved))

        deleted: list[str] = []
        for bid, target in targets:
            shutil.rmtree(target)
            deleted.append(bid)

        self.admin.invalidate()
        return {"deleted": deleted, "count": len(deleted)}

    def prune_auto_backups(self, keep: int = 20) -> dict:
        if isinstance(keep, bool) or not isinstance(keep, int) or keep < 0:
            raise ValueError("keep 必须是大于等于 0 的整数")

        all_entries = self.list_backups()["backups"]
        auto_entries = [entry for entry in all_entries if entry.get("kind") in AUTO_KINDS]
        kept = auto_entries[:keep]
        to_delete = auto_entries[keep:]

        deleted: list[str] = []
        for entry in to_delete:
            target = self.resolve_backup_dir(entry["id"])
            shutil.rmtree(target)
            deleted.append(entry["id"])

        if deleted:
            self.admin.invalidate()

        return {
            "deleted": deleted,
            "deletedCount": len(deleted),
            "keptAutoCount": len(kept),
        }

    # ---------------------------------------------------- auto-delete manifest
    def write_auto_delete_manifest(
        self,
        target_dir: Path,
        scopes: list[str],
        note: str = "",
        stats: dict | None = None,
    ) -> dict:
        target = Path(target_dir)
        if scopes is None:
            raise ValueError("至少需要选择一个数据类别")
        normalized_scopes = self._validate_scopes(scopes)
        rel_files, total_bytes = self._collect_backup_files(target)
        if isinstance(stats, dict):
            resolved_stats = dict(stats)
        else:
            inferred = self._infer_legacy_manifest(target).get("stats") or {}
            resolved_stats = {s: inferred[s] for s in normalized_scopes if s in inferred}
        manifest = {
            "version": 1,
            "id": target.name,
            "at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "kind": "auto-delete",
            "note": _clean_note(note),
            "scopes": normalized_scopes,
            "stats": resolved_stats,
            "fileCount": len(rel_files),
            "bytes": total_bytes,
            "files": rel_files,
        }
        _atomic_write_json(target / "manifest.json", manifest)
        return self._enrich_entry(target, manifest)

    # ------------------------------------------------------------ scoped clear
    def clear_scopes(
        self,
        scopes,
        backup_mode: str = "none",
        note: str = "",
        new_session_id: str | None = None,
        before_clear=None,
    ) -> dict:
        if scopes is None:
            raise ValueError("至少需要选择一个数据类别")
        normalized_scopes = self._validate_scopes(scopes)
        if not isinstance(backup_mode, str) or backup_mode not in BACKUP_MODES:
            raise ValueError(f"不支持的备份模式：{backup_mode!r}")

        backup_entry = None
        if backup_mode != "none":
            backup_scopes = VALID_SCOPES if backup_mode == "all" else normalized_scopes
            backup_entry = self.create_backup(
                scopes=backup_scopes,
                kind="before-clear",
                note=note,
            )

        if "sessions" in normalized_scopes:
            cleaned_sid = str(new_session_id or "").strip()
            resolved_new_sid: str | None = cleaned_sid or str(uuid.uuid4())
        else:
            cleaned_sid = str(new_session_id or "").strip()
            resolved_new_sid = cleaned_sid if cleaned_sid else None

        old_sid = ""
        pre_captured_proj_rows: list[dict] = []
        if "sessions" in normalized_scopes:
            # Capture old_sid and matching projcache entries AFTER backup succeeds
            # and BEFORE before_clear(resolved_new_sid) mutates pet-state.json.
            pet_raw_before = _read_json(self.admin.pet_state)
            if isinstance(pet_raw_before, dict):
                old_sid = str(pet_raw_before.get("sessionId") or "")
            pre_captured_proj_rows = self.admin._dsh_sessions(persona_only=True)

        if callable(before_clear):
            before_clear(resolved_new_sid)

        now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
        cleared: dict[str, dict] = {}

        if "sessions" in normalized_scopes:
            ws_removed = _clear_dir_contents(self.workspace_sessions_dir())
            proj_removed = 0
            for row in pre_captured_proj_rows:
                src = Path(row["path"])
                if src.is_file() and _is_within_dir(src, self.admin.dsh_session_dir):
                    src.unlink()
                    proj_removed += 1

            # Re-read pet-state.json after before_clear so any fields updated by dsh-pet are preserved.
            pet_raw_after = _read_json(self.admin.pet_state)
            pet_data = dict(pet_raw_after) if isinstance(pet_raw_after, dict) else {}
            pet_data["sessionId"] = resolved_new_sid
            pet_data["rotatedAt"] = now_iso
            pet_data["updatedAt"] = now_iso
            pet_data.setdefault("createdAt", now_iso)
            _atomic_write_json(self.admin.pet_state, pet_data)

            model_path = self._session_model_path()
            model_cleared = False
            if model_path.is_file():
                model_path.unlink()
                model_cleared = True

            cleared["sessions"] = {
                "workspaceEntries": ws_removed,
                "projcacheFiles": proj_removed,
                "oldSessionId": old_sid,
                "sessionId": resolved_new_sid or "",
                "sessionModelCleared": model_cleared,
            }

        if "panel_chat" in normalized_scopes:
            panel_chat = self._panel_chat_path()
            cleared_msgs = 0
            if panel_chat.is_file():
                raw = _read_json(panel_chat)
                payload = dict(raw) if isinstance(raw, dict) else {}
                prev_msgs = payload.get("messages")
                cleared_msgs = len(prev_msgs) if isinstance(prev_msgs, list) else 0
                payload["messages"] = []
                _atomic_write_json(panel_chat, payload)
            cleared["panel_chat"] = {"messages": cleared_msgs}

        if "memory" in normalized_scopes:
            ws_mem = self.workspace_memory_file()
            cleared_entries = 0
            cleared_files = 0
            if ws_mem.is_file():
                raw = _read_json(ws_mem)
                if isinstance(raw, dict):
                    memories = raw.get("memories")
                    if isinstance(memories, list) and memories:
                        cleared_entries = len(memories)
                        cleared_files = 1
                        raw["memories"] = []
                        deleted = raw.get("deleted")
                        if not isinstance(deleted, list):
                            deleted = []
                        deleted.append({
                            "id": "*",
                            "at": now_iso,
                            "reason": "control-clear-data",
                            "count": cleared_entries,
                        })
                        raw["deleted"] = deleted[-100:]
                        _atomic_write_json(ws_mem, raw)
            cleared["memory"] = {"entries": cleared_entries, "files": cleared_files}

        if "relationship" in normalized_scopes:
            removed_files: list[str] = []
            for name in RELATIONSHIP_STATE_FILES:
                target_file = self.admin.pet_dir / name
                if target_file.is_file():
                    target_file.unlink()
                    removed_files.append(name)

            pet_state_reset = False
            if self.admin.pet_state.is_file():
                raw = _read_json(self.admin.pet_state)
                if isinstance(raw, dict):
                    raw["level"] = 1
                    raw["turnsTotal"] = 0
                    raw["turnsAtLevel"] = 0
                    raw["experiences"] = 0
                    _atomic_write_json(self.admin.pet_state, raw)
                    pet_state_reset = True

            cleared["relationship"] = {
                "removedFiles": removed_files,
                "petStateReset": pet_state_reset,
            }

        if "qq" in normalized_scopes:
            accounts_cleared = 0
            messages_cleared = 0
            if self.admin.qq_data.is_dir():
                for account_dir in sorted(self.admin.qq_data.iterdir()):
                    if not account_dir.is_dir():
                        continue
                    db = account_dir / "messages.db"
                    if not db.is_file():
                        continue
                    con = sqlite3.connect(str(db), timeout=10)
                    try:
                        with con:
                            cur = con.execute("DELETE FROM messages")
                            if cur.rowcount and cur.rowcount > 0:
                                messages_cleared += cur.rowcount
                    finally:
                        con.close()
                    accounts_cleared += 1
            cleared["qq"] = {"accounts": accounts_cleared, "messages": messages_cleared}

        self.admin.invalidate()
        return {
            "cleared": cleared,
            "scopes": normalized_scopes,
            "backup": backup_entry,
            "oldSessionId": old_sid,
            "sessionId": resolved_new_sid or "",
        }

    # ---------------------------------------------------------- scoped restore
    def restore_backup(
        self,
        backup_id: str,
        scopes=None,
        auto_backup: bool = True,
    ) -> dict:
        entry = self.get_backup(backup_id)
        src_dir = self.resolve_backup_dir(backup_id)
        restorable_scopes = list(entry.get("restorableScopes") or [])
        non_restorable_reasons = dict(entry.get("nonRestorableReasons") or {})

        if scopes is None:
            target_scopes = restorable_scopes
            if not target_scopes:
                raise ValueError("该备份没有可恢复的数据类别")
        else:
            target_scopes = self._validate_scopes(scopes)

        for scope in target_scopes:
            if scope not in restorable_scopes:
                reason = non_restorable_reasons.get(scope)
                if reason:
                    raise ValueError(f"{scope} 不可恢复：{reason}")
                raise ValueError(f"该备份不包含可恢复的数据类别：{scope}")

        pre_backup = None
        if auto_backup:
            pre_backup = self.create_backup(
                scopes=target_scopes,
                kind="before-restore",
                note=f"恢复 {backup_id} 前自动备份",
            )

        restored: dict[str, dict] = {}
        restored_sid = ""

        if "sessions" in target_scopes:
            # Capture current workspace projcache entries BEFORE restoring pet-state.json.
            existing_proj = self.admin._dsh_sessions(persona_only=True)
            ws_dir = self.workspace_sessions_dir()
            _clear_dir_contents(ws_dir)

            for row in existing_proj:
                src = Path(row["path"])
                if src.is_file() and _is_within_dir(src, self.admin.dsh_session_dir):
                    src.unlink()

            ws_files = 0
            src_ws = src_dir / "sessions" / "workspace"
            if src_ws.is_dir():
                ws_dir.mkdir(parents=True, exist_ok=True)
                for item in sorted(src_ws.rglob("*")):
                    rel = item.relative_to(src_ws)
                    dest = ws_dir / rel
                    if item.is_dir():
                        dest.mkdir(parents=True, exist_ok=True)
                    elif item.is_file():
                        _atomic_copy_file(item, dest)
                        ws_files += 1

            proj_files = 0
            src_proj = src_dir / "sessions" / "projcache"
            if src_proj.is_dir():
                self.admin.dsh_session_dir.mkdir(parents=True, exist_ok=True)
                for item in sorted(src_proj.glob("*.json")):
                    if item.is_file():
                        _atomic_copy_file(item, self.admin.dsh_session_dir / item.name)
                        proj_files += 1

            src_pet_state = src_dir / "sessions" / "pet-state.json"
            if src_pet_state.is_file():
                _atomic_copy_file(src_pet_state, self.admin.pet_state)

            src_model = src_dir / "sessions" / "session-model.json"
            dest_model = self._session_model_path()
            if src_model.is_file():
                _atomic_copy_file(src_model, dest_model)
            elif dest_model.is_file():
                dest_model.unlink()

            pet_data = _read_json(self.admin.pet_state)
            if isinstance(pet_data, dict):
                restored_sid = str(pet_data.get("sessionId") or "")

            restored["sessions"] = {
                "workspaceFiles": ws_files,
                "projcacheFiles": proj_files,
                "sessionId": restored_sid,
            }

        if "panel_chat" in target_scopes:
            src_pc = (
                src_dir / "panel-chat" / "panel-chat.json"
                if (src_dir / "panel-chat" / "panel-chat.json").is_file()
                else src_dir / "panel-chat.json"
            )
            dest_pc = self._panel_chat_path()
            msg_count = 0
            if src_pc.is_file():
                _atomic_copy_file(src_pc, dest_pc)
                payload = _read_json(dest_pc)
                msgs = payload.get("messages") if isinstance(payload, dict) else None
                msg_count = len(msgs) if isinstance(msgs, list) else 0
                pc_restored = True
            else:
                if dest_pc.is_file():
                    dest_pc.unlink()
                pc_restored = False
            restored["panel_chat"] = {"restored": pc_restored, "messages": msg_count}

        if "memory" in target_scopes:
            src_mem_files: list[Path] = []
            src_fish_dir = src_dir / "fish-memory"
            if src_fish_dir.is_dir():
                src_mem_files.extend(sorted(p for p in src_fish_dir.glob("*.json") if p.is_file()))
            else:
                known_root_non_mem = set(RELATIONSHIP_FILES) | {
                    "pet-state.json",
                    "session-model.json",
                    "panel-chat.json",
                    "fish-memory-config.json",
                    "memory-annotations.json",
                    "qq-delete-manifest.json",
                    "manifest.json",
                }
                for p in sorted(src_dir.glob("*.json")):
                    if not p.is_file() or p.name in known_root_non_mem or p.name.startswith("session-"):
                        continue
                    payload = _read_json(p)
                    if isinstance(payload, dict) and isinstance(payload.get("memories"), list):
                        src_mem_files.append(p)

            restored_mem_names: list[str] = []
            for src_mem in src_mem_files:
                _atomic_copy_file(src_mem, self.admin.fish_dir / src_mem.name)
                restored_mem_names.append(src_mem.name)

            cfg_restored = False
            src_cfg = src_dir / "fish-memory-config.json"
            if src_cfg.is_file():
                _atomic_copy_file(src_cfg, self.admin.fish_config)
                cfg_restored = True

            ann_restored = False
            src_ann = src_dir / "memory-annotations.json"
            if src_ann.is_file():
                _atomic_copy_file(src_ann, self._memory_annotations_path())
                ann_restored = True

            restored["memory"] = {
                "files": restored_mem_names,
                "configRestored": cfg_restored,
                "annotationsRestored": ann_restored,
            }

        if "relationship" in target_scopes:
            restored_rel: list[str] = []
            removed_rel: list[str] = []
            for name in RELATIONSHIP_FILES:
                nested = src_dir / "relationship" / name
                flat = src_dir / name
                src_rel = nested if nested.is_file() else flat
                dest_rel = self.admin.pet_dir / name
                if src_rel.is_file():
                    _atomic_copy_file(src_rel, dest_rel)
                    restored_rel.append(name)
                elif name in RELATIONSHIP_STATE_FILES and dest_rel.is_file():
                    dest_rel.unlink()
                    removed_rel.append(name)
            restored["relationship"] = {
                "restoredFiles": restored_rel,
                "removedFiles": removed_rel,
            }

        if "qq" in target_scopes:
            qq_sources: list[tuple[str, Path]] = []
            seen_accounts: set[str] = set()
            src_qq_dir = src_dir / "qq"
            if src_qq_dir.is_dir():
                for acc_dir in sorted(src_qq_dir.iterdir()):
                    if not acc_dir.is_dir():
                        continue
                    db = acc_dir / "messages.db"
                    if not db.is_file():
                        continue
                    acc_name = acc_dir.name
                    if acc_name in (".", "..") or not _BACKUP_ID_RE.fullmatch(acc_name):
                        continue
                    qq_sources.append((acc_name, db))
                    seen_accounts.add(acc_name)
            for flat_db in sorted(src_dir.glob("*-messages.db")):
                if not flat_db.is_file():
                    continue
                acc_name = flat_db.name[: -len("-messages.db")]
                if not acc_name or acc_name in seen_accounts:
                    continue
                if acc_name in (".", "..") or not _BACKUP_ID_RE.fullmatch(acc_name):
                    continue
                qq_sources.append((acc_name, flat_db))
                seen_accounts.add(acc_name)

            restored_accounts: list[str] = []
            self.admin.qq_data.mkdir(parents=True, exist_ok=True)
            for acc_name, src_db in qq_sources:
                dest_dir = self.admin.qq_data / acc_name
                if not _is_within_dir(dest_dir, self.admin.qq_data):
                    continue
                dest_dir.mkdir(parents=True, exist_ok=True)
                dest_db = dest_dir / "messages.db"
                for sidecar_name in ("messages.db-wal", "messages.db-shm"):
                    sidecar = dest_dir / sidecar_name
                    if sidecar.is_file():
                        sidecar.unlink()
                _atomic_copy_file(src_db, dest_db)
                restored_accounts.append(acc_name)
            restored["qq"] = {"accounts": restored_accounts}

        self.admin.invalidate()
        return {
            "id": backup_id,
            "restored": restored,
            "scopes": target_scopes,
            "preBackup": pre_backup,
            "sessionId": restored_sid,
        }
