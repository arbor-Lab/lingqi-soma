#!/usr/bin/env python3
"""Unit tests for the CompanionBot modular architecture Phase 1 modules."""

from __future__ import annotations

import base64
import json
import sys
import tempfile
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import connector_manifest  # noqa: E402
import douyin_status  # noqa: E402
import extensions_registry  # noqa: E402
import plugin_status  # noqa: E402
import providers_config  # noqa: E402
import stickers_admin  # noqa: E402
from data_admin import DataAdmin  # noqa: E402
from paths import Layout  # noqa: E402
from services import Services  # noqa: E402

TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


class ModularArchTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "program"
        self.data = Path(self._tmp.name) / "data"
        self.root.mkdir(parents=True)
        self.data.mkdir(parents=True)
        (self.root / "control").mkdir()
        self.layout = Layout(self.root, data=self.data)
        self.config = {
            "ports": {"breeze": 8080, "speaker": 8090, "pet": 6710, "petGui": 1120},
            "python": sys.executable,
            "powershell": "powershell.exe",
        }

    def tearDown(self):
        self._tmp.cleanup()

    # ------------------------------------------------- extensions_registry
    def test_extensions_separation_favorites_and_widget_binding(self):
        plugins_snap = {
            "bot": [
                {"name": "dsh-pet", "title": "陪玩核心", "version": "1.0", "enabled": True},
                {"name": "dsh-voice", "title": "发声模块", "version": "1.0", "enabled": True},
                {"name": "dsh-local-router", "title": "本地路由", "version": "1.0", "enabled": True},
                {"name": "dsh-connector-qq", "title": "QQ 插件", "version": "1.0", "enabled": True},
                {"name": "dsh-relationship", "title": "好感系统", "version": "1.0", "enabled": True},
                {"name": "dsh-fish-memory", "title": "长期记忆", "version": "1.0", "enabled": True},
            ]
        }
        snap = extensions_registry.snapshot_extensions(self.layout, plugins_snap)
        core_ids = {p["name"] for p in snap["corePlugins"] if p.get("role") == "core"}
        bundled_ids = {p["name"] for p in snap["corePlugins"] if p.get("role") == "bundled"}
        self.assertEqual(core_ids, {"dsh-pet", "dsh-voice", "dsh-local-router"})
        self.assertEqual(bundled_ids, {"dsh-connector-qq"})
        ext_ids = {e["id"] for e in snap["extensions"]}
        self.assertIn("ext-qq", ext_ids)
        self.assertIn("ext-relationship", ext_ids)
        self.assertNotIn("dsh-connector-qq", ext_ids)
        self.assertNotIn("dsh-pet", ext_ids)

        # Relationship widget is available while ext-relationship is enabled
        avail = {w["id"] for w in extensions_registry.available_widgets(self.layout, plugins_snap)}
        self.assertIn("ext-relationship:card", avail)
        dash = extensions_registry.get_dashboard(self.layout, plugins_snap)
        self.assertIn("ext-relationship:card", {w["id"] for w in dash["widgets"]})

        # Disabling ext-relationship removes ext-relationship:card from available & dashboard
        extensions_registry.toggle_extension(self.layout, "ext-relationship", False, plugins_snap)
        avail_after = {w["id"] for w in extensions_registry.available_widgets(self.layout, plugins_snap)}
        self.assertNotIn("ext-relationship:card", avail_after)
        dash_after = extensions_registry.get_dashboard(self.layout, plugins_snap)
        self.assertNotIn("ext-relationship:card", {w["id"] for w in dash_after["widgets"]})

        # Re-enabling restores availability
        extensions_registry.toggle_extension(self.layout, "ext-relationship", True, plugins_snap)
        self.assertIn("ext-relationship:card", {w["id"] for w in extensions_registry.available_widgets(self.layout, plugins_snap)})

        # UI prefs: favorites + custom aliases
        prefs = extensions_registry.save_ui_prefs(
            self.layout,
            {"favorites": ["ext-stickers", "ext-qq"], "aliases": {"ext-stickers": "表情包仓"}},
        )
        self.assertEqual(prefs["favorites"], ["ext-stickers", "ext-qq"])
        self.assertEqual(prefs["aliases"]["ext-stickers"], "表情包仓")
        snap2 = extensions_registry.snapshot_extensions(self.layout, plugins_snap)
        st_ext = next(e for e in snap2["extensions"] if e["id"] == "ext-stickers")
        self.assertEqual(st_ext["displayName"], "表情包仓")
        self.assertTrue(st_ext["favorite"])

        # Dashboard save + invalid reject + reset
        saved_dash = extensions_registry.save_dashboard(
            self.layout,
            [{"id": "processes", "span": 2}, {"id": "core-status", "span": 1}],
            plugins_snap,
        )
        self.assertEqual([w["id"] for w in saved_dash["widgets"]], ["processes", "core-status"])
        filtered = extensions_registry.save_dashboard(
            self.layout,
            [{"id": "no-such-widget"}, {"id": "core-status"}],
            plugins_snap,
        )
        self.assertEqual([w["id"] for w in filtered["widgets"]], ["core-status"])
        with self.assertRaises(ValueError):
            extensions_registry.save_dashboard(self.layout, "not-a-list", plugins_snap)
        reset_dash = extensions_registry.reset_dashboard(self.layout, plugins_snap)
        self.assertEqual(reset_dash["widgets"][0]["id"], "core-status")

    # ------------------------------------------ providers_config & services
    def test_ollama_upgrade_and_custom_provider_launcher_sync(self):
        manifest = connector_manifest.load_manifest(self.layout)
        ollama = next(s for s in manifest["services"] if s["id"] == "ollama")
        self.assertFalse(ollama.get("external", False))
        self.assertEqual((ollama.get("start") or {}).get("kind"), "exe")

        svc = Services(self.root, self.config, layout=self.layout)
        res = providers_config.save_voice_provider(
            self.layout,
            svc,
            {
                "id": "sovits-test",
                "name": "GPT-SoVITS 本地",
                "protocol": "gpt-sovits",
                "baseUrl": "http://127.0.0.1:19880",
                "defaultVoice": "ref.wav",
                "apiKey": "secret-tts-token",
                "launcher": {
                    "enabled": True,
                    "command": f'"{sys.executable}" -m http.server 19880',
                    "port": 19880,
                    "healthPath": "/",
                },
            },
        )
        self.assertEqual(res["activeId"], "sovits-test")
        # Secret goes into secrets.json, not inline in voice_providers.json
        vp_raw = (self.data / "voice_providers.json").read_text("utf-8")
        self.assertNotIn("secret-tts-token", vp_raw)
        secrets = json.loads((self.data / "secrets.json").read_text("utf-8"))
        self.assertEqual(secrets["VOICE_PROVIDER_KEY_SOVITS-TEST"], "secret-tts-token")
        # Connector manifest & Services catalog include custom service
        self.assertIn("voice_sovits-test", svc.catalog)
        cmd, _meta = svc._cmd_for("voice_sovits-test")
        self.assertIn("http.server", cmd)

        # Delete custom provider removes service entry cleanly
        after = providers_config.delete_voice_provider(self.layout, svc, "sovits-test")
        self.assertEqual(after["activeId"], "breeze-local")
        self.assertNotIn("voice_sovits-test", svc.catalog)

        # Local runtime provider sync
        r_res = providers_config.save_runtime_provider(
            self.layout,
            svc,
            {
                "id": "lmstudio",
                "name": "LM Studio",
                "protocol": "openai-compatible",
                "baseUrl": "http://127.0.0.1:1234/v1",
                "model": "qwen2.5-vl",
                "launcher": {"enabled": True, "command": f'"{sys.executable}" -c "pass"', "port": 1234, "healthPath": "/v1/models"},
            },
        )
        self.assertEqual(r_res["activeId"], "lmstudio")
        self.assertIn("runtime_lmstudio", svc.catalog)
        providers_config.delete_runtime_provider(self.layout, svc, "lmstudio")
        self.assertNotIn("runtime_lmstudio", svc.catalog)

    # ------------------------------------------------------------ data_admin
    def test_data_admin_decoupling_and_safe_deletes(self):
        admin = DataAdmin(self.root, self.config, layout=self.layout)
        # Point external DSH/QQ directories inside tmp so real user data is never touched
        admin.fish_dir = Path(self._tmp.name) / "fish-memory"
        admin.dsh_session_dir = Path(self._tmp.name) / "dsh-sessions"
        admin.qq_data = Path(self._tmp.name) / "qq-data"
        admin.fish_dir.mkdir()
        admin.dsh_session_dir.mkdir()
        admin.qq_data.mkdir()

        # Seed pet-state, relationship, old DSH sessions, and fish-memory
        admin.pet_dir.mkdir(parents=True, exist_ok=True)
        admin.pet_state.write_text(json.dumps({"sessionId": "active-111", "updatedAt": "2026-12-01T10:00:00"}), "utf-8")
        admin.relationship.write_text(
            json.dumps({"score": 52, "mood": "happy", "turnsTotal": 88, "experiences": ["一起种田"], "recentReasons": []}),
            "utf-8",
        )
        (admin.dsh_session_dir / "session-active-111.json").write_text(json.dumps({"id": "session-active-111", "turns": []}), "utf-8")
        (admin.dsh_session_dir / "session-old-222.json").write_text(json.dumps({"id": "session-old-222", "turns": [{"u": 1}]}), "utf-8")
        (admin.fish_dir / "ws_test.json").write_text(
            json.dumps({"memories": [{"id": "m1", "text": "喜欢喝奶茶", "category": "pref"}]}),
            "utf-8",
        )

        # Memory & Sessions snapshot MUST NOT leak relationship data into pet session
        snap_no_mem = admin.snapshot(memory_enabled=False, qq_enabled=False)
        pet_sess = snap_no_mem["sessions"]["pet"]
        self.assertEqual(pet_sess["id"], "active-111")
        for leaked_key in ("score", "level", "mood", "turnsTotal", "experiences"):
            self.assertNotIn(leaked_key, pet_sess)
        self.assertFalse(snap_no_mem["memoryPluginEnabled"])
        self.assertEqual(snap_no_mem["counts"]["memories"], 0)

        # Relationship snapshot lives strictly on its own method
        rel = admin.relationship_snapshot()
        self.assertTrue(rel["exists"])
        self.assertEqual(rel["score"], 52)
        self.assertEqual(rel["level"], 3)

        # Refuses deleting active session; succeeds with backup for historical session
        with self.assertRaises(ValueError):
            admin.delete_dsh_session("session-active-111")
        del_res = admin.delete_dsh_session("session-old-222")
        self.assertEqual(del_res["deleted"], "session-old-222")
        self.assertFalse((admin.dsh_session_dir / "session-old-222.json").exists())
        self.assertTrue(Path(del_res["backup"]).is_dir())

        # Reset active session rotates sessionId and backs up old state
        rot = admin.reset_active_session()
        self.assertEqual(rot["oldSessionId"], "active-111")
        self.assertNotEqual(rot["sessionId"], "active-111")
        self.assertTrue(Path(rot["backup"]).is_dir())

        # Clear all memories backs up before emptying
        clr = admin.clear_all_memories()
        self.assertEqual(clr["clearedCount"], 1)
        self.assertTrue(Path(clr["backup"]).is_dir())
        self.assertEqual(json.loads((admin.fish_dir / "ws_test.json").read_text("utf-8"))["memories"], [])

    # -------------------------------------------------------- stickers_admin
    def test_stickers_upload_dedup_traversal_update_delete(self):
        b64 = base64.b64encode(TINY_PNG).decode("ascii")
        up1 = stickers_admin.upload_sticker(self.layout, "happy.png", b64, tags=["开心", "抱抱"], desc="开心的表情")
        self.assertTrue(up1["ok"])
        sid = up1["id"]

        # Re-uploading the same sticker deduplicates cleanly by filename + MD5
        up2 = stickers_admin.upload_sticker(self.layout, "happy.png", b64, tags=["点赞"])
        self.assertEqual(up2["id"], sid)
        listed = stickers_admin.list_stickers(self.layout)
        self.assertEqual(listed["count"], 1)

        # Bad extension rejected
        with self.assertRaises(ValueError):
            stickers_admin.upload_sticker(self.layout, "evil.exe", b64)

        # Path traversal guard inside index entry
        idx_file = stickers_admin.index_path(self.layout)
        idx = json.loads(idx_file.read_text("utf-8"))
        idx["items"].append({"id": "file:escape", "source": "file", "path": str(self.root / "secret.png"), "tags": []})
        (self.root / "secret.png").write_bytes(TINY_PNG)
        idx_file.write_text(json.dumps(idx), "utf-8")
        with self.assertRaises(ValueError):
            stickers_admin.read_image(self.layout, "file:escape")

        # Update & read & delete
        upd = stickers_admin.update_sticker(self.layout, sid, tags=["贴贴"], desc="新描述")
        self.assertEqual(upd["item"]["tags"], ["贴贴"])
        raw, mime = stickers_admin.read_image(self.layout, sid)
        self.assertEqual(raw, TINY_PNG)
        self.assertEqual(mime, "image/png")

        dres = stickers_admin.delete_sticker(self.layout, sid)
        self.assertEqual(dres["deleted"], sid)
        self.assertFalse(Path(up1["path"]).exists())

    # ---------------------------------------------- v2 caches & douyin cli
    def test_caches_douyin_cli_and_sticker_summary(self):
        # Stickers fast summary matches uploaded item count
        b64 = base64.b64encode(TINY_PNG).decode("ascii")
        stickers_admin.upload_sticker(self.layout, "fast.png", b64, tags=["测试"])
        fast = stickers_admin.summary(self.layout)
        self.assertEqual(fast["count"], 1)
        self.assertEqual(fast["tagsCount"], 1)

        # DataAdmin summary_counts caches cleanly and invalidates on delete
        admin = DataAdmin(self.root, self.config, layout=self.layout)
        fish_dir = Path(self._tmp.name) / "fish-memory-v2"
        fish_dir.mkdir(parents=True)
        admin.fish_dir = fish_dir
        admin.dsh_session_dir = Path(self._tmp.name) / "dsh-sessions-v2"
        admin.dsh_session_dir.mkdir(parents=True)
        admin.qq_data = Path(self._tmp.name) / "qq-data-v2"
        admin.qq_data.mkdir(parents=True)
        (fish_dir / "ws_a.json").write_text(
            json.dumps({"memories": [{"id": "m1", "content": "记得", "tags": ["t"], "at": "2026-12-05T00:00:00Z"}]}),
            "utf-8",
        )
        c1 = admin.summary_counts(memory_enabled=True, qq_enabled=False)
        self.assertEqual(c1["counts"]["memories"], 1)
        # Mutate disk behind cache; cached call keeps count until invalidate()
        (fish_dir / "ws_a.json").write_text(json.dumps({"memories": []}), "utf-8")
        c_cached = admin.summary_counts(memory_enabled=True, qq_enabled=False)
        self.assertEqual(c_cached["counts"]["memories"], 1)
        admin.invalidate()
        c_fresh = admin.summary_counts(memory_enabled=True, qq_enabled=False)
        self.assertEqual(c_fresh["counts"]["memories"], 0)

        # PluginScanner TTL cache + invalidate()
        scanner = plugin_status.PluginScanner(self.root, self.config, layout=self.layout)
        s1 = scanner.scan()
        s2 = scanner.scan()
        self.assertIs(s1, s2)
        scanner.invalidate()
        s3 = scanner.scan()
        self.assertIsNot(s2, s3)

        # Services.status_all TTL cache + invalidate_status()
        svc = Services(self.root, self.config, layout=self.layout)
        st1 = svc.status_all()
        st2 = svc.status_all()
        self.assertIs(st1, st2)
        svc.invalidate_status()
        st3 = svc.status_all()
        self.assertIsNot(st2, st3)

        # douyin_status validates useOpenCli/openCliBin and exposes openCli in snapshot
        saved = douyin_status.save(self.layout, {"useOpenCli": False, "openCliBin": "douyin-open-cli"})
        self.assertEqual(saved["config"]["useOpenCli"], False)
        self.assertEqual(saved["config"]["openCliBin"], "douyin-open-cli")
        with self.assertRaises(ValueError):
            douyin_status.save(self.layout, {"useOpenCli": "yes"})
        snap = douyin_status.snapshot(self.layout, self.config)
        self.assertIn("openCli", snap)
        self.assertIn("available", snap["openCli"])


if __name__ == "__main__":
    unittest.main()
