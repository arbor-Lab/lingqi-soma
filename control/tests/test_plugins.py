#!/usr/bin/env python3
"""Unit tests for the local plugin/mod inventory and Stardew folder toggling."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

from plugin_status import PluginScanner  # noqa: E402


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


class PluginScannerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "root"
        self.game = Path(self.temp.name) / "game"
        self.profile = Path(self.temp.name) / "profile"
        self.root.mkdir(parents=True)
        self.game.mkdir(parents=True)
        self.profile.mkdir(parents=True)

        write_json(self.root / "dsh-plugins" / "dsh-relationship" / "package.json", {
            "name": "dsh-relationship", "version": "1.2.3", "description": "Demo local plugin",
        })
        write_json(self.root / "pet" / "relationship.json", {
            "score": 40, "mood": "calm", "updatedAt": "2026-11-25T07:38:46.744Z",
        })
        write_json(self.profile / "package.json", {
            "name": "profile-test",
            "dependencies": {
                "dsh-relationship": "link:local",
                "dsh-extra": "1.0.0",
            },
            "dsh": {"profile": {"bundles": ["dsh-relationship", "dsh-extra"]}},
        })
        write_json(self.profile / "node_modules" / "dsh-extra" / "package.json", {
            "name": "dsh-extra", "version": "1.0.0", "description": "Profile plugin",
        })
        write_json(self.root / "qq" / "SnowLuma" / "package.json", {
            "name": "@snowluma/runtime", "version": "2.3.4",
        })
        write_json(self.game / "Mods" / "EnabledMod" / "manifest.json", {
            "Name": "Enabled Mod", "Author": "Test", "Version": "1.0.0",
            "UniqueID": "Test.Enabled", "Description": "Enabled",
        })
        write_json(self.root / "mods_disabled" / "DisabledMod" / "manifest.json", {
            "Name": "Disabled Mod", "Author": "Test", "Version": "0.9.0",
            "UniqueID": "Test.Disabled", "Description": "Disabled",
        })
        self.cfg = {
            "root": str(self.root),
            "gameDir": str(self.game),
            "dshProfile": "test",
            "dshProfileDir": str(self.profile),
        }
        self.scanner = PluginScanner(self.root, self.cfg)

    def tearDown(self):
        self.temp.cleanup()

    def test_scan_categories(self):
        data = self.scanner.scan()
        self.assertEqual(data["counts"]["bot"], 2)
        self.assertEqual(data["counts"]["botEnabled"], 2)
        self.assertEqual(data["counts"]["qq"], 1)
        self.assertEqual(data["counts"]["stardew"], 2)
        self.assertEqual(data["counts"]["stardewEnabled"], 1)
        self.assertEqual(data["counts"]["stardewDisabled"], 1)
        names = {item["name"] for item in data["bot"]}
        self.assertEqual(names, {"dsh-relationship", "dsh-extra"})
        affection = next(item for item in data["bot"] if item["name"] == "dsh-relationship")
        self.assertEqual(affection["detail"]["score"], 40)
        mods = {item["folder"]: item for item in data["stardew"]}
        self.assertTrue(mods["EnabledMod"]["enabled"])
        self.assertFalse(mods["DisabledMod"]["enabled"])

    def test_toggle_moves_folder_both_ways(self):
        result = self.scanner.toggle_stardew("EnabledMod", False)
        self.assertFalse(result["enabled"])
        self.assertFalse((self.game / "Mods" / "EnabledMod").exists())
        self.assertTrue((self.root / "mods_disabled" / "EnabledMod" / "manifest.json").is_file())
        result = self.scanner.toggle_stardew("EnabledMod", True)
        self.assertTrue(result["enabled"])
        self.assertTrue((self.game / "Mods" / "EnabledMod" / "manifest.json").is_file())
        self.assertFalse((self.root / "mods_disabled" / "EnabledMod").exists())

    def test_toggle_rejects_traversal(self):
        with self.assertRaises(ValueError):
            self.scanner.toggle_stardew("../escape", False)
        with self.assertRaises(ValueError):
            self.scanner.toggle_stardew("nope", False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
