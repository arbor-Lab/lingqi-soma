#!/usr/bin/env python3
"""Tests for the 6-item UX & core improvements."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import douyin_status  # noqa: E402
import logs_api  # noqa: E402
from settings_store import Store, ValidationError  # noqa: E402


class MultiPersonaStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store(self.root, {"ports": {"pet": 6710}})

    def tearDown(self):
        self.tmp.cleanup()

    def test_auto_migrates_legacy_persona_txt(self):
        (self.root / "persona.txt").write_text("原有的人设正文\n第二行\n", encoding="utf-8")
        res = self.store.list_personas()
        self.assertEqual(res["activeId"], "default")
        self.assertEqual(res["activeName"], "默认人格")
        self.assertEqual(len(res["items"]), 1)
        self.assertIn("原有的人设正文", res["items"][0]["compiled"])
        self.assertTrue((self.root / "personas.json").is_file())

    def test_create_update_activate_duplicate_delete_and_validation(self):
        with self.assertRaises(ValidationError):
            self.store.create_persona({"name": "", "core": "性格"})
        with self.assertRaises(ValidationError):
            self.store.create_persona({"name": "小栖", "core": "   "})

        created_a = self.store.create_persona({
            "name": "小栖",
            "tagline": "嘴硬心软",
            "core": "表面毒舌但很关心人。",
            "style": "短句打字",
            "examples": "- 你吃饭了没\n- 少熬夜",
        })
        self.assertTrue(created_a["isActive"])
        aid = created_a["item"]["id"]
        compiled_a = (self.root / "persona.txt").read_text("utf-8")
        self.assertIn("我是小栖。", compiled_a)
        self.assertIn("表面毒舌但很关心人。", compiled_a)
        self.assertIn("短句打字", compiled_a)
        self.assertNotIn("# 小栖", compiled_a)
        self.assertNotIn("## 说话风格与口癖", compiled_a)
        self.assertEqual(
            (self.root / "persona_examples.txt").read_text("utf-8"),
            "你吃饭了没\n少熬夜\n",
        )

        created_b = self.store.create_persona({
            "name": "林晚",
            "core": "安静温柔的夜猫子。",
        })
        self.assertFalse(created_b["isActive"])
        bid = created_b["item"]["id"]
        # Activating B updates persona.txt, removes stale persona_examples.txt, and backs up A
        act = self.store.activate_persona(bid)
        self.assertEqual(act["activeId"], bid)
        self.assertIn("林晚", (self.root / "persona.txt").read_text("utf-8"))
        self.assertFalse((self.root / "persona_examples.txt").exists())
        self.assertTrue(act["backup"])

        # Cannot delete active persona
        with self.assertRaises(ValidationError):
            self.store.delete_persona(bid)

        # Duplicate and delete
        dup = self.store.duplicate_persona(aid)
        self.assertIn("副本", dup["item"]["name"])
        after_del = self.store.delete_persona(dup["item"]["id"])
        self.assertEqual(len(after_del["items"]), 2)

        # Update active card merges legacy address into background and syncs persona.txt
        upd = self.store.update_persona(bid, {
            "name": "林晚·改",
            "tagline": "熬夜搭档",
            "core": "更加温柔耐心。",
            "address": "叫他阿明",
            "background": "认识两年了。",
            "examples": "早点睡吧",
        })
        self.assertTrue(upd["isActive"])
        txt = (self.root / "persona.txt").read_text("utf-8")
        self.assertIn("我是林晚·改。", txt)
        self.assertIn("叫他阿明\n\n认识两年了。", txt)
        self.assertNotIn("## 称呼与自称", txt)
        self.assertEqual((self.root / "persona_examples.txt").read_text("utf-8"), "早点睡吧\n")


class LogsAndDouyinTests(unittest.TestCase):
    def test_thoughts_log_source_registered_and_tailed(self):
        sources = [s["id"] for s in logs_api.list_sources()]
        self.assertIn("thoughts", sources)
        with tempfile.TemporaryDirectory() as tmp:
            log_file = Path(tmp) / "thoughts.log"
            log_file.write_text("[抖音巡航] 这只猫好可爱\n", encoding="utf-8")
            res = logs_api.tail(tmp, "thoughts", 10)
            self.assertTrue(res["exists"])
            self.assertEqual(res["lines"], ["[抖音巡航] 这只猫好可爱"])

    def test_douyin_autonomy_thoughts_setting(self):
        self.assertTrue(douyin_status.DEFAULTS.get("autonomyThoughts"))
        clean = douyin_status._validate({"autonomyThoughts": False})
        self.assertEqual(clean["autonomyThoughts"], False)
        with self.assertRaises(ValueError):
            douyin_status._validate({"autonomyThoughts": "yes"})


class OverviewAlertsTests(unittest.TestCase):
    def test_standby_converges_alerts_when_core_is_down(self):
        import server

        with (
            mock.patch.object(server, "_read_gateway", return_value=({"voice_enabled": True, "master_uins": ["10001"], "bot_uins": ["20002"]}, 0)),
            mock.patch.object(server.SERVICES, "status_all", return_value=[{"id": "pet", "name": "陪玩核心", "state": "down", "external": False}]),
            mock.patch.object(server, "_pet_health", return_value=None),
            mock.patch.object(server, "_pet_state", return_value=None),
            mock.patch.object(server, "_qq_snapshot", return_value={"snowluma": {"up": False, "loaded": []}, "onebot": {"up": False}, "guard": {"running": False}, "consistency": {"ok": True, "warnings": []}}),
            mock.patch.object(server, "_stardew_snapshot", return_value={}),
            mock.patch.object(server.SERVICES, "gpu", return_value=None),
            mock.patch.object(server.STORE, "read_persona", return_value={"text": "人设", "length": 2, "mtimeNs": 1}),
            mock.patch.object(server.STORE, "list_personas", return_value={"activeId": "default", "activeName": "默认", "items": [{"id": "default"}]}),
            mock.patch.object(server.PLUGINS, "scan", return_value={"bot": []}),
            mock.patch.object(server.plugin_status, "ollama_snapshot", return_value={}),
            mock.patch.object(server.vision_config, "snapshot", return_value={}),
            mock.patch.object(server.stickers_admin, "summary", return_value={}),
            mock.patch.object(server.PLUGIN_CFG, "list", return_value={"plugins": []}),
            mock.patch.object(server.model_config, "view", return_value={"configured": True, "keySet": True, "provider": "p", "model": "m", "kindLabel": "K"}),
        ):
            ov = server.build_overview()
        titles = [a["title"] for a in ov["alerts"]]
        self.assertIn("陪玩核心处于待机状态", titles)
        self.assertNotIn("发声桥未运行", titles)
        self.assertNotIn("Breeze 未运行", titles)
        standby = next(a for a in ov["alerts"] if a.get("kind") == "core_standby")
        self.assertEqual(standby["level"], "info")
        self.assertEqual(standby["action"], "core-start")

    def test_voice_alerts_appear_when_core_is_up_and_voice_subservices_down(self):
        import server

        with (
            mock.patch.object(server, "_read_gateway", return_value=({"voice_enabled": True, "master_uins": ["10001"], "bot_uins": ["20002"]}, 0)),
            mock.patch.object(server.SERVICES, "status_all", return_value=[{"id": "pet", "name": "陪玩核心", "state": "up", "external": False}, {"id": "speaker", "state": "down", "external": False}, {"id": "breeze", "state": "down", "external": False}]),
            mock.patch.object(server, "_pet_health", return_value={"status": "ok", "model": {"provider": "p", "model": "m"}, "voice": {"enabled": True, "speakerUp": False, "breezeUp": False, "pluginReady": True}}),
            mock.patch.object(server, "_pet_state", return_value={}),
            mock.patch.object(server, "_qq_snapshot", return_value={"snowluma": {"up": False, "loaded": []}, "onebot": {"up": False}, "guard": {"running": False}, "consistency": {"ok": True, "warnings": []}}),
            mock.patch.object(server, "_stardew_snapshot", return_value={}),
            mock.patch.object(server.SERVICES, "gpu", return_value=None),
            mock.patch.object(server.STORE, "read_persona", return_value={"text": "人设", "length": 2, "mtimeNs": 1}),
            mock.patch.object(server.STORE, "list_personas", return_value={"activeId": "default", "activeName": "默认", "items": [{"id": "default"}]}),
            mock.patch.object(server.PLUGINS, "scan", return_value={"bot": []}),
            mock.patch.object(server.plugin_status, "ollama_snapshot", return_value={}),
            mock.patch.object(server.vision_config, "snapshot", return_value={}),
            mock.patch.object(server.stickers_admin, "summary", return_value={}),
            mock.patch.object(server.PLUGIN_CFG, "list", return_value={"plugins": []}),
            mock.patch.object(server.model_config, "view", return_value={"configured": True, "keySet": True, "provider": "p", "model": "m", "kindLabel": "K"}),
        ):
            ov = server.build_overview()
        titles = [a["title"] for a in ov["alerts"]]
        self.assertIn("发声桥未运行", titles)
        self.assertIn("Breeze 未运行", titles)
        self.assertNotIn("陪玩核心处于待机状态", titles)


if __name__ == "__main__":
    unittest.main()
