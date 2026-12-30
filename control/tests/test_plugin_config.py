#!/usr/bin/env python3
"""Tests for the panel-side plugin configuration framework."""

import json
import os
import shutil
import unittest
from pathlib import Path
import sys

CONTROL = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(CONTROL))

import plugin_config  # noqa: E402


FIELDS = [
    {"key": "enabled", "type": "boolean", "title": "启用", "default": True},
    {"key": "limit", "type": "integer", "title": "上限", "min": 0, "max": 10, "default": 5},
    {"key": "ratio", "type": "number", "title": "比例", "min": 0, "max": 1, "default": 0.5},
    {"key": "mode", "type": "select", "title": "模式", "options": ["a", "b"], "default": "a"},
    {"key": "tags", "type": "stringlist", "title": "标签", "default": []},
]


class PluginConfigTests(unittest.TestCase):
    def setUp(self):
        # tempfile.mkdtemp exposes an owner-only DACL that this sandbox denies writes under,
        # so build a plain workspace directory instead.
        self.base = Path(__file__).parent / f".tmp-plugin-config-{os.getpid()}"
        shutil.rmtree(self.base, ignore_errors=True)
        self.root = self.base / "root"
        self.root.mkdir(parents=True)
        self.panel_dir = self.base / "manifests"
        self.panel_dir.mkdir()
        self.store = self.base / "store.json"
        self.store.write_text(json.dumps({"keep": 1, "section": {"limit": 3, "stray": "x"}}), "utf-8")
        self.mirror = self.base / "store-2.json"
        self.mirror.write_text(json.dumps({"section": {"limit": 1}}), "utf-8")
        self.manifest = {
            "id": "demo",
            "title": "Demo",
            "store": {"type": "file", "path": str(self.store), "root": "section", "mirror": [str(self.base / "store-*.json")]},
            "fields": FIELDS,
        }
        (self.panel_dir / "demo.plugin-config.json").write_text(json.dumps(self.manifest, ensure_ascii=False), "utf-8")
        self.pc = plugin_config.PluginConfig(self.root, {"dshProfile": "missing"})
        self.pc.panel_manifest_dir = self.panel_dir
        self.pc.backup_dir = self.base / "backups"

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def test_list_projects_values_and_defaults(self):
        data = self.pc.list()
        self.assertEqual(data["broken"], [])
        entry = data["plugins"][0]
        self.assertEqual(entry["id"], "demo")
        self.assertEqual(entry["values"]["limit"], 3)
        self.assertTrue(entry["values"]["enabled"])  # default
        self.assertIn("enabled", entry["defaults"])

    def test_save_merges_root_preserves_unknown_and_mirrors(self):
        result = self.pc.save("demo", {"limit": 7, "mode": "b", "tags": ["x", "y"]})
        self.assertEqual(result["saved"], ["limit", "mode", "tags"])
        self.assertEqual(len(result["written"]), 2)  # store + mirror
        main = json.loads(self.store.read_text("utf-8"))
        self.assertEqual(main["keep"], 1)
        self.assertEqual(main["section"]["stray"], "x")
        self.assertEqual(main["section"]["limit"], 7)
        mirror = json.loads(self.mirror.read_text("utf-8"))
        self.assertEqual(mirror["section"]["limit"], 7)
        self.assertTrue(any(Path(p).is_file() for p in result["backups"]))

    def test_save_rejects_unlisted_field_and_bad_values(self):
        with self.assertRaises(plugin_config.PluginConfigError):
            self.pc.save("demo", {"unknown": 1})
        with self.assertRaises(plugin_config.FieldError):
            self.pc.save("demo", {"limit": 11})
        with self.assertRaises(plugin_config.FieldError):
            self.pc.save("demo", {"mode": "c"})
        with self.assertRaises(plugin_config.FieldError):
            self.pc.save("demo", {"ratio": "abc"})

    def test_broken_manifest_is_reported(self):
        (self.panel_dir / "bad.plugin-config.json").write_text("{}", "utf-8")
        data = self.pc.list()
        self.assertTrue(data["broken"])
        self.assertEqual([item["id"] for item in data["plugins"]], ["demo"])

    def test_template_manifest_is_ignored(self):
        (self.panel_dir / "_template.plugin-config.json").write_text(json.dumps(self.manifest), "utf-8")
        self.assertEqual(len(self.pc.list()["plugins"]), 1)

    def test_store_path_may_use_data_placeholder(self):
        data = self.base / "data"
        (data / "plugins").mkdir(parents=True)
        (data / "plugins" / "demo.json").write_text(json.dumps({"limit": 2}), "utf-8")
        manifest = dict(self.manifest, store={"type": "file", "path": "${data}/plugins/demo.json", "mirror": []})
        (self.panel_dir / "demo.plugin-config.json").write_text(json.dumps(manifest), "utf-8")
        self.pc.layout = plugin_config.Layout(self.root, {}, data=data)
        self.pc.save("demo", {"limit": 4})
        self.assertEqual(json.loads((data / "plugins" / "demo.json").read_text("utf-8"))["limit"], 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
