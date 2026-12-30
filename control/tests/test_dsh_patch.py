#!/usr/bin/env python3
"""Tests for control/dsh_patch.py: the machine-specific DSH overlay."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import dsh_patch  # noqa: E402
import paths  # noqa: E402


class OverlayTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.root = self.tmp / "app"
        (self.root / dsh_patch.STARDEW_SERVER / "build").mkdir(parents=True)
        (self.root / dsh_patch.STARDEW_SERVER / "build" / "index.js").write_text("// stub\n", "utf-8")
        self.env = {"APPDATA": str(self.tmp / "roaming"), "USERPROFILE": str(self.tmp / "home")}
        self.config = {
            "node": r"C:\node\node.exe",
            "gameDir": r"E:\games\Stardew Valley",
            "dshProfile": "companion",
            "dshCommand": "dsh-test-stub.cmd",
        }
        self.layout = paths.Layout(self.root, self.config, data=self.tmp / "data", env=self.env)

    def test_overlay_is_a_patch_list_with_one_insert(self):
        overlay = dsh_patch.build_overlay(self.root, self.config, self.layout)
        self.assertIsInstance(overlay, list)
        self.assertEqual(list(overlay[0]), ["insert"])
        entry = overlay[0]["insert"][0]
        self.assertEqual(entry["id"], "mcp-stardew")
        self.assertEqual(entry["name"], dsh_patch.DSH_MCP_CLIENT)
        self.assertEqual(entry["config"]["command"], r"C:\node\node.exe")
        self.assertTrue(entry["config"]["args"][0].endswith("index.js"))
        self.assertTrue(entry["config"]["args"][0].startswith(str(self.root)))
        self.assertEqual(
            entry["config"]["env"]["STARDEW_BRIDGE_PATH"],
            str(Path(r"E:\games\Stardew Valley") / "Mods" / "StardewMCPBridge" / "bridge_data.json"),
        )
        self.assertFalse(entry["config"]["failOnStartupError"])

    def test_no_machine_paths_when_defaults_are_used(self):
        layout = paths.Layout(self.root, {"node": "node"}, data=self.tmp / "data", env=dict(self.env, ProgramFilesx86="x", **{"ProgramFiles(x86)": str(self.tmp / "pf")}))
        entry = dsh_patch.build_overlay(self.root, {"node": "node"}, layout)[0]["insert"][0]
        self.assertEqual(entry["config"]["command"], "node")
        self.assertIn(str(self.tmp / "pf"), entry["config"]["env"]["STARDEW_ACTION_DIR"])

    def test_missing_server_build_yields_no_stardew_entry(self):
        (self.root / dsh_patch.STARDEW_SERVER / "build" / "index.js").unlink()
        self.assertEqual(dsh_patch.build_overlay(self.root, self.config, self.layout), [])

    def test_written_file_is_json_and_lives_in_the_data_dir(self):
        out = dsh_patch.default_output(self.layout)
        dsh_patch.write_overlay(dsh_patch.build_overlay(self.root, self.config, self.layout), out)
        self.assertEqual(out, self.tmp / "data" / "dsh" / "patch.json")
        loaded = json.loads(out.read_text("utf-8"))
        self.assertEqual([e["id"] for e in dsh_patch.overlay_entries(loaded)], ["mcp-stardew"])

    def test_entries_flatten_only_inserts(self):
        self.assertEqual(dsh_patch.overlay_entries([{"id": "x", "config": {}}, {"insert": [{"id": "a"}]}, "junk"]), [{"id": "a"}])
        self.assertEqual(dsh_patch.overlay_entries({"insert": []}), [])

    def test_check_reports_a_missing_entry(self):
        patch = self.tmp / "patch.json"
        dsh_patch.write_overlay(dsh_patch.build_overlay(self.root, self.config, self.layout), patch)

        class _Proc:
            returncode = 0
            stdout = b"- id: other\n"
            stderr = b""

        original = dsh_patch.subprocess.run
        dsh_patch.subprocess.run = lambda *a, **k: _Proc()
        try:
            ok, message = dsh_patch.check_with_dsh("dsh.cmd", "companion", patch)
        finally:
            dsh_patch.subprocess.run = original
        self.assertFalse(ok)
        self.assertIn("mcp-stardew", message)


if __name__ == "__main__":
    unittest.main(verbosity=2)
