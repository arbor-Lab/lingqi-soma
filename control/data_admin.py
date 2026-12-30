#!/usr/bin/env python3
"""Admin data inventory for CompanionBot: fish-memory, DSH session metadata,
QQ message-store sessions, and safe backups.

This module is intentionally read-only except for deleting a single
fish-memory entry (with a backup) and creating backups. It never edits the DSH
session logs or SnowLuma's SQLite databases.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from data_backup import DataBackupManager, VALID_SCOPES
from paths import Layout

# Same edges as dsh-relationship's default config (L2..L5).
RELATIONSHIP_THRESHOLDS = (25, 45, 70, 90)


def _iso_from_ms(value):
    try:
        return datetime.fromtimestamp(float(value) / 1000).astimezone().isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return None


def _iso_from_s(value):
    try:
        return datetime.fromtimestamp(float(value)).astimezone().isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return None


class DataAdmin:
    def __init__(self, root, config: dict | None = None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.layout = layout or Layout(self.root, self.config)
        home = Path(os.environ.get("USERPROFILE") or Path.home())
        self.fish_dir = home / ".dsh" / "fish-memory"
        self.fish_config = home / ".dsh" / "fish-memory-config.json"
        self.dsh_session_dir = home / ".dsh" / "storages" / "session_projcache" / "sessions"
        self.pet_dir = self.layout.path("pet")
        self.pet_state = self.pet_dir / "pet-state.json"
        self.panel_chat = self.pet_dir / "panel-chat.json"
        self.session_model = self.pet_dir / "session-model.json"
        # Score, level and turn counter (dsh-relationship); pet-state.json only holds the session id.
        self.relationship = self.pet_dir / "relationship.json"
        self.workspace_dir = self.layout.path("workspace")
        self.qq_data = self.root / "qq" / "SnowLuma" / "data"
        # Retired chat history from the pre-DSH bot: kept read-only, never produced any more.
        self.legacy = self.layout.path("legacy")
        self.brain = self.legacy  # historical name kept for the panel API
        self.backup_root = self.layout.path("backup") / "control" / "data"
        self.backups = DataBackupManager(self)
        self._cache_lock = threading.Lock()
        self._snap_cache: dict[tuple[bool, bool], tuple[float, dict]] = {}
        self._summary_cache: dict[tuple[bool, bool], tuple[float, dict]] = {}

    def invalidate(self) -> None:
        with self._cache_lock:
            self._snap_cache.clear()
            self._summary_cache.clear()

    # ------------------------------------------------------------- memory
    def _memory_files(self) -> list[Path]:
        if not self.fish_dir.is_dir():
            return []
        return sorted(
            [path for path in self.fish_dir.glob("*.json") if path.is_file()],
            key=lambda path: path.stat().st_mtime,
            reverse=True,
        )

    def _memory(self) -> dict:
        files = []
        entries = []
        for path in self._memory_files():
            payload = {}
            try:
                payload = json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            memories = payload.get("memories") if isinstance(payload, dict) else []
            if not isinstance(memories, list):
                memories = []
            for item in memories:
                if not isinstance(item, dict):
                    continue
                entries.append({
                    "id": str(item.get("id") or ""),
                    "file": path.name,
                    "text": str(item.get("text") or ""),
                    "category": str(item.get("category") or "未分类"),
                    "importance": item.get("importance"),
                    "tags": item.get("tags") if isinstance(item.get("tags"), list) else [],
                    "source": str(item.get("source") or ""),
                    "at": item.get("at") or item.get("createdAt"),
                    "createdAt": item.get("createdAt"),
                    "factKey": item.get("事实键"),
                })
            files.append({
                "name": path.name,
                "path": str(path),
                "mtime": datetime.fromtimestamp(path.stat().st_mtime).astimezone().isoformat(timespec="seconds"),
                "count": len(memories),
                "bytes": path.stat().st_size,
            })
        entries.sort(key=lambda item: str(item.get("createdAt") or item.get("at") or ""), reverse=True)
        return {"files": files, "entries": entries, "count": len(entries)}

    def _fish_config(self) -> dict:
        try:
            data = json.loads(self.fish_config.read_text("utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    # ----------------------------------------------------------- sessions
    def _persona_session_ids(self) -> set[str]:
        ids = set()
        pet = self._pet_session()
        if pet and pet.get("id"):
            value = str(pet["id"])
            ids.add(value)
            ids.add(f"session-{value}")
        return ids

    def _dsh_sessions(self, persona_only: bool = True) -> list[dict]:
        if not self.dsh_session_dir.is_dir():
            return []
        persona_ids = self._persona_session_ids() if persona_only else set()
        pet_dir = str(self.workspace_dir.resolve()).lower()
        rows = []
        for path in sorted(self.dsh_session_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:80]:
            try:
                payload = json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            record = (payload or {}).get("record") or {}
            cells = record.get("rows") or {}
            title = ((cells.get("title") or {}).get("val"))
            stats = ((cells.get("sessionStats") or {}).get("val") or {})
            identity = record.get("identity") or {}
            agent = ((cells.get("agentTeam") or {}).get("val") or {})
            meta = ((cells.get("sessionListMetadata") or {}).get("val") or {})
            st = path.stat()
            session_id = str(agent.get("id") or path.stem)
            bare = session_id[len("session-"):] if session_id.startswith("session-") else session_id
            workspace = str(((cells.get("workingDirectory") or {}).get("val")) or identity.get("cwd") or "")
            in_pet_workspace = workspace and str(Path(workspace).resolve()).lower() == pet_dir
            if persona_only and not (bare in persona_ids or session_id in persona_ids or in_pet_workspace):
                continue
            rows.append({
                "id": session_id,
                "title": str(title or session_id),
                "turns": stats.get("turns", 0),
                "steps": stats.get("steps", 0),
                "createdAt": _iso_from_ms(identity.get("createdAt")),
                "lastPromptAt": _iso_from_ms(meta.get("lastPromptAt")),
                "workspace": workspace,
                "file": path.name,
                "path": str(path),
                "mtime": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds"),
                "bytes": st.st_size,
            })
        return rows

    def _qq_db(self, account: str) -> Path:
        account = str(account or "").strip()
        if not account.isdigit():
            raise ValueError("QQ 账号不合法")
        db = self.qq_data / account / "messages.db"
        try:
            resolved = db.resolve()
            if not str(resolved).lower().startswith(str(self.qq_data.resolve()).lower()):
                raise ValueError("QQ 数据库路径非法")
        except OSError:
            raise ValueError("QQ 数据库路径非法") from None
        if not db.is_file():
            raise ValueError("QQ 消息库不存在")
        return db

    @staticmethod
    def _qq_text(data: dict) -> str:
        parts = []
        message = data.get("message")
        if isinstance(message, list):
            for block in message:
                if not isinstance(block, dict):
                    continue
                kind = block.get("type")
                payload = block.get("data") or {}
                if kind == "text":
                    parts.append(str(payload.get("text") or ""))
                elif kind == "record":
                    parts.append("[语音]")
                elif kind == "image":
                    parts.append("[图片]")
                elif kind == "face":
                    parts.append("[表情]")
                elif kind == "at":
                    parts.append("@" + str(payload.get("qq") or payload.get("name") or ""))
                elif kind == "reply":
                    parts.append("[回复]")
                elif kind == "file":
                    parts.append("[文件]")
                elif kind:
                    parts.append(f"[{kind}]")
        if not parts:
            raw = str(data.get("raw_message") or "")
            if raw:
                parts.append(raw)
        return "".join(parts).strip()

    def qq_messages(self, account: str, is_group: bool, session_id: str, limit: int = 80) -> dict:
        db = self._qq_db(account)
        try:
            sid = int(session_id)
        except (TypeError, ValueError):
            raise ValueError("QQ 会话 ID 不合法") from None
        limit = max(1, min(int(limit or 80), 200))
        rows = []
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
            try:
                cursor = con.execute(
                    "select message_hash, timestamp, data, event_name from messages "
                    "where is_group=? and session_id=? order by timestamp desc limit ?",
                    (1 if is_group else 0, sid, limit),
                )
                for message_hash, timestamp, raw, event_name in cursor:
                    try:
                        data = json.loads(raw or "{}")
                    except ValueError:
                        data = {}
                    sender = data.get("sender") or {}
                    rows.append({
                        "hash": int(message_hash),
                        "time": _iso_from_s(timestamp),
                        "timestamp": timestamp,
                        "sender": str(sender.get("nickname") or sender.get("card") or data.get("user_id") or "?"),
                        "outgoing": data.get("post_type") == "message_sent" or data.get("user_id") == data.get("self_id"),
                        "text": self._qq_text(data),
                        "event": event_name,
                    })
            finally:
                con.close()
        except sqlite3.Error as exc:
            raise ValueError(f"读取 QQ 消息失败：{exc}") from None
        rows.reverse()
        return {"account": str(account), "isGroup": bool(is_group), "sessionId": str(sid), "messages": rows, "count": len(rows), "db": str(db)}

    def delete_qq_messages(self, account: str, is_group: bool, session_id: str, hashes: list | None = None, all_messages: bool = False) -> dict:
        db = self._qq_db(account)
        try:
            sid = int(session_id)
        except (TypeError, ValueError):
            raise ValueError("QQ 会话 ID 不合法") from None
        selected = []
        for value in hashes or []:
            try:
                selected.append(int(value))
            except (TypeError, ValueError):
                continue
        if not all_messages and not selected:
            raise ValueError("没有选中要删除的消息")
        self.backup_root.mkdir(parents=True, exist_ok=True)
        now = datetime.now().astimezone()
        target = self.backup_root / self.backups._next_backup_id("auto-delete", now)
        backup = target / "qq" / str(account) / "messages.db"
        backup.parent.mkdir(parents=True, exist_ok=True)
        source = None
        output = None
        try:
            source = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
            output = sqlite3.connect(str(backup))
            source.backup(output)
        except sqlite3.Error as exc:
            if output is not None:
                output.close()
                output = None
            if source is not None:
                source.close()
                source = None
            shutil.rmtree(target, ignore_errors=True)
            raise ValueError(f"删除前备份失败：{exc}") from None
        finally:
            if output is not None:
                output.close()
            if source is not None:
                source.close()
        con = None
        try:
            con = sqlite3.connect(str(db), timeout=10)
            with con:
                if all_messages:
                    cur = con.execute("delete from messages where is_group=? and session_id=?", (1 if is_group else 0, sid))
                else:
                    placeholders = ",".join("?" for _ in selected)
                    cur = con.execute(
                        f"delete from messages where is_group=? and session_id=? and message_hash in ({placeholders})",
                        [1 if is_group else 0, sid, *selected],
                    )
                deleted = cur.rowcount
        except sqlite3.Error as exc:
            if con is not None:
                con.close()
                con = None
            shutil.rmtree(target, ignore_errors=True)
            raise ValueError(f"删除 QQ 消息失败：{exc}") from None
        finally:
            if con is not None:
                con.close()
        manifest = target / "qq-delete-manifest.json"
        manifest.write_text(json.dumps({
            "account": str(account),
            "isGroup": bool(is_group),
            "sessionId": sid,
            "all": bool(all_messages),
            "hashes": selected,
            "deleted": deleted,
            "at": datetime.now().astimezone().isoformat(timespec="seconds"),
        }, ensure_ascii=False, indent=2), "utf-8")
        self.backups.write_auto_delete_manifest(
            target,
            scopes=["qq"],
            note=f"删除 QQ 消息 ({account})",
        )
        self.invalidate()
        return {
            "deleted": deleted,
            "backup": str(backup),
            "manifest": str(manifest),
            "all": bool(all_messages),
            "hashes": selected,
        }

    def _pet_session(self) -> dict | None:
        try:
            data = json.loads(self.pet_state.read_text("utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict):
            return None
        return {
            "id": str(data.get("sessionId") or ""),
            "createdAt": data.get("createdAt"),
            "updatedAt": data.get("updatedAt"),
            "rotatedAt": data.get("rotatedAt"),
        }

    def relationship_snapshot(self) -> dict:
        """Read-only relationship state strictly for the dsh-relationship extension and widget."""
        try:
            data = json.loads(self.relationship.read_text("utf-8"))
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict) or not data:
            return {"exists": False, "score": None, "level": None, "mood": None, "turnsTotal": 0, "experiences": [], "recentReasons": []}
        score = data.get("score")
        level = 1 + sum(1 for edge in RELATIONSHIP_THRESHOLDS if isinstance(score, (int, float)) and score >= edge)
        return {
            "exists": True,
            "score": score,
            "level": level,
            "mood": data.get("mood"),
            "turnsTotal": data.get("turnsTotal") or 0,
            "experiences": data.get("experiences") if isinstance(data.get("experiences"), list) else [],
            "recentReasons": data.get("recentReasons") if isinstance(data.get("recentReasons"), list) else [],
            "lastInteraction": data.get("lastInteraction"),
            "updatedAt": data.get("updatedAt"),
        }

    def _relationship(self) -> dict:
        """Legacy internal helper; kept separate from `_pet_session()`."""
        return self.relationship_snapshot()

    def _qq_sessions(self) -> list[dict]:
        rows = []
        if not self.qq_data.is_dir():
            return rows
        for account_dir in sorted(self.qq_data.iterdir()):
            db = account_dir / "messages.db"
            if not db.is_file():
                continue
            try:
                con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)
                try:
                    for is_group, session_id, count, last_at in con.execute(
                        "select is_group, session_id, count(*), max(timestamp) from messages group by is_group, session_id order by max(timestamp) desc"
                    ):
                        rows.append({
                            "account": account_dir.name,
                            "isGroup": bool(is_group),
                            "sessionId": str(session_id),
                            "messages": int(count),
                            "lastAt": _iso_from_s(last_at),
                            "db": str(db),
                        })
                finally:
                    con.close()
            except sqlite3.Error:
                continue
        rows.sort(key=lambda item: item.get("lastAt") or "", reverse=True)
        return rows

    def _brain(self) -> dict:
        history = self.brain / "history.jsonl"
        memory = self.brain / "memory.json"
        lines = 0
        if history.is_file():
            try:
                with history.open("r", encoding="utf-8", errors="replace") as handle:
                    lines = sum(1 for _ in handle)
            except OSError:
                lines = 0
        return {
            "historyLines": lines,
            "historyBytes": history.stat().st_size if history.is_file() else 0,
            "memoryBytes": memory.stat().st_size if memory.is_file() else 0,
            "historyPath": str(history),
            "memoryPath": str(memory),
            "retired": True,
        }

    # ------------------------------------------------------------- backup
    def _stamp(self) -> str:
        return datetime.now().strftime("%Y%m%d-%H%M%S")

    def backup(self) -> dict:
        return self.backups.create_backup(
            scopes=VALID_SCOPES,
            kind="manual",
            include_legacy_archive=True,
        )

    # ------------------------------------------------------------- delete
    def delete_memory(self, file_name: str, memory_id: str) -> dict:
        file_name = str(file_name or "")
        memory_id = str(memory_id or "")
        path = self.fish_dir / file_name
        try:
            resolved = path.resolve()
            if not str(resolved).lower().startswith(str(self.fish_dir.resolve()).lower()):
                raise ValueError("记忆文件不在允许的目录")
        except OSError:
            raise ValueError("记忆文件路径非法") from None
        if not path.is_file():
            raise ValueError("记忆文件不存在")
        payload = json.loads(path.read_text("utf-8"))
        memories = payload.get("memories") if isinstance(payload, dict) else None
        if not isinstance(memories, list):
            raise ValueError("记忆文件结构不正确")
        kept = [item for item in memories if str((item or {}).get("id") or "") != memory_id]
        if len(kept) == len(memories):
            raise ValueError("没有找到这条记忆")
        # Keep a point-in-time backup next to the data itself.
        self.backup_root.mkdir(parents=True, exist_ok=True)
        now = datetime.now().astimezone()
        backup = self.backup_root / self.backups._next_backup_id("auto-delete", now)
        backup_mem_dir = backup / "fish-memory"
        backup_mem_dir.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(path, backup_mem_dir / path.name)
            self.backups.write_auto_delete_manifest(
                backup,
                scopes=["memory"],
                note=f"删除记忆 {memory_id}",
            )
        except Exception:
            shutil.rmtree(backup, ignore_errors=True)
            raise
        payload["memories"] = kept
        deleted = payload.get("deleted")
        if not isinstance(deleted, list):
            deleted = []
        deleted.append({
            "id": memory_id,
            "at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "reason": "control-admin",
        })
        payload["deleted"] = deleted[-100:]
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
        tmp.replace(path)
        self.invalidate()
        return {"file": file_name, "id": memory_id, "backup": str(backup), "count": len(kept)}

    def clear_all_memories(self) -> dict:
        """Backup and clear all long-term memory entries across fish-memory files."""
        files = self._memory_files()
        if not files:
            return {"clearedCount": 0, "filesCleared": 0, "backup": ""}
        targets: list[tuple[Path, dict, int]] = []
        for path in files:
            try:
                payload = json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            memories = payload.get("memories") if isinstance(payload, dict) else None
            if not isinstance(memories, list) or not memories:
                continue
            targets.append((path, payload, len(memories)))
        if not targets:
            return {"clearedCount": 0, "filesCleared": 0, "backup": ""}
        self.backup_root.mkdir(parents=True, exist_ok=True)
        now = datetime.now().astimezone()
        backup = self.backup_root / self.backups._next_backup_id("auto-delete", now)
        backup_mem_dir = backup / "fish-memory"
        backup_mem_dir.mkdir(parents=True, exist_ok=True)
        try:
            for path, _, _ in targets:
                shutil.copy2(path, backup_mem_dir / path.name)
            self.backups.write_auto_delete_manifest(
                backup,
                scopes=["memory"],
                note="清空全部记忆",
            )
        except Exception:
            shutil.rmtree(backup, ignore_errors=True)
            raise
        total_cleared = 0
        files_cleared = 0
        now_iso = now.isoformat(timespec="seconds")
        for path, payload, count in targets:
            total_cleared += count
            files_cleared += 1
            payload["memories"] = []
            deleted = payload.get("deleted") if isinstance(payload.get("deleted"), list) else []
            deleted.append({"id": "*", "at": now_iso, "reason": "control-clear-all", "count": count})
            payload["deleted"] = deleted[-100:]
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
            tmp.replace(path)
        self.invalidate()
        return {"clearedCount": total_cleared, "filesCleared": files_cleared, "backup": str(backup)}

    def delete_dsh_session(self, session_id: str) -> dict:
        """Backup and remove a single historical DSH session (both projcache JSON and real workspace dir)."""
        sid = str(session_id or "").strip()
        if not sid:
            raise ValueError("缺少会话 id")
        active = self._pet_session()
        active_id = str((active or {}).get("id") or "")
        bare = sid[len("session-"):] if sid.startswith("session-") else sid
        if not bare or bare in (".", "..") or "/" in bare or "\\" in bare:
            raise ValueError("会话 id 非法")
        if active_id and bare == active_id:
            raise ValueError("不能直接删除当前正在进行的会话，请改用「开启新会话」")

        ws_root = self.backups.workspace_sessions_dir()
        ws_session_dir = ws_root / bare
        if ws_session_dir.exists():
            try:
                ws_resolved = ws_session_dir.resolve()
                ws_root_resolved = ws_root.resolve()
                ws_resolved.relative_to(ws_root_resolved)
                if ws_resolved.parent != ws_root_resolved or ws_resolved.name != bare:
                    raise ValueError("会话目录路径非法")
            except (OSError, ValueError):
                raise ValueError("会话目录路径非法") from None
        else:
            ws_resolved = None

        if not self.dsh_session_dir.is_dir() and not (ws_resolved and ws_resolved.is_dir()):
            raise ValueError("DSH 会话目录不存在")

        target = None
        if self.dsh_session_dir.is_dir():
            for row in self._dsh_sessions(persona_only=False):
                rbare = row["id"][len("session-"):] if row["id"].startswith("session-") else row["id"]
                if row["id"] == sid or rbare == bare:
                    target = Path(row["path"])
                    break

        resolved = None
        if target is not None and target.is_file():
            resolved = target.resolve()
            if not str(resolved).lower().startswith(str(self.dsh_session_dir.resolve()).lower()):
                raise ValueError("会话文件路径非法")

        has_ws_dir = bool(ws_resolved and ws_resolved.is_dir())
        if resolved is None and not has_ws_dir:
            raise ValueError("找不到该历史会话文件")

        self.backup_root.mkdir(parents=True, exist_ok=True)
        now = datetime.now().astimezone()
        backup = self.backup_root / self.backups._next_backup_id("auto-delete", now)
        backup.mkdir(parents=True, exist_ok=True)
        try:
            if resolved is not None:
                proj_dest = backup / "sessions" / "projcache" / resolved.name
                proj_dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(resolved, proj_dest)
            if has_ws_dir and ws_resolved is not None:
                ws_dest = backup / "sessions" / "workspace" / bare
                ws_dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copytree(ws_resolved, ws_dest)
            self.backups.write_auto_delete_manifest(
                backup,
                scopes=["sessions"],
                note=f"删除会话 {sid}",
            )
        except Exception:
            shutil.rmtree(backup, ignore_errors=True)
            raise

        if resolved is not None and resolved.is_file():
            resolved.unlink()
        if has_ws_dir and ws_resolved is not None and ws_resolved.is_dir():
            shutil.rmtree(ws_resolved)
        self.invalidate()
        return {
            "deleted": sid,
            "file": resolved.name if resolved is not None else bare,
            "backup": str(backup),
            "workspaceRemoved": has_ws_dir,
        }

    def reset_active_session(self, new_session_id: str | None = None) -> dict:
        """Rotate to a brand-new conversation sessionId after backing up pet-state and session cache."""
        self.backup_root.mkdir(parents=True, exist_ok=True)
        now = datetime.now().astimezone()
        backup = self.backup_root / self.backups._next_backup_id("auto-delete", now)
        backup.mkdir(parents=True, exist_ok=True)
        old_id = ""
        try:
            data = json.loads(self.pet_state.read_text("utf-8")) if self.pet_state.is_file() else {}
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        old_id = str(data.get("sessionId") or "")
        try:
            if self.pet_state.is_file():
                pet_dest = backup / "sessions" / "pet-state.json"
                pet_dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(self.pet_state, pet_dest)
            if old_id and self.dsh_session_dir.is_dir():
                for p in self.dsh_session_dir.glob("*.json"):
                    if p.is_file() and old_id in p.name:
                        proj_dest = backup / "sessions" / "projcache" / p.name
                        proj_dest.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(p, proj_dest)
            self.backups.write_auto_delete_manifest(
                backup,
                scopes=["sessions"],
                note="切换新会话",
            )
        except Exception:
            shutil.rmtree(backup, ignore_errors=True)
            raise
        cleaned_new_id = str(new_session_id or "").strip()
        new_id = cleaned_new_id or str(uuid.uuid4())
        now_iso = now.isoformat(timespec="seconds")
        data["sessionId"] = new_id
        data["rotatedAt"] = now_iso
        data["updatedAt"] = now_iso
        data.setdefault("createdAt", now_iso)
        self.pet_state.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.pet_state.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
        tmp.replace(self.pet_state)
        self.invalidate()
        return {"oldSessionId": old_id, "sessionId": new_id, "backup": str(backup), "rotatedAt": now_iso}

    def summary_counts(self, memory_enabled: bool = True, qq_enabled: bool = True, force: bool = False) -> dict:
        """Fast overview counts cached 15s so overview skips reading full entries/SQLite rows."""
        key = (bool(memory_enabled), bool(qq_enabled))
        now = time.time()
        if not force:
            with self._cache_lock:
                hit = self._summary_cache.get(key)
                if hit and now - hit[0] < 15.0:
                    return hit[1]
                snap_hit = self._snap_cache.get(key)
                if snap_hit and now - snap_hit[0] < 15.0:
                    pet = (snap_hit[1].get("sessions") or {}).get("pet")
                    res = {"counts": dict(snap_hit[1].get("counts") or {}), "activeId": (pet or {}).get("id") or ""}
                    self._summary_cache[key] = (snap_hit[0], res)
                    return res
        mem_count = 0
        if memory_enabled:
            for path in self._memory_files():
                try:
                    payload = json.loads(path.read_text("utf-8"))
                    mems = payload.get("memories") if isinstance(payload, dict) else []
                    if isinstance(mems, list):
                        mem_count += len(mems)
                except (OSError, ValueError):
                    continue
        dsh_count = len(self._dsh_sessions())
        qq_count = len(self._qq_sessions()) if qq_enabled else 0
        pet = self._pet_session()
        backup_count = self.backups.list_backups()["total"]
        res = {
            "counts": {
                "memories": mem_count,
                "dshSessions": dsh_count,
                "qqSessions": qq_count,
                "petSession": 1 if pet else 0,
                "backups": backup_count,
            },
            "activeId": (pet or {}).get("id") or "",
        }
        with self._cache_lock:
            self._summary_cache[key] = (time.time(), res)
        return res

    # -------------------------------------------------------------- scan
    def snapshot(self, memory_enabled: bool = True, qq_enabled: bool = True, force: bool = False) -> dict:
        key = (bool(memory_enabled), bool(qq_enabled))
        now = time.time()
        if not force:
            with self._cache_lock:
                hit = self._snap_cache.get(key)
                if hit and now - hit[0] < 15.0:
                    return hit[1]
        memory = self._memory() if memory_enabled else {"files": [], "entries": [], "count": 0}
        dsh = self._dsh_sessions()
        qq = self._qq_sessions() if qq_enabled else []
        pet = self._pet_session()
        brain = self._brain()
        backup_count = self.backups.list_backups()["total"]
        result = {
            "scanAt": datetime.now().astimezone().isoformat(timespec="seconds"),
            "memoryPluginEnabled": bool(memory_enabled),
            "memory": memory,
            "sessions": {
                "pet": pet,
                "dsh": dsh,
                "qq": qq,
                "brain": brain,
            },
            "counts": {
                "memories": memory["count"],
                "dshSessions": len(dsh),
                "qqSessions": len(qq),
                "petSession": 1 if pet else 0,
                "brainHistoryLines": brain["historyLines"],
                "backups": backup_count,
            },
            "roots": {
                "fishMemory": str(self.fish_dir),
                "dshSessions": str(self.dsh_session_dir),
                "dshWorkspaceSessions": str(self.backups.workspace_sessions_dir()),
                "qqData": str(self.qq_data),
                "brain": str(self.brain),
                "backup": str(self.backup_root),
            },
        }
        with self._cache_lock:
            self._snap_cache[key] = (time.time(), result)
            self._summary_cache[key] = (
                time.time(),
                {"counts": dict(result["counts"]), "activeId": (pet or {}).get("id") or ""},
            )
        return result
