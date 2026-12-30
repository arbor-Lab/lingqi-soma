#!/usr/bin/env python3
"""API tests for Task 4: control/server.py data clear/backup endpoints & smart runtime sync."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
if str(CONTROL) not in sys.path:
    sys.path.insert(0, str(CONTROL))

from data_admin import DataAdmin  # noqa: E402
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


class DataBackupApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._cls_tmp = tempfile.TemporaryDirectory()
        cls._prev_data = os.environ.get("COMPANIONBOT_DATA")
        cls._had_server = "server" in sys.modules
        if not cls._had_server:
            os.environ["COMPANIONBOT_DATA"] = cls._cls_tmp.name
            import server as srv  # noqa: E402

            cls.server_mod = srv
        else:
            cls.server_mod = sys.modules["server"]
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), cls.server_mod.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2.0)
        if not cls._had_server:
            try:
                cls.server_mod.JOB.close()
            except Exception:
                pass
            sys.modules.pop("server", None)
            if cls._prev_data is None:
                os.environ.pop("COMPANIONBOT_DATA", None)
            else:
                os.environ["COMPANIONBOT_DATA"] = cls._prev_data
        cls._cls_tmp.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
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
        self.ws_key = workspace_dir_name(str(self.admin.workspace_dir.resolve()))

        self._patch_data = mock.patch.object(self.server_mod, "DATA", self.admin)
        self._patch_layout = mock.patch.object(self.server_mod, "LAYOUT", self.layout)
        self._patch_pet_dir = mock.patch.object(self.server_mod, "PET_DIR", self.admin.pet_dir)
        self._patch_log = mock.patch.object(self.server_mod, "log", lambda _msg: None)
        self._patch_data.start()
        self._patch_layout.start()
        self._patch_pet_dir.start()
        self._patch_log.start()
        self.addCleanup(self._patch_log.stop)
        self.addCleanup(self._patch_pet_dir.stop)
        self.addCleanup(self._patch_layout.stop)
        self.addCleanup(self._patch_data.stop)

    def _populate_all_scopes(self) -> None:
        ws_sessions = self.dsh_home / "sessions" / self.ws_key
        (ws_sessions / "sid-active").mkdir(parents=True, exist_ok=True)
        (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").write_bytes(b"zstd-active-payload")
        (ws_sessions / "sid-old").mkdir(parents=True, exist_ok=True)
        (ws_sessions / "sid-old" / "session.v4.jsonl.zstd").write_bytes(b"zstd-old-payload")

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
        write_json(
            self.admin.pet_state,
            {
                "sessionId": "sid-active",
                "createdAt": "2026-12-06T10:00:00+08:00",
                "level": 3,
                "turnsTotal": 42,
                "turnsAtLevel": 12,
                "experiences": 5,
            },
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
        write_json(
            self.admin.fish_dir / f"ws_{self.ws_key}.json",
            {
                "version": 1,
                "memories": [
                    {"id": "m1", "content": "likes tea"},
                    {"id": "m2", "content": "plays stardew"},
                ],
                "deleted": [],
            },
        )
        write_json(self.admin.fish_config, {"enabled": True})
        write_json(self.admin.pet_dir / "relationship.json", {"score": 72, "mood": "happy"})
        write_json(self.admin.pet_dir / "relationship-profile.json", {"persona": "custom"})
        write_json(self.admin.pet_dir / "affection.json", {"points": 72})
        create_qq_db(
            self.admin.qq_data / "20000002" / "messages.db",
            [
                (101, 0, 10000001, 1700000001, '{"text":"hi"}', "message.private"),
                (102, 1, 90000001, 1700000002, '{"text":"yo"}', "message.group"),
            ],
        )

    def _request(
        self,
        method: str,
        path: str,
        payload: dict | None = None,
        *,
        with_token: bool = True,
    ) -> tuple[int, dict]:
        headers = {}
        if with_token:
            headers["X-Control-Token"] = self.server_mod.TOKEN
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            method=method,
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            with err:
                return err.code, json.loads(err.read().decode("utf-8"))

    # ------------------------------------------------------------------ 1
    def test_clear_sessions_and_panel_chat_hot_syncs_pet_without_restart(self):
        self._populate_all_scopes()
        ws_sessions = self.dsh_home / "sessions" / self.ws_key
        post_calls: list[tuple[str, dict]] = []
        observed: dict[str, object] = {}

        def fake_post_json(url: str, body: dict, timeout: float = 10.0):
            post_calls.append((url, dict(body)))
            if url.endswith("/reset-session"):
                # Must run AFTER backup succeeds and BEFORE deleting old session dirs!
                observed["ws_exists_at_reset"] = (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").is_file()
                observed["proj_exists_at_reset"] = (self.admin.dsh_session_dir / "session-sid-active.json").is_file()
                observed["backup_dirs_at_reset"] = [
                    p.name for p in self.admin.backup_root.iterdir() if p.is_dir()
                ]
                observed["reset_session_id"] = body.get("sessionId")
                return {"ok": True, "oldSessionId": "sid-active", "sessionId": body.get("sessionId")}
            if url.endswith("/chat/clear"):
                # Runs after mutate_fn has cleared files
                observed["ws_empty_at_chat_clear"] = list(ws_sessions.iterdir()) == []
                return {"ok": True}
            raise AssertionError(f"Unexpected post_json URL: {url}")

        with (
            mock.patch.object(self.server_mod, "_pet_health", return_value={"status": "ok"}),
            mock.patch.object(self.server_mod.SERVICES, "port_up", return_value=False),
            mock.patch.object(self.server_mod.SERVICES, "stop") as mock_stop,
            mock.patch.object(self.server_mod.SERVICES, "start") as mock_start,
            mock.patch.object(self.server_mod.STORE, "post_json", side_effect=fake_post_json),
        ):
            status, body = self._request(
                "POST",
                "/api/data/clear",
                {
                    "confirm": "CLEAR_DATA",
                    "scopes": ["sessions", "panel_chat"],
                    "backupMode": "selected",
                    "note": "热清空前备份",
                },
            )

        self.assertEqual(status, 200, body)
        self.assertTrue(body["ok"])
        self.assertEqual(mock_stop.call_count, 0)
        self.assertEqual(mock_start.call_count, 0)

        # Verify ordering & exact sessionId handoff
        self.assertTrue(observed.get("ws_exists_at_reset"))
        self.assertTrue(observed.get("proj_exists_at_reset"))
        self.assertEqual(len(observed.get("backup_dirs_at_reset") or []), 1)
        self.assertTrue(observed.get("ws_empty_at_chat_clear"))
        self.assertTrue(observed.get("reset_session_id"))
        self.assertEqual(body["sessionId"], observed["reset_session_id"])
        self.assertEqual(
            [u.rsplit("/", 1)[-1] for u, _ in post_calls],
            ["reset-session", "clear"],
        )

        # Verify runtimeSync and backup payload
        self.assertEqual(
            body["runtimeSync"],
            {"hotSynced": ["sessions", "panel_chat"], "restarted": [], "warnings": []},
        )
        self.assertIsNotNone(body["backup"])
        self.assertEqual(body["backup"]["kind"], "before-clear")
        self.assertEqual(body["backup"]["note"], "热清空前备份")
        self.assertEqual(body["backup"]["scopes"], ["sessions", "panel_chat"])

        # Verify on-disk state
        self.assertEqual(list(ws_sessions.iterdir()), [])
        self.assertFalse((self.admin.dsh_session_dir / "session-sid-active.json").exists())
        self.assertFalse((self.admin.pet_dir / "session-model.json").exists())
        pet_state = json.loads(self.admin.pet_state.read_text("utf-8"))
        self.assertEqual(pet_state["sessionId"], observed["reset_session_id"])
        panel_chat = json.loads((self.admin.pet_dir / "panel-chat.json").read_text("utf-8"))
        self.assertEqual(panel_chat["messages"], [])
        self.assertEqual(panel_chat["policy"], "approve")

    # ------------------------------------------------------------------ 2
    def test_clear_relationship_and_qq_stops_and_restarts_services_with_qq_warning(self):
        self._populate_all_scopes()
        events: list[str] = []
        real_clear = self.admin.backups.clear_scopes

        def wrapped_clear(*args, **kwargs):
            events.append("mutate")
            return real_clear(*args, **kwargs)

        def fake_stop(sid: str, job=None):
            events.append(f"stop:{sid}")
            return {"stopped": sid}

        def fake_start(sid: str, job=None):
            events.append(f"start:{sid}")
            return {"started": sid}

        with (
            mock.patch.object(self.server_mod, "_pet_health", return_value={"status": "ok"}),
            mock.patch.object(self.server_mod.SERVICES, "port_up", return_value=True),
            mock.patch.object(self.server_mod.SERVICES, "stop", side_effect=fake_stop),
            mock.patch.object(self.server_mod.SERVICES, "start", side_effect=fake_start),
            mock.patch.object(self.server_mod.STORE, "post_json") as mock_post_json,
            mock.patch.object(self.admin.backups, "clear_scopes", side_effect=wrapped_clear),
        ):
            status, body = self._request(
                "POST",
                "/api/data/clear",
                {
                    "confirm": "CLEAR_DATA",
                    "scopes": ["relationship", "qq"],
                    "backupMode": "none",
                },
            )

        self.assertEqual(status, 200, body)
        self.assertTrue(body["ok"])
        self.assertEqual(mock_post_json.call_count, 0)

        # Verify stop-before-mutate and start-after-mutate
        mutate_idx = events.index("mutate")
        self.assertIn("stop:pet", events[:mutate_idx])
        self.assertIn("stop:snowluma", events[:mutate_idx])
        self.assertIn("start:pet", events[mutate_idx + 1 :])
        self.assertIn("start:snowluma", events[mutate_idx + 1 :])

        sync = body["runtimeSync"]
        self.assertEqual(sync["hotSynced"], [])
        self.assertEqual(sync["restarted"], ["pet", "snowluma"])
        self.assertIn(
            "SnowLuma 已重启，QQ 附着连接已断开，请到 QQ 连接页重新连接",
            sync["warnings"],
        )

        # Verify disk mutations
        self.assertFalse((self.admin.pet_dir / "relationship.json").exists())
        self.assertFalse((self.admin.pet_dir / "affection.json").exists())
        self.assertTrue((self.admin.pet_dir / "relationship-profile.json").is_file())
        self.assertEqual(count_qq_rows(self.admin.qq_data / "20000002" / "messages.db"), 0)

    # ------------------------------------------------------------------ 3
    def test_restore_sessions_restarts_pet_when_online(self):
        self._populate_all_scopes()
        status_c, created = self._request(
            "POST",
            "/api/data/backups/create",
            {"scopes": ["sessions"], "note": "会话快照"},
        )
        self.assertEqual(status_c, 200, created)
        bid = created["backup"]["id"]

        # Mutate live sessions after backup
        ws_sessions = self.dsh_home / "sessions" / self.ws_key
        (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").write_bytes(b"mutated-bytes")
        write_json(self.admin.pet_state, {"sessionId": "sid-mutated"})

        events: list[str] = []
        real_restore = self.admin.backups.restore_backup

        def wrapped_restore(*args, **kwargs):
            events.append("restore")
            return real_restore(*args, **kwargs)

        with (
            mock.patch.object(self.server_mod, "_pet_health", return_value={"status": "ok"}),
            mock.patch.object(self.server_mod.SERVICES, "port_up", return_value=False),
            mock.patch.object(
                self.server_mod.SERVICES,
                "stop",
                side_effect=lambda sid, job=None: events.append(f"stop:{sid}"),
            ),
            mock.patch.object(
                self.server_mod.SERVICES,
                "start",
                side_effect=lambda sid, job=None: events.append(f"start:{sid}"),
            ),
            mock.patch.object(self.admin.backups, "restore_backup", side_effect=wrapped_restore),
        ):
            status, body = self._request(
                "POST",
                "/api/data/backups/restore",
                {
                    "id": bid,
                    "scopes": ["sessions"],
                    "autoBackup": True,
                    "confirm": "RESTORE_DATA",
                },
            )

        self.assertEqual(status, 200, body)
        self.assertTrue(body["ok"])
        self.assertEqual(events, ["stop:pet", "restore", "start:pet"])
        self.assertEqual(
            body["runtimeSync"],
            {"hotSynced": [], "restarted": ["pet"], "warnings": []},
        )
        self.assertIsNotNone(body["preBackup"])
        self.assertEqual(body["preBackup"]["kind"], "before-restore")
        self.assertEqual(body["preBackup"]["scopes"], ["sessions"])

        # Verify restored files on disk
        pet_state = json.loads(self.admin.pet_state.read_text("utf-8"))
        self.assertEqual(pet_state["sessionId"], "sid-active")
        self.assertEqual(
            (ws_sessions / "sid-active" / "session.v4.jsonl.zstd").read_bytes(),
            b"zstd-active-payload",
        )

    # ------------------------------------------------------------------ 4
    def test_backup_crud_and_prune_endpoints(self):
        self._populate_all_scopes()
        model_view = {
            "configured": True,
            "provider": "deepseek",
            "model": "deepseek-chat",
        }

        with (
            mock.patch.object(self.server_mod.model_config, "view", return_value=model_view),
            mock.patch.object(os, "startfile", create=True) as mock_startfile,
        ):
            # 1. create manual backup (scoped)
            st, res_c1 = self._request(
                "POST",
                "/api/data/backups/create",
                {"scopes": ["sessions", "memory"], "note": "初始手动"},
            )
            self.assertEqual(st, 200, res_c1)
            self.assertTrue(res_c1["ok"])
            b1_id = res_c1["backup"]["id"]
            self.assertEqual(res_c1["backup"]["kind"], "manual")
            self.assertEqual(res_c1["backup"]["scopes"], ["sessions", "memory"])
            self.assertEqual(res_c1["backup"]["note"], "初始手动")

            # 2. create manual backup (omitted scopes -> all 5)
            st, res_c2 = self._request("POST", "/api/data/backups/create", {"note": "全量手动"})
            self.assertEqual(st, 200, res_c2)
            b2_id = res_c2["backup"]["id"]
            self.assertEqual(len(res_c2["backup"]["scopes"]), 5)

            # 3. create 3 auto backups directly via manager to test list + prune
            a1 = self.admin.backups.create_backup(scopes=["memory"], kind="before-clear", note="auto-1")
            a2 = self.admin.backups.create_backup(scopes=["memory"], kind="before-restore", note="auto-2")
            a3 = self.admin.backups.create_backup(scopes=["memory"], kind="auto-delete", note="auto-3")

            # 4. list all + currentModel
            st, listed = self._request("GET", "/api/data/backups")
            self.assertEqual(st, 200, listed)
            self.assertTrue(listed["ok"])
            self.assertEqual(listed["currentModel"], "deepseek/deepseek-chat")
            self.assertEqual(listed["total"], 5)
            self.assertEqual(listed["autoCount"], 3)
            self.assertEqual(listed["legacyCount"], 0)

            # 5. list filtered by kind
            st, manual_only = self._request("GET", "/api/data/backups?kind=manual")
            self.assertEqual(st, 200, manual_only)
            self.assertEqual(len(manual_only["backups"]), 2)
            self.assertTrue(all(b["kind"] == "manual" for b in manual_only["backups"]))

            # 6. update note
            st, noted = self._request(
                "POST",
                "/api/data/backups/note",
                {"id": b1_id, "note": "改过后的备注"},
            )
            self.assertEqual(st, 200, noted)
            self.assertTrue(noted["ok"])
            self.assertEqual(noted["backup"]["note"], "改过后的备注")

            # 7. prune auto backups (keep=1 -> delete 2 auto, keep all manual)
            st, pruned = self._request(
                "POST",
                "/api/data/backups/prune",
                {"keep": 1, "confirm": "PRUNE_BACKUP"},
            )
            self.assertEqual(st, 200, pruned)
            self.assertTrue(pruned["ok"])
            self.assertEqual(pruned["deletedCount"], 2)
            self.assertEqual(pruned["keptAutoCount"], 1)
            self.assertTrue((self.admin.backup_root / b1_id).is_dir())
            self.assertTrue((self.admin.backup_root / b2_id).is_dir())
            remaining_auto = [
                x["id"] for x in (a1, a2, a3) if (self.admin.backup_root / x["id"]).is_dir()
            ]
            self.assertEqual(len(remaining_auto), 1)

            # 8. open valid backup dir
            st, opened = self._request("POST", "/api/data/backups/open", {"id": b1_id})
            self.assertEqual(st, 200, opened)
            self.assertTrue(opened["ok"])
            expected_path = str((self.admin.backup_root / b1_id).resolve())
            self.assertEqual(opened["path"], expected_path)
            mock_startfile.assert_called_once_with(expected_path)

            # 9. open invalid path traversal -> 400 and startfile not called again
            st, bad_open = self._request("POST", "/api/data/backups/open", {"id": "../bad"})
            self.assertEqual(st, 400, bad_open)
            self.assertFalse(bad_open["ok"])
            self.assertEqual(mock_startfile.call_count, 1)

            # 10. delete backup
            st, deleted = self._request(
                "POST",
                "/api/data/backups/delete",
                {"ids": [b1_id], "confirm": "DELETE_BACKUP"},
            )
            self.assertEqual(st, 200, deleted)
            self.assertTrue(deleted["ok"])
            self.assertEqual(deleted["count"], 1)
            self.assertEqual(deleted["deleted"], [b1_id])
            self.assertFalse((self.admin.backup_root / b1_id).exists())

    # ------------------------------------------------------------------ 5
    def test_session_reset_and_persona_activate_pass_session_id_single_rotation(self):
        self._populate_all_scopes()
        post_calls: list[tuple[str, dict]] = []

        def fake_post_json(url: str, body: dict, timeout: float = 10.0):
            post_calls.append((url, dict(body)))
            return {"ok": True, "oldSessionId": "prev", "sessionId": body.get("sessionId")}

        with (
            mock.patch.object(self.server_mod, "_pet_health", return_value={"status": "ok"}),
            mock.patch.object(self.server_mod.STORE, "post_json", side_effect=fake_post_json),
            mock.patch.object(
                self.server_mod.STORE,
                "activate_persona",
                return_value={"id": "persona-2", "name": "Persona 2", "isActive": True},
            ),
            mock.patch.object(
                self.server_mod.STORE,
                "reload_persona",
                return_value={"ok": True},
            ),
        ):
            # A. POST /api/data/session/reset
            st1, res1 = self._request("POST", "/api/data/session/reset", {"confirm": "RESET"})
            self.assertEqual(st1, 200, res1)
            self.assertTrue(res1["ok"])
            self.assertTrue(res1["liveReset"])
            sid1 = res1["sessionId"]
            self.assertTrue(sid1 and sid1 != "sid-active")
            self.assertEqual(len(post_calls), 1)
            self.assertTrue(post_calls[0][0].endswith("/reset-session"))
            self.assertEqual(post_calls[0][1], {"sessionId": sid1})
            disk_state1 = json.loads(self.admin.pet_state.read_text("utf-8"))
            self.assertEqual(disk_state1["sessionId"], sid1)

            # B. POST /api/personas/<id>/activate with resetSession=True
            st2, res2 = self._request(
                "POST",
                "/api/personas/persona-2/activate",
                {"resetSession": True},
            )
            self.assertEqual(st2, 200, res2)
            self.assertTrue(res2["ok"])
            self.assertTrue(res2["sessionReset"])
            self.assertTrue(res2["liveReset"])
            sid2 = res2["resetSessionInfo"]["sessionId"]
            self.assertTrue(sid2 and sid2 != sid1)
            self.assertEqual(len(post_calls), 2)
            self.assertTrue(post_calls[1][0].endswith("/reset-session"))
            self.assertEqual(post_calls[1][1], {"sessionId": sid2})
            disk_state2 = json.loads(self.admin.pet_state.read_text("utf-8"))
            self.assertEqual(disk_state2["sessionId"], sid2)

    # ------------------------------------------------------------------ 6
    def test_missing_confirm_and_invalid_inputs_return_400(self):
        self._populate_all_scopes()
        # Create a legacy backup without sessions/workspace/ to verify non-restorable scope check before stop
        legacy_dir = self.admin.backup_root / "20261201-120000"
        (legacy_dir / "dsh-sessions").mkdir(parents=True, exist_ok=True)
        write_json(legacy_dir / "dsh-sessions" / "session-x.json", {"record": {}})
        write_json(legacy_dir / "fish-memory" / f"ws_{self.ws_key}.json", {"memories": []})

        with (
            mock.patch.object(self.server_mod, "_pet_health", return_value={"status": "ok"}),
            mock.patch.object(self.server_mod.SERVICES, "port_up", return_value=True),
            mock.patch.object(self.server_mod.SERVICES, "stop") as mock_stop,
            mock.patch.object(self.server_mod.SERVICES, "start") as mock_start,
        ):
            # Auth check
            st, _ = self._request("GET", "/api/data/backups", with_token=False)
            self.assertEqual(st, 401)

            # Missing / wrong confirm
            for path, payload in [
                ("/api/data/clear", {"scopes": ["relationship"]}),
                ("/api/data/clear", {"confirm": "WRONG", "scopes": ["relationship"]}),
                ("/api/data/backups/restore", {"id": "20261201-120000"}),
                ("/api/data/backups/restore", {"id": "20261201-120000", "confirm": "WRONG"}),
                ("/api/data/backups/delete", {"ids": ["20261201-120000"]}),
                ("/api/data/backups/prune", {"keep": 5}),
            ]:
                st, body = self._request("POST", path, payload)
                self.assertEqual(st, 400, f"{path} {payload} -> {body}")
                self.assertFalse(body["ok"])

            # Invalid clear inputs (must reject BEFORE stopping services)
            for payload in [
                {"confirm": "CLEAR_DATA", "scopes": []},
                {"confirm": "CLEAR_DATA", "scopes": ["unknown"]},
                {"confirm": "CLEAR_DATA", "scopes": "sessions"},
                {"confirm": "CLEAR_DATA", "scopes": ["relationship"], "backupMode": "bogus"},
            ]:
                st, body = self._request("POST", "/api/data/clear", payload)
                self.assertEqual(st, 400, f"clear {payload} -> {body}")

            # Invalid list kind
            st, body = self._request("GET", "/api/data/backups?kind=not-a-kind")
            self.assertEqual(st, 400, body)

            # Invalid create scopes
            for payload in [{"scopes": []}, {"scopes": ["invalid"]}]:
                st, body = self._request("POST", "/api/data/backups/create", payload)
                self.assertEqual(st, 400, body)

            # Invalid restore inputs (must reject BEFORE stopping services)
            for payload in [
                {"confirm": "RESTORE_DATA", "id": "../bad"},
                {"confirm": "RESTORE_DATA", "id": "does-not-exist"},
                {"confirm": "RESTORE_DATA", "id": "20261201-120000", "scopes": ["sessions"]},
                {"confirm": "RESTORE_DATA", "id": "20261201-120000", "scopes": []},
                {"confirm": "RESTORE_DATA", "id": "20261201-120000", "autoBackup": "false"},
            ]:
                st, body = self._request("POST", "/api/data/backups/restore", payload)
                self.assertEqual(st, 400, f"restore {payload} -> {body}")

            # Invalid note / delete / prune / open
            st, _ = self._request("POST", "/api/data/backups/note", {"id": "../bad", "note": "x"})
            self.assertEqual(st, 400)
            st, _ = self._request("POST", "/api/data/backups/delete", {"confirm": "DELETE_BACKUP", "ids": []})
            self.assertEqual(st, 400)
            st, _ = self._request("POST", "/api/data/backups/delete", {"confirm": "DELETE_BACKUP", "ids": ["../bad"]})
            self.assertEqual(st, 400)
            st, _ = self._request("POST", "/api/data/backups/prune", {"confirm": "PRUNE_BACKUP", "keep": -1})
            self.assertEqual(st, 400)
            st, _ = self._request("POST", "/api/data/backups/prune", {"confirm": "PRUNE_BACKUP", "keep": True})
            self.assertEqual(st, 400)
            st, _ = self._request("POST", "/api/data/backups/open", {"id": ""})
            self.assertEqual(st, 400)

            # None of the rejected requests may have stopped or started services
            self.assertEqual(mock_stop.call_count, 0)
            self.assertEqual(mock_start.call_count, 0)


if __name__ == "__main__":
    unittest.main()
