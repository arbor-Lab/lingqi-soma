#!/usr/bin/env python3
"""Unit tests for the control panel's pure/semi-pure backend logic."""

from __future__ import annotations

import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import logs_api  # noqa: E402
import winproc  # noqa: E402
from jobs import JobManager  # noqa: E402
from qq_status import QQStatus  # noqa: E402
from services import Services  # noqa: E402
from settings_store import ConflictError, Store, ValidationError  # noqa: E402
from stardew_status import Stardew  # noqa: E402

BASE_CONFIG = {
    "ports": {
        "breeze": 8080,
        "speaker": 8090,
        "pet": 6710,
        "petGui": 1120,
        "snowluma": 5099,
        "onebot": 3000,
        "stardewMcp": 8096,
    },
    "python": sys.executable,
    "powershell": "powershell.exe",
}


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class ProgramDirStaysReadOnly(unittest.TestCase):
    def test_server_builds_no_writable_paths_off_the_program_dir(self):
        """A fresh install may sit in a read-only place: everything the panel writes goes to the data dir.

        `HERE` may only name things the program ships (config fallback, static files, a script to launch).
        runtime.json was written next to the code until 2026-11-25.
        """
        source = (CONTROL / "server.py").read_text("utf-8")
        built = sorted(set(re.findall(r'\bHERE\s*/\s*"[^"]+"', source)))
        self.assertEqual(built, ['HERE / "config.json"', 'HERE / "lifecycle_watchdog.py"', 'HERE / "static"'])


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store(self.root, BASE_CONFIG)
        write_json(
            self.root / "companion.json",
            {
                "master_uins": ["10000001"],
                "bot_uins": ["20000002"],
                "router": "http://127.0.0.1:8095",
                "port": 6710,
                "voice_chance": 0.65,
                "voice_enabled": True,
            },
        )
        (self.root / "persona.txt").write_text("旧人设\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_validate_gateway_valid(self):
        patch = {
            "master_uins": ["10000001", "10000002"],
            "bot_uins": "20000002",
            "onebot_api": "http://127.0.0.1:3000/",
            "onebot_token": "token",
            "dry_run": False,
            "group_keyword": "口令词",
            "silent_strangers": True,
            "quote_reply": True,
            "line_gap_sec": 0.9,
            "voice_enabled": True,
            "voice_chance": 0.7,
            "voice_max_chars": 40,
            "voice_id": "voice_demo",
            "voice_hint": "偏低",
            "voice_cfg_scale": 1.1,
            "suppress_voice_on_process": ["cs2.exe"],
            "tts_synth": "http://127.0.0.1:8090/synth",
        }
        clean = self.store.validate_gateway_patch(patch)
        self.assertEqual(clean["master_uins"], ["10000001", "10000002"])
        self.assertEqual(clean["onebot_api"], "http://127.0.0.1:3000")
        self.assertEqual(clean["voice_chance"], 0.7)
        self.assertEqual(clean["voice_cfg_scale"], 1.1)

    def test_validate_rejects_bad_values(self):
        with self.assertRaises(ValidationError):
            self.store.validate_gateway_patch({"master_uins": ["abc"]})
        with self.assertRaises(ValidationError):
            self.store.validate_gateway_patch({"voice_chance": 2})
        with self.assertRaises(ValidationError):
            self.store.validate_gateway_patch({"onebot_api": "ftp://x"})
        with self.assertRaises(ValidationError):
            self.store.validate_gateway_patch({"voice_id": "bad id!"})
        with self.assertRaises(ValidationError):
            self.store.validate_gateway_patch({"unknown_key": 1})

    def test_gateway_roundtrip_preserves_unknown_and_backs_up(self):
        _current, mtime = self.store.read_gateway()
        saved = self.store.save_gateway({"voice_chance": 0.8, "dry_run": True}, mtime)
        self.assertTrue(saved["backup"])
        current, _mtime = self.store.read_gateway()
        self.assertEqual(current["voice_chance"], 0.8)
        self.assertTrue(current["dry_run"])
        self.assertEqual(current["router"], "http://127.0.0.1:8095")
        self.assertEqual(current["port"], 6710)
        for name in ("qq.json", "voice.json"):
            raw = (self.root / name).read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))
            self.assertTrue(raw.endswith(b"\n"))
        names = [item["name"] for item in self.store.list_backups("gateway")]
        self.assertIn(saved["backup"], names)

    def test_legacy_companion_file_splits_by_owner(self):
        """"One file for everything" becomes qq / voice / brain, and is retired."""
        current, _mtime = self.store.read_gateway()
        self.assertEqual(current["master_uins"], ["10000001"])
        qq = json.loads((self.root / "qq.json").read_text("utf-8"))
        voice = json.loads((self.root / "voice.json").read_text("utf-8"))
        self.assertEqual(qq["router"], "http://127.0.0.1:8095")
        self.assertIn("voice_chance", voice)
        self.assertNotIn("voice_chance", qq)
        self.assertFalse((self.root / "companion.json").exists())
        self.assertTrue(list(self.root.glob("companion.legacy-*.json")))

    def test_token_goes_to_secrets_not_qq_file(self):
        _current, mtime = self.store.read_gateway()
        self.store.save_gateway({"onebot_token": "tok-123"}, mtime)
        secrets = json.loads((self.root / "secrets.json").read_text("utf-8"))
        self.assertEqual(secrets["QQ_ONEBOT_TOKEN"], "tok-123")
        qq = json.loads((self.root / "qq.json").read_text("utf-8"))
        self.assertNotIn("onebot_token", qq)
        read_back, _ = self.store.read_gateway()
        self.assertEqual(read_back["onebot_token"], "tok-123")

    def test_restore_split_snapshot(self):
        _current, mtime = self.store.read_gateway()
        saved = self.store.save_gateway({"voice_chance": 0.8}, mtime)
        self.store.restore_backup("gateway", saved["backup"])
        current, _mtime = self.store.read_gateway()
        self.assertEqual(current["voice_chance"], 0.65)

    def test_restore_accepts_pre_split_flat_backup(self):
        """Backups written before the split are one flat object and must still restore."""
        name = "gateway-20260101-120000-000.json"
        (self.store.backup_dir / name).write_text(
            json.dumps({"master_uins": ["30000003"], "voice_chance": 0.5}, ensure_ascii=False),
            "utf-8",
        )
        self.store.restore_backup("gateway", name)
        current, _mtime = self.store.read_gateway()
        self.assertEqual(current["master_uins"], ["30000003"])
        self.assertEqual(current["voice_chance"], 0.5)

    def test_gateway_conflict(self):
        _current, mtime = self.store.read_gateway()
        self.store.save_gateway({"voice_chance": 0.8}, mtime)
        with self.assertRaises(ConflictError):
            self.store.save_gateway({"voice_chance": 0.9}, mtime)

    def test_persona_save_backup_and_restore(self):
        data = self.store.read_persona()
        self.assertEqual(data["text"], "旧人设\n")
        saved = self.store.save_persona("新的人设\n第二行", data["mtimeNs"])
        self.assertTrue(saved["backup"])
        self.assertTrue((self.root / "persona.txt").read_text("utf-8").startswith("新的人设"))
        self.assertIn(saved["backup"], [item["name"] for item in self.store.list_backups("persona")])
        restored = self.store.restore_backup("persona", saved["backup"])
        self.assertTrue(restored["mtimeNs"])
        # The backup was of the old text; restoring it writes the old text back.
        self.assertTrue((self.root / "persona.txt").read_text("utf-8").startswith("旧人设"))

    def test_persona_conflict(self):
        data = self.store.read_persona()
        self.store.save_persona("第一次\n", data["mtimeNs"])
        with self.assertRaises(ConflictError):
            self.store.save_persona("第二次\n", data["mtimeNs"])

    def test_persona_rejects_empty(self):
        with self.assertRaises(ValidationError):
            self.store.save_persona("   ")

    def test_tail_log(self):
        log = self.root / "logs" / "pet_qq.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text("\n".join(f"line {i}" for i in range(20)), encoding="utf-8")
        payload = logs_api.tail(self.root / "logs", "pet_qq", 5)
        self.assertEqual(len(payload["lines"]), 5)
        self.assertEqual(payload["lines"][-1], "line 19")
        with self.assertRaises(ValueError):
            logs_api.tail(self.root / "logs", "nope", 10)

    def test_qq_consistency(self):
        cfg = dict(BASE_CONFIG)
        cfg["bot_uins"] = ["20000002"]
        onebot = self.root / "qq" / "SnowLuma" / "config" / "onebot_20000002.json"
        write_json(
            onebot,
            {
                "networks": {
                    "httpServers": [{"accessToken": "tok"}],
                    "httpClients": [{"url": "http://127.0.0.1:6710/event"}],
                }
            },
        )
        checker = QQStatus(self.root, cfg)
        gw = {"bot_uins": ["20000002"], "onebot_token": "tok"}
        result = checker.consistency(gw)
        self.assertTrue(result["ok"], result)
        bad = checker.consistency({**gw, "onebot_token": "other"})
        self.assertFalse(bad["ok"])
        self.assertTrue(any("不一致" in item for item in bad["warnings"]))

    def test_stardew_bridge_summary(self):
        game = self.root / "game"
        bridge = game / "Mods" / "StardewMCPBridge" / "bridge_data.json"
        bridge.parent.mkdir(parents=True)
        write_json(
            bridge,
            {
                "time": 1750,
                "day": 5,
                "season": "summer",
                "weather": "sunny",
                "location": "FarmHouse",
                "player": {"name": "Farmer", "gender": "Female", "health": 100, "stamina": 270, "money": 450},
                "multiplayer": {"isServer": True, "farmhands": 0, "inviteCode": None},
                "companions": [{"name": "Companion1", "mode": "player", "autoCombat": False}],
            },
        )
        sd = Stardew(self.root, {**BASE_CONFIG, "gameDir": str(game), "saveName": "Save_Test"})
        data = sd.read_bridge_data()
        self.assertTrue(data["present"])
        self.assertEqual(data["clock"], "17:50")
        self.assertEqual(data["player"]["name"], "Farmer")
        self.assertEqual(data["companions"][0]["name"], "Companion1")
        self.assertGreaterEqual(data["ageSec"], 0)

    def test_stardew_can_tool(self):
        sd = Stardew(self.root, {**BASE_CONFIG, "gameDir": str(self.root / "game")})
        sd.game_processes = lambda: []
        ok, reason = sd.can_tool({"ageSec": 0}, {"status": "ok"})
        self.assertFalse(ok)
        self.assertIn("游戏", reason)
        sd.game_processes = lambda: [{"pid": 1}]
        ok, _ = sd.can_tool({"ageSec": 10}, {"status": "ok"})
        self.assertTrue(ok)
        ok, reason = sd.can_tool({"ageSec": 1000}, {"status": "ok"})
        self.assertFalse(ok)
        self.assertIn("180", reason)

    def test_service_ports(self):
        services = Services(self.root, BASE_CONFIG)
        self.assertFalse(services.port_up(1))
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen(1)
            port = sock.getsockname()[1]
            self.assertTrue(services.port_up(port))
        self.assertIsInstance(winproc.qq_processes(), list)

    def test_jobs(self):
        manager = JobManager()

        def worker(job):
            job.log("hello")
            time.sleep(0.05)
            return {"value": 42}

        job = manager.submit("test.ok", "unit", worker)
        for _ in range(100):
            snapshot = manager.get(job.id).snapshot()
            if snapshot["status"] != "running":
                break
            time.sleep(0.02)
        self.assertEqual(snapshot["status"], "ok")
        self.assertIn("hello", snapshot["output"])
        self.assertEqual(snapshot["result"]["value"], 42)

        def failer(_job):
            raise RuntimeError("boom")

        failed = manager.submit("test.fail", "unit", failer)
        for _ in range(100):
            snapshot = manager.get(failed.id).snapshot()
            if snapshot["status"] != "running":
                break
            time.sleep(0.02)
        self.assertEqual(snapshot["status"], "error")
        self.assertIn("boom", snapshot["error"])


class QQConnectActionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls._prev_data = os.environ.get("COMPANIONBOT_DATA")
        os.environ["COMPANIONBOT_DATA"] = cls._tmp.name
        cls._had_server = "server" in sys.modules
        if not cls._had_server:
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
        try:
            cls.server_mod.JOB.close()
        except Exception:
            pass
        if not cls._had_server:
            sys.modules.pop("server", None)
        if cls._prev_data is None:
            os.environ.pop("COMPANIONBOT_DATA", None)
        else:
            os.environ["COMPANIONBOT_DATA"] = cls._prev_data
        cls._tmp.cleanup()

    def _post_action(self, payload: dict) -> tuple[int, dict]:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/actions",
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "X-Control-Token": self.server_mod.TOKEN,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            with err:
                return err.code, json.loads(err.read().decode("utf-8"))

    def test_qq_connect_and_disconnect_require_confirm(self):
        code1, data1 = self._post_action({"action": "qq.connect", "target": "qq"})
        self.assertEqual(code1, 400)
        self.assertIn("CONNECT", data1["error"]["message"])
        code2, data2 = self._post_action({"action": "qq.disconnect", "target": "qq"})
        self.assertEqual(code2, 400)
        self.assertIn("DISCONNECT", data2["error"]["message"])

    def test_qq_connect_and_disconnect_worker_flow(self):
        services_mock = mock.MagicMock()
        services_mock.port_up.return_value = False
        qq_mock = mock.MagicMock()
        qq_mock.attach.return_value = {"code": 0, "output": "ok"}
        qq_mock.guard.return_value = {"running": False}
        qq_mock.snapshot.return_value = {"snowluma": {"loaded": [{"loggedIn": True, "pid": 4321}]}}
        qq_mock.unload.return_value = {"code": 200, "output": "unloaded"}

        with (
            mock.patch.object(self.server_mod, "SERVICES", services_mock),
            mock.patch.object(self.server_mod, "QQ", qq_mock),
            mock.patch.object(self.server_mod, "_read_gateway", return_value=({}, 0)),
        ):
            code, res = self._post_action({"action": "qq.connect", "target": "qq", "confirm": "CONNECT"})
            self.assertEqual(code, 200)
            job_id = res["job"]["id"]
            for _ in range(100):
                snap = self.server_mod.JOBS.get(job_id).snapshot()
                if snap["status"] != "running":
                    break
                time.sleep(0.02)
            self.assertEqual(snap["status"], "ok")
            self.assertTrue(snap["result"]["connected"])
            services_mock.start.assert_any_call("snowluma", mock.ANY)
            qq_mock.attach.assert_called_once()
            services_mock.start.assert_any_call("guard", mock.ANY)

            code_d, res_d = self._post_action({"action": "qq.disconnect", "target": "qq", "confirm": "DISCONNECT"})
            self.assertEqual(code_d, 200)
            job_d = res_d["job"]["id"]
            for _ in range(100):
                snap_d = self.server_mod.JOBS.get(job_d).snapshot()
                if snap_d["status"] != "running":
                    break
                time.sleep(0.02)
            self.assertEqual(snap_d["status"], "ok")
            self.assertFalse(snap_d["result"]["connected"])
            qq_mock.unload.assert_called_once_with(4321, mock.ANY)

    def test_keepalive_post_without_reading_body_does_not_cause_501(self):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            headers = {
                "Content-Type": "application/json",
                "X-Control-Token": self.server_mod.TOKEN,
            }
            # POST /api/douyin/start does not call _read_body() (and also returns 409 when pet is down).
            # Before the fix, the unread `{}` polluted the next Keep-Alive request into `{}GET` -> HTTP 501.
            with mock.patch.object(self.server_mod, "_pet_health", return_value=None):
                conn.request("POST", "/api/douyin/start", body=b"{}", headers=headers)
                r1 = conn.getresponse()
                r1.read()
                self.assertEqual(r1.status, 409)

                conn.request("GET", "/api/ping", headers=headers)
                r2 = conn.getresponse()
                body2 = json.loads(r2.read().decode("utf-8"))
                self.assertEqual(r2.status, 200)
                self.assertTrue(body2.get("ok"))

            # Also test a 200 POST route that does not read the body (/api/connectors/reload).
            services_mock = mock.MagicMock()
            services_mock.reload_manifest.return_value = {"services": ["pet"]}
            with mock.patch.object(self.server_mod, "SERVICES", services_mock):
                conn.request("POST", "/api/connectors/reload", body=b'{"unused":true}', headers=headers)
                r3 = conn.getresponse()
                r3.read()
                self.assertEqual(r3.status, 200)

                conn.request("GET", "/api/ping", headers=headers)
                r4 = conn.getresponse()
                r4.read()
                self.assertEqual(r4.status, 200)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
