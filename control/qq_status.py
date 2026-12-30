#!/usr/bin/env python3
"""QQ / SnowLuma / OneBot / guard status and gated actions."""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psutil

import winproc
from paths import Layout


CREATE_NO_WINDOW = 0x08000000


class QQError(RuntimeError):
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


class QQStatus:
    def __init__(self, root, config: dict, services=None, store=None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.services = services
        self.store = store
        self.layout = layout or Layout(self.root, self.config)
        self.ports = dict(config.get("ports") or {})
        self.log_dir = self.layout.path("logs")
        self.snow_dir = self.root / "qq" / "SnowLuma"
        # SnowLuma WebUI credentials belong to the user, not to the program dir.
        self.token_file = self.layout.path("qq_secrets") / "webui_token.txt"
        self.password_file = self.layout.path("qq_secrets") / "webui_password.txt"
        self._token = ""
        self._token_at = 0.0
        self._cache: tuple[float, dict] = (0.0, {})
        self._onebot_cache: tuple[float, dict] = (0.0, {})
        self._proc_cache: tuple[float, list[dict]] = (0.0, [])
        self._proc_lock = threading.Lock()

    def invalidate(self) -> None:
        """Forget cached SnowLuma/OneBot status after a token/API change."""
        self._cache = (0.0, {})
        self._onebot_cache = (0.0, {})
        self._proc_cache = (0.0, [])
        self._token_at = 0.0

    # ------------------------------------------------------------- http bits
    @staticmethod
    def _http(url: str, data: dict | None = None, headers: dict | None = None, timeout: float = 4.0):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8") if data is not None else None
        request = urllib.request.Request(url, data=body, method="POST" if data is not None else "GET")
        request.add_header("Accept", "application/json")
        if data is not None:
            request.add_header("Content-Type", "application/json; charset=utf-8")
        for key, value in (headers or {}).items():
            request.add_header(key, value)
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()

    def _snow_headers(self, force: bool = False) -> dict:
        now = time.time()
        if not force and self._token and now - self._token_at < 30:
            return {"x-snowluma-token": self._token}
        token = ""
        try:
            token = self.token_file.read_text("utf-8").strip().replace("TOKEN=", "")
        except OSError:
            token = ""
        base = f"http://127.0.0.1:{self.ports.get('snowluma', 5099)}"
        if token:
            try:
                status, _raw = self._http(base + "/api/auth/state", headers={"x-snowluma-token": token}, timeout=3)
                if status == 200:
                    self._token = token
                    self._token_at = now
                    return {"x-snowluma-token": token}
            except Exception:
                pass
        if not self.password_file.is_file():
            raise QQError(f"SnowLuma WebUI 密码文件不存在（{self.password_file}），无法登录 SnowLuma")
        password = self.password_file.read_text("utf-8").strip()
        status, raw = self._http(
            base + "/api/login",
            data={"password": password},
            timeout=10,
        )
        payload = json.loads(raw.decode("utf-8") or "{}")
        token = str(payload.get("token") or "")
        if not token:
            raise QQError(f"SnowLuma 登录失败（HTTP {status}）")
        self.token_file.write_text("TOKEN=" + token, encoding="utf-8")
        self._token = token
        self._token_at = now
        return {"x-snowluma-token": token}

    def snowluma_processes(self, timeout: float = 5.0, max_age: float = 5.0, force: bool = False) -> list[dict]:
        now = time.time()
        with self._proc_lock:
            cached_at, cached = self._proc_cache
            if not force and cached and now - cached_at < max_age:
                return cached
        try:
            headers = self._snow_headers()
            _status, raw = self._http(
                f"http://127.0.0.1:{self.ports.get('snowluma', 5099)}/api/processes",
                headers=headers,
                timeout=timeout,
            )
            payload = json.loads(raw.decode("utf-8") or "{}")
            items = list(payload.get("list") or [])
            with self._proc_lock:
                self._proc_cache = (time.time(), items)
            return items
        except Exception:
            with self._proc_lock:
                return self._proc_cache[1]

    def onebot(self, gw: dict) -> dict:
        now = time.time()
        if now - self._onebot_cache[0] < 3.0:
            return self._onebot_cache[1]
        base = str(gw.get("onebot_api") or "http://127.0.0.1:3000").rstrip("/")
        token = str(gw.get("onebot_token") or "")
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        result = {"up": False, "status": None, "login": None, "error": None}
        try:
            _status, raw = self._http(base + "/get_status", data={}, headers=headers, timeout=3)
            status = json.loads(raw.decode("utf-8") or "{}")
            result["up"] = bool(status.get("data", {}).get("online")) if isinstance(status, dict) else True
            result["status"] = status
        except Exception as exc:  # noqa: BLE001
            result["error"] = str(exc)
            self._onebot_cache = (now, result)
            return result
        try:
            _status, raw = self._http(base + "/get_login_info", data={}, headers=headers, timeout=3)
            info = json.loads(raw.decode("utf-8") or "{}")
            data = info.get("data") or {}
            result["login"] = {"uin": str(data.get("user_id") or ""), "nickname": str(data.get("nickname") or "")}
        except Exception:
            pass
        self._onebot_cache = (now, result)
        return result

    def qq_clients(self) -> dict:
        now = time.time()
        if now - getattr(self, "_client_cache", (0, {}))[0] < 3.0:
            return self._client_cache[1]
        try:
            procs = winproc.qq_processes()
        except Exception:
            procs = []
        pids = {item["pid"] for item in procs}
        children = {item["pid"] for item in procs if item["ppid"] in pids}
        mains = [item for item in procs if item["pid"] not in children]
        result = {"running": bool(mains), "mainCount": len(mains), "totalProcesses": len(procs), "mains": mains}
        self._client_cache = (now, result)
        return result

    def guard(self) -> dict:
        if self.services is not None:
            try:
                return self.services._guard_status()
            except Exception:
                pass
        lock = self.log_dir / "qq_guard.lock"
        try:
            pid = int(lock.read_text("ascii", errors="ignore").strip())
        except (OSError, ValueError):
            return {"running": False, "pid": None, "stale": False, "lock": str(lock)}
        try:
            proc = psutil.Process(pid)
            cmd = " ".join(proc.cmdline())
            running = "qq_uin_guard.ps1" in cmd.lower() and proc.is_running()
        except (psutil.Error, OSError):
            running = False
        return {"running": running, "pid": pid if running else None, "stale": not running, "lock": str(lock)}

    def last_guard_lines(self, count: int = 20) -> list[str]:
        path = self.log_dir / "qq_guard.log"
        try:
            size = path.stat().st_size
            with open(path, "rb") as handle:
                handle.seek(max(0, size - 32768))
                raw = handle.read()
        except OSError:
            return []
        return _decode(raw).splitlines()[-count:]

    # ---------------------------------------------------------- consistency
    def _onebot_config_path(self, gw: dict) -> Path | None:
        bots = [str(x) for x in (gw.get("bot_uins") or [])]
        if not bots:
            return None
        candidate = self.snow_dir / "config" / f"onebot_{bots[0]}.json"
        return candidate if candidate.is_file() else None

    def consistency(self, gw: dict) -> dict:
        warnings: list[str] = []
        path = self._onebot_config_path(gw)
        if path is None:
            warnings.append("没找到 SnowLuma 的 OneBot 配置文件（bot_uins 与小号不匹配？）")
            return {"ok": False, "warnings": warnings, "path": None}
        try:
            data = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError) as exc:
            return {"ok": False, "warnings": [f"OneBot 配置读取失败：{exc}"], "path": str(path)}
        networks = data.get("networks") or {}
        servers = networks.get("httpServers") or []
        clients = networks.get("httpClients") or []
        server = servers[0] if servers else {}
        actual_token = str(server.get("accessToken") or "")
        expected_token = str(gw.get("onebot_token") or "")
        if actual_token and expected_token and actual_token != expected_token:
            warnings.append("gateway 的 onebot_token 与 SnowLuma httpServer 的 accessToken 不一致，发送会失败。")
        target_ok = False
        for client in clients:
            url = str(client.get("url") or "")
            if f":{self.ports.get('pet', 6710)}/event" in url:
                target_ok = True
                break
        if not target_ok:
            warnings.append(f"SnowLuma 的 httpClient 没有指向 127.0.0.1:{self.ports.get('pet', 6710)}/event。")
        return {
            "ok": not warnings,
            "warnings": warnings,
            "path": str(path),
            "accessTokenMatches": (not actual_token) or actual_token == expected_token,
            "eventTargetOk": target_ok,
        }

    # -------------------------------------------------------------- snapshot
    def snapshot(self, gw: dict, fresh: bool = False) -> dict:
        now = time.time()
        if not fresh and now - self._cache[0] < 8.0:
            return self._cache[1]
        snow_up = False
        try:
            snow_up = self.services.port_up(self.ports.get("snowluma", 5099)) if self.services else False
        except Exception:
            snow_up = False
        onebot = None
        processes = []
        with ThreadPoolExecutor(max_workers=2) as pool:
            onebot_future = pool.submit(self.onebot, gw)
            proc_future = (
                pool.submit(self.snowluma_processes, 3.0, 5.0, fresh) if snow_up else None
            )
            onebot = onebot_future.result()
            processes = proc_future.result() if proc_future else []
        qq_client = self.qq_clients()
        loaded = [
            {
                "pid": item.get("pid"),
                "uin": str(item.get("uin") or ""),
                "loggedIn": bool(item.get("loggedIn")),
                "connected": bool(item.get("connected")),
                "status": item.get("status"),
                "name": item.get("name"),
                "source": "snowluma",
            }
            for item in processes
        ]
        login = onebot.get("login") or {}
        if not any(item.get("loggedIn") for item in loaded) and login.get("uin"):
            mains = (qq_client or {}).get("mains") or []
            fallback_pid = mains[0].get("pid") if mains else None
            loaded.append(
                {
                    "pid": fallback_pid,
                    "uin": str(login.get("uin")),
                    "loggedIn": True,
                    "connected": onebot.get("up"),
                    "status": "online" if onebot.get("up") else "unknown",
                    "name": "QQ.exe",
                    "source": "onebot",
                }
            )
        channel = None
        try:
            if self.services is not None:
                channel = self.services._pet_health()
        except Exception:
            channel = None
        result = {
            "config": gw,
            "qqClient": qq_client,
            "snowluma": {"up": snow_up, "loaded": loaded, "error": None if snow_up else "SnowLuma 5099 未监听"},
            "onebot": onebot,
            "channel": channel,
            "guard": self.guard(),
            "lastGuardLines": self.last_guard_lines(20),
            "consistency": self.consistency(gw),
        }
        self._cache = (now, result)
        return result

    # --------------------------------------------------------------- actions
    def _run_script(self, name: str, timeout: float, job=None) -> dict:
        if self.services is None:
            raise QQError("服务管理器未初始化")
        script = self.root / "tools" / name
        if not script.is_file():
            raise QQError(f"脚本不存在：{script}")
        if job:
            job.log(f"运行 {script.name}")
        import subprocess  # local import keeps module import cheap

        proc = subprocess.run(
            [
                self.services.ps,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(script),
            ],
            capture_output=True,
            timeout=timeout,
            creationflags=CREATE_NO_WINDOW,
        )
        output = _decode(proc.stdout) + ("\n" + _decode(proc.stderr) if proc.stderr else "")
        if job:
            for line in output.splitlines()[-80:]:
                job.log(line)
        return {"code": proc.returncode, "output": output.strip()}

    def preflight(self, job=None) -> dict:
        result = self._run_script("qq_preflight.ps1", timeout=45, job=job)
        if result["code"] != 0:
            raise QQError(f"预检未通过（退出码 {result['code']}）")
        return result

    def attach(self, job=None) -> dict:
        # Always preflight immediately before attaching; the button is one click.
        self.preflight(job)
        result = self._run_script("qq_attach.ps1", timeout=90, job=job)
        if result["code"] != 0:
            raise QQError(f"挂接失败（退出码 {result['code']}）")
        return result

    def unload(self, pid: int, job=None) -> dict:
        if not pid:
            raise QQError("缺少 PID")
        base = f"http://127.0.0.1:{self.ports.get('snowluma', 5099)}"
        headers = self._snow_headers(force=True)
        if job:
            job.log(f"unload SnowLuma pid={pid}")
        try:
            status, raw = self._http(base + f"/api/processes/{int(pid)}/unload", data={}, headers=headers, timeout=15)
        except Exception as exc:  # noqa: BLE001
            raise QQError(f"unload 失败：{exc}") from exc
        return {"code": status, "output": _decode(raw)[:1000]}
