#!/usr/bin/env python3
"""Lifecycle watchdog: if the control panel process dies, stop the companion stack.

The panel normally adopts its children into a Windows Job Object, so they die with
it. This watchdog covers processes the panel could NOT adopt (e.g. started by
another DSH session / another job): it watches the panel PID and, once the panel
is gone and a short grace period has passed, explicitly stops the services and
the game. It also exits immediately when a new panel generation writes a new
lifecycle token, so a panel restart does not trigger a cleanup race.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

import psutil

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from paths import Layout  # noqa: E402
from services import Services  # noqa: E402
from stardew_status import Stardew  # noqa: E402


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return default


def _write_json(path: Path, payload) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default=str(HERE / "config.json"))
    parser.add_argument("--root", help="program dir (defaults to the config's `root`)")
    parser.add_argument("--data", help="data dir (defaults to the config's `dataDir`)")
    parser.add_argument("--panel-pid", type=int, required=True)
    parser.add_argument("--panel-created", type=float, default=0.0)
    parser.add_argument("--token", required=True)
    parser.add_argument("--lifecycle", help="lifecycle record (defaults to <data>\\control\\lifecycle.json)")
    parser.add_argument("--lock", help="lock file (defaults to <data>\\control\\lifecycle_watchdog.lock)")
    parser.add_argument("--grace", type=float, default=3.0)
    parser.add_argument("--interval", type=float, default=1.0)
    parser.add_argument("--stop-services", action="store_true")
    parser.add_argument("--stop-game", action="store_true")
    args = parser.parse_args()

    config_path = Path(args.config)
    try:
        config = json.loads(config_path.read_text("utf-8"))
    except (OSError, ValueError):
        config = {}
    root = Path(args.root or config.get("root") or config_path.parent.parent)
    layout = Layout(root, config, data=args.data, config_path=config_path)
    if not args.lifecycle:
        args.lifecycle = str(layout.data / "control" / "lifecycle.json")
    if not args.lock:
        args.lock = str(layout.data / "control" / "lifecycle_watchdog.lock")
    log_dir = layout.path("logs")
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "lifecycle_watchdog.log"

    def log(message: str) -> None:
        line = f"[{_now()}] {message}"
        try:
            print(line, flush=True)
        except Exception:
            pass
        try:
            with open(log_file, "a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        except OSError:
            pass

    lifecycle_path = Path(args.lifecycle)
    lock_path = Path(args.lock)

    existing = _read_json(lock_path, {})
    if existing.get("token") == args.token and existing.get("pid"):
        try:
            if psutil.pid_exists(int(existing["pid"])):
                log(f"watchdog already running for token {args.token}; exiting")
                return 0
        except Exception:
            pass
    _write_json(
        lock_path,
        {
            "pid": os.getpid(),
            "panelPid": args.panel_pid,
            "token": args.token,
            "startedAt": _now(),
        },
    )

    def panel_alive() -> bool:
        try:
            if not psutil.pid_exists(args.panel_pid):
                return False
            proc = psutil.Process(args.panel_pid)
            if args.panel_created and abs(proc.create_time() - args.panel_created) > 1.5:
                return False
            return proc.is_running()
        except (psutil.Error, OSError):
            return False

    def current_token():
        data = _read_json(lifecycle_path, {})
        return data.get("token") if isinstance(data, dict) else None

    log(
        f"watching panel pid={args.panel_pid} created={args.panel_created} "
        f"token={args.token} stopServices={args.stop_services} stopGame={args.stop_game}"
    )

    while True:
        token = current_token()
        if token and token != args.token:
            log("lifecycle token changed (new panel); watchdog exits without cleanup")
            try:
                lock_path.unlink()
            except OSError:
                pass
            return 0
        if panel_alive():
            time.sleep(max(0.2, args.interval))
            continue
        log(f"panel pid {args.panel_pid} is gone; waiting {args.grace}s grace")
        time.sleep(max(0.2, args.grace))
        token = current_token()
        if token and token != args.token:
            log("new panel started during grace; watchdog exits without cleanup")
            try:
                lock_path.unlink()
            except OSError:
                pass
            return 0
        if panel_alive():
            log("panel came back during grace; keep watching")
            continue
        log("panel is gone; stopping managed services")
        try:
            services = Services(root, config, job=None, log=lambda message: log("services: " + message), layout=layout)
            if args.stop_services:
                result = services.stop_all_for_exit()
                log(f"stop_all result: {result}")
            if args.stop_game:
                stardew = Stardew(root, config, services, job=None, log=lambda message: log("stardew: " + message), layout=layout)
                result = stardew.stop_game()
                log(f"stop_game result: {result}")
        except Exception as exc:  # noqa: BLE001
            log(f"cleanup failed: {exc}")
        try:
            lock_path.unlink()
        except OSError:
            pass
        log("watchdog finished")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
