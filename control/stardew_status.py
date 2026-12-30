#!/usr/bin/env python3
"""Stardew Valley MCP bridge / game state / quick actions."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

from paths import Layout


CREATE_NO_WINDOW = 0x08000000
ALLOWED_TOOLS = {
    "stardew_follow",
    "stardew_stay",
    "stardew_farm",
    "stardew_mine",
    "stardew_fish",
    "stardew_spawn",
    "stardew_harvest_all",
    "stardew_water_all",
    "stardew_set_auto_combat",
    "stardew_set_mode",
    "stardew_get_state",
    "stardew_get_companion_state",
    "stardew_get_inventory",
    "stardew_scan",
    "stardew_get_surroundings",
}
MODES = {"follow", "farm", "mine", "fish", "idle", "player"}
COMPANIONS = {"Companion1", "Companion2"}


class StardewError(RuntimeError):
    pass


def _decode(raw: bytes) -> str:
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return raw.decode("gbk", errors="replace")
        except Exception:
            return raw.decode("utf-8", errors="replace")


def _format_clock(value) -> str:
    try:
        minutes = int(value)
    except (TypeError, ValueError):
        return "?"
    if minutes <= 0:
        return "?"
    hour = (minutes // 100) % 24
    minute = minutes % 100
    return f"{hour:02d}:{minute:02d}"


class Stardew:
    def __init__(self, root, config: dict, services=None, job=None, log=None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.services = services
        self.job = job
        self.log = log or (lambda _message: None)
        self.layout = layout or Layout(self.root, self.config)
        self.ports = dict(config.get("ports") or {})
        self.port = int(self.ports.get("stardewMcp", 8096))
        self.game_dir = self.layout.game_dir(self.config)
        self.bridge_path = self.game_dir / "Mods" / "StardewMCPBridge" / "bridge_data.json"
        # The save is the player's own: nothing in the program may assume its name.
        self.save_name = str(config.get("saveName") or "").strip()
        self.backup_root = self.layout.path("backup") / "saves"
        self.save_root = Path(os.environ.get("APPDATA", str(Path.home()))) / "StardewValley" / "Saves"
        self._cache: tuple[float, dict] = (0.0, {})
        self._last_adopt = 0.0

    def _save_name(self) -> str:
        """Configured save name, else the most recently played save folder."""
        if self.save_name:
            return self.save_name
        try:
            folders = [item for item in self.save_root.iterdir() if item.is_dir() and not item.name.endswith("_old")]
            newest = max(folders, key=lambda item: item.stat().st_mtime, default=None)
            return newest.name if newest else ""
        except OSError:
            return ""

    def _http_json(self, url: str, timeout: float = 3.0):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception:
            return None

    def _post_json(self, url: str, payload: dict, timeout: float = 150.0):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8") or "{}")

    # --------------------------------------------------------------- status
    def _port_up(self, port: int) -> bool:
        try:
            with socket.create_connection(("127.0.0.1", int(port)), timeout=0.25):
                return True
        except OSError:
            return False

    def bridge_health(self) -> dict | None:
        if not self._port_up(self.port):
            return None
        return self._http_json(f"http://127.0.0.1:{self.port}/health", timeout=2.0)

    def game_processes(self) -> list[dict]:
        names = {"stardewmoddingapi.exe", "stardew valley.exe"}
        result = []
        try:
            for proc in psutil_process_iter():
                name = (proc.info.get("name") or "").lower()
                if name not in names:
                    continue
                try:
                    started = proc.create_time()
                except Exception:
                    started = 0
                result.append(
                    {
                        "pid": proc.info["pid"],
                        "name": proc.info.get("name"),
                        "started": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(started)),
                    }
                )
        except Exception:
            return result
        return result

    def read_bridge_data(self) -> dict:
        try:
            stat = self.bridge_path.stat()
        except OSError:
            return {"present": False, "ageSec": None, "error": "bridge_data.json 不存在"}
        try:
            raw = self.bridge_path.read_bytes()
            data = json.loads(raw.decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            return {"present": True, "ageSec": int(time.time() - stat.st_mtime), "error": f"解析失败：{exc}"}
        player = data.get("player") or {}
        multiplayer = data.get("multiplayer") or {}
        companions = []
        for item in data.get("companions") or []:
            companions.append(
                {
                    "name": item.get("name"),
                    "mode": item.get("mode"),
                    "status": item.get("status"),
                    "autoCombat": bool(item.get("autoCombat")),
                    "health": item.get("health"),
                    "stamina": item.get("stamina"),
                    "location": item.get("location"),
                    "tile": item.get("tile"),
                    "position": item.get("position"),
                }
            )
        return {
            "present": True,
            "ageSec": int(time.time() - stat.st_mtime),
            "day": data.get("day"),
            "season": data.get("season"),
            "weather": data.get("weather"),
            "time": data.get("time"),
            "clock": _format_clock(data.get("time")),
            "location": data.get("location"),
            "player": {
                "name": player.get("name"),
                "gender": player.get("gender"),
                "health": player.get("health"),
                "stamina": player.get("stamina"),
                "money": player.get("money"),
                "position": player.get("position"),
            },
            "multiplayer": {
                "isServer": multiplayer.get("isServer"),
                "farmhands": multiplayer.get("farmhands"),
                "inviteCode": multiplayer.get("inviteCode"),
            },
            "companions": companions,
        }

    def save_info(self) -> dict:
        path = self.save_root / self._save_name()
        main = path / self._save_name()
        info = path / "SaveGameInfo"
        try:
            main_size = main.stat().st_size
        except OSError:
            main_size = 0
        return {
            "path": str(path),
            "exists": path.is_dir(),
            "mainBytes": main_size,
            "hasInfo": info.is_file(),
            "mtime": (
                time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(main.stat().st_mtime))
                if main_size
                else None
            ),
        }

    def backups(self, limit: int = 5) -> list[dict]:
        try:
            dirs = [item for item in self.backup_root.iterdir() if item.is_dir()]
        except OSError:
            return []
        dirs.sort(key=lambda item: item.stat().st_mtime, reverse=True)
        result = []
        for item in dirs[:limit]:
            total = 0
            try:
                for root, _dirs, files in os.walk(item):
                    for name in files:
                        try:
                            total += os.path.getsize(os.path.join(root, name))
                        except OSError:
                            pass
            except OSError:
                pass
            result.append(
                {
                    "name": item.name,
                    "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(item.stat().st_mtime)),
                    "sizeMB": round(total / (1024 * 1024), 2),
                }
            )
        return result

    def can_tool(self, data: dict | None = None, bridge: dict | None = None) -> tuple[bool, str]:
        if bridge is None:
            bridge = self.bridge_health()
        if not bridge or bridge.get("status") != "ok":
            return False, "星露谷桥 8096 未就绪"
        if not self.game_processes():
            return False, "游戏没有运行"
        info = data if data is not None else self.read_bridge_data()
        age = info.get("ageSec")
        if age is None or age > 180:
            return False, f"游戏状态已 {age}s 未更新（>180s）"
        return True, ""

    def snapshot(self, fresh: bool = False) -> dict:
        now = time.time()
        if not fresh and now - self._cache[0] < 8.0:
            return self._cache[1]
        bridge = self.bridge_health()
        game = self.game_processes()
        # A game started as a grandchild may show up after the launch tree was
        # assigned; adopt it on every refresh so panel exit always takes it down.
        if self.job and game:
            try:
                self.adopt_missing(game)
            except Exception:  # noqa: BLE001 - never fail status because of adoption
                pass
        data = self.read_bridge_data()
        can, reason = self.can_tool(data, bridge)
        game_managed = False
        if self.job:
            game_managed = any(self.job.is_member(int(item["pid"])) for item in game)
        result = {
            "bridge": {
                "up": bool(bridge),
                "status": (bridge or {}).get("status"),
                "toolCount": (bridge or {}).get("tool_count"),
                "stderrTail": (bridge or {}).get("stderr_tail") or [],
            },
            "game": {"running": bool(game), "processes": game, "managed": game_managed},
            "data": data,
            "canTool": can,
            "reason": reason,
            "save": self.save_info(),
            "backups": self.backups(),
            "mods": {
                "bridgePath": str(self.bridge_path),
                "gameDir": str(self.game_dir),
            },
        }
        self._cache = (now, result)
        return result

    # --------------------------------------------------------------- actions
    def _assign_tree(self, pid: int) -> list[int]:
        if not self.job or not pid:
            return []
        if hasattr(self.job, "assign_tree"):
            assigned = self.job.assign_tree(int(pid))
        else:
            assigned = [int(pid)] if self.job.assign(int(pid)) else []
        if assigned:
            self.log(f"游戏/SMAPI 纳入面板托管：{assigned}")
        return assigned

    def adopt_game(self) -> list[int]:
        if not self.job:
            return []
        assigned: list[int] = []
        for item in self.game_processes():
            assigned.extend(self._assign_tree(int(item["pid"])))
        self._cache = (0.0, {})
        return sorted(set(assigned))

    def adopt_missing(self, game: list[dict] | None = None, throttle: float = 4.0) -> list[int]:
        """Adopt game processes that are not in the job yet.

        The game is a grandchild of the launcher (panel -> powershell -> cmd -> game),
        so it can appear after the launcher tree was assigned.  Callers poll this so a
        late start cannot escape the job and outlive the panel.
        """
        if not self.job:
            return []
        now = time.time()
        if throttle and now - self._last_adopt < throttle:
            return []
        self._last_adopt = now
        assigned: list[int] = []
        for item in game if game is not None else self.game_processes():
            try:
                pid = int(item["pid"])
            except (KeyError, TypeError, ValueError):
                continue
            try:
                if self.job.is_member(pid):
                    continue
            except Exception:  # noqa: BLE001 - membership check must never break status
                pass
            assigned.extend(self._assign_tree(pid))
        if assigned:
            self._cache = (0.0, {})
        return sorted(set(assigned))

    def stop_game(self, job=None) -> dict:
        """Panel-exit only: terminate SMAPI and the game (unsaved progress is lost)."""
        import psutil

        killed: list[int] = []
        for item in self.game_processes():
            try:
                proc = psutil.Process(int(item["pid"]))
                targets = proc.children(recursive=True)
                targets.append(proc)
                for target in targets:
                    try:
                        target.terminate()
                    except (psutil.Error, OSError):
                        pass
                _gone, alive = psutil.wait_procs(targets, timeout=3)
                for target in alive:
                    try:
                        target.kill()
                    except (psutil.Error, OSError):
                        pass
                killed.append(int(item["pid"]))
            except (psutil.Error, OSError):
                continue
        if killed:
            self.log(f"退出面板：已关闭游戏/SMAPI {killed}")
        if job:
            job.log(f"关闭游戏/SMAPI：{killed or '未运行'}")
        self._cache = (0.0, {})
        return {"killed": killed}

    def _run_ps(self, relative: str, timeout: float, job=None, assign: bool = False) -> dict:
        if self.services is None:
            raise StardewError("服务管理器未初始化")
        script = self.root / relative
        if not script.is_file():
            raise StardewError(f"脚本不存在：{script}")
        if job:
            job.log(f"运行 {script.name}")
        cmd = [
            self.services.ps,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
        ]
        if assign and self.job:
            proc = subprocess.Popen(
                cmd,
                cwd=str(self.root),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                creationflags=CREATE_NO_WINDOW,
            )
            self._assign_tree(proc.pid)
            try:
                raw, _ = proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                proc.kill()
                raw, _ = proc.communicate()
                raise StardewError(f"{script.name} 超时（{timeout}s）") from None
            code = proc.returncode
            output = _decode(raw)
        else:
            result = subprocess.run(
                cmd,
                cwd=str(self.root),
                capture_output=True,
                timeout=timeout,
                creationflags=CREATE_NO_WINDOW,
            )
            code = result.returncode
            output = _decode(result.stdout) + ("\n" + _decode(result.stderr) if result.stderr else "")
        if job:
            for line in output.splitlines()[-80:]:
                job.log(line)
        return {"code": code, "output": output.strip()}

    def launch_game(self, job=None) -> dict:
        if self.game_processes():
            raise StardewError("游戏已经在运行，不重复启动")
        result = self._run_ps("stardew/deploy_and_launch.ps1", timeout=120, job=job, assign=True)
        if result["code"] != 0:
            raise StardewError(f"启动游戏失败（退出码 {result['code']}）")
        # Wait for the game process to actually appear and adopt it (the launcher
        # returns before the game window is fully up).
        adopted: list[int] = []
        deadline = time.time() + 45
        while time.time() < deadline:
            self._last_adopt = 0.0
            adopted = self.adopt_game()
            if adopted:
                break
            time.sleep(1.0)
        if job and adopted:
            job.log(f"游戏/SMAPI 已托管：{adopted}")
        self._cache = (0.0, {})
        return result

    def backup_save(self, job=None) -> dict:
        result = self._run_ps("tools/backup_save.ps1", timeout=180, job=job)
        if result["code"] != 0:
            raise StardewError(f"存档备份失败（退出码 {result['code']}）")
        return result

    def call_tool(self, name: str, arguments: dict | None = None, job=None) -> dict:
        name = str(name or "")
        if name not in ALLOWED_TOOLS:
            raise StardewError(f"不允许的工具：{name}")
        arguments = arguments or {}
        if not isinstance(arguments, dict):
            raise StardewError("工具参数必须是对象")
        can, reason = self.can_tool()
        if not can:
            raise StardewError(reason)
        if name == "stardew_set_mode":
            companion = str(arguments.get("companion") or "Companion1")
            mode = str(arguments.get("mode") or "")
            if companion not in COMPANIONS:
                raise StardewError("companion 只能是 Companion1/Companion2")
            if mode not in MODES:
                raise StardewError("mode 只能是 follow/farm/mine/fish/idle/player")
            arguments = {"companion": companion, "mode": mode}
        elif name == "stardew_set_auto_combat":
            companion = str(arguments.get("companion") or "Companion1")
            if companion not in COMPANIONS:
                raise StardewError("companion 只能是 Companion1/Companion2")
            arguments = {"companion": companion, "enabled": bool(arguments.get("enabled"))}
        else:
            arguments = {}
        if job:
            job.log(f"调用 {name} {json.dumps(arguments, ensure_ascii=False)}")
        payload = self._post_json(
            f"http://127.0.0.1:{self.port}/call",
            {"name": name, "arguments": arguments},
            timeout=150.0,
        )
        if job:
            text = str(payload.get("text") or payload.get("error") or "")
            for line in text.splitlines()[-40:]:
                job.log(line)
        if payload.get("ok") is False:
            raise StardewError(str(payload.get("error") or payload.get("text") or "工具调用失败"))
        return payload


# psutil is imported lazily so settings-only unit tests do not need it.
def psutil_process_iter():
    import psutil

    return psutil.process_iter(["pid", "name"])
