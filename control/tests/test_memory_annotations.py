#!/usr/bin/env python3
"""Unit, backup, and API tests for memory-graph annotation persistence."""

from __future__ import annotations

import json
import os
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

import memory_annotations  # noqa: E402
from data_admin import DataAdmin  # noqa: E402
from data_backup import DataBackupManager  # noqa: E402
from paths import Layout, workspace_dir_name  # noqa: E402


class MemoryAnnotationsStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.data_dir = self.root / "data"
        self.layout = Layout(self.root, {}, data=self.data_dir)
        self.ann_path = self.layout.path("memory_annotations")

    def test_layout_default_path(self):
        self.assertEqual(self.ann_path, self.data_dir / "memory-annotations.json")

    def test_load_missing_file_returns_empty(self):
        result = memory_annotations.load_annotations(self.ann_path)
        self.assertEqual(result, {"annotations": {}, "corrupted": False})
        self.assertFalse(self.ann_path.exists())

    def test_save_and_load_roundtrip(self):
        payload = {
            "mem-1": {"confirmed": True, "updatedAt": 1700000000000},
            "mem-2": {
                "confirmed": False,
                "correctedText": "更正后的记忆内容",
                "updatedAt": 1700000001234.5,
            },
        }
        saved = memory_annotations.save_annotations(self.ann_path, payload)
        self.assertEqual(saved, payload)
        self.assertTrue(self.ann_path.is_file())

        on_disk = json.loads(self.ann_path.read_text("utf-8"))
        self.assertEqual(on_disk["version"], 1)
        self.assertEqual(on_disk["annotations"], payload)

        loaded = memory_annotations.load_annotations(self.ann_path)
        self.assertFalse(loaded["corrupted"])
        self.assertEqual(loaded["annotations"], payload)

    def test_invalid_inputs_rejected_without_writing_disk(self):
        baseline = {"mem-ok": {"confirmed": True, "updatedAt": 100}}
        memory_annotations.save_annotations(self.ann_path, baseline)
        before_raw = self.ann_path.read_text("utf-8")

        bad_cases = [
            [],
            "not-a-dict",
            None,
            {"": {"confirmed": True}},
            {"   ": {"confirmed": True}},
            {"k" * 129: {"confirmed": True}},
            {"mem-1": "not-a-dict"},
            {"mem-1": {"confirmed": True, "extraField": 1}},
            {"mem-1": {"confirmed": "yes"}},
            {"mem-1": {"confirmed": 1}},
            {"mem-1": {"correctedText": 123}},
            {"mem-1": {"correctedText": "x" * 501}},
            {"mem-1": {"updatedAt": "123"}},
            {"mem-1": {"updatedAt": True}},
            {"mem-1": {"updatedAt": float("nan")}},
            {"mem-1": {"updatedAt": float("inf")}},
        ]
        for case in bad_cases:
            with self.subTest(case=case):
                with self.assertRaises(ValueError):
                    memory_annotations.save_annotations(self.ann_path, case)
                self.assertEqual(self.ann_path.read_text("utf-8"), before_raw)

    def test_limits_count_and_lengths(self):
        # Boundary: key len 128, correctedText len 500 -> accepted
        boundary = {
            "k" * 128: {
                "confirmed": True,
                "correctedText": "a" * 500,
                "updatedAt": 1,
            }
        }
        saved = memory_annotations.save_annotations(self.ann_path, boundary)
        self.assertEqual(saved, boundary)

        # Boundary: 5000 entries -> accepted
        exact_5000 = {f"m-{i}": {"confirmed": True, "updatedAt": i} for i in range(5000)}
        saved_5000 = memory_annotations.save_annotations(self.ann_path, exact_5000)
        self.assertEqual(len(saved_5000), 5000)

        # Over limit: 5001 entries -> rejected without overwriting
        over_5000 = dict(exact_5000)
        over_5000["m-5000"] = {"confirmed": True, "updatedAt": 5000}
        with self.assertRaises(ValueError):
            memory_annotations.save_annotations(self.ann_path, over_5000)
        reloaded = memory_annotations.load_annotations(self.ann_path)
        self.assertEqual(len(reloaded["annotations"]), 5000)

    def test_corrupted_json_file_backed_up_not_silently_overwritten(self):
        self.ann_path.parent.mkdir(parents=True, exist_ok=True)
        corrupt_text = "{broken json!!!"
        self.ann_path.write_text(corrupt_text, encoding="utf-8")

        result = memory_annotations.load_annotations(self.ann_path)
        self.assertTrue(result["corrupted"])
        self.assertEqual(result["annotations"], {})
        backup_path = Path(result["corruptBackup"])
        self.assertTrue(backup_path.is_file())
        self.assertEqual(backup_path.read_text("utf-8"), corrupt_text)
        self.assertFalse(self.ann_path.exists())

    def test_corrupted_schema_file_backed_up(self):
        self.ann_path.parent.mkdir(parents=True, exist_ok=True)
        bad_schema = json.dumps({"version": 1, "annotations": ["bad"]})
        self.ann_path.write_text(bad_schema, encoding="utf-8")

        result = memory_annotations.load_annotations(self.ann_path)
        self.assertTrue(result["corrupted"])
        self.assertEqual(result["annotations"], {})
        backup_path = Path(result["corruptBackup"])
        self.assertTrue(backup_path.is_file())
        self.assertEqual(backup_path.read_text("utf-8"), bad_schema)

    def test_save_backs_up_existing_corrupt_file_before_writing(self):
        self.ann_path.parent.mkdir(parents=True, exist_ok=True)
        self.ann_path.write_text("not-json", encoding="utf-8")

        memory_annotations.save_annotations(self.ann_path, {"m1": {"confirmed": True, "updatedAt": 1}})
        backups = list(self.ann_path.parent.glob("memory-annotations.json.corrupt.*.bak"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text("utf-8"), "not-json")
        self.assertEqual(
            memory_annotations.load_annotations(self.ann_path)["annotations"],
            {"m1": {"confirmed": True, "updatedAt": 1}},
        )


class MemoryAnnotationsBackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.data_dir = self.root / "data"
        self.dsh_home = self.root / "fake_home" / ".dsh"
        self.layout = Layout(self.root, {}, data=self.data_dir)
        self.admin = DataAdmin(self.root, {}, layout=self.layout)
        self.admin.fish_dir = self.dsh_home / "fish-memory"
        self.admin.fish_config = self.dsh_home / "fish-memory-config.json"
        self.admin.dsh_session_dir = self.dsh_home / "storages" / "session_projcache" / "sessions"
        self.admin.workspace_dir.mkdir(parents=True, exist_ok=True)
        self.admin.pet_dir.mkdir(parents=True, exist_ok=True)
        self.admin.backup_root.mkdir(parents=True, exist_ok=True)
        self.mgr = DataBackupManager(self.admin)
        self.ws_key = workspace_dir_name(str(self.admin.workspace_dir.resolve()))

        ws_mem = self.admin.fish_dir / f"ws_{self.ws_key}.json"
        ws_mem.parent.mkdir(parents=True, exist_ok=True)
        ws_mem.write_text(
            json.dumps({"version": 1, "memories": [{"id": "m1", "text": "tea"}]}, ensure_ascii=False),
            encoding="utf-8",
        )

    def test_memory_scope_backup_and_restore_annotations(self):
        ann_path = self.layout.path("memory_annotations")
        original = {"m1": {"confirmed": True, "correctedText": "green tea", "updatedAt": 1000}}
        memory_annotations.save_annotations(ann_path, original)

        entry = self.mgr.create_backup(scopes=["memory"], kind="manual", note="with annotations")
        self.assertIn("memory-annotations.json", entry["files"])

        # Mutate annotations after backup
        memory_annotations.save_annotations(ann_path, {"m2": {"confirmed": False, "updatedAt": 2000}})

        res = self.mgr.restore_backup(entry["id"], scopes=["memory"], auto_backup=False)
        self.assertTrue(res["restored"]["memory"]["annotationsRestored"])
        loaded = memory_annotations.load_annotations(ann_path)
        self.assertEqual(loaded["annotations"], original)

    def test_restore_old_backup_without_annotations_succeeds(self):
        ann_path = self.layout.path("memory_annotations")
        # Create backup before any memory-annotations.json exists
        entry = self.mgr.create_backup(scopes=["memory"], kind="manual", note="legacy no annotations")
        self.assertNotIn("memory-annotations.json", entry["files"])

        # Create annotations later, then restore the old backup -> must not error
        later = {"m1": {"confirmed": True, "updatedAt": 3000}}
        memory_annotations.save_annotations(ann_path, later)

        res = self.mgr.restore_backup(entry["id"], scopes=["memory"], auto_backup=False)
        self.assertFalse(res["restored"]["memory"]["annotationsRestored"])
        self.assertEqual(memory_annotations.load_annotations(ann_path)["annotations"], later)


class MemoryAnnotationsApiTests(unittest.TestCase):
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
        self.layout = Layout(self.root, {}, data=self.data_dir)
        self._patch_layout = mock.patch.object(self.server_mod, "LAYOUT", self.layout)
        self._patch_log = mock.patch.object(self.server_mod, "log", lambda _msg: None)
        self._patch_layout.start()
        self._patch_log.start()
        self.addCleanup(self._patch_log.stop)
        self.addCleanup(self._patch_layout.stop)

    def _req(self, method: str, path: str, body=None, token: str | None = None):
        url = f"http://127.0.0.1:{self.port}{path}"
        headers = {}
        if token is not None:
            headers["X-Control-Token"] = token
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json; charset=utf-8"
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", "replace")
            try:
                parsed = json.loads(raw)
            except ValueError:
                parsed = {"raw": raw}
            return err.code, parsed

    def test_requires_auth_token(self):
        status, _ = self._req("GET", "/api/data/memory/annotations", token=None)
        self.assertEqual(status, 401)
        status, _ = self._req("POST", "/api/data/memory/annotations", body={"annotations": {}}, token=None)
        self.assertEqual(status, 401)

    def test_get_post_roundtrip_and_validation(self):
        tok = self.server_mod.TOKEN

        status, data = self._req("GET", "/api/data/memory/annotations", token=tok)
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "annotations": {}})

        sample = {
            "m-1": {"confirmed": True, "correctedText": "修正内容", "updatedAt": 1700000000000},
        }
        status, data = self._req("POST", "/api/data/memory/annotations", body={"annotations": sample}, token=tok)
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "annotations": sample})

        status, data = self._req("GET", "/api/data/memory/annotations", token=tok)
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "annotations": sample})

        # Missing annotations field -> 400 and disk unchanged
        status, _ = self._req("POST", "/api/data/memory/annotations", body={}, token=tok)
        self.assertEqual(status, 400)

        # Invalid field -> 400 and disk unchanged
        status, _ = self._req(
            "POST",
            "/api/data/memory/annotations",
            body={"annotations": {"m-2": {"unknown": 1}}},
            token=tok,
        )
        self.assertEqual(status, 400)

        status, data = self._req("GET", "/api/data/memory/annotations", token=tok)
        self.assertEqual(status, 200)
        self.assertEqual(data["annotations"], sample)

    def test_get_reports_corrupted_file(self):
        tok = self.server_mod.TOKEN
        ann_path = self.layout.path("memory_annotations")
        ann_path.parent.mkdir(parents=True, exist_ok=True)
        ann_path.write_text("{corrupt", encoding="utf-8")

        status, data = self._req("GET", "/api/data/memory/annotations", token=tok)
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["annotations"], {})
        self.assertTrue(data.get("corrupted"))
        self.assertTrue(Path(data["corruptBackup"]).is_file())


if __name__ == "__main__":
    unittest.main()
