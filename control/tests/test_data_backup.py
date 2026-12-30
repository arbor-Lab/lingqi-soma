#!/usr/bin/env python3
"""Unit tests for control/data_backup.py (5-scope backup engine, manifest & legacy management)."""

from __future__ import annotations

import json
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

from data_admin import DataAdmin  # noqa: E402
from data_backup import (  # noqa: E402
    ALL_KINDS,
    AUTO_KINDS,
    LEGACY_SESSIONS_REASON,
    RELATIONSHIP_FILES,
    VALID_SCOPES,
    DataBackupManager,
)
from paths import Layout, workspace_dir_name  # noqa: E402


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def create_qq_db(path: Path, rows: list[tuple[int, int, int, int, str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(path))
    try:
        with con:
            con.execute(
                "create table messages ("
                "message_hash integer, is_group integer, session_id integer, "
                "timestamp integer, data text, event_name text)"
            )
            con.executemany(
                "insert into messages (message_hash, is_group, session_id, timestamp, data, event_name) "
                "values (?, ?, ?, ?, ?, ?)",
                rows,
            )
    finally:
        con.close()


def count_qq_rows(path: Path) -> int:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        cur = con.execute("select count(*) from messages")
        return int(cur.fetchone()[0])
    finally:
        con.close()


class DataBackupManagerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.data_dir = self.root / "data"
        self.dsh_home = self.root / "fake_home" / ".dsh"
        self.layout = Layout(self.root, {}, data=self.data_dir)
        self.admin = DataAdmin(self.root, {}, layout=self.layout)

        # Isolate all ~/.dsh paths away from real USERPROFILE.
        self.admin.fish_dir = self.dsh_home / "fish-memory"
        self.admin.fish_config = self.dsh_home / "fish-memory-config.json"
        self.admin.dsh_session_dir = self.dsh_home / "storages" / "session_projcache" / "sessions"
        self.admin.workspace_dir.mkdir(parents=True, exist_ok=True)
        self.admin.pet_dir.mkdir(parents=True, exist_ok=True)
        self.admin.backup_root.mkdir(parents=True, exist_ok=True)

        self.mgr = DataBackupManager(self.admin)
        self.ws_key = workspace_dir_name(str(self.admin.workspace_dir.resolve()))

    def tearDown(self):
        self.tmp.cleanup()

    def _populate_all_scopes(self) -> None:
        # 1. sessions: workspace session logs + matching/unmatched projcache + pet-state + session-model
        ws_sessions = self.dsh_home / "sessions" / self.ws_key
        (ws_sessions / "sid-active").mkdir(parents=True, exist_ok=True)
        (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").write_bytes(b"zstd-active-payload")
        (ws_sessions / "sid-old" / "nested").mkdir(parents=True, exist_ok=True)
        (ws_sessions / "sid-old" / "session.v4.jsonl.zstd").write_bytes(b"zstd-old-payload")
        (ws_sessions / "sid-old" / "nested" / "meta.json").write_text('{"ok":true}\n', "utf-8")

        ws_str = str(self.admin.workspace_dir.resolve())
        write_json(
            self.admin.dsh_session_dir / "session-sid-active.json",
            {
                "record": {
                    "identity": {"cwd": ws_str, "createdAt": 1700000000000},
                    "rows": {
                        "title": {"val": "Active Session"},
                        "agentTeam": {"val": {"id": "session-sid-active"}},
                        "workingDirectory": {"val": ws_str},
                        "sessionStats": {"val": {"turns": 5, "steps": 9}},
                    },
                }
            },
        )
        write_json(
            self.admin.dsh_session_dir / "session-sid-old.json",
            {
                "record": {
                    "identity": {"cwd": ws_str, "createdAt": 1699990000000},
                    "rows": {
                        "title": {"val": "Old Session"},
                        "agentTeam": {"val": {"id": "session-sid-old"}},
                        "workingDirectory": {"val": ws_str},
                    },
                }
            },
        )
        # Unrelated workspace projcache should NOT be backed up.
        other_ws = str((self.root / "other_workspace").resolve())
        write_json(
            self.admin.dsh_session_dir / "session-other.json",
            {
                "record": {
                    "identity": {"cwd": other_ws, "createdAt": 1699990000000},
                    "rows": {
                        "agentTeam": {"val": {"id": "session-other"}},
                        "workingDirectory": {"val": other_ws},
                    },
                }
            },
        )
        write_json(
            self.admin.pet_state,
            {"sessionId": "sid-active", "createdAt": "2026-12-06T10:00:00+08:00"},
        )
        write_json(
            self.admin.pet_dir / "session-model.json",
            {
                "provider": "deepseek",
                "model": "deepseek-chat",
                "sessionId": "sid-active",
                "at": "2026-12-06T10:00:00Z",
            },
        )

        # 2. panel_chat
        write_json(
            self.admin.pet_dir / "panel-chat.json",
            {
                "version": 1,
                "policy": "approve",
                "messages": [
                    {"id": "u-1", "role": "user", "text": "hello"},
                    {"id": "a-1", "role": "assistant", "text": "hi"},
                ],
            },
        )

        # 3. memory
        write_json(
            self.admin.fish_dir / f"ws_{self.ws_key}.json",
            {
                "memories": [
                    {"id": "m1", "text": "likes coffee"},
                    {"id": "m2", "text": "plays stardew"},
                ]
            },
        )
        write_json(self.admin.fish_config, {"enabled": True, "maxMemories": 200})

        # 4. relationship
        write_json(self.admin.pet_dir / "relationship.json", {"score": 68, "mood": "happy", "turnsTotal": 14})
        write_json(self.admin.pet_dir / "relationship-profile.json", {"persona": "default"})
        write_json(self.admin.pet_dir / "affection.json", {"points": 68})
        write_json(self.admin.pet_dir / "activity.json", {"lastSeen": "2026-12-06"})
        write_json(self.admin.pet_dir / "play-mode-state.json", {"active": False})

        # 5. qq
        create_qq_db(
            self.admin.qq_data / "123456" / "messages.db",
            [
                (1, 0, 10001, 1700000100, '{"raw_message":"hi"}', "message"),
                (2, 0, 10001, 1700000200, '{"raw_message":"yo"}', "message"),
                (3, 1, 90001, 1700000300, '{"raw_message":"group"}', "message"),
            ],
        )

        # legacy retired archive
        self.admin.legacy.mkdir(parents=True, exist_ok=True)
        (self.admin.legacy / "history.jsonl").write_text('{"role":"user","content":"old"}\n', "utf-8")

    def test_create_full_backup_writes_manifest_and_all_five_scopes(self):
        self._populate_all_scopes()
        self.assertEqual(self.mgr.workspace_key(), self.ws_key)
        self.assertEqual(self.mgr.workspace_sessions_dir(), self.dsh_home / "sessions" / self.ws_key)
        self.assertEqual(self.mgr.workspace_memory_file(), self.admin.fish_dir / f"ws_{self.ws_key}.json")

        long_note = "   换人设前备份-" + ("测" * 130) + "   "
        res = self.mgr.create_backup(note=long_note, include_legacy_archive=True)

        backup_dir = Path(res["path"])
        self.assertTrue(backup_dir.is_dir())
        manifest_path = backup_dir / "manifest.json"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text("utf-8"))

        self.assertEqual(manifest["version"], 1)
        self.assertEqual(manifest["id"], backup_dir.name)
        self.assertEqual(manifest["kind"], "manual")
        self.assertEqual(len(manifest["note"]), 120)
        self.assertTrue(manifest["note"].startswith("换人设前备份-"))
        self.assertEqual(manifest["scopes"], list(VALID_SCOPES))
        self.assertEqual(res["count"], manifest["fileCount"])
        self.assertEqual(manifest["fileCount"], len(manifest["files"]))
        self.assertGreater(manifest["bytes"], 0)
        self.assertEqual(res["restorableScopes"], list(VALID_SCOPES))
        self.assertEqual(res["nonRestorableReasons"], {})

        # Verify files for every scope + legacy archive
        self.assertTrue((backup_dir / "sessions" / "workspace" / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((backup_dir / "sessions" / "workspace" / "sid-old" / "nested" / "meta.json").is_file())
        self.assertTrue((backup_dir / "sessions" / "projcache" / "session-sid-active.json").is_file())
        self.assertTrue((backup_dir / "sessions" / "projcache" / "session-sid-old.json").is_file())
        self.assertFalse((backup_dir / "sessions" / "projcache" / "session-other.json").exists())
        self.assertTrue((backup_dir / "sessions" / "pet-state.json").is_file())
        self.assertTrue((backup_dir / "sessions" / "session-model.json").is_file())
        self.assertTrue((backup_dir / "panel-chat" / "panel-chat.json").is_file())
        self.assertTrue((backup_dir / "fish-memory" / f"ws_{self.ws_key}.json").is_file())
        self.assertTrue((backup_dir / "fish-memory-config.json").is_file())
        for name in RELATIONSHIP_FILES:
            self.assertTrue((backup_dir / "relationship" / name).is_file(), name)
        qq_backup_db = backup_dir / "qq" / "123456" / "messages.db"
        self.assertTrue(qq_backup_db.is_file())
        self.assertEqual(count_qq_rows(qq_backup_db), 3)
        self.assertTrue((backup_dir / "legacy" / "history.jsonl").is_file())

        # Verify stats
        self.assertEqual(
            manifest["stats"]["sessions"],
            {"dshCount": 2, "activeId": "sid-active", "model": "deepseek/deepseek-chat"},
        )
        self.assertEqual(manifest["stats"]["panel_chat"], {"messages": 2})
        self.assertEqual(manifest["stats"]["memory"], {"entries": 2, "files": 1})
        self.assertEqual(manifest["stats"]["relationship"], {"score": 68, "level": 3})
        self.assertEqual(manifest["stats"]["qq"], {"accounts": 1, "messages": 3})

        # Verify posix paths in manifest.files
        for rel in manifest["files"]:
            self.assertNotIn("\\", rel)

    def test_create_partial_backup_selected_scopes_only(self):
        self._populate_all_scopes()
        # Out-of-order scopes must be canonicalized
        res = self.mgr.create_backup(scopes=["qq", "memory"], kind="before-clear", note="只备两项")
        backup_dir = Path(res["path"])

        self.assertEqual(res["scopes"], ["memory", "qq"])
        self.assertEqual(res["kind"], "before-clear")
        self.assertEqual(set(res["stats"].keys()), {"memory", "qq"})
        self.assertTrue((backup_dir / "fish-memory" / f"ws_{self.ws_key}.json").is_file())
        self.assertTrue((backup_dir / "fish-memory-config.json").is_file())
        self.assertTrue((backup_dir / "qq" / "123456" / "messages.db").is_file())
        self.assertFalse((backup_dir / "sessions").exists())
        self.assertFalse((backup_dir / "panel-chat").exists())
        self.assertFalse((backup_dir / "relationship").exists())
        self.assertFalse((backup_dir / "legacy").exists())

        with self.assertRaises(ValueError):
            self.mgr.create_backup(scopes=[])
        with self.assertRaises(ValueError):
            self.mgr.create_backup(scopes=["unknown"])
        with self.assertRaises(ValueError):
            self.mgr.create_backup(scopes=["memory"], kind="legacy")
        with self.assertRaises(ValueError):
            self.mgr.create_backup(scopes=["memory"], kind="invalid-kind")

    def test_legacy_backup_scan_and_non_restorable_sessions(self):
        self._populate_all_scopes()
        # Create a legacy un-manifested backup directory lacking sessions/workspace/
        legacy_dir = self.admin.backup_root / "20261201-120000"
        write_json(legacy_dir / "dsh-sessions" / "session-old1.json", {"id": "session-old1"})
        write_json(legacy_dir / "pet-state.json", {"sessionId": "old1"})
        write_json(legacy_dir / "fish-memory" / "ws_legacy.json", {"memories": [{"id": "m1", "text": "x"}]})
        write_json(legacy_dir / "relationship.json", {"score": 50})
        create_qq_db(
            legacy_dir / "qq" / "123456" / "messages.db",
            [(1, 0, 10001, 1700000100, '{"raw_message":"hi"}', "message")],
        )

        # Also create a newer v1 manual backup
        v1 = self.mgr.create_backup(scopes=["memory"], kind="manual", note="v1")

        listed = self.mgr.list_backups()
        self.assertEqual(listed["total"], 2)
        self.assertEqual(listed["autoCount"], 0)
        self.assertEqual(listed["legacyCount"], 1)
        self.assertEqual(listed["root"], str(self.admin.backup_root))
        self.assertEqual([b["id"] for b in listed["backups"]], [v1["id"], "20261201-120000"])

        entry = self.mgr.get_backup("20261201-120000")
        self.assertEqual(entry["kind"], "legacy")
        self.assertIn("sessions", entry["scopes"])
        self.assertIn("memory", entry["scopes"])
        self.assertIn("relationship", entry["scopes"])
        self.assertIn("qq", entry["scopes"])
        self.assertNotIn("sessions", entry["restorableScopes"])
        self.assertEqual(
            entry["nonRestorableReasons"]["sessions"],
            "旧版备份仅含会话元数据，不含完整会话日志",
        )
        self.assertIn("memory", entry["restorableScopes"])
        self.assertIn("relationship", entry["restorableScopes"])
        self.assertIn("qq", entry["restorableScopes"])
        self.assertEqual(entry["stats"]["memory"], {"entries": 1, "files": 1})
        self.assertEqual(entry["stats"]["relationship"], {"score": 50, "level": 3})
        self.assertEqual(entry["stats"]["qq"], {"accounts": 1, "messages": 1})

        # Filter by kind keeps total/autoCount/legacyCount unfiltered
        legacy_only = self.mgr.list_backups(kind="legacy")
        self.assertEqual(len(legacy_only["backups"]), 1)
        self.assertEqual(legacy_only["backups"][0]["id"], "20261201-120000")
        self.assertEqual(legacy_only["total"], 2)
        self.assertEqual(legacy_only["autoCount"], 0)
        self.assertEqual(legacy_only["legacyCount"], 1)

    def test_update_note_on_manifest_and_legacy_dir(self):
        self._populate_all_scopes()
        v1 = self.mgr.create_backup(scopes=["memory"], kind="manual", note="old")
        updated_v1 = self.mgr.update_note(v1["id"], "  新备注-" + ("A" * 150) + "  ")
        self.assertEqual(len(updated_v1["note"]), 120)
        self.assertTrue(updated_v1["note"].startswith("新备注-"))
        self.assertEqual(updated_v1["kind"], "manual")
        reloaded_v1 = self.mgr.get_backup(v1["id"])
        self.assertEqual(reloaded_v1["note"], updated_v1["note"])

        # Legacy dir without manifest.json -> upgrading writes manifest.json while keeping kind="legacy"
        legacy_dir = self.admin.backup_root / "20261202-090000"
        write_json(legacy_dir / "dsh-sessions" / "session-x.json", {"id": "session-x"})
        write_json(legacy_dir / "fish-memory" / "ws_a.json", {"memories": [{"id": "m1"}]})
        self.assertFalse((legacy_dir / "manifest.json").exists())

        updated_legacy = self.mgr.update_note("20261202-090000", "  旧版手动备份  ")
        self.assertTrue((legacy_dir / "manifest.json").is_file())
        self.assertEqual(updated_legacy["kind"], "legacy")
        self.assertEqual(updated_legacy["note"], "旧版手动备份")
        self.assertNotIn("sessions", updated_legacy["restorableScopes"])
        self.assertEqual(
            updated_legacy["nonRestorableReasons"]["sessions"],
            "旧版备份仅含会话元数据，不含完整会话日志",
        )
        # Verify persisted manifest also keeps kind="legacy"
        raw_manifest = json.loads((legacy_dir / "manifest.json").read_text("utf-8"))
        self.assertEqual(raw_manifest["kind"], "legacy")
        self.assertEqual(raw_manifest["note"], "旧版手动备份")

    def test_delete_backups_single_and_batch(self):
        self._populate_all_scopes()
        b1 = self.mgr.create_backup(scopes=["memory"], kind="manual", note="1")["id"]
        b2 = self.mgr.create_backup(scopes=["memory"], kind="before-clear", note="2")["id"]
        b3 = self.mgr.create_backup(scopes=["memory"], kind="auto-delete", note="3")["id"]

        res_single = self.mgr.delete_backups([b1])
        self.assertEqual(res_single, {"deleted": [b1], "count": 1})
        self.assertFalse((self.admin.backup_root / b1).exists())
        self.assertTrue((self.admin.backup_root / b2).is_dir())
        self.assertTrue((self.admin.backup_root / b3).is_dir())

        # All IDs must be validated BEFORE deleting any
        with self.assertRaises(ValueError):
            self.mgr.delete_backups([b2, "does-not-exist"])
        self.assertTrue((self.admin.backup_root / b2).is_dir())

        res_batch = self.mgr.delete_backups([b2, b3])
        self.assertEqual(res_batch, {"deleted": [b2, b3], "count": 2})
        self.assertFalse((self.admin.backup_root / b2).exists())
        self.assertFalse((self.admin.backup_root / b3).exists())

    def test_prune_auto_backups_protects_manual_and_legacy(self):
        self._populate_all_scopes()

        def make_manifest_dir(bid: str, kind: str, at: str) -> None:
            d = self.admin.backup_root / bid
            d.mkdir(parents=True, exist_ok=True)
            write_json(d / "fish-memory" / "ws_x.json", {"memories": []})
            write_json(
                d / "manifest.json",
                {
                    "version": 1,
                    "id": bid,
                    "at": at,
                    "kind": kind,
                    "note": "",
                    "scopes": ["memory"],
                    "stats": {"memory": {"entries": 0, "files": 1}},
                    "fileCount": 1,
                    "bytes": 18,
                    "files": ["fish-memory/ws_x.json"],
                },
            )

        # Older manual and legacy backups must NEVER be pruned
        make_manifest_dir("20261101-100000-manual", "manual", "2026-11-01T10:00:00+08:00")
        make_manifest_dir("20261102-100000-manual", "manual", "2026-11-02T10:00:00+08:00")
        write_json(self.admin.backup_root / "20261103-100000" / "fish-memory" / "ws_old.json", {"memories": []})
        # Upgraded legacy dir (with manifest.json + kind="legacy") must also be protected
        make_manifest_dir("20261104-100000", "legacy", "2026-11-04T10:00:00+08:00")

        # 5 auto backups spanning all AUTO_KINDS
        auto_specs = [
            ("20261201-100000-before-clear", "before-clear", "2026-12-01T10:00:00+08:00"),
            ("20261202-100000-before-restore", "before-restore", "2026-12-02T10:00:00+08:00"),
            ("20261203-100000-auto-delete", "auto-delete", "2026-12-03T10:00:00+08:00"),
            ("20261204-100000-before-clear", "before-clear", "2026-12-04T10:00:00+08:00"),
            ("20261205-100000-before-restore", "before-restore", "2026-12-05T10:00:00+08:00"),
        ]
        for bid, kind, at in auto_specs:
            make_manifest_dir(bid, kind, at)

        with self.assertRaises(ValueError):
            self.mgr.prune_auto_backups(keep=-1)

        pruned = self.mgr.prune_auto_backups(keep=2)
        self.assertEqual(pruned["deletedCount"], 3)
        self.assertEqual(pruned["keptAutoCount"], 2)
        self.assertEqual(
            set(pruned["deleted"]),
            {
                "20261201-100000-before-clear",
                "20261202-100000-before-restore",
                "20261203-100000-auto-delete",
            },
        )
        # Newest 2 auto kept
        self.assertTrue((self.admin.backup_root / "20261204-100000-before-clear").is_dir())
        self.assertTrue((self.admin.backup_root / "20261205-100000-before-restore").is_dir())
        # All manual and legacy backups protected
        self.assertTrue((self.admin.backup_root / "20261101-100000-manual").is_dir())
        self.assertTrue((self.admin.backup_root / "20261102-100000-manual").is_dir())
        self.assertTrue((self.admin.backup_root / "20261103-100000").is_dir())
        self.assertTrue((self.admin.backup_root / "20261104-100000").is_dir())

        listed = self.mgr.list_backups()
        self.assertEqual(listed["total"], 6)
        self.assertEqual(listed["autoCount"], 2)
        self.assertEqual(listed["legacyCount"], 2)
        self.assertEqual(set(AUTO_KINDS), {"before-clear", "before-restore", "auto-delete"})
        self.assertEqual(set(ALL_KINDS), {"manual", "before-clear", "before-restore", "auto-delete", "legacy"})

    def test_path_traversal_and_invalid_backup_id_rejected(self):
        # Create an outside sibling dir to confirm traversal can never target it
        outside = self.admin.backup_root.parent / "outside_dir"
        outside.mkdir(parents=True, exist_ok=True)
        (outside / "secret.txt").write_text("keep", "utf-8")

        bad_ids = [
            "",
            ".",
            "..",
            "../outside_dir",
            "..\\outside_dir",
            "nested/sub",
            "nested\\sub",
            "bad space",
            "bad:char",
            "missing-backup-dir",
        ]
        for bid in bad_ids:
            with self.subTest(backup_id=bid):
                with self.assertRaises(ValueError):
                    self.mgr.resolve_backup_dir(bid)
                with self.assertRaises(ValueError):
                    self.mgr.get_backup(bid)
                with self.assertRaises(ValueError):
                    self.mgr.update_note(bid, "x")
                with self.assertRaises(ValueError):
                    self.mgr.delete_backups([bid])

        self.assertTrue((outside / "secret.txt").is_file())

    def test_create_backup_cleans_up_partial_dir_on_copy_failure(self):
        self._populate_all_scopes()
        real_copy2 = shutil.copy2
        calls = {"n": 0}

        def flaky_copy2(src, dst, *args, **kwargs):
            calls["n"] += 1
            if calls["n"] == 1:
                return real_copy2(src, dst, *args, **kwargs)
            raise OSError("simulated disk full")

        with mock.patch("data_backup.shutil.copy2", side_effect=flaky_copy2):
            with self.assertRaises(OSError):
                self.mgr.create_backup(scopes=["sessions", "memory"], kind="manual", note="fail mid-copy")

        self.assertEqual(calls["n"], 2)
        self.assertEqual(list(self.admin.backup_root.iterdir()), [])
        listed = self.mgr.list_backups()
        self.assertEqual(listed["total"], 0)
        self.assertEqual(listed["legacyCount"], 0)

    def test_windows_aliasing_trailing_dot_newline_and_case_dedup(self):
        self._populate_all_scopes()
        created = self.mgr.create_backup(scopes=["memory"], kind="manual", note="alias-test")
        bid = created["id"]
        backup_path = Path(created["path"])

        # Trailing newline, trailing dot, and case-mismatched alias must be rejected
        for alias in (f"{bid}\n", f"{bid}.", bid.upper()):
            with self.subTest(alias=alias):
                with self.assertRaises(ValueError):
                    self.mgr.resolve_backup_dir(alias)
                with self.assertRaises(ValueError):
                    self.mgr.get_backup(alias)
                with self.assertRaises(ValueError):
                    self.mgr.update_note(alias, "nope")
                with self.assertRaises(ValueError):
                    self.mgr.delete_backups([bid, alias])
        self.assertTrue(backup_path.is_dir())

        # Duplicate identical IDs deduplicate cleanly without FileNotFoundError
        res_dup = self.mgr.delete_backups([bid, bid])
        self.assertEqual(res_dup, {"deleted": [bid], "count": 1})
        self.assertFalse(backup_path.exists())

        # Defense-in-depth: even if two case-differing inputs resolve to the same Path,
        # delete_backups deduplicates by str(resolved).lower() and deletes once.
        created2 = self.mgr.create_backup(scopes=["memory"], kind="manual", note="case-dedup")
        bid2 = created2["id"]
        resolved2 = Path(created2["path"]).resolve()
        with mock.patch.object(self.mgr, "resolve_backup_dir", return_value=resolved2):
            res_case = self.mgr.delete_backups([bid2, bid2.upper()])
        self.assertEqual(res_case, {"deleted": [bid2], "count": 1})
        self.assertFalse(resolved2.exists())

    def test_clear_scopes_sessions_and_panel_chat_removes_real_dsh_dirs_and_rotates(self):
        self._populate_all_scopes()
        # Add an unrelated field to pet-state.json to verify it is preserved
        pet_state_data = json.loads(self.admin.pet_state.read_text("utf-8"))
        pet_state_data["customField"] = "keep-me"
        write_json(self.admin.pet_state, pet_state_data)

        ws_sessions = self.mgr.workspace_sessions_dir()
        events: list[dict] = []

        def before_clear_cb(new_sid):
            events.append({
                "new_sid": new_sid,
                "ws_exists": (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").is_file(),
                "projcache_exists": (self.admin.dsh_session_dir / "session-sid-active.json").is_file(),
                "panel_msgs": len(json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))["messages"]),
                "backup_count_so_far": self.mgr.list_backups()["total"],
            })

        res = self.mgr.clear_scopes(
            scopes=["sessions", "panel_chat"],
            backup_mode="selected",
            note="清空会话测试",
            before_clear=before_clear_cb,
        )

        # before_clear ran strictly AFTER backup succeeded and BEFORE deleting any source files
        self.assertEqual(len(events), 1)
        self.assertTrue(events[0]["ws_exists"])
        self.assertTrue(events[0]["projcache_exists"])
        self.assertEqual(events[0]["panel_msgs"], 2)
        self.assertEqual(events[0]["backup_count_so_far"], 1)
        self.assertTrue(events[0]["new_sid"])
        self.assertEqual(events[0]["new_sid"], res["sessionId"])

        # Return shape & backup metadata
        self.assertEqual(res["scopes"], ["sessions", "panel_chat"])
        self.assertEqual(res["oldSessionId"], "sid-active")
        self.assertNotEqual(res["sessionId"], "sid-active")
        self.assertIsNotNone(res["backup"])
        self.assertEqual(res["backup"]["kind"], "before-clear")
        self.assertEqual(res["backup"]["scopes"], ["sessions", "panel_chat"])
        self.assertEqual(res["backup"]["note"], "清空会话测试")

        # Workspace sessions dir is empty; matching projcache deleted; unrelated projcache kept
        self.assertEqual(list(ws_sessions.iterdir()) if ws_sessions.is_dir() else [], [])
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-active.json").exists())
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-old.json").exists())
        self.assertTrue((self.admin.dsh_session_dir / "session-other.json").is_file())

        # pet-state.json rotated & preserves unrelated fields; session-model.json cleared
        new_pet_state = json.loads(self.admin.pet_state.read_text("utf-8"))
        self.assertEqual(new_pet_state["sessionId"], res["sessionId"])
        self.assertEqual(new_pet_state["customField"], "keep-me")
        self.assertEqual(new_pet_state["createdAt"], "2026-12-06T10:00:00+08:00")
        self.assertTrue(new_pet_state.get("rotatedAt"))
        self.assertTrue(new_pet_state.get("updatedAt"))
        self.assertFalse((self.admin.pet_dir / "session-model.json").exists())

        # panel-chat.json preserves policy and clears messages
        panel_chat = json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))
        self.assertEqual(panel_chat["policy"], "approve")
        self.assertEqual(panel_chat["messages"], [])

        # Unselected scopes remain untouched
        mem = json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))
        self.assertEqual(len(mem["memories"]), 2)
        self.assertTrue((self.admin.pet_dir / "relationship.json").is_file())
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 3)

    def test_clear_scopes_backup_mode_all_backs_up_all_five(self):
        self._populate_all_scopes()
        res = self.mgr.clear_scopes(
            scopes=["panel_chat"],
            backup_mode="all",
            note="全量保险备份",
        )
        self.assertEqual(res["scopes"], ["panel_chat"])
        self.assertEqual(res["oldSessionId"], "")
        self.assertEqual(res["sessionId"], "")
        self.assertIsNotNone(res["backup"])
        self.assertEqual(res["backup"]["kind"], "before-clear")
        self.assertEqual(res["backup"]["scopes"], list(VALID_SCOPES))
        self.assertEqual(res["backup"]["note"], "全量保险备份")

        backup_dir = Path(res["backup"]["path"])
        self.assertTrue((backup_dir / "sessions" / "workspace" / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((backup_dir / "panel-chat" / "panel-chat.json").is_file())
        self.assertTrue((backup_dir / "fish-memory" / f"ws_{self.ws_key}.json").is_file())
        self.assertTrue((backup_dir / "relationship" / "relationship.json").is_file())
        self.assertTrue((backup_dir / "qq" / "123456" / "messages.db").is_file())

        # Only panel_chat was cleared; all other 4 scopes untouched
        panel_chat = json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))
        self.assertEqual(panel_chat["messages"], [])
        self.assertEqual(panel_chat["policy"], "approve")
        self.assertTrue((self.mgr.workspace_sessions_dir() / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertEqual(len(json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))["memories"]), 2)
        self.assertTrue((self.admin.pet_dir / "relationship.json").is_file())
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 3)

    def test_clear_scopes_backup_failure_aborts_without_data_loss(self):
        self._populate_all_scopes()
        before_clear_cb = mock.Mock()

        with mock.patch.object(self.mgr, "create_backup", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.mgr.clear_scopes(
                    scopes=["sessions", "panel_chat", "memory", "relationship", "qq"],
                    backup_mode="selected",
                    before_clear=before_clear_cb,
                )

        before_clear_cb.assert_not_called()
        # Every single scope must remain completely intact
        self.assertTrue((self.mgr.workspace_sessions_dir() / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((self.admin.dsh_session_dir / "session-sid-active.json").is_file())
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-active")
        self.assertTrue((self.admin.pet_dir / "session-model.json").is_file())
        self.assertEqual(len(json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))["messages"]), 2)
        self.assertEqual(len(json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))["memories"]), 2)
        self.assertTrue((self.admin.pet_dir / "relationship.json").is_file())
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 3)

        # Validation errors also abort cleanly
        with self.assertRaises(ValueError):
            self.mgr.clear_scopes(scopes=[], backup_mode="none")
        with self.assertRaises(ValueError):
            self.mgr.clear_scopes(scopes=None, backup_mode="none")
        with self.assertRaises(ValueError):
            self.mgr.clear_scopes(scopes=["memory"], backup_mode="invalid")

    def test_clear_and_restore_memory_isolates_other_workspaces(self):
        self._populate_all_scopes()
        # Backup before creating unrelated workspace memory file so snapshot contains only CompanionBot's ws memory
        snap = self.mgr.create_backup(scopes=["memory"], kind="manual", note="仅本工作区记忆")

        other_mem_file = self.admin.fish_dir / "ws_other_project_999.json"
        write_json(
            other_mem_file,
            {"memories": [{"id": "o1", "text": "other project secret"}]},
        )

        # Clear memory: MUST only clear CompanionBot's workspace memory file, leaving other_mem_file untouched
        cleared = self.mgr.clear_scopes(scopes=["memory"], backup_mode="none")
        self.assertIsNone(cleared["backup"])
        ws_payload = json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))
        self.assertEqual(ws_payload["memories"], [])
        self.assertEqual(ws_payload["deleted"][-1]["id"], "*")
        self.assertEqual(ws_payload["deleted"][-1]["reason"], "control-clear-data")
        self.assertEqual(ws_payload["deleted"][-1]["count"], 2)
        self.assertTrue(self.admin.fish_config.is_file())

        other_after_clear = json.loads(other_mem_file.read_text("utf-8"))
        self.assertEqual(other_after_clear["memories"], [{"id": "o1", "text": "other project secret"}])

        # Restore memory from snapshot: restores ws_<ws_key>.json and MUST NOT delete or overwrite other_mem_file
        restored = self.mgr.restore_backup(snap["id"], scopes=["memory"], auto_backup=True)
        self.assertIsNotNone(restored["preBackup"])
        self.assertEqual(restored["preBackup"]["kind"], "before-restore")
        self.assertEqual(restored["scopes"], ["memory"])

        ws_restored = json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))
        self.assertEqual([m["id"] for m in ws_restored["memories"]], ["m1", "m2"])
        other_after_restore = json.loads(other_mem_file.read_text("utf-8"))
        self.assertEqual(other_after_restore["memories"], [{"id": "o1", "text": "other project secret"}])

    def test_clear_and_restore_relationship_and_qq(self):
        self._populate_all_scopes()
        # Add legacy relationship counters to pet-state.json
        write_json(
            self.admin.pet_state,
            {
                "sessionId": "sid-active",
                "createdAt": "2026-12-06T10:00:00+08:00",
                "level": 4,
                "turnsTotal": 99,
                "turnsAtLevel": 12,
                "experiences": 55,
            },
        )
        snap = self.mgr.create_backup(scopes=["relationship", "qq"], kind="manual", note="关系与QQ")

        # Clear relationship and qq
        clr = self.mgr.clear_scopes(scopes=["relationship", "qq"], backup_mode="selected", note="清关系与QQ")
        self.assertEqual(clr["backup"]["kind"], "before-clear")
        for fname in ("relationship.json", "affection.json", "activity.json", "play-mode-state.json"):
            self.assertFalse((self.admin.pet_dir / fname).exists(), fname)
        # relationship-profile.json MUST be kept untouched
        self.assertTrue((self.admin.pet_dir / "relationship-profile.json").is_file())
        self.assertEqual(
            json.loads((self.admin.pet_dir / "relationship-profile.json").read_text("utf-8")),
            {"persona": "default"},
        )
        # Legacy counters in pet-state.json reset while preserving sessionId
        pet_after = json.loads(self.admin.pet_state.read_text("utf-8"))
        self.assertEqual(pet_after["sessionId"], "sid-active")
        self.assertEqual(pet_after["level"], 1)
        self.assertEqual(pet_after["turnsTotal"], 0)
        self.assertEqual(pet_after["turnsAtLevel"], 0)
        self.assertEqual(pet_after["experiences"], 0)

        # QQ DB schema & dir kept intact, messages emptied
        qq_db = self.admin.qq_data / "123456" / "messages.db"
        self.assertTrue(qq_db.is_file())
        self.assertEqual(count_qq_rows(qq_db), 0)

        # Plant stale WAL/SHM sidecar files next to messages.db before restore
        wal = self.admin.qq_data / "123456" / "messages.db-wal"
        shm = self.admin.qq_data / "123456" / "messages.db-shm"
        wal.write_bytes(b"stale-wal")
        shm.write_bytes(b"stale-shm")

        # Restore relationship and qq
        restored = self.mgr.restore_backup(snap["id"], scopes=["relationship", "qq"], auto_backup=True)
        self.assertIsNotNone(restored["preBackup"])
        self.assertEqual(restored["preBackup"]["kind"], "before-restore")
        self.assertEqual(restored["scopes"], ["relationship", "qq"])
        for fname in RELATIONSHIP_FILES:
            self.assertTrue((self.admin.pet_dir / fname).is_file(), fname)
        self.assertEqual(json.loads((self.admin.pet_dir / "relationship.json").read_text("utf-8"))["score"], 68)
        self.assertEqual(count_qq_rows(qq_db), 3)
        self.assertFalse(wal.exists())
        self.assertFalse(shm.exists())

    def test_restore_partial_scopes_only_touches_selected(self):
        self._populate_all_scopes()
        full = self.mgr.create_backup(scopes=list(VALID_SCOPES), kind="manual", note="完整快照")

        # Mutate ALL 5 scopes on disk
        ws_sessions = self.mgr.workspace_sessions_dir()
        (ws_sessions / "sid-extra").mkdir(parents=True, exist_ok=True)
        (ws_sessions / "sid-extra" / "session.v4.jsonl.zstd").write_bytes(b"extra-zstd")
        write_json(self.admin.pet_state, {"sessionId": "sid-mutated", "createdAt": "2026-12-06T12:00:00+08:00"})
        write_json(self.admin.pet_dir / "panel-chat.json", {"version": 1, "policy": "deny", "messages": [{"id": "u-9", "text": "new"}]})
        write_json(self.mgr.workspace_memory_file(), {"memories": [{"id": "m99", "text": "mutated"}]})
        write_json(self.admin.pet_dir / "relationship.json", {"score": 95, "mood": "ecstatic"})
        (self.admin.qq_data / "123456" / "messages.db").unlink()
        create_qq_db(
            self.admin.qq_data / "123456" / "messages.db",
            [(9, 0, 10001, 1700000900, '{"raw_message":"new"}', "message")],
        )

        # Partial restore: ONLY panel_chat
        res1 = self.mgr.restore_backup(full["id"], scopes=["panel_chat"], auto_backup=True)
        self.assertEqual(res1["scopes"], ["panel_chat"])
        self.assertEqual(res1["preBackup"]["scopes"], ["panel_chat"])
        self.assertEqual(res1["sessionId"], "")

        # panel_chat restored to original
        restored_chat = json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))
        self.assertEqual(restored_chat["policy"], "approve")
        self.assertEqual(len(restored_chat["messages"]), 2)

        # Other 4 scopes MUST retain their mutated state
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-mutated")
        self.assertTrue((ws_sessions / "sid-extra" / "session.v4.jsonl.zstd").is_file())
        self.assertEqual(json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))["memories"][0]["id"], "m99")
        self.assertEqual(json.loads((self.admin.pet_dir / "relationship.json").read_text("utf-8"))["score"], 95)
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 1)

        # Now restore ONLY sessions and confirm sid-extra is cleaned up and original sessions return
        res2 = self.mgr.restore_backup(full["id"], scopes=["sessions"], auto_backup=False)
        self.assertIsNone(res2["preBackup"])
        self.assertEqual(res2["sessionId"], "sid-active")
        self.assertFalse((ws_sessions / "sid-extra").exists())
        self.assertTrue((ws_sessions / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((ws_sessions / "sid-old" / "nested" / "meta.json").is_file())
        self.assertTrue((self.admin.dsh_session_dir / "session-sid-active.json").is_file())
        self.assertTrue((self.admin.dsh_session_dir / "session-other.json").is_file())
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-active")
        self.assertTrue((self.admin.pet_dir / "session-model.json").is_file())
        # Still did not touch memory / relationship / qq
        self.assertEqual(json.loads(self.mgr.workspace_memory_file().read_text("utf-8"))["memories"][0]["id"], "m99")
        self.assertEqual(json.loads((self.admin.pet_dir / "relationship.json").read_text("utf-8"))["score"], 95)
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 1)

    def test_restore_rejects_sessions_on_legacy_backup_without_workspace_logs(self):
        self._populate_all_scopes()
        legacy_dir = self.admin.backup_root / "20261201-120000"
        write_json(legacy_dir / "dsh-sessions" / "session-old1.json", {"id": "session-old1"})
        write_json(legacy_dir / "pet-state.json", {"sessionId": "old1"})
        write_json(legacy_dir / "relationship.json", {"score": 42, "mood": "calm"})
        create_qq_db(
            legacy_dir / "123456-messages.db",
            [(10, 0, 10001, 1700000100, '{"raw_message":"legacy"}', "message")],
        )

        # Requesting sessions on legacy backup without sessions/workspace/ MUST raise ValueError with exact reason
        with self.assertRaises(ValueError) as ctx:
            self.mgr.restore_backup("20261201-120000", scopes=["sessions"], auto_backup=True)
        self.assertIn(LEGACY_SESSIONS_REASON, str(ctx.exception))

        # No preBackup created and current sessions untouched
        self.assertEqual(self.mgr.list_backups()["total"], 1)
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-active")
        self.assertTrue((self.mgr.workspace_sessions_dir() / "sid-active" / "session.v4.jsonl.zstd").is_file())

        # Restoring default (scopes=None) or explicit restorable scopes restores legacy relationship & qq cleanly
        res = self.mgr.restore_backup("20261201-120000", scopes=None, auto_backup=False)
        self.assertEqual(res["scopes"], ["relationship", "qq"])
        self.assertEqual(json.loads((self.admin.pet_dir / "relationship.json").read_text("utf-8"))["score"], 42)
        # Stale affection.json absent from legacy backup is removed while relationship-profile.json is kept
        self.assertFalse((self.admin.pet_dir / "affection.json").exists())
        self.assertTrue((self.admin.pet_dir / "relationship-profile.json").is_file())
        self.assertEqual(count_qq_rows(self.admin.qq_data / "123456" / "messages.db"), 1)
        # Current sessions remain untouched
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-active")

    def test_data_admin_delete_dsh_session_removes_real_dir_and_writes_manifest(self):
        self._populate_all_scopes()
        ws_sessions = self.mgr.workspace_sessions_dir()
        self.assertTrue((ws_sessions / "sid-old" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((self.admin.dsh_session_dir / "session-sid-old.json").is_file())

        del_res = self.admin.delete_dsh_session("session-sid-old")
        # Both real workspace dir and projcache JSON removed
        self.assertFalse((ws_sessions / "sid-old").exists())
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-old.json").exists())
        # Active session remains untouched
        self.assertTrue((ws_sessions / "sid-active" / "session.v4.jsonl.zstd").is_file())

        # Backup contains both projcache and workspace dir + valid auto-delete manifest
        bdir = Path(del_res["backup"])
        self.assertTrue((bdir / "sessions" / "projcache" / "session-sid-old.json").is_file())
        self.assertTrue((bdir / "sessions" / "workspace" / "sid-old" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((bdir / "manifest.json").is_file())
        entry = self.admin.backups.get_backup(bdir.name)
        self.assertEqual(entry["kind"], "auto-delete")
        self.assertEqual(entry["scopes"], ["sessions"])

        # DataAdmin.backup() delegates to DataBackupManager with compatible keys
        bak = self.admin.backup()
        for key in ("path", "files", "count", "at", "id"):
            self.assertIn(key, bak)
        self.assertTrue((Path(bak["path"]) / "manifest.json").is_file())
        self.assertEqual(self.admin.backups.get_backup(bak["id"])["kind"], "manual")
        self.assertTrue((Path(bak["path"]) / "legacy" / "history.jsonl").is_file())

        # DataAdmin.reset_active_session(new_session_id=...) is non-destructive and writes auto-delete manifest
        rot = self.admin.reset_active_session(new_session_id="custom-rotated-id")
        self.assertEqual(rot["oldSessionId"], "sid-active")
        self.assertEqual(rot["sessionId"], "custom-rotated-id")
        self.assertTrue((ws_sessions / "sid-active" / "session.v4.jsonl.zstd").is_file())
        rot_entry = self.admin.backups.get_backup(Path(rot["backup"]).name)
        self.assertEqual(rot_entry["kind"], "auto-delete")
        self.assertEqual(rot_entry["scopes"], ["sessions"])

        # DataAdmin.delete_memory / clear_all_memories / delete_qq_messages write standard subpaths + auto-delete manifest
        dm = self.admin.delete_memory(f"ws_{self.ws_key}.json", "m1")
        dm_dir = Path(dm["backup"])
        self.assertTrue((dm_dir / "fish-memory" / f"ws_{self.ws_key}.json").is_file())
        self.assertEqual(self.admin.backups.get_backup(dm_dir.name)["kind"], "auto-delete")

        cm = self.admin.clear_all_memories()
        cm_dir = Path(cm["backup"])
        self.assertTrue((cm_dir / "fish-memory" / f"ws_{self.ws_key}.json").is_file())
        self.assertEqual(self.admin.backups.get_backup(cm_dir.name)["kind"], "auto-delete")

        dq = self.admin.delete_qq_messages("123456", False, "10001", hashes=[1])
        dq_db = Path(dq["backup"])
        self.assertEqual(dq_db.name, "messages.db")
        self.assertEqual(dq_db.parent.name, "123456")
        self.assertEqual(dq_db.parent.parent.name, "qq")
        dq_dir = dq_db.parents[2]
        self.assertEqual(self.admin.backups.get_backup(dq_dir.name)["kind"], "auto-delete")

        # summary_counts and snapshot include counts["backups"] and roots["dshWorkspaceSessions"]
        total_backups = self.admin.backups.list_backups()["total"]
        self.assertEqual(total_backups, 6)
        sc = self.admin.summary_counts(force=True)
        self.assertEqual(sc["counts"]["backups"], total_backups)
        snap = self.admin.snapshot(force=True)
        self.assertEqual(snap["counts"]["backups"], total_backups)
        self.assertEqual(snap["roots"]["dshWorkspaceSessions"], str(ws_sessions))

    def test_clear_scopes_before_clear_mutating_pet_state_preserves_old_sid_and_deletes_projcache(self):
        self._populate_all_scopes()
        # Overwrite active projcache JSON so it has NO workingDirectory / cwd and can ONLY match via _persona_session_ids()
        write_json(
            self.admin.dsh_session_dir / "session-sid-active.json",
            {
                "record": {
                    "identity": {"createdAt": 1700000000000},
                    "rows": {
                        "title": {"val": "Active Without Cwd"},
                        "agentTeam": {"val": {"id": "session-sid-active"}},
                    },
                }
            },
        )

        def simulate_pet_reset(new_sid):
            # Simulate dsh-pet POST /reset-session writing new_sid into pet-state.json immediately
            write_json(
                self.admin.pet_state,
                {
                    "sessionId": new_sid,
                    "createdAt": "2026-12-06T10:00:00+08:00",
                    "fromPet": True,
                },
            )

        res = self.mgr.clear_scopes(
            scopes=["sessions"],
            backup_mode="none",
            before_clear=simulate_pet_reset,
        )

        self.assertEqual(res["oldSessionId"], "sid-active")
        self.assertEqual(res["cleared"]["sessions"]["oldSessionId"], "sid-active")
        self.assertTrue(res["sessionId"])
        self.assertNotEqual(res["sessionId"], "sid-active")
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-active.json").exists())
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-old.json").exists())
        self.assertTrue((self.admin.dsh_session_dir / "session-other.json").is_file())

        pet_after = json.loads(self.admin.pet_state.read_text("utf-8"))
        self.assertEqual(pet_after["sessionId"], res["sessionId"])
        self.assertTrue(pet_after.get("fromPet"))
        self.assertTrue(pet_after.get("rotatedAt"))
        self.assertTrue(pet_after.get("updatedAt"))
        self.assertEqual(pet_after["createdAt"], "2026-12-06T10:00:00+08:00")

    def test_restore_rejects_sessions_on_auto_delete_session_backups(self):
        self._populate_all_scopes()
        expected_reason = "单条删除或切换会话产生的轻量备份不含完整会话快照，不可整库恢复"

        del_res = self.admin.delete_dsh_session("session-sid-old")
        rot_res = self.admin.reset_active_session(new_session_id="sid-rotated")
        del_id = Path(del_res["backup"]).name
        rot_id = Path(rot_res["backup"]).name

        for bid in (del_id, rot_id):
            with self.subTest(backup_id=bid):
                entry = self.mgr.get_backup(bid)
                self.assertEqual(entry["kind"], "auto-delete")
                self.assertEqual(entry["scopes"], ["sessions"])
                self.assertNotIn("sessions", entry["restorableScopes"])
                self.assertEqual(entry["nonRestorableReasons"]["sessions"], expected_reason)

                with self.assertRaises(ValueError) as ctx:
                    self.mgr.restore_backup(bid, scopes=["sessions"], auto_backup=True)
                self.assertIn(expected_reason, str(ctx.exception))

                with self.assertRaises(ValueError):
                    self.mgr.restore_backup(bid, scopes=None, auto_backup=True)

        # Current sessions and pet-state must remain completely untouched, with no before-restore backup created
        self.assertEqual(self.mgr.list_backups()["total"], 2)
        self.assertTrue((self.mgr.workspace_sessions_dir() / "sid-active" / "session.v4.jsonl.zstd").is_file())
        self.assertEqual(json.loads(self.admin.pet_state.read_text("utf-8"))["sessionId"], "sid-rotated")

    def test_delete_qq_messages_cleans_up_orphan_backup_on_sqlite_delete_error(self):
        self._populate_all_scopes()
        qq_db = self.admin.qq_data / "123456" / "messages.db"
        # Add a trigger so sqlite3.backup() succeeds while DELETE raises sqlite3.IntegrityError
        con = sqlite3.connect(str(qq_db))
        try:
            with con:
                con.execute(
                    "create trigger fail_delete before delete on messages "
                    "begin select raise(abort, 'simulated delete failure'); end"
                )
        finally:
            con.close()

        with self.assertRaises(ValueError):
            self.admin.delete_qq_messages("123456", False, "10001", hashes=[1])

        # No orphan un-manifested backup directory should remain
        self.assertEqual(list(self.admin.backup_root.iterdir()), [])
        listed = self.mgr.list_backups()
        self.assertEqual(listed["total"], 0)
        self.assertEqual(listed["legacyCount"], 0)
        self.assertEqual(count_qq_rows(qq_db), 3)


if __name__ == "__main__":
    unittest.main()
