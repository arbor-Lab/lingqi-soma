#!/usr/bin/env python3
"""Exercise the lifecycle watchdog without touching the real companion stack."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
WATCHDOG = CONTROL / "lifecycle_watchdog.py"


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


class LifecycleWatchdogTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_panel_death_triggers_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = {
                "root": str(root),
                "ports": {
                    "breeze": 65010,
                    "speaker": 65011,
                    "pet": 65012,
                    "petGui": 65013,
                    "snowluma": 65014,
                    "onebot": 65015,
                    "stardewMcp": 65016,
                },
                "gameDir": str(root / "game"),
                "python": sys.executable,
                "powershell": "powershell.exe",
            }
            config_path = root / "config.json"
            write_json(config_path, config)
            panel = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
            try:
                created = __import__("psutil").Process(panel.pid).create_time()
            except Exception:
                created = 0.0
            lifecycle = root / "lifecycle.json"
            lock = root / "watchdog.lock"
            write_json(
                lifecycle,
                {"panelPid": panel.pid, "panelCreated": created, "token": "test-token-1"},
            )
            log_path = root / "logs" / "lifecycle_watchdog.log"
            watchdog = subprocess.Popen(
                [
                    sys.executable,
                    str(WATCHDOG),
                    "--config",
                    str(config_path),
                    "--panel-pid",
                    str(panel.pid),
                    "--panel-created",
                    f"{created:.6f}",
                    "--token",
                    "test-token-1",
                    "--lifecycle",
                    str(lifecycle),
                    "--lock",
                    str(lock),
                    "--grace",
                    "0.5",
                    "--interval",
                    "0.2",
                    "--stop-services",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                time.sleep(1.0)
                panel.kill()
                panel.wait(timeout=5)
                deadline = time.time() + 15
                while time.time() < deadline and watchdog.poll() is None:
                    time.sleep(0.2)
                self.assertIsNotNone(watchdog.poll(), "watchdog should exit after panel death")
                text = log_path.read_text("utf-8") if log_path.is_file() else ""
                self.assertIn("panel is gone", text)
                self.assertIn("watchdog finished", text)
            finally:
                if watchdog.poll() is None:
                    watchdog.kill()
                    watchdog.wait(timeout=5)
                if panel.poll() is None:
                    panel.kill()
                    panel.wait(timeout=5)

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_new_panel_token_cancels_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = {
                "root": str(root),
                "ports": {"breeze": 65020, "speaker": 65021, "pet": 65022, "petGui": 65023},
                "gameDir": str(root / "game"),
                "python": sys.executable,
                "powershell": "powershell.exe",
            }
            config_path = root / "config.json"
            write_json(config_path, config)
            panel = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
            try:
                created = __import__("psutil").Process(panel.pid).create_time()
            except Exception:
                created = 0.0
            lifecycle = root / "lifecycle.json"
            lock = root / "watchdog.lock"
            write_json(
                lifecycle,
                {"panelPid": panel.pid, "panelCreated": created, "token": "old-token"},
            )
            log_path = root / "logs" / "lifecycle_watchdog.log"
            watchdog = subprocess.Popen(
                [
                    sys.executable,
                    str(WATCHDOG),
                    "--config",
                    str(config_path),
                    "--panel-pid",
                    str(panel.pid),
                    "--panel-created",
                    f"{created:.6f}",
                    "--token",
                    "old-token",
                    "--lifecycle",
                    str(lifecycle),
                    "--lock",
                    str(lock),
                    "--grace",
                    "5",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                time.sleep(0.8)
                write_json(
                    lifecycle,
                    {"panelPid": 999999, "panelCreated": 0, "token": "new-token"},
                )
                deadline = time.time() + 10
                while time.time() < deadline and watchdog.poll() is None:
                    time.sleep(0.2)
                self.assertIsNotNone(watchdog.poll(), "watchdog should exit on new token")
                text = log_path.read_text("utf-8") if log_path.is_file() else ""
                self.assertIn("token changed", text)
                self.assertNotIn("stopping managed services", text)
            finally:
                if watchdog.poll() is None:
                    watchdog.kill()
                    watchdog.wait(timeout=5)
                if panel.poll() is None:
                    panel.kill()
                    panel.wait(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
