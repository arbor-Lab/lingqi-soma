#!/usr/bin/env python3
"""Tests for control/paths.py: placeholders, layout resolution, bootstrap, DSH key."""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import paths  # noqa: E402


class WorkspaceKeyName(unittest.TestCase):
    def test_matches_dsh_examples(self):
        # Expected values come from dsh-fish-memory's 工作区目录名 doc and were
        # checked byte-for-byte against real session folder names.
        self.assertEqual(paths.workspace_dir_name(r"D:\Projects\AI_Assistant\pet"), "--D-Projects-AI_Assistant-pet--")
        self.assertEqual(
            paths.workspace_dir_name(r"C:\Users\me\Desktop\项目目录\dsh"),
            "--C-Users-me-Desktop-~9879~76EE~76EE~5F55-dsh--",
        )

    def test_collapses_separators_and_keeps_already_encoded_keys(self):
        self.assertEqual(paths.workspace_dir_name("D://x//y"), "--D-x-y--")
        self.assertEqual(paths.workspace_dir_name("--abc--"), "--abc--")
        self.assertEqual(paths.workspace_dir_name("   "), "")


class LayoutTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.env = {"APPDATA": str(self.tmp / "roaming"), "USERPROFILE": str(self.tmp / "home"), "TEMP": str(self.tmp / "t")}

    def test_data_defaults_to_root_when_unspecified(self):
        layout = paths.Layout(self.tmp, {}, env=self.env)
        self.assertEqual(layout.data, self.tmp.resolve())
        self.assertEqual(layout.path("pet"), self.tmp.resolve() / "pet")

    def test_data_dir_from_config_and_env_placeholders(self):
        layout = paths.Layout(self.tmp, {"dataDir": "${data}\\cb"}, data=self.tmp / "elsewhere", env=self.env)
        self.assertEqual(layout.data, (self.tmp / "elsewhere").resolve())

    def test_path_overrides_and_placeholders(self):
        config = {"paths": {"backup": "${root}/backup", "logs": "my-logs"}}
        layout = paths.Layout(self.tmp, config, data=self.tmp / "data", env=self.env)
        self.assertEqual(layout.path("backup"), self.tmp.resolve() / "backup")
        # Relative values are resolved against the data dir.
        self.assertEqual(layout.path("logs"), (self.tmp / "data").resolve() / "my-logs")
        self.assertEqual(layout.path("secrets"), (self.tmp / "data").resolve() / "secrets.json")

    def test_expand_home_appdata_and_env(self):
        layout = paths.Layout(self.tmp, {}, env=self.env)
        self.assertEqual(layout.expand("${home}\\x"), str(self.tmp / "home") + "\\x")
        self.assertEqual(layout.expand("${appdata}\\y"), str(self.tmp / "roaming") + "\\y")
        self.assertEqual(layout.expand("${env:TEMP}\\z"), str(self.tmp / "t") + "\\z")

    def test_child_env_exports_locations(self):
        layout = paths.Layout(self.tmp, {}, data=self.tmp / "data", env=self.env)
        env = layout.child_env({"PET_LISTEN_PORT": 6710})
        self.assertEqual(env["COMPANIONBOT_ROOT"], str(self.tmp.resolve()))
        self.assertEqual(env["COMPANIONBOT_DATA"], str((self.tmp / "data").resolve()))
        self.assertEqual(env["PET_LISTEN_PORT"], "6710")

    def test_unknown_path_key_is_resolved_as_a_value(self):
        layout = paths.Layout(self.tmp, {}, data=self.tmp / "data", env=self.env)
        self.assertEqual(layout.path("custom/file.txt"), (self.tmp / "data").resolve() / "custom" / "file.txt")

    def test_game_dir_from_config_else_steam_default(self):
        env = dict(self.env, ProgramFilesx86=str(self.tmp / "pf"))
        env["ProgramFiles(x86)"] = str(self.tmp / "pf")
        layout = paths.Layout(self.tmp, {}, env=env)
        self.assertEqual(layout.game_dir({"gameDir": "E:/games/sdvx"}), Path("E:\\games\\sdvx"))
        bare = paths.Layout(self.tmp, {}, env=env)
        self.assertEqual(
            bare.game_dir({}),
            (self.tmp / "pf" / "Steam" / "steamapps" / "common" / "Stardew Valley"),
        )


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.control = self.tmp / "control"
        self.control.mkdir()
        self.env = {"APPDATA": str(self.tmp / "roaming"), "USERPROFILE": str(self.tmp / "home")}

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_legacy_config_keeps_flat_layout(self):
        (self.control / "config.json").write_text(json.dumps({"panel": {"port": 8123}}), "utf-8")
        _here, root, _config, layout = paths.bootstrap(env=self.env, control_dir=self.control)
        self.assertEqual(root, self.tmp.resolve())
        self.assertEqual(layout.data, self.tmp.resolve())

    def test_migrated_config_moves_the_data_dir(self):
        data = self.tmp / "roaming" / "CompanionBot"
        data.mkdir(parents=True)
        (data / "config.json").write_text(
            json.dumps({"gameDir": "E:/games/sdvx", "paths": {"backup": "${root}/backup"}}), "utf-8"
        )
        _here, _root, config, layout = paths.bootstrap(env=self.env, control_dir=self.control)
        self.assertEqual(layout.data, data.resolve())
        self.assertEqual(config["paths"]["backup"], f"{self.tmp.resolve()}\\backup")
        self.assertEqual(layout.path("backup"), self.tmp.resolve() / "backup")
        self.assertEqual(layout.path("persona"), data.resolve() / "persona.txt")

    def test_env_data_wins_and_config_is_created_elsewhere(self):
        (self.control / "config.json").write_text("{}", "utf-8")
        env = dict(self.env, COMPANIONBOT_DATA=str(self.tmp / "usb"))
        _here, _root, _config, layout = paths.bootstrap(env=env, control_dir=self.control)
        self.assertEqual(layout.data, (self.tmp / "usb").resolve())

    def test_config_inside_the_env_data_dir_is_read_like_cb_env_does(self):
        # tools\cb_env.ps1 looks in <COMPANIONBOT_DATA>\config.json; the panel must agree,
        # or a portable copy would have the scripts and the panel read two different files.
        roaming = self.tmp / "roaming" / "CompanionBot"
        roaming.mkdir(parents=True)
        (roaming / "config.json").write_text(json.dumps({"panel": {"port": 8123}}), "utf-8")
        usb = self.tmp / "usb"
        usb.mkdir()
        (usb / "config.json").write_text(json.dumps({"panel": {"port": 9000}}), "utf-8")
        env = dict(self.env, COMPANIONBOT_DATA=str(usb))
        _here, _root, config, layout = paths.bootstrap(env=env, control_dir=self.control)
        self.assertEqual(layout.data, usb.resolve())
        self.assertEqual(layout.config_path, usb.resolve() / "config.json")
        self.assertEqual(config["panel"]["port"], 9000)
        # An explicitly named config file still comes first.
        other = self.tmp / "other.json"
        other.write_text(json.dumps({"panel": {"port": 7000}}), "utf-8")
        env["COMPANIONBOT_CONFIG"] = str(other)
        _here, _root, config, layout = paths.bootstrap(env=env, control_dir=self.control)
        self.assertEqual(layout.config_path, other.resolve())
        self.assertEqual(config["panel"]["port"], 7000)
        # Without one there, the usual location is used.
        (usb / "config.json").unlink()
        env.pop("COMPANIONBOT_CONFIG")
        _here, _root, config, layout = paths.bootstrap(env=env, control_dir=self.control)
        self.assertEqual(layout.config_path, roaming.resolve() / "config.json")
        self.assertEqual(config["panel"]["port"], 8123)

    def test_no_config_at_all_falls_back_to_appdata(self):
        _here, _root, config, layout = paths.bootstrap(env=self.env, control_dir=self.control)
        self.assertEqual(config, {})
        self.assertEqual(layout.data, (self.tmp / "roaming" / "CompanionBot").resolve())

    def test_portable_mode_when_data_folder_exists(self):
        (self.tmp / "data").mkdir()
        _here, _root, _config, layout = paths.bootstrap(env=self.env, control_dir=self.control)
        self.assertEqual(layout.data, (self.tmp / "data").resolve())


if __name__ == "__main__":
    unittest.main(verbosity=2)
