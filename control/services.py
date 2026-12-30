#!/usr/bin/env python3
"""Process registry, health checks and safe start/stop for the companion stack."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psutil

import winproc
from paths import Layout
from connector_manifest import entry_enabled, entries as manifest_entries, load_manifest

CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008

# Kept only as a fallback/ordering hint for callers that predate the manifest. The
# panel itself iterates the manifest (data-dir connector.json), so a new connector
# needs no code change here.
SERVICE_ORDER = ["breeze", "speaker", "pet", "snowluma", "stardew_mcp", "guard", "qq_client"]


class ServiceError(RuntimeError):
    pass


def _iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


class Services:
    def __init__(self, root, config: dict, job=None, log=None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.job = job
        self.log = log or (lambda _message: None)
        self.layout = layout or Layout(self.root, self.config)
        self.ports = dict(self.config.get("ports") or {})
        self.ps = self.config.get("powershell") or "powershell.exe"
        self.py = self.config.get("python") or "python.exe"
        self.node = self.config.get("node") or "node.exe"
        self.log_dir = self.layout.path("logs")
        self.log_dir.mkdir(parents=True, exist_ok=True)
        # Every fact about a managed service comes from the data-dir connector.json
        # (control/connector_manifest.py writes the default on first run).
        self.manifest = load_manifest(self.layout)
        self.catalog = {entry["id"]: entry for entry in manifest_entries(self.manifest)}
        self.order = [entry["id"] for entry in manifest_entries(self.manifest)]
        # The config's ports win over the manifest defaults, keyed by port key.
        for entry in manifest_entries(self.manifest):
            for port in entry.get("ports") or []:
                key = str(port.get("key") or "").strip()
                if key and port.get("default") is not None:
                    self.ports.setdefault(key, port["default"])
        self._locks = {sid: threading.RLock() for sid in self.order}
        self._ensure_locks()
        self._conn_lock = threading.Lock()
        self._conn_cache: tuple[float, dict[int, set[int]]] = (0.0, {})
        self._status_lock = threading.Lock()
        self._status_cache: tuple[float, list[dict] | None] = (0.0, None)
        self._gpu_lock = threading.Lock()
        self._gpu_cache: tuple[float, dict | None] = (0.0, None)
        self._qq_cache: tuple[float, dict] = (0.0, {})

    def invalidate_status(self) -> None:
        with self._status_lock:
            self._status_cache = (0.0, None)
        with self._conn_lock:
            self._conn_cache = (0.0, {})

    def _ensure_locks(self) -> None:
        """A connector added to connector.json while the panel runs still gets a lock."""
        for sid in self.order:
            self._locks.setdefault(sid, threading.RLock())

    # ------------------------------------------------------------- utilities
    def port_up(self, port: int, host: str = "127.0.0.1", timeout: float = 0.35) -> bool:
        try:
            with socket.create_connection((host, int(port)), timeout=timeout):
                return True
        except OSError:
            return False

    def _http_json(self, url: str, timeout: float = 2.0):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                raw = response.read()
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    def _connections(self) -> dict[int, set[int]]:
        now = time.time()
        with self._conn_lock:
            if now - self._conn_cache[0] < 1.0:
                return self._conn_cache[1]
        result: dict[int, set[int]] = {}
        try:
            for conn in psutil.net_connections(kind="tcp"):
                if conn.status != psutil.CONN_LISTEN or not conn.laddr:
                    continue
                port = int(conn.laddr.port)
                if conn.pid:
                    result.setdefault(port, set()).add(int(conn.pid))
        except Exception:
            pass
        with self._conn_lock:
            self._conn_cache = (now, result)
        return result

    def port_pids(self, ports: list[int]) -> dict[int, list[int]]:
        conns = self._connections()
        return {port: sorted(conns.get(int(port), set())) for port in ports}

    def _proc_text(self, pid: int) -> str:
        try:
            proc = psutil.Process(pid)
            cmdline = " ".join(proc.cmdline())
        except (psutil.Error, OSError):
            return ""
        try:
            exe = proc.exe()
        except (psutil.Error, OSError):
            exe = ""
        return f"{cmdline} {exe}".strip()

    def _verify(self, pid: int, markers: list[str]) -> tuple[bool, str]:
        text = self._proc_text(pid).lower()
        if not text:
            return False, ""
        ok = all(marker.lower() in text for marker in markers)
        return ok, text

    def _mem_mb(self, pid: int) -> int:
        try:
            proc = psutil.Process(pid)
            total = proc.memory_info().rss
            for child in proc.children(recursive=True):
                try:
                    total += child.memory_info().rss
                except (psutil.Error, OSError):
                    pass
            return int(total / (1024 * 1024))
        except (psutil.Error, OSError):
            return 0

    def _pid_started(self, pid: int) -> str | None:
        try:
            return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(psutil.Process(pid).create_time()))
        except (psutil.Error, OSError):
            return None

    def _read_tail(self, path: Path, lines: int = 20) -> str:
        try:
            size = path.stat().st_size
            with open(path, "rb") as handle:
                handle.seek(max(0, size - 32768))
                raw = handle.read()
        except OSError:
            return ""
        text = self._decode(raw)
        return "\n".join(text.splitlines()[-lines:])

    @staticmethod
    def _decode(raw: bytes) -> str:
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            try:
                return raw.decode("gbk", errors="replace")
            except Exception:
                return raw.decode("utf-8", errors="replace")

    def _spawn(self, cmd: list[str], cwd: Path, out_name: str, err_name: str):
        cwd = Path(cwd)
        if not cwd.is_dir():
            raise ServiceError(f"工作目录不存在：{cwd}")
        out = self.log_dir / out_name
        err = self.log_dir / err_name
        out.parent.mkdir(parents=True, exist_ok=True)
        try:
            with open(out, "ab") as stdout, open(err, "ab") as stderr:
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(cwd),
                    stdin=subprocess.DEVNULL,
                    stdout=stdout,
                    stderr=stderr,
                    env=self.layout.child_env(),
                    creationflags=CREATE_NO_WINDOW,
                    close_fds=True,
                )
        except OSError as exc:
            raise ServiceError(f"启动进程失败（{cmd[0]}）：{exc}") from None
        self._assign_pid(proc.pid, f"启动器 {Path(cmd[0]).name}")
        return proc

    def _assign_pid(self, pid, label: str = "") -> bool:
        if not self.job or not pid:
            return False
        try:
            if not psutil.pid_exists(int(pid)):
                return False
        except Exception:
            pass
        if hasattr(self.job, "assign_tree"):
            assigned = self.job.assign_tree(int(pid))
        else:
            assigned = [int(pid)] if self.job.assign(int(pid)) else []
        if not assigned:
            self.log(f"无法把 {label or '进程'} PID {pid} 纳入面板托管：{getattr(self.job, 'last_error', '')}")
            return False
        return True

    def _adopt_service(self, sid: str) -> list[int]:
        if not self.job:
            return []
        assigned: list[int] = []
        definition = self._definition(sid)
        if definition["detector"] == "guard-lock":
            _lock, pid = self._guard_lock()
            if pid > 0 and self._verify(pid, definition["markers"])[0] and self._assign_pid(pid, definition["name"]):
                assigned.append(pid)
            return assigned
        ports = [int(port) for port in definition["ports"]]
        owners = self.port_pids(ports)
        pids = sorted({pid for port_pids in owners.values() for pid in port_pids})
        for pid in pids:
            ok, _text = self._verify(pid, definition["markers"])
            if ok and self._assign_pid(pid, definition["name"]):
                assigned.append(pid)
        return assigned

    def adopt_existing(self) -> dict:
        """Adopt pre-existing managed services so they share the panel lifetime."""
        if not self.job:
            return {}
        adopted: dict[str, list[int]] = {}
        for sid in self.order:
            if self.catalog.get(sid, {}).get("external") or not entry_enabled(self.catalog.get(sid, {})):
                continue
            try:
                pids = self._adopt_service(sid)
            except Exception as exc:  # noqa: BLE001
                self.log(f"接管 {sid} 失败：{exc}")
                pids = []
            if pids:
                adopted[sid] = pids
        if adopted:
            summary = ", ".join(f"{sid}={pids}" for sid, pids in adopted.items())
            self.log(f"已有进程纳入面板托管：{summary}")
        return adopted

    def stop_all_for_exit(self) -> dict:
        """Stop every managed service before the panel's job is closed."""
        results: dict[str, dict] = {}
        stoppable = [
            sid
            for sid in reversed(self.order)
            if not self.catalog.get(sid, {}).get("external") and entry_enabled(self.catalog.get(sid, {}))
        ]
        for sid in stoppable:
            try:
                results[sid] = self.stop(sid)
                self.log(f"退出面板：已停止 {sid}")
            except Exception as exc:  # noqa: BLE001
                results[sid] = {"error": str(exc)}
                self.log(f"退出面板：停止 {sid} 失败：{exc}")
        return results

    def _wait(self, predicate, timeout: float, job=None, label: str = "") -> bool:
        started = time.time()
        deadline = started + timeout
        last_note = 0.0
        while time.time() < deadline:
            if predicate():
                return True
            if job is not None and time.time() - last_note >= 5:
                last_note = time.time()
                job.log(f"等待 {label or '服务'} 就绪（{int(time.time() - started)}s）")
            time.sleep(0.5)
        return bool(predicate())

    # --------------------------------------------------------------- manifest
    @staticmethod
    def _ollama_exe() -> str:
        exe = shutil.which("ollama")
        if exe:
            return exe
        candidate = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
        return str(candidate) if candidate.is_file() else ""

    def _format(self, value):
        """Fill {root}/{profile}/{py}/{node}/{ps}/{ollama} and every port key in a manifest string."""
        if not isinstance(value, str):
            return value
        fields = {
            "root": str(self.root),
            "profile": str(self.config.get("dshProfile") or "companion"),
            "py": str(self.py),
            "node": str(self.node),
            "ps": str(self.ps),
            "ollama": self._ollama_exe(),
        }
        for key, port in self.ports.items():
            fields[str(key)] = str(port)
        try:
            return value.format(**fields)
        except (KeyError, IndexError, ValueError):
            return value

    def _entry(self, sid: str) -> dict:
        self._ensure_locks()
        entry = self.catalog.get(sid)
        if not entry:
            raise ServiceError(f"未知服务：{sid}（不在 connector.json 里）")
        return entry

    def reload_manifest(self) -> dict:
        """Re-read connector.json (the panel calls this after the file changes)."""
        self.manifest = load_manifest(self.layout)
        self.catalog = {entry["id"]: entry for entry in manifest_entries(self.manifest)}
        self.order = [entry["id"] for entry in manifest_entries(self.manifest)]
        for entry in manifest_entries(self.manifest):
            for port in entry.get("ports") or []:
                key = str(port.get("key") or "").strip()
                if key and port.get("default") is not None:
                    self.ports.setdefault(key, port["default"])
        self._ensure_locks()
        self.invalidate_status()
        return {"ok": True, "services": list(self.order)}

    def port_of(self, key: str, default: int | None = None) -> int:
        try:
            return int(self.ports.get(key, default))
        except (TypeError, ValueError):
            return int(default or 0)

    def _port_value(self, key: str, default=None, required: bool = True) -> int | None:
        value = self.ports.get(key, default)
        try:
            port = int(value)
        except (TypeError, ValueError):
            if required:
                raise ServiceError(f"端口 {key} 未配置")
            return None
        return port

    def _definition(self, sid: str) -> dict:
        entry = self._entry(sid)
        ports = []
        for item in entry.get("ports") or []:
            key = str(item.get("key") or "")
            port = self._port_value(key, item.get("default"), item.get("required", True))
            if port:
                ports.append(port)
        links = []
        for link in entry.get("links") or []:
            links.append({"label": self._format(link.get("label", "")), "url": self._format(link.get("url", ""))})
        return {
            "id": sid,
            "entry": entry,
            "name": self._format(entry.get("name", sid)),
            "subtitle": self._format(entry.get("subtitle", "")),
            "ports": ports,
            "markers": [self._format(str(marker)) for marker in entry.get("markers") or []],
            "links": links,
            "note": self._format(entry.get("note", "")),
            "external": bool(entry.get("external")),
            "detector": str(entry.get("detector") or ""),
            "stateRule": str(entry.get("stateRule") or "health"),
            "health": entry.get("health") or {"kind": "none"},
            "enabled": entry_enabled(entry),
            "group": str(entry.get("group") or ""),
            "requires": [str(x) for x in entry.get("requires") or []],
        }

    def _health_url(self, definition: dict) -> str | None:
        spec = definition.get("health") or {}
        if str(spec.get("kind")) != "http":
            return None
        entry = definition["entry"]
        port_key = str(spec.get("portKey") or "")
        default = None
        for item in entry.get("ports") or []:
            if str(item.get("key") or "") == port_key:
                default = item.get("default")
        port = self._port_value(port_key, default, False)
        if not port:
            return None
        return f"http://127.0.0.1:{port}{spec.get('path') or '/health'}"

    def _health(self, sid: str, definition: dict) -> dict | None:
        url = self._health_url(definition)
        if not url:
            return None
        timeout = 2.0 if sid in ("stardew_mcp", "search") else 1.5
        return self._http_json(url, timeout=timeout)

    def _health_ok(self, definition: dict, payload) -> bool:
        spec = definition.get("health") or {}
        if str(spec.get("kind")) != "http":
            return True
        if payload is None:
            return False
        if str(spec.get("okWhen") or "any") == "status-ok":
            return isinstance(payload, dict) and payload.get("status") == "ok"
        return True

    def _guard_lock(self) -> tuple[Path, int]:
        lock = self.log_dir / "qq_guard.lock"
        try:
            return lock, int(lock.read_text("ascii", errors="ignore").strip())
        except (OSError, ValueError):
            return lock, 0

    def _guard_status(self) -> dict:
        lock, pid = self._guard_lock()
        if pid <= 0:
            return {"running": False, "pid": None, "stale": False, "lock": str(lock)}
        ok, text = self._verify(pid, ["qq_uin_guard.ps1"])
        running = False
        if ok:
            try:
                running = psutil.Process(pid).is_running()
            except (psutil.Error, OSError):
                running = False
        return {"running": running, "pid": pid if running else None, "stale": not running, "lock": str(lock)}

    def _qq_client_status(self) -> dict:
        now = time.time()
        if now - self._qq_cache[0] < 3.0:
            return self._qq_cache[1]
        procs = []
        try:
            procs = winproc.qq_processes()
        except Exception:
            procs = []
        pids = {item["pid"] for item in procs}
        child_pids = {item["pid"] for item in procs if item["ppid"] in pids}
        mains = [item for item in procs if item["pid"] not in child_pids]
        result = {
            "running": bool(mains),
            "mainCount": len(mains),
            "totalProcesses": len(procs),
            "mains": mains,
        }
        self._qq_cache = (now, result)
        return result

    def _pet_health(self) -> dict | None:
        return self._http_json(f"http://127.0.0.1:{self.ports.get('pet', 6710)}/health", timeout=1.5)

    def _breeze_health(self) -> dict | None:
        return self._http_json(f"http://127.0.0.1:{self.ports.get('breeze', 8080)}/health", timeout=1.5)

    def _speaker_health(self) -> dict | None:
        return self._http_json(f"http://127.0.0.1:{self.ports.get('speaker', 8090)}/health", timeout=1.5)

    def _search_health(self) -> dict | None:
        return self._http_json(f"http://127.0.0.1:{self.ports.get('search', 6720)}/health", timeout=2.0)

    def search_token(self) -> str:
        try:
            return self.layout.path("search_token").read_text("utf-8", errors="ignore").strip()
        except OSError:
            return ""

    def search_call(self, path: str, payload: dict | None = None, timeout: float = 15.0):
        """Authenticated call into the local search service (panel side)."""
        token = self.search_token()
        if not token:
            raise ServiceError("搜索服务 token 不存在")
        url = f"http://127.0.0.1:{self.ports.get('search', 6720)}{path}"
        data = None
        headers = {"X-Pet-Token": token}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
            return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:  # type: ignore[attr-defined]
            try:
                return json.loads(exc.read().decode("utf-8"))
            except Exception:
                raise ServiceError(f"搜索服务返回 HTTP {exc.code}") from None
        except Exception as exc:  # noqa: BLE001
            raise ServiceError(f"搜索服务不可用：{exc}") from None

    def _mcp_health(self) -> dict | None:
        return self._http_json(f"http://127.0.0.1:{self.ports.get('stardewMcp', 8096)}/health", timeout=2.0)

    def status(self, sid: str) -> dict:
        definition = self._definition(sid)
        external = bool(definition.get("external"))
        ports = [int(x) for x in definition["ports"]]
        port_values = [{"port": port, "up": self.port_up(port)} for port in ports]
        owners: list[int] = []
        if ports:
            for pids in self.port_pids(ports).values():
                owners.extend(pids)
        owners = sorted(set(owners))
        pid = owners[0] if owners else None
        detail: dict = {}
        state = "down"
        note = definition.get("note", "")
        detector = definition.get("detector") or ""

        if detector == "guard-lock":
            guard = self._guard_status()
            detail = guard
            state = "up" if guard["running"] else "down"
            pid = guard.get("pid")
        elif detector == "qq-client":
            client = self._qq_client_status()
            detail = client
            state = "up" if client["mainCount"] == 1 else ("degraded" if client["mainCount"] > 1 else "down")
            pid = client["mains"][0]["pid"] if client["mains"] else None
        else:
            any_up = any(item["up"] for item in port_values)
            all_up = all(item["up"] for item in port_values) if port_values else False
            primary_up = port_values[0]["up"] if port_values else False
            rule = definition.get("stateRule") or "health"
            payload = None
            if primary_up:
                payload = self._health(sid, definition)
                detail = {"health": payload}
            healthy = self._health_ok(definition, payload) if primary_up else False
            if rule == "all-ports-and-health":
                if all_up and healthy:
                    state = "up"
                elif any_up:
                    state = "degraded"
            elif rule == "first-port":
                state = "up" if primary_up else "down"
                if primary_up and len(port_values) > 1 and not port_values[1]["up"]:
                    note = self._format(definition["entry"].get("degradedNote") or note)
                    state = "up"
            elif rule == "health-status-ok":
                state = "up" if healthy else ("degraded" if any_up else "down")
            else:  # "health": port up + healthy, degraded while the port answers but health does not
                if primary_up and healthy:
                    state = "up"
                elif primary_up:
                    state = "degraded"

        if not definition.get("enabled", True):
            # A connector switched off in connector.json is still listed, so the panel
            # can show it and turn it back on, but it can neither be started nor stopped.
            note = (note + " " if note else "") + "（已在 connector.json 里停用）"
            state = "down"

        if external:
            can_start = False
            can_stop = False
        elif not definition.get("enabled", True):
            can_start = False
            can_stop = False
        else:
            can_start = state in ("down", "degraded")
            can_stop = state in ("up", "degraded")

        managed = False
        if self.job and not external:
            if detector == "guard-lock":
                managed = bool(pid and self.job.is_member(int(pid)))
            else:
                managed = any(self.job.is_member(int(item)) for item in owners)

        return {
            "id": sid,
            "name": definition["name"],
            "subtitle": definition["subtitle"],
            "state": state,
            "external": external,
            "enabled": definition.get("enabled", True),
            "managed": managed,
            "ports": port_values,
            "pid": pid,
            "pidStarted": self._pid_started(pid) if pid else None,
            "memMB": self._mem_mb(pid) if pid else 0,
            "detail": detail,
            "links": definition.get("links", []),
            "note": note,
            "canStart": can_start,
            "canStop": can_stop,
        }

    def status_all(self, force: bool = False) -> list[dict]:
        now = time.time()
        if not force:
            with self._status_lock:
                if self._status_cache[1] is not None and now - self._status_cache[0] < 3.0:
                    return self._status_cache[1]
        # Warm shared net_connections table once before parallel port/health probes.
        self._connections()
        order = list(self.order)
        if len(order) <= 1:
            result = [self.status(sid) for sid in order]
        else:
            with ThreadPoolExecutor(max_workers=min(6, len(order))) as pool:
                result = list(pool.map(self.status, order))
        with self._status_lock:
            self._status_cache = (time.time(), result)
        return result

    def gpu(self, force: bool = False) -> dict | None:
        now = time.time()
        if not force:
            with self._gpu_lock:
                if now - self._gpu_cache[0] < 5.0:
                    return self._gpu_cache[1]
        result = None
        try:
            proc = subprocess.run(
                ["nvidia-smi", "--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
                capture_output=True,
                timeout=3,
                creationflags=CREATE_NO_WINDOW,
            )
            line = (proc.stdout or b"").decode("utf-8", errors="replace").strip().splitlines()
            if line:
                parts = [part.strip() for part in line[0].split(",")]
                used, total = int(parts[0]), int(parts[1])
                utilization = int(parts[2]) if len(parts) > 2 and parts[2] not in ("", "N/A") else None
                temp = float(parts[3]) if len(parts) > 3 and parts[3] not in ("", "N/A") else None
                result = {
                    "usedMB": used,
                    "totalMB": total,
                    "percent": round(used * 100 / total) if total else 0,
                    "utilization": utilization,
                    "tempC": temp,
                }
        except Exception:
            result = None
        with self._gpu_lock:
            self._gpu_cache = (time.time(), result)
        return result

    # ------------------------------------------------------------------ stop
    def _kill_tree(self, pid: int) -> None:
        try:
            proc = psutil.Process(pid)
        except psutil.NoSuchProcess:
            return
        targets = []
        try:
            targets = proc.children(recursive=True)
        except (psutil.Error, OSError):
            targets = []
        targets.append(proc)
        for target in targets:
            try:
                target.terminate()
            except (psutil.Error, OSError):
                pass
        _gone, alive = psutil.wait_procs(targets, timeout=5)
        for target in alive:
            try:
                target.kill()
            except (psutil.Error, OSError):
                pass
        psutil.wait_procs(alive, timeout=3)

    @staticmethod
    def _set_job_progress(job, percent: int, phase: str | None = None) -> None:
        if job is not None and hasattr(job, "set_progress"):
            job.set_progress(percent, phase)

    @staticmethod
    def _resolve_progress_range(job, explicit_range: tuple[int, int] | None) -> tuple[int, int] | None:
        if explicit_range is not None:
            return explicit_range
        if job is not None and str(getattr(job, "action", "")).startswith("service."):
            return (0, 96)
        return None

    def stop(self, sid: str, job=None, _progress_range: tuple[int, int] | None = None) -> dict:
        if sid not in self.order or self.catalog.get(sid, {}).get("external"):
            raise ServiceError("这个服务不能由面板停止")
        if not entry_enabled(self.catalog.get(sid, {})):
            raise ServiceError("这个连接器已在 connector.json 里停用")
        lock = self._locks[sid]
        if not lock.acquire(blocking=False):
            raise ServiceError("该服务正在处理另一个操作")
        try:
            definition = self._definition(sid)
            _progress_range = self._resolve_progress_range(job, _progress_range)
            if _progress_range:
                self._set_job_progress(job, max(_progress_range[0], 15), f"停止 {definition['name']}")
            if job:
                job.log(f"停止 {definition['name']}")
            if definition["detector"] == "guard-lock":
                guard = self._guard_status()
                if not guard["running"]:
                    lock_path, _pid = self._guard_lock()
                    try:
                        lock_path.unlink()
                    except OSError:
                        pass
                    return {"alreadyStopped": True, "killed": []}
                ok, text = self._verify(int(guard["pid"]), definition["markers"])
                if not ok:
                    raise ServiceError(f"守卫 PID {guard['pid']} 命令行不匹配，拒绝停止：{text[:160]}")
                self._kill_tree(int(guard["pid"]))
                time.sleep(0.5)
                try:
                    self._guard_lock()[0].unlink()
                except OSError:
                    pass
                return {
                    "alreadyStopped": False,
                    "killed": [{"pid": guard["pid"], "markers": " ".join(definition["markers"])}],
                }

            ports = [int(p) for p in definition["ports"]]
            owners = self.port_pids(ports)
            all_pids = sorted({pid for pids in owners.values() for pid in pids})
            if not all_pids:
                return {"alreadyStopped": True, "killed": []}
            verified = []
            for pid in all_pids:
                ok, text = self._verify(pid, definition["markers"])
                if not ok:
                    details = ", ".join(f"{p}:{owners.get(p, [])}" for p in ports if owners.get(p))
                    raise ServiceError(
                        f"端口 {ports} 被未识别的进程占用（PID {pid}），已拒绝停止。"
                        f"命令行：{text[:200] or '不可读'}；{details}"
                    )
                verified.append({"pid": pid, "cmdline": text[:220]})
            for item in verified:
                self._kill_tree(int(item["pid"]))
            deadline = time.time() + 6
            while time.time() < deadline and any(self.port_up(port) for port in ports):
                time.sleep(0.4)
            if _progress_range:
                self._set_job_progress(job, _progress_range[1], f"已停止 {definition['name']}")
            return {"alreadyStopped": False, "killed": verified}
        finally:
            self.invalidate_status()
            lock.release()

    # ----------------------------------------------------------------- start
    def _cmd_for(self, sid: str) -> tuple[list[str], Path]:
        """Build the launch command from the manifest entry, not from a per-service branch."""
        definition = self._definition(sid)
        spec = definition["entry"].get("start") or {}
        if not spec:
            raise ServiceError(f"{definition['name']} 没有配置启动命令（connector.json 的 start 字段）")
        kind = str(spec.get("kind") or "").lower()
        script = self._format(str(spec.get("script") or ""))
        args = [self._format(str(arg)) for arg in spec.get("args") or []]
        cwd = self.root
        if spec.get("cwd"):
            raw_cwd = Path(self._format(str(spec["cwd"])))
            cwd = raw_cwd if raw_cwd.is_absolute() else (self.root / raw_cwd)
        if kind == "powershell":
            return [self.ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(self.root / script), *args], cwd
        if kind == "python":
            return [self.py, str(self.root / script), *args], cwd
        if kind == "node":
            node_exe = self._format(str(spec.get("nodeExe"))) if spec.get("nodeExe") else ""
            return [str(self.root / node_exe) if node_exe else self.node, script, *args], cwd
        if kind == "exe":
            raw_exe = str(spec.get("exe") or "").strip()
            exe = self._format(raw_exe).strip()
            if not exe:
                if "{ollama}" in raw_exe:
                    raise ServiceError("未检测到 Ollama 可执行文件，请先安装 Ollama")
                raise ServiceError(f"{definition['name']} 的启动可执行路径为空")
            return [exe, *args], cwd
        if kind == "command":
            raw_cmd = self._format(str(spec.get("command") or "")).strip()
            if not raw_cmd:
                raise ServiceError(f"{definition['name']} 的启动命令为空")
            parts = [part.strip('"') for part in shlex.split(raw_cmd, posix=False) if part.strip()]
            if not parts:
                raise ServiceError(f"{definition['name']} 的启动命令无法解析")
            return [*parts, *args], cwd
        raise ServiceError(f"未知的启动类型：{kind}")

    def _ready_probe(self, sid: str, definition: dict, ports: list[int]):
        spec = definition["entry"].get("ready") or {}
        kind = str(spec.get("kind") or "port")
        if kind == "health":
            return lambda: self._health_ok(definition, self._health(sid, definition))
        if kind == "lockfile":
            return lambda: bool(self._guard_status()["running"])
        return lambda: bool(ports) and self.port_up(ports[0])

    def _start(self, sid: str, job=None, _progress_range: tuple[int, int] | None = None) -> dict:
        definition = self._definition(sid)
        ports = [int(x) for x in definition["ports"]]
        _progress_range = self._resolve_progress_range(job, _progress_range)
        lo, hi = _progress_range or (0, 96)
        if definition["detector"] == "guard-lock":
            if self._guard_status()["running"]:
                self._adopt_service(sid)
                if _progress_range:
                    self._set_job_progress(job, hi, f"{definition['name']} 已在运行")
                return {"alreadyRunning": True}
        elif ports and all(self.port_up(port) for port in ports):
            self._adopt_service(sid)
            if _progress_range:
                self._set_job_progress(job, hi, f"{definition['name']} 已在运行")
            return {"alreadyRunning": True}

        name = definition["name"]
        for need in definition.get("requires") or []:
            need_ports = [int(x) for x in self._definition(need)["ports"]]
            if need_ports and not self.port_up(need_ports[0]):
                raise ServiceError(f"{name} 需要 {self._definition(need)['name']} 先启动")

        if _progress_range:
            self._set_job_progress(job, lo + max(1, int((hi - lo) * 0.2)), f"启动 {name}")
        if job:
            job.log(f"启动 {name}")
        cmd, cwd = self._cmd_for(sid)
        logs = definition["entry"].get("logs") or {}
        err_name = str(self._format(logs.get("err") or f"control-{sid}.err.log"))
        self._spawn(
            cmd,
            cwd,
            str(self._format(logs.get("out") or f"control-{sid}.out.log")),
            err_name,
        )
        if _progress_range:
            self._set_job_progress(job, lo + max(2, int((hi - lo) * 0.55)), f"等待 {name} 就绪")
        timeout = float((definition["entry"].get("ready") or {}).get("seconds") or 30)
        label = f"{name} {ports[0]}" if ports else name
        ok = self._wait(self._ready_probe(sid, definition, ports), timeout, job, label)
        log_tail = ""
        log_name = str(definition["entry"].get("logTail") or "")
        if log_name:
            log_tail = self._read_tail(self.log_dir / log_name, 30)
        if not log_tail:
            log_tail = self._read_tail(self.log_dir / err_name, 30)
        if not ok:
            if job and log_tail:
                job.log(log_tail)
            raise ServiceError(f"{name} 启动超时/失败，见 logs 目录")
        if job and log_tail:
            job.log(log_tail)
        adopted = self._adopt_service(sid)
        if job and adopted:
            job.log(f"已纳入面板托管：PID {', '.join(str(pid) for pid in adopted)}")
        if _progress_range:
            self._set_job_progress(job, hi, f"{name} 已就绪")
        return {"started": True, "ready": True, "managed": adopted}

    # ---------------------------------------------------------- public verbs
    def _assert_controllable(self, sid: str, verb: str) -> None:
        if sid not in self.order:
            raise ServiceError(f"未知服务：{sid}（不在 connector.json 里）")
        if self.catalog.get(sid, {}).get("external"):
            raise ServiceError(f"这个服务不能由面板{verb}")
        if not entry_enabled(self.catalog.get(sid, {})):
            raise ServiceError("这个连接器已在 connector.json 里停用")

    def start(self, sid: str, job=None, _progress_range: tuple[int, int] | None = None) -> dict:
        self._assert_controllable(sid, "启动")
        lock = self._locks[sid]
        if not lock.acquire(blocking=False):
            raise ServiceError("该服务正在处理另一个操作")
        try:
            return self._start(sid, job, _progress_range=_progress_range)
        finally:
            self.invalidate_status()
            lock.release()

    def restart(self, sid: str, job=None) -> dict:
        self._assert_controllable(sid, "重启")
        lock = self._locks[sid]
        if not lock.acquire(blocking=False):
            raise ServiceError("该服务正在处理另一个操作")
        try:
            self.stop(sid, job, _progress_range=(5, 45))
            time.sleep(0.8)
            return self._start(sid, job, _progress_range=(45, 96))
        finally:
            lock.release()

    def _group(self, name: str) -> list[str]:
        return [sid for sid in self.order if self.catalog.get(sid, {}).get("group") == name and entry_enabled(self.catalog[sid])]

    def core_start(self, job=None) -> dict:
        """Start the core group, then the QQ runtime/guard; the host is the stop point."""
        results = {}
        host = str((self.catalog.get("pet") or {}).get("id") or "pet")
        core_sids = [sid for sid in self._group("core") if not self._definition(sid).get("external")]
        qq_sids = [sid for sid in self._group("qq") if sid != "guard" and not self._definition(sid).get("external")]
        guard = self.catalog.get("guard") or {}
        has_guard = "guard" in self.order and entry_enabled(guard)
        total = max(1, len(core_sids) + len(qq_sids) + (1 if has_guard else 0))
        step = 0

        def next_range(label: str) -> tuple[int, int]:
            nonlocal step
            lo = min(92, int(5 + (90 * step) / total))
            step += 1
            hi = min(96, int(5 + (90 * step) / total))
            self._set_job_progress(job, lo, f"{label} ({step}/{total})")
            return (lo, max(lo + 2, hi))

        for sid in core_sids:
            definition = self._definition(sid)
            rng = next_range(f"启动 {definition['name']}")
            try:
                results[sid] = self.start(sid, job, _progress_range=rng)
            except ServiceError as exc:
                if job:
                    job.log(f"{sid}: {exc}")
                results[sid] = {"error": str(exc)}
                if sid == host:
                    return results
        # QQ processes are part of "start core" so attaching after opening QQ
        # needs no separate service starts. The QQ client itself stays external.
        for sid in qq_sids:
            definition = self._definition(sid)
            rng = next_range(f"启动 {definition['name']}")
            try:
                if job:
                    job.log(f"启动 QQ 通道：{sid}")
                results[sid] = self.start(sid, job, _progress_range=rng)
            except ServiceError as exc:
                if job:
                    job.log(f"{sid}: {exc}")
                results[sid] = {"error": str(exc)}
        requires = [str(x) for x in guard.get("requires") or []]
        up = True
        for need in requires:
            need_ports = [int(x) for x in self._definition(need)["ports"]]
            if need_ports and not self.port_up(need_ports[0]):
                up = False
        if has_guard and up:
            rng = next_range("启动 QQ 守卫")
            try:
                results["guard"] = self.start("guard", job, _progress_range=rng)
            except ServiceError as exc:
                if job:
                    job.log(f"guard: {exc}")
                results["guard"] = {"error": str(exc)}
        self._set_job_progress(job, 98, "完成核心启动")
        return results

    def core_stop(self, job=None) -> dict:
        """Stop the host first, then voice; stop the QQ processes started with core."""
        results = {}
        core_sids = [sid for sid in reversed(self._group("core")) if not self._definition(sid).get("external")]
        qq_sids = [sid for sid in reversed(self._group("qq")) if sid != "qq_client" and not self._definition(sid).get("external")]
        all_sids = core_sids + qq_sids
        total = max(1, len(all_sids))
        for idx, sid in enumerate(all_sids):
            definition = self._definition(sid)
            lo = min(92, int(5 + (90 * idx) / total))
            hi = min(96, int(5 + (90 * (idx + 1)) / total))
            self._set_job_progress(job, lo, f"停止 {definition['name']} ({idx + 1}/{total})")
            try:
                results[sid] = self.stop(sid, job, _progress_range=(lo, max(lo + 2, hi)))
            except ServiceError as exc:
                if job:
                    job.log(f"{sid}: {exc}")
                results[sid] = {"error": str(exc)}
        self._set_job_progress(job, 98, "已停止全部服务")
        return results
