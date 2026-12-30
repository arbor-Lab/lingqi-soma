#!/usr/bin/env python3
"""The connector manifest is the panel's only source of truth about services.

The acceptance criterion for this refactor: adding or removing a connector must not
require editing anything under `control/`. These tests add a connector purely by
writing `connector.json` and check that the panel picks it up.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import connector_manifest  # noqa: E402
from services import ServiceError, Services  # noqa: E402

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
    "node": "node.exe",
    "dshProfile": "companion",
}


class ConnectorManifestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.services = Services(self.root, BASE_CONFIG)

    def tearDown(self):
        self.tmp.cleanup()

    def _manifest(self) -> dict:
        return connector_manifest.load_manifest(self.services.layout)

    def _write(self, data: dict) -> None:
        connector_manifest.save_manifest(self.services.layout, data)

    def test_first_run_writes_the_manifest(self):
        path = connector_manifest.manifest_path(self.services.layout)
        self.assertTrue(path.is_file())
        payload = json.loads(path.read_text("utf-8"))
        self.assertEqual(payload["version"], 1)
        self.assertTrue(payload["services"])

    def test_order_comes_from_the_file(self):
        ids = [item["id"] for item in connector_manifest.entries(self._manifest())]
        self.assertEqual(ids[:3], ["breeze", "speaker", "pet"])
        self.assertEqual(self.services.order, ids)

    def test_definition_is_built_from_the_entry(self):
        pet = self.services._definition("pet")
        self.assertEqual(pet["ports"], [6710, 1120])
        # Markers are formatted with the profile name and the GUI port, not hard-coded.
        self.assertIn("companion", pet["markers"])
        self.assertIn("1120", pet["markers"])
        self.assertEqual(pet["group"], "core")
        self.assertTrue(pet["enabled"])

    def test_links_and_notes_are_formatted(self):
        snowluma = self.services._definition("snowluma")
        self.assertEqual(snowluma["links"][0]["url"], "http://127.0.0.1:5099/")
        note = self.services._format(snowluma["entry"]["degradedNote"])
        self.assertIn("3000", note)

    def test_a_new_connector_needs_no_code_change(self):
        # Only connector.json changes: a service the panel has never heard of.
        data = self._manifest()
        data["services"].append({
            "id": "demo",
            "name": "演示连接器",
            "subtitle": "只写在 connector.json 里",
            "ports": [{"key": "demo", "default": 65530}],
            "markers": ["demo-agent.exe"],
            "health": {"kind": "port"},
            "stateRule": "first-port",
            "start": {"kind": "python", "script": "demo/agent.py"},
            "ready": {"seconds": 5, "kind": "port"},
            "logs": {"out": "demo.out.log", "err": "demo.err.log"},
        })
        self._write(data)
        services = Services(self.root, BASE_CONFIG)
        ids = [item["id"] for item in services.status_all()]
        self.assertIn("demo", ids)
        status = services.status("demo")
        self.assertEqual(status["name"], "演示连接器")
        self.assertEqual(status["state"], "down")
        self.assertTrue(status["canStart"])
        cmd, _cwd = services._cmd_for("demo")
        self.assertEqual(Path(cmd[1]).name, "agent.py")

    def test_disabled_connector_is_listed_but_not_controllable(self):
        data = self._manifest()
        for entry in data["services"]:
            if entry["id"] == "stardew_mcp":
                entry["enabled"] = False
        self._write(data)
        services = Services(self.root, BASE_CONFIG)
        status = services.status("stardew_mcp")
        self.assertFalse(status["enabled"])
        self.assertFalse(status["canStart"])
        self.assertFalse(status["canStop"])
        self.assertIn("停用", status["note"])
        with self.assertRaises(ServiceError):
            services.start("stardew_mcp")

    def test_disable_drops_it_from_the_core_group(self):
        data = self._manifest()
        for entry in data["services"]:
            if entry["id"] == "breeze":
                entry["enabled"] = False
        self._write(data)
        services = Services(self.root, BASE_CONFIG)
        self.assertNotIn("breeze", services._group("core"))
        self.assertIn("pet", services._group("core"))

    def test_unknown_service_is_rejected(self):
        with self.assertRaises(ServiceError):
            self.services.status("nope")
        with self.assertRaises(ServiceError):
            self.services.start("nope")

    def test_reload_picks_up_edits(self):
        data = self._manifest()
        data["services"][0]["name"] = "Breeze TTS（改名）"
        self._write(data)
        self.services.reload_manifest()
        self.assertEqual(self.services.status("breeze")["name"], "Breeze TTS（改名）")

    def test_requires_gate(self):
        data = self._manifest()
        for entry in data["services"]:
            if entry["id"] == "guard":
                entry["requires"] = ["snowluma"]
        self._write(data)
        services = Services(self.root, BASE_CONFIG)
        guard = services._definition("guard")
        self.assertEqual(guard["requires"], ["snowluma"])

    def test_relative_cwd_resolves_against_root(self):
        control_dir = self.root / "control"
        control_dir.mkdir(parents=True, exist_ok=True)
        prev = Path.cwd()
        os.chdir(control_dir)
        try:
            _cmd, cwd = self.services._cmd_for("snowluma")
        finally:
            os.chdir(prev)
        self.assertTrue(cwd.is_absolute())
        self.assertEqual(cwd, self.root / "qq" / "SnowLuma")
        with self.assertRaises(ServiceError) as ctx:
            self.services._spawn(["node.exe", "index.mjs"], cwd, "out.log", "err.log")
        self.assertIn("工作目录不存在", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
