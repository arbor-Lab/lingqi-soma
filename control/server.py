#!/usr/bin/env python3
r"""Local control panel for the companion stack.

Run with:  pythonw.exe control\server.py
Bind:      127.0.0.1 only.  Token: <data dir>\control\.session-token
Locations: resolved by control/paths.py (program dir / data dir); nothing here is machine-specific.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import psutil

import connector_manifest
import extensions_registry
import logs_api
import plugin_config
import plugin_status
import providers_config
import data_admin
import data_backup
import douyin_status
import memory_annotations
import stickers_admin
import vision_config
import model_config
import persona_parser
import paths as cb_paths
from jobs import JobManager
from qq_status import QQError, QQStatus
from services import ServiceError, Services
from settings_store import ConflictError, Store, ValidationError
from stardew_status import Stardew, StardewError
from winjob import WinJob

HERE, ROOT, CONFIG, LAYOUT = cb_paths.bootstrap()
CONFIG_PATH = LAYOUT.config_path or (HERE / "config.json")
PANEL = CONFIG.get("panel") or {}
VERSION = str(PANEL.get("version") or "1.0.0")
PORT = int(os.environ.get("COMPANIONBOT_PORT") or PANEL.get("port") or 8123)
HOST = str(PANEL.get("host") or "127.0.0.1")
STARTED_AT = datetime.now().astimezone().isoformat(timespec="seconds")
# The panel's own runtime files (token, lifecycle record, voice cache) belong to
# the data dir, never to the program dir.
RUNTIME_DIR = LAYOUT.data / "control"
CACHE_DIR = LAYOUT.data / "cache"
TOKEN_FILE = RUNTIME_DIR / ".session-token"
STATIC_DIR = HERE / "static"
VOICE_CACHE = CACHE_DIR / "voice-cache.json"
LOG_DIR = LAYOUT.path("logs")
PET_DIR = LAYOUT.path("pet")
PLAYMODE_FILE = PET_DIR / "play-mode.json"
LIFECYCLE_FILE = RUNTIME_DIR / "lifecycle.json"
LIFECYCLE_TOKEN = secrets.token_urlsafe(12)
ACTIVITY_FILE = PET_DIR / "activity.json"
PLAYMODE_STATE_FILE = PET_DIR / "play-mode-state.json"
try:
    PANEL_CREATED = psutil.Process(os.getpid()).create_time()
except Exception:
    PANEL_CREATED = 0.0
CREATE_NO_WINDOW = 0x08000000
CREATE_BREAKAWAY_FROM_JOB = 0x01000000

for required in (LOG_DIR, RUNTIME_DIR, CACHE_DIR):
    required.mkdir(parents=True, exist_ok=True)
LOG_LOCK = threading.Lock()


def log(message: str) -> None:
    line = f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}"
    try:
        print(line, flush=True)
    except Exception:
        pass
    try:
        with LOG_LOCK:
            with open(LOG_DIR / "control.log", "a", encoding="utf-8") as handle:
                handle.write(line + "\n")
    except OSError:
        pass


JOB = WinJob(log=log)
STORE = Store(ROOT, CONFIG, layout=LAYOUT)
JOBS = JobManager()
SERVICES = Services(ROOT, CONFIG, job=JOB, log=log, layout=LAYOUT)
QQ = QQStatus(ROOT, CONFIG, SERVICES, STORE, layout=LAYOUT)
SD = Stardew(ROOT, CONFIG, SERVICES, job=JOB, log=log, layout=LAYOUT)
PLUGINS = plugin_status.PluginScanner(ROOT, CONFIG, layout=LAYOUT)
PLUGIN_CFG = plugin_config.PluginConfig(ROOT, CONFIG, layout=LAYOUT)



def connector_file() -> Path:
    return connector_manifest.manifest_path(LAYOUT)


def connector_view() -> dict:
    """The connector.json contents in the shape the panel shows."""
    data = connector_manifest.load_manifest(LAYOUT)
    items = []
    for entry in connector_manifest.entries(data):
        items.append({
            "id": entry.get("id"),
            "name": entry.get("name") or entry.get("id"),
            "subtitle": entry.get("subtitle") or "",
            "group": entry.get("group") or "",
            "enabled": connector_manifest.entry_enabled(entry),
            "external": bool(entry.get("external")),
            "plugin": entry.get("plugin") or "",
            "ports": [port.get("default") for port in entry.get("ports") or [] if isinstance(port, dict)],
            "requires": entry.get("requires") or [],
            "note": entry.get("note") or "",
        })
    return {"path": str(connector_file()), "services": items}


def toggle_connector(sid: str, enabled: bool) -> dict:
    """Turn one connector on or off by editing connector.json; no code changes."""
    if not sid:
        raise ApiError(400, "缺少连接器 id")
    data = connector_manifest.load_manifest(LAYOUT)
    target = None
    for entry in data.get("services") or []:
        if isinstance(entry, dict) and entry.get("id") == sid:
            target = entry
            break
    if target is None:
        raise ApiError(404, f"connector.json 里没有 {sid}")
    if target.get("external"):
        raise ApiError(400, "外部服务（QQ 客户端）不由面板启停")
    target["enabled"] = bool(enabled)
    connector_manifest.save_manifest(LAYOUT, data)
    SERVICES.reload_manifest()
    invalidate_overview()
    log(f"连接器{'启用' if enabled else '停用'}：{sid}")
    return {"id": sid, "enabled": bool(enabled), "path": str(connector_file())}


def toggle_bundle(name: str, enabled: bool) -> dict:
    """Enable/disable a DSH plugin by editing the profile's bundle list.

    This is the panel's wrapper around `dsh plugin add|remove`; it deliberately does not
    invent its own mechanism, and it cannot take effect without restarting the host.
    """
    name = str(name or "").strip()
    if not name:
        raise ApiError(400, "缺少插件名")
    profile = str(CONFIG.get("dshProfile") or "companion")
    dsh = str(CONFIG.get("dshCommand") or "dsh.cmd")
    profile_dir = LAYOUT.dsh_profile_dir(CONFIG)
    package_file = profile_dir / "package.json"
    spec = name
    try:
        pkg = json.loads(package_file.read_text("utf-8"))
        dep = (pkg.get("dependencies") or {}).get(name)
        if isinstance(dep, str) and dep.startswith("link:"):
            spec = dep
    except (OSError, ValueError):
        pkg = {}
    verb = "add" if enabled else "remove"
    cmd = [dsh, "plugin", "--profile", profile, verb, spec]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=180, cwd=str(ROOT))
    except FileNotFoundError:
        raise ApiError(500, f"找不到 DSH CLI：{dsh}") from None
    except subprocess.TimeoutExpired:
        raise ApiError(500, "dsh plugin 超时") from None
    output = ((proc.stdout or b"").decode("utf-8", "replace") + (proc.stderr or b"").decode("utf-8", "replace")).strip()
    if proc.returncode != 0:
        raise ApiError(500, output[-400:] or f"dsh plugin 返回 {proc.returncode}")
    PLUGINS.invalidate()
    invalidate_overview()
    log(f"插件{'启用' if enabled else '停用'}：{name}（需重启核心）")
    return {"name": name, "enabled": bool(enabled), "requiresRestart": True, "output": output[-400:]}

DATA = data_admin.DataAdmin(ROOT, CONFIG, layout=LAYOUT)
PREVIEW_LOCK = threading.Lock()

class _ReadCache:
    """Thread-safe short-TTL cache for expensive disk/aggregation read endpoints."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._entries: dict[str, tuple[float, object]] = {}

    def get_or_build(self, key: str, ttl_seconds: float, builder, force: bool = False):
        if not force:
            now = time.time()
            with self._lock:
                hit = self._entries.get(key)
                if hit is not None and now - hit[0] < ttl_seconds:
                    return hit[1]
        value = builder()
        with self._lock:
            self._entries[key] = (time.time(), value)
        return value

    def invalidate(self, *keys: str) -> None:
        with self._lock:
            if not keys:
                self._entries.clear()
                return
            for key in keys:
                self._entries.pop(key, None)

    def invalidate_prefix(self, prefix: str) -> None:
        with self._lock:
            for key in [k for k in self._entries if k.startswith(prefix)]:
                self._entries.pop(key, None)

    def invalidate_all(self) -> None:
        with self._lock:
            self._entries.clear()


HTTPD = None
SHUTTING_DOWN = False
OVERVIEW_LOCK = threading.Lock()
OVERVIEW_CACHE: tuple[float, dict | None] = (0.0, None)
OVERVIEW_BUILD_LOCK = threading.Lock()
READ_CACHE = _ReadCache()


class ApiError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def load_token() -> str:
    try:
        token = TOKEN_FILE.read_text("utf-8").strip()
        if token:
            return token
    except OSError:
        pass
    token = secrets.token_urlsafe(32)
    try:
        TOKEN_FILE.write_text(token, encoding="utf-8")
    except OSError:
        pass
    return token


TOKEN = load_token()


def invalidate_overview() -> None:
    global OVERVIEW_CACHE
    with OVERVIEW_LOCK:
        OVERVIEW_CACHE = (0.0, None)
    READ_CACHE.invalidate_all()


def _safe(fn, default=None):
    try:
        return fn()
    except Exception as exc:  # noqa: BLE001
        log(f"snapshot partial failure: {exc}")
        return default


def read_playmode() -> dict:
    """The manual play-mode flag, i.e. what the panel toggle last wrote."""
    try:
        raw = json.loads(PLAYMODE_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {"on": False, "at": None, "by": None}
    if not isinstance(raw, dict):
        return {"on": False, "at": None, "by": None}
    return {"on": raw.get("on") is True, "at": raw.get("at"), "by": raw.get("by")}


def write_playmode(on: bool) -> dict:
    PLAYMODE_FILE.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "on": bool(on),
        "at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "by": "manual",
    }
    tmp = PLAYMODE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
    tmp.replace(PLAYMODE_FILE)
    return read_playmode()


def playmode_snapshot(game_running: bool | None = None) -> dict:
    """Automatic play mode: game/entertainment running turns it on; no manual switch."""
    if game_running is None:
        game_running = bool(_safe(lambda: SD.game_processes(), []))
    effective = bool(game_running)
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    reason = "星露谷运行中" if effective else "仅 QQ 对话"
    declaration = (
        "进入游玩模式：检测到星露谷运行，本地模型自动降档并提高显存预留"
        if effective else
        "退出游玩模式：星露谷已关闭，本地模型回到日常档"
    )
    previous = {}
    try:
        previous = json.loads(PLAYMODE_STATE_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        pass
    if bool(previous.get("effective")) != effective or previous.get("reason") != reason:
        changed_at = now
        payload = {
            "effective": effective,
            "reason": reason,
            "declaration": declaration,
            "changedAt": changed_at,
        }
        try:
            PLAYMODE_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            PLAYMODE_STATE_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
        except OSError:
            pass
        log(declaration)
    else:
        changed_at = previous.get("changedAt") or now
    return {
        "on": effective,
        "effective": effective,
        "auto": True,
        "gameRunning": bool(game_running),
        "reason": reason,
        "declaration": declaration,
        "changedAt": changed_at,
    }


def read_activity() -> dict:
    data = {}
    try:
        raw = json.loads(ACTIVITY_FILE.read_text("utf-8"))
        if isinstance(raw, dict):
            data = raw
    except (OSError, ValueError):
        pass
    mode = str(data.get("mode") or "chat")
    if mode not in ("chat", "stardew"):
        mode = "chat"
    labels = {"chat": "QQ 对话", "stardew": "星露谷模式"}
    return {
        "mode": mode,
        "label": labels[mode],
        "entertainment": mode != "chat",
        "since": data.get("since"),
        "changedAt": data.get("changedAt"),
        "reason": data.get("reason"),
        "declaration": data.get("declaration"),
    }


def write_activity(mode: str, reason: str) -> dict:
    labels = {"chat": "QQ 对话", "stardew": "星露谷模式"}
    declarations = {
        "chat": "回到 QQ 对话模式",
        "stardew": "进入星露谷模式，QQ 对话保持",
    }
    if mode not in labels:
        raise ApiError(400, "未知活动模式")
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    previous = read_activity()
    payload = {
        "mode": mode,
        "label": labels[mode],
        "since": now if previous.get("mode") != mode else (previous.get("since") or now),
        "changedAt": now,
        "reason": reason,
        "declaration": declarations[mode],
    }
    ACTIVITY_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = ACTIVITY_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
    tmp.replace(ACTIVITY_FILE)
    log(f"活动模式 → {payload['declaration']}（{reason}）")
    invalidate_overview()
    return {**payload, "entertainment": mode != "chat"}


def _pet_json(path: str, timeout: float = 1.5):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}{path}", timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _load_voices() -> list[dict]:
    breeze = SERVICES.ports.get("breeze", 8080)
    raw = _safe(lambda: SERVICES._http_json(f"http://127.0.0.1:{breeze}/v1/voices", timeout=4.0), None)
    voices: list[dict] = []
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            voices.append(
                {
                    "id": str(item.get("id")),
                    "seconds": item.get("seconds"),
                    "description": str(item.get("description") or ""),
                    "registered": True,
                }
            )
    if voices:
        try:
            VOICE_CACHE.write_text(json.dumps(voices, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError:
            pass
        return voices
    try:
        cached = json.loads(VOICE_CACHE.read_text("utf-8"))
        if isinstance(cached, list):
            return [item for item in cached if isinstance(item, dict) and item.get("id")]
    except (OSError, ValueError):
        pass
    return []


def _read_gateway() -> tuple[dict, int]:
    return STORE.read_gateway()


def _pet_health():
    return _safe(lambda: SERVICES._pet_health(), None)


def _douyin_payload() -> dict:
    data = douyin_status.snapshot(LAYOUT, CONFIG, _pet_health())
    try:
        vision = vision_config.read(LAYOUT)
        data["vision"] = {
            "mode": vision.get("mode"),
            "localModel": (vision.get("local") or {}).get("model"),
            "apiModel": (vision.get("api") or {}).get("model"),
        }
    except Exception:
        data["vision"] = None
    return data


def _pet_state():
    return _pet_json("/state")


def _current_model_label() -> str:
    view = _safe(lambda: model_config.view(LAYOUT), {})
    if isinstance(view, dict) and view.get("configured") and view.get("provider") and view.get("model"):
        return f"{view['provider']}/{view['model']}"
    return ""


def _run_with_runtime_sync(scopes: list[str], action: str, mutate_fn) -> tuple[dict, dict]:
    """Coordinate live pet / snowluma services around scoped clear or restore mutations."""
    hot_synced: list[str] = []
    restarted: list[str] = []
    warnings: list[str] = []
    stopped_services: list[str] = []

    pet_up = _pet_health() is not None
    qq_up = bool(_safe(lambda: SERVICES.port_up(SERVICES.ports.get("snowluma", 5099)), False))
    need_pet_restart = pet_up and ("relationship" in scopes or (action == "restore" and "sessions" in scopes))
    need_qq_restart = qq_up and ("qq" in scopes)

    try:
        if need_pet_restart:
            try:
                SERVICES.stop("pet")
                stopped_services.append("pet")
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"停止陪玩核心失败：{exc}")
        if need_qq_restart:
            try:
                SERVICES.stop("snowluma")
                stopped_services.append("snowluma")
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"停止 SnowLuma 失败：{exc}")

        new_sid: str | None = None
        before_clear = None
        if action == "clear" and "sessions" in scopes and pet_up and not need_pet_restart:
            new_sid = str(uuid.uuid4())

            def _before_clear(sid: str | None) -> None:
                try:
                    STORE.post_json(
                        f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/reset-session",
                        {"sessionId": sid},
                        timeout=10.0,
                    )
                    hot_synced.append("sessions")
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"热同步会话到核心失败：{exc}")

            before_clear = _before_clear

        result = mutate_fn(new_sid, before_clear)

        if action == "clear" and "panel_chat" in scopes and pet_up and not need_pet_restart:
            try:
                STORE.post_json(
                    f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/chat/clear",
                    {},
                    timeout=5.0,
                )
                hot_synced.append("panel_chat")
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"热清空内置聊天失败：{exc}")
    finally:
        for svc_id in stopped_services:
            try:
                SERVICES.start(svc_id)
                restarted.append(svc_id)
                if svc_id == "snowluma":
                    warnings.append("SnowLuma 已重启，QQ 附着连接已断开，请到 QQ 连接页重新连接")
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"重启服务 {svc_id} 失败：{exc}")

    return result, {"hotSynced": hot_synced, "restarted": restarted, "warnings": warnings}


PET_URL_RE = re.compile(r"dsh web:\s*(http://127\.0\.0\.1:\d+/\?token=[A-Za-z0-9_-]+)")


def pet_gui_url() -> str:
    fallback = f"http://127.0.0.1:{SERVICES.ports.get('petGui', 1120)}/"
    try:
        raw = (LOG_DIR / "pet_host.out.log").read_bytes()
    except OSError:
        return fallback
    matches = PET_URL_RE.findall(raw.decode("utf-8", errors="replace"))
    return matches[-1] if matches else fallback


def _qq_snapshot(gw, fresh=False):
    return _safe(lambda: QQ.snapshot(gw, fresh=fresh), {"config": gw, "error": "snapshot failed"})


def _stardew_snapshot(fresh=False):
    return _safe(lambda: SD.snapshot(fresh=fresh), {"error": "snapshot failed"})


def _find_service(services: list[dict], sid: str):
    return next((item for item in services if item.get("id") == sid), None)


def build_overview() -> dict:
    gw, _gw_mtime = _read_gateway()
    with ThreadPoolExecutor(max_workers=6) as pool:
        f_services = pool.submit(lambda: _safe(lambda: SERVICES.status_all(), []))
        f_health = pool.submit(lambda: _safe(_pet_health, None))
        f_state = pool.submit(lambda: _safe(_pet_state, None))
        f_qq = pool.submit(lambda: _safe(lambda: _qq_snapshot(gw), {}))
        f_sd = pool.submit(lambda: _safe(_stardew_snapshot, {}))
        f_gpu = pool.submit(lambda: _safe(lambda: SERVICES.gpu(), None))
        f_persona = pool.submit(lambda: _safe(lambda: STORE.read_persona(), {"text": "", "length": 0, "mtimeNs": 0}))
        f_plugins = pool.submit(lambda: _safe(lambda: PLUGINS.scan(), {}))
        f_ollama = pool.submit(lambda: _safe(lambda: plugin_status.ollama_snapshot(), {}))
        f_vision = pool.submit(lambda: _safe(lambda: vision_config.snapshot(LAYOUT), {}))
        f_stickers = pool.submit(lambda: _safe(lambda: stickers_admin.summary(LAYOUT), {"count": 0, "bySource": {}, "tagsCount": 0}))
        f_plug_cfg = pool.submit(lambda: _safe(lambda: PLUGIN_CFG.list(), {"plugins": []}))

    services = f_services.result()
    health = f_health.result()
    state = f_state.result()
    qq = f_qq.result()
    sd = f_sd.result()
    gpu = f_gpu.result()
    persona = f_persona.result()
    plugins_snap = f_plugins.result()
    ollama_snap = f_ollama.result()
    vision_snap = f_vision.result()
    stickers_snap = f_stickers.result()
    plug_cfg_list = f_plug_cfg.result()

    pet = _find_service(services, "pet") or {}
    breeze = _find_service(services, "breeze") or {}
    speaker = _find_service(services, "speaker") or {}
    snow = _find_service(services, "snowluma") or {}
    guard = _find_service(services, "guard") or {}

    # Score, level and turn counting come from the dsh-relationship plugin (/state).
    relationship = (state or {}).get("relationship") or {}
    effective_voice = (health or {}).get("voice") if isinstance(health, dict) else None
    loaded = (qq or {}).get("snowluma", {}).get("loaded") or []
    bots = [str(x) for x in (gw.get("bot_uins") or [])]
    bot_uin = bots[0] if bots else ""
    attached = [item for item in loaded if item.get("loggedIn") and item.get("uin")]
    loaded_uin = attached[0]["uin"] if attached else ""
    onebot = (qq or {}).get("onebot") or {}
    login = onebot.get("login") or {}
    guard_state = (qq or {}).get("guard") or (guard.get("detail") or {})
    consistency = (qq or {}).get("consistency") or {"warnings": [], "ok": True}
    config = gw

    voice_enabled = config.get("voice_enabled") is not False
    voice = {
        "enabled": voice_enabled,
        "chance": effective_voice.get("chance") if effective_voice else config.get("voice_chance", 0.65),
        "maxChars": effective_voice.get("maxChars") if effective_voice else config.get("voice_max_chars", 40),
        "voiceId": effective_voice.get("voiceId") if effective_voice else config.get("voice_id", ""),
        "cfgScale": effective_voice.get("cfgScale") if effective_voice else config.get("voice_cfg_scale", 1.0),
        "envOverride": bool(effective_voice.get("envOverride")) if effective_voice else False,
        "lastError": effective_voice.get("lastSynthError") if effective_voice else None,
        "breezeUp": (breeze.get("state") == "up"),
        "speakerUp": (speaker.get("state") == "up"),
        "hostUp": bool(health),
        "pluginReady": bool(effective_voice),
    }
    persona_list = _safe(lambda: STORE.list_personas(), {"activeName": "", "items": []})
    persona_cap = {
        "chars": ((state or {}).get("personaLength") if state else None) or persona.get("length") or 0,
        "hostUp": bool(health),
        "mtimeNs": persona.get("mtimeNs") or 0,
        "activeId": persona_list.get("activeId") or "",
        "activeName": persona_list.get("activeName") or "",
        "personaCount": len(persona_list.get("items") or []),
        "level": relationship.get("level"),
        "score": relationship.get("score"),
        "mood": relationship.get("mood"),
        "turnsTotal": relationship.get("turnsTotal"),
        "experiences": relationship.get("experiences"),
        "lastInteraction": relationship.get("lastInteraction"),
        "sessionId": (state or {}).get("sessionId"),
    }
    qq_cap = {
        "snowlumaUp": bool((qq or {}).get("snowluma", {}).get("up")),
        "onebotUp": bool(onebot.get("up")),
        "onebotLogin": login,
        "qqClient": (qq or {}).get("qqClient") or {},
        "channelUp": bool(pet.get("state") in ("up", "degraded") and health),
        "dryRun": bool((health or {}).get("dryRun")) if health else config.get("dry_run", True),
        "masters": config.get("master_uins") or [],
        "botUin": bot_uin,
        "loaded": loaded,
        "loadedUin": loaded_uin,
        "attached": bool(loaded_uin and loaded_uin == bot_uin),
        "mismatch": bool(loaded_uin and loaded_uin != bot_uin),
        "guardRunning": bool(guard_state.get("running")),
        "consistency": consistency,
        "lastEventAt": (health or {}).get("lastEventAt") if health else None,
        "lastOutgoing": (health or {}).get("lastOutgoing") if health else None,
    }
    bridge = (sd or {}).get("bridge") or {}
    game = (sd or {}).get("game") or {}
    activity = read_activity()
    if game.get("running") and activity.get("mode") == "chat":
        activity = write_activity("stardew", "检测到星露谷已在运行")
    elif not game.get("running") and activity.get("mode") == "stardew":
        try:
            launching = bool(JOBS.active_for("stardew"))
        except Exception:
            launching = False
        if not launching:
            activity = write_activity("chat", "星露谷已退出")
    data = (sd or {}).get("data") or {}
    stardew_cap = {
        "bridgeUp": bool(bridge.get("up")),
        "bridgeStatus": bridge.get("status"),
        "toolCount": bridge.get("toolCount"),
        "gameRunning": bool(game.get("running")),
        "gameManaged": bool(game.get("managed")),
        "dataAgeSec": data.get("ageSec"),
        "canTool": bool((sd or {}).get("canTool")),
        "reason": (sd or {}).get("reason"),
        "summary": {
            "day": data.get("day"),
            "season": data.get("season"),
            "clock": data.get("clock"),
            "location": data.get("location"),
            "weather": data.get("weather"),
        },
    }
    cfg_map = {e.get("id"): e for e in (plug_cfg_list.get("plugins") or []) if isinstance(e, dict) and e.get("id")}
    ext_snap = _safe(
        lambda: extensions_registry.snapshot_extensions(LAYOUT, plugins_snap, cfg_map),
        {"extensions": [], "corePlugins": [], "prefs": {"favorites": [], "aliases": {}}},
    )
    ext_enabled = {e["id"]: bool(e.get("enabled")) for e in ext_snap.get("extensions") or []}
    ollama_svc = _find_service(services, "ollama") or {}
    voice_provs = _safe(lambda: providers_config.list_voice_providers(LAYOUT, SERVICES, service_statuses=services), {})
    runtime_provs = _safe(lambda: providers_config.list_runtime_providers(LAYOUT, SERVICES, service_statuses=services), {})
    data_summary = _safe(
        lambda: DATA.summary_counts(memory_enabled=ext_enabled.get("ext-fish-memory", True), qq_enabled=ext_enabled.get("ext-qq", True)),
        {"counts": {}, "activeId": ""},
    )

    alerts: list[dict] = []
    if not health:
        alerts.append(
            {
                "level": "info",
                "kind": "core_standby",
                "dismissible": True,
                "action": "core-start",
                "actionLabel": "启动核心",
                "title": "陪玩核心处于待机状态",
                "detail": "启动核心后将一并拉起发声桥、语音与通道服务。",
            }
        )
    # The model is the owner's own API: without it she stays silent even with the host up.
    try:
        model_view = model_config.view(LAYOUT)
    except model_config.ModelConfigError as exc:
        model_view = {"configured": False, "keySet": bool(model_config.api_key(LAYOUT))}
        alerts.append({"level": "warn", "title": "模型配置无法识别", "detail": f"model.json：{exc}；到「模型接入」重新填写并保存。"})
    if not model_view["configured"]:
        alerts.append({"level": "critical", "title": "模型未配置", "detail": "陪玩不会回复任何消息；到「模型接入」填写你自己的 API。"})
    elif not model_view["keySet"]:
        alerts.append({"level": "critical", "title": "模型缺少 API Key", "detail": f"已选 {model_view['kindLabel']} / {model_view['model']}，但没有密钥；到「模型接入」补上。"})
    elif health and "model" in health and health["model"] != {"provider": model_view["provider"], "model": model_view["model"]}:
        alerts.append(
            {
                "level": "warn",
                "title": "陪玩核心还在用旧模型",
                "detail": f"重启陪玩核心后才会换成 {model_view['kindLabel']} / {model_view['model']}。",
            }
        )
    if qq_cap["mismatch"]:
        alerts.append(
            {
                "level": "critical",
                "title": "挂接的账号不是小号",
                "detail": f"当前挂接 {loaded_uin}，配置的小号是 {bot_uin}。守卫应该会 unload；请立即检查。",
            }
        )
    if qq_cap["dryRun"]:
        alerts.append({"level": "warn", "title": "dry-run 已开启", "detail": "QQ 只写日志、不会真的发送。"})
    for warning in consistency.get("warnings") or []:
        alerts.append({"level": "warn", "title": "QQ 配置不一致", "detail": warning})
    if health and voice["enabled"] and not voice["speakerUp"]:
        alerts.append({"level": "warn", "title": "发声桥未运行", "detail": "语音会退回纯文字；到总览启动发声桥。"})
    if health and voice["enabled"] and not voice["breezeUp"]:
        alerts.append({"level": "warn", "title": "Breeze 未运行", "detail": "语音合成会失败；需要语音时启动 Breeze（实测常驻约 3.7GB 显存）。"})
    if voice["envOverride"]:
        alerts.append({"level": "info", "title": "PET_VOICE_CHANCE 覆盖生效", "detail": "环境变量优先于面板里的语音概率。"})
    if health and not voice["pluginReady"]:
        alerts.append(
            {"level": "warn", "title": "陪玩核心还是旧插件", "detail": "没有 /health.voice，重启陪玩核心后语音/QQ 参数才能热更。"}
        )
    if snow.get("state") == "up" and not qq_cap["onebotUp"] and qq_cap["attached"]:
        alerts.append({"level": "warn", "title": "OneBot 3000 未就绪", "detail": "SnowLuma 在跑但没有监听 3000，可能需要在 WebUI 重新 load。"})
    if snow.get("state") == "up" and not guard_state.get("running"):
        alerts.append({"level": "warn", "title": "QQ 守卫未运行", "detail": "少了一层账号保护；到 QQ 面板启动守卫。"})
    if gpu and voice["breezeUp"] and gpu.get("percent", 0) >= 85:
        alerts.append(
            {
                "level": "warn",
                "title": "显存占用高",
                "detail": f"已用 {gpu['usedMB']}/{gpu['totalMB']} MB；打游戏前建议先停 Breeze，或打开「游玩模式」让本地模型自动降档。",
            }
        )
    if bridge.get("up") and data.get("ageSec") is not None and data.get("ageSec") > 180:
        alerts.append(
            {
                "level": "info",
                "title": "星露谷状态过期",
                "detail": f"bridge_data 已 {data['ageSec']} 秒未更新；游戏可能没开。",
            }
        )
    if game.get("running") and not bridge.get("up"):
        alerts.append(
            {
                "level": "warn",
                "title": "星露谷桥未启动",
                "detail": "游戏在跑，但 MCP 8096 没开；快捷动作不可用。到「星露谷能力」启动桥。",
            }
        )
    if not JOB.enabled:
        alerts.append(
            {
                "level": "warn",
                "title": "进程托管不可用",
                "detail": f"Job Object 未启用（{JOB.last_error or 'unknown'}）；退出面板时只能依赖显式停服。",
            }
        )
    unmanaged = [
        item.get("name")
        for item in services
        if item.get("state") not in ("down", None) and not item.get("external") and not item.get("managed")
    ]
    if JOB.enabled and unmanaged:
        alerts.append(
            {
                "level": "info",
                "title": "有进程未纳入面板托管",
                "detail": "、".join(unmanaged) + "；退出面板时可能不会被自动结束。可重启该服务或退出前手动停止。",
            }
        )
    if game.get("running") and JOB.enabled and not game.get("managed"):
        alerts.append(
            {
                "level": "info",
                "title": "游戏/SMAPI 未纳入面板托管",
                "detail": "退出面板不会自动关闭它；通过面板「启动游戏」启动时可自动托管。",
            }
        )

    return {
        "ok": True,
        "now": datetime.now().astimezone().isoformat(timespec="seconds"),
        "panel": {
            "version": VERSION,
            "pid": os.getpid(),
            "port": PORT,
            "startedAt": STARTED_AT,
            "job": {
                "enabled": JOB.enabled,
                "count": len(JOB.pids()) if JOB.enabled else 0,
                "managedServices": sum(1 for item in services if item.get("managed")),
            },
        },
        "services": services,
        "capabilities": {
            "persona": persona_cap,
            "model": model_view,
            "voice": {
                **voice,
                "activeProviderId": voice_provs.get("activeId") or "breeze-local",
            },
            "vision": {
                "mode": vision_snap.get("mode") or "local",
                "model": ((vision_snap.get("config") or {}).get("local" if vision_snap.get("mode") == "local" else "api") or {}).get("model") or "",
                "ollamaState": ollama_svc.get("state") or "down",
                "activeRuntimeId": runtime_provs.get("activeId") or "ollama-local",
            },
            "stickers": {
                "count": stickers_snap.get("count") or 0,
                "bySource": stickers_snap.get("bySource") or {},
                "tagsCount": stickers_snap.get("tagsCount") or 0,
            },
            "sessions": {
                "memoryPluginEnabled": bool(ext_enabled.get("ext-fish-memory", True)),
                "counts": data_summary.get("counts") or {},
                "activeId": data_summary.get("activeId") or "",
            },
            "qq": qq_cap,
            "stardew": stardew_cap,
            "douyin": douyin_status.capability(LAYOUT, CONFIG, health),
        },
        "extensions": ext_snap,
        "alerts": alerts,
        "gpu": gpu,
        "ollama": ollama_snap,
        "playMode": playmode_snapshot(bool(game.get("running"))),
        "activity": activity,
        "links": {
            "petGui": pet_gui_url(),
            "snowluma": f"http://127.0.0.1:{SERVICES.ports.get('snowluma', 5099)}/",
            "breeze": f"http://127.0.0.1:{SERVICES.ports.get('breeze', 8080)}/",
        },
        "gateway": {"mtimeNs": _gw_mtime, "dryRun": config.get("dry_run", True)},
        "protected": {"desktopDsh": SERVICES.port_up(1097)},
    }


def overview(force: bool = False) -> dict:
    global OVERVIEW_CACHE
    now = time.time()
    if not force:
        with OVERVIEW_LOCK:
            if OVERVIEW_CACHE[1] is not None and now - OVERVIEW_CACHE[0] < 4.0:
                return OVERVIEW_CACHE[1]
    with OVERVIEW_BUILD_LOCK:
        now = time.time()
        if not force:
            with OVERVIEW_LOCK:
                if OVERVIEW_CACHE[1] is not None and now - OVERVIEW_CACHE[0] < 4.0:
                    return OVERVIEW_CACHE[1]
        result = build_overview()
        with OVERVIEW_LOCK:
            OVERVIEW_CACHE = (time.time(), result)
        return result


# --------------------------------------------------------------------- jobs
def _service_worker(target: str, mode: str):
    def worker(job):
        try:
            if mode == "start":
                return SERVICES.start(target, job)
            if mode == "stop":
                return SERVICES.stop(target, job)
            if mode == "restart":
                return SERVICES.restart(target, job)
            raise ApiError(400, f"未知服务动作：{mode}")
        finally:
            invalidate_overview()

    return worker


def _core_worker(mode: str):
    def worker(job):
        try:
            return SERVICES.core_start(job) if mode == "start" else SERVICES.core_stop(job)
        finally:
            invalidate_overview()

    return worker


def _qq_worker(kind: str, params: dict):
    def worker(job):
        try:
            if kind == "preflight":
                return QQ.preflight(job)
            if kind == "attach":
                return QQ.attach(job)
            if kind == "unload":
                return QQ.unload(int(params.get("pid") or 0), job)
            if kind == "connect":
                snow_port = int((CONFIG.get("ports") or {}).get("snowluma") or 5099)
                if not SERVICES.port_up(snow_port):
                    job.set_progress(20, "启动 SnowLuma")
                    job.log("启动 SnowLuma…")
                    SERVICES.start("snowluma", job)
                job.set_progress(55, "挂接 QQ 进程")
                attach_res = QQ.attach(job)
                if not QQ.guard().get("running"):
                    job.set_progress(82, "启动 QQ 守卫")
                    job.log("启动 QQ 守卫…")
                    try:
                        SERVICES.start("guard", job)
                    except ServiceError as exc:
                        job.log(f"QQ 守卫未启动：{exc}")
                QQ.invalidate()
                job.set_progress(98, "完成 QQ 连接")
                return {"connected": True, "attached": attach_res}
            if kind == "disconnect":
                job.set_progress(25, "检测已挂接 QQ 进程")
                pid = int(params.get("pid") or 0)
                if not pid:
                    gw, _mtime = _read_gateway()
                    snap = QQ.snapshot(gw, fresh=True)
                    for item in (snap.get("snowluma") or {}).get("loaded") or []:
                        if item.get("loggedIn") and item.get("pid"):
                            pid = int(item["pid"])
                            break
                job.set_progress(60, "卸载 QQ 挂接")
                res = QQ.unload(pid, job) if pid else {"skipped": True, "reason": "当前未挂接 QQ 进程"}
                QQ.invalidate()
                job.set_progress(95, "完成断开连接")
                return {"connected": False, "pid": pid or None, "unloaded": res}
            raise ApiError(400, f"未知 QQ 动作：{kind}")
        finally:
            invalidate_overview()

    return worker


def _stardew_worker(kind: str, params: dict):
    def worker(job):
        try:
            if kind == "launch":
                return SD.launch_game(job)
            if kind == "enter":
                current = read_activity()
                if current["mode"] not in ("chat", "stardew"):
                    raise ApiError(409, f"当前是{current['label']}，不能进入星露谷模式")
                write_activity("stardew", "用户进入星露谷模式")
                try:
                    job.set_progress(25, "启动星露谷 MCP 桥")
                    bridge = SERVICES.start("stardew_mcp", job)
                    job.set_progress(60, "启动星露谷与 SMAPI")
                    game = SD.launch_game(job)
                    job.set_progress(95, "已进入星露谷模式")
                    return {"bridge": bridge, "game": game, "activity": read_activity()}
                except Exception:
                    write_activity("chat", "星露谷启动失败")
                    raise
            if kind == "leave":
                job.set_progress(30, "关闭星露谷游戏进程")
                game = SD.stop_game(job)
                job.set_progress(70, "停止星露谷 MCP 桥")
                bridge = SERVICES.stop("stardew_mcp", job)
                write_activity("chat", "用户回到 QQ 对话")
                return {"game": game, "bridge": bridge, "activity": read_activity()}
            if kind == "backup":
                return SD.backup_save(job)
            if kind == "tool":
                return SD.call_tool(str(params.get("name") or ""), params.get("args") or {}, job)
            raise ApiError(400, f"未知星露谷动作：{kind}")
        finally:
            invalidate_overview()

    return worker


def submit_job(action: str, target: str, worker) -> dict:
    if SHUTTING_DOWN:
        raise ApiError(503, "控制台正在退出，不能再启动任务")
    active = JOBS.active_for(target)
    if active is not None:
        raise ApiError(409, f"已有 {active.action} 任务在跑，请等它结束")
    job = JOBS.submit(action, target, worker)
    return {"ok": True, "job": job.snapshot(tail=40)}


# ------------------------------------------------------------------- static
def _read_static(name: str) -> tuple[bytes, str] | None:
    allowed = {"index.html", "app.js", "styles.css", "memory-graph.js"}
    if name not in allowed:
        return None
    path = STATIC_DIR / name
    if not path.is_file():
        return None
    data = path.read_bytes()
    mime = {
        "index.html": "text/html; charset=utf-8",
        "app.js": "text/javascript; charset=utf-8",
        "styles.css": "text/css; charset=utf-8",
        "memory-graph.js": "text/javascript; charset=utf-8",
    }[name]
    return data, mime


# ------------------------------------------------------------------ handler
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"JiControl/{VERSION}"

    def log_message(self, fmt, *args):  # noqa: A003
        return

    # ---- helpers
    def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _error(self, status: int, message: str, detail: str | None = None) -> None:
        self._json(status, {"ok": False, "error": {"status": status, "message": message, "detail": detail}})

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip()
        if not host:
            return True
        return host.startswith("127.0.0.1:") or host.startswith("localhost:")

    def _authorized(self, path: str, query: dict | None = None) -> bool:
        if path == "/api/ping":
            return True
        if self.headers.get("X-Control-Token") == TOKEN:
            return True
        if path == "/api/stickers/image" and query and (query.get("token") or [""])[0] == TOKEN:
            return True
        return False

    def _read_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            self.close_connection = True
            raise ApiError(400, "Content-Length 不合法") from None
        if length < 0:
            self.close_connection = True
            raise ApiError(400, "Content-Length 不合法")
        if length > 8 * 1024 * 1024:
            self.close_connection = True
            raise ApiError(413, "请求体太大")
        raw = self.rfile.read(length) if length else b"{}"
        self._body_consumed = True
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, "请求体不是合法 JSON") from None
        if not isinstance(data, dict):
            raise ApiError(400, "请求体必须是 JSON 对象")
        return data

    def _drain_body(self) -> None:
        """Consume any unread request body so HTTP/1.1 Keep-Alive sockets never desync."""
        if getattr(self, "_body_consumed", False):
            return
        if (self.headers.get("Transfer-Encoding") or "").strip():
            self.close_connection = True
            return
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            self._body_consumed = True
            return
        try:
            length = int(raw_len)
        except ValueError:
            self.close_connection = True
            return
        if length <= 0:
            self._body_consumed = True
            return
        if length > 8 * 1024 * 1024:
            self.close_connection = True
            return
        try:
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    self.close_connection = True
                    return
                remaining -= len(chunk)
            self._body_consumed = True
        except OSError:
            self.close_connection = True

    # ---- verbs
    def do_HEAD(self):  # noqa: N802
        self._handle("HEAD")

    def do_GET(self):  # noqa: N802
        self._handle("GET")

    def do_POST(self):  # noqa: N802
        self._handle("POST")

    def do_PUT(self):  # noqa: N802
        self._handle("PUT")

    def do_DELETE(self):  # noqa: N802
        self._handle("DELETE")

    def _handle(self, method: str) -> None:
        self._body_consumed = False
        try:
            if not self._host_ok():
                self._error(403, "Host 不被允许")
                return
            parsed = urlparse(self.path)
            path = parsed.path
            query = parse_qs(parsed.query)
            if path == "/" or path == "/index.html":
                item = _read_static("index.html")
                if item is None:
                    self._error(500, "缺少 static/index.html")
                    return
                data, mime = item
                text = data.decode("utf-8").replace("__CONTROL_TOKEN__", TOKEN).encode("utf-8")
                self._send(200, text, mime, {"Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*"})
                return
            if path == "/favicon.ico":
                self._send(204, b"", "image/x-icon")
                return
            if path.startswith("/static/"):
                item = _read_static(path[len("/static/") :])
                if item is None:
                    self._error(404, "静态文件不存在")
                    return
                self._send(200, item[0], item[1])
                return
            if not path.startswith("/api/"):
                self._error(404, "not found")
                return
            if not self._authorized(path, query):
                self._error(401, "控制台会话无效，请刷新页面")
                return
            self._route(method, path, query)
        except ApiError as exc:
            self._error(exc.status, exc.message)
        except ValidationError as exc:
            self._error(400, str(exc))
        except (plugin_config.PluginConfigError, plugin_config.FieldError) as exc:
            self._error(400, str(exc))
        except ConflictError as exc:
            self._error(409, str(exc))
        except (ServiceError, QQError, StardewError) as exc:
            self._error(400, str(exc))
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", errors="replace")[:800]
            except Exception:
                pass
            self._error(502, f"上游 HTTP {exc.code}", detail)
        except urllib.error.URLError as exc:
            self._error(502, f"上游不可达：{exc.reason}")
        except Exception as exc:  # noqa: BLE001
            log(f"API failure {method} {path}: {exc}")
            self._error(500, f"内部错误：{exc}")
        finally:
            self._drain_body()

    def _route(self, method: str, path: str, query: dict) -> None:
        fresh = (query.get("fresh") or ["0"])[0].lower() in ("1", "true", "yes")
        if path == "/api/ping" and method == "GET":
            return self._json(200, {"ok": True, "version": VERSION, "pid": os.getpid(), "port": PORT})
        if path == "/api/overview" and method == "GET":
            return self._json(200, overview(force=fresh))
        if path == "/api/connectors" and method == "GET":
            try:
                return self._json(200, {"ok": True, **connector_view()})
            except Exception as exc:  # noqa: BLE001
                raise ApiError(500, f"读取连接器清单失败：{exc}") from None
        if path == "/api/connectors/toggle" and method == "POST":
            body = self._read_body()
            result = toggle_connector(str(body.get("id") or "").strip(), bool(body.get("enabled")))
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/connectors/reload" and method == "POST":
            result = SERVICES.reload_manifest()
            invalidate_overview()
            log("连接器清单已重载：" + ", ".join(result.get("services") or []))
            return self._json(200, {"ok": True, **result})
        if path == "/api/services" and method == "GET":
            return self._json(200, {"ok": True, "services": SERVICES.status_all(), "gpu": SERVICES.gpu()})
        if path == "/api/exit-info" and method == "GET":
            services = [
                {"id": item.get("id"), "name": item.get("name"), "state": item.get("state")}
                for item in _safe(lambda: SERVICES.status_all(), [])
                if not item.get("external") and item.get("state") != "down"
            ]
            game_running = bool(_safe(lambda: SD.game_processes(), []))
            return self._json(200, {
                "ok": True,
                "count": len(services),
                "services": services,
                "gameRunning": game_running,
            })
        if path == "/api/persona" and method == "GET":
            data = STORE.read_persona()
            return self._json(200, {"ok": True, **data, "health": _pet_health()})
        if path == "/api/persona" and method == "PUT":
            body = self._read_body()
            saved = STORE.save_persona(body.get("text"), body.get("expectedMtimeNs"))
            reload_result = None
            reload_error = None
            if _pet_health() is not None:
                try:
                    reload_result = STORE.reload_persona()
                except Exception as exc:  # noqa: BLE001
                    reload_error = str(exc)
            invalidate_overview()
            return self._json(200, {"ok": True, **saved, "reload": reload_result, "reloadError": reload_error})
        if path == "/api/persona/reload" and method == "POST":
            if _pet_health() is None:
                raise ApiError(409, "陪玩核心未运行")
            return self._json(200, {"ok": True, "reload": STORE.reload_persona()})
        if path == "/api/personas" and method == "GET":
            return self._json(200, {"ok": True, **STORE.list_personas(), "health": _pet_health()})
        if path == "/api/personas" and method == "POST":
            body = self._read_body()
            saved = STORE.create_persona(body)
            reload_result = None
            reload_error = None
            if saved.get("isActive") and _pet_health() is not None:
                try:
                    reload_result = STORE.reload_persona()
                except Exception as exc:  # noqa: BLE001
                    reload_error = str(exc)
            invalidate_overview()
            return self._json(200, {"ok": True, **saved, "reload": reload_result, "reloadError": reload_error})
        if path == "/api/personas/parse" and method == "POST":
            body = self._read_body()
            try:
                parsed = persona_parser.parse_persona_prompt(body.get("text"), LAYOUT)
            except persona_parser.PersonaParseError as exc:
                raise ApiError(exc.status, str(exc)) from None
            return self._json(200, {"ok": True, **parsed})
        if path.startswith("/api/personas/"):
            rest = path[len("/api/personas/") :]
            if rest.endswith("/activate") and method == "POST":
                pid = unquote(rest[: -len("/activate")]).strip("/")
                body = self._read_body()
                activated = STORE.activate_persona(pid)
                reload_result = None
                reload_error = None
                if _pet_health() is not None:
                    try:
                        reload_result = STORE.reload_persona()
                    except Exception as exc:  # noqa: BLE001
                        reload_error = str(exc)
                session_reset = False
                live_reset = False
                if body.get("resetSession"):
                    reset_res = DATA.reset_active_session()
                    session_reset = True
                    if _pet_health() is not None:
                        try:
                            STORE.post_json(
                                f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/reset-session",
                                {"sessionId": reset_res["sessionId"]},
                                timeout=10.0,
                            )
                            live_reset = True
                        except Exception:
                            pass
                    activated["resetSessionInfo"] = reset_res
                invalidate_overview()
                return self._json(
                    200,
                    {
                        "ok": True,
                        **activated,
                        "reload": reload_result,
                        "reloadError": reload_error,
                        "sessionReset": session_reset,
                        "liveReset": live_reset,
                    },
                )
            if rest.endswith("/duplicate") and method == "POST":
                pid = unquote(rest[: -len("/duplicate")]).strip("/")
                duplicated = STORE.duplicate_persona(pid)
                invalidate_overview()
                return self._json(200, {"ok": True, **duplicated})
            pid = unquote(rest).strip("/")
            if pid and "/" not in pid:
                if method == "PUT":
                    body = self._read_body()
                    saved = STORE.update_persona(pid, body)
                    reload_result = None
                    reload_error = None
                    if saved.get("isActive") and _pet_health() is not None:
                        try:
                            reload_result = STORE.reload_persona()
                        except Exception as exc:  # noqa: BLE001
                            reload_error = str(exc)
                    invalidate_overview()
                    return self._json(200, {"ok": True, **saved, "reload": reload_result, "reloadError": reload_error})
                if method == "DELETE":
                    deleted = STORE.delete_persona(pid)
                    invalidate_overview()
                    return self._json(200, {"ok": True, **deleted})
        if path == "/api/douyin" and method == "GET":
            return self._json(200, {"ok": True, **_douyin_payload()})
        if path == "/api/douyin/open-cli/status" and method == "GET":
            cfg = douyin_status._read(LAYOUT)
            force = (query.get("force") or [""])[0] in ("1", "true", "yes")
            cli = douyin_status.detect_open_cli(cfg.get("openCliBin") or "", force=force)
            return self._json(200, {"ok": True, "openCli": cli})
        if path == "/api/douyin/open-cli/check-update" and method == "POST":
            cfg = douyin_status._read(LAYOUT)
            body = self._read_body()
            custom_bin = str((body or {}).get("openCliBin") or cfg.get("openCliBin") or "").strip()
            res = douyin_status.check_open_cli_update(custom_bin)
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "检查更新失败")
            return self._json(200, res)
        if path == "/api/douyin/open-cli/install" and method == "POST":
            cfg = douyin_status._read(LAYOUT)
            body = self._read_body()
            custom_bin = str((body or {}).get("openCliBin") or cfg.get("openCliBin") or "").strip()
            force_update = bool((body or {}).get("force", True))
            res = douyin_status.install_open_cli(LAYOUT, custom_bin, force_update=force_update)
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "安装 douyin-open-cli 失败")
            log(f"douyin-open-cli 已安装/更新：{res.get('version') or res.get('bin')}")
            invalidate_overview()
            return self._json(200, {**res, "douyin": _douyin_payload()})
        if path == "/api/douyin/open-cli/login/begin" and method == "POST":
            cfg = douyin_status._read(LAYOUT)
            body = self._read_body()
            custom_bin = str((body or {}).get("openCliBin") or cfg.get("openCliBin") or "").strip()
            force_login = bool((body or {}).get("force", False))
            res = douyin_status.open_cli_login_begin(custom_bin, force=force_login)
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "发起扫码登录失败")
            if res.get("status") == "success":
                invalidate_overview()
            return self._json(200, res)
        if path == "/api/douyin/open-cli/login/complete" and method == "POST":
            cfg = douyin_status._read(LAYOUT)
            body = self._read_body()
            custom_bin = str((body or {}).get("openCliBin") or cfg.get("openCliBin") or "").strip()
            res = douyin_status.open_cli_login_complete(custom_bin)
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "核对扫码登录失败")
            if res.get("status") == "success":
                log("douyin-open-cli 扫码授权成功")
                invalidate_overview()
                res["douyin"] = _douyin_payload()
            return self._json(200, res)
        if path == "/api/douyin/open-cli/logout" and method == "POST":
            cfg = douyin_status._read(LAYOUT)
            body = self._read_body()
            custom_bin = str((body or {}).get("openCliBin") or cfg.get("openCliBin") or "").strip()
            res = douyin_status.open_cli_logout(custom_bin)
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "退出登录失败")
            log("douyin-open-cli 已退出登录")
            invalidate_overview()
            return self._json(200, {**res, "douyin": _douyin_payload()})
        if path == "/api/douyin/cdp-targets" and method == "GET":
            # 面板投屏的同源代理：CDP /json/list 不带 CORS 头，浏览器直 fetch 会被拦。
            # 只放行 loopback 端口；WebSocket 连 CDP 不受 CORS 限制，面板拿到地址后直连。
            try:
                port = int((query.get("port") or ["0"])[0])
            except (TypeError, ValueError):
                port = 0
            if not 1024 <= port <= 65535:
                return self._json(400, {"ok": False, "error": {"message": "port 无效"}})
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=3) as resp:
                    targets = json.loads(resp.read().decode("utf-8"))
                return self._json(200, {"ok": True, "targets": targets})
            except Exception as err:
                return self._json(502, {"ok": False, "error": {"message": f"CDP 不可达：{err}"}})
        if path in ("/api/douyin/start", "/api/douyin/stop", "/api/douyin/restart") and method == "POST":
            if _pet_health() is None:
                raise ApiError(409, "陪玩核心未运行，先启动核心")
            action = path.rsplit("/", 1)[-1]
            if action in ("start", "restart"):
                douyin_status.save(LAYOUT, {"enabled": True})
            try:
                request = urllib.request.Request(
                    f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/douyin/{action}",
                    data=b"{}",
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(request, timeout=60) as response:
                    result = json.loads(response.read().decode("utf-8"))
            except (urllib.error.URLError, OSError, ValueError) as exc:
                raise ApiError(502, f"抖音控制失败：{exc}") from None
            if not result.get("ok"):
                raise ApiError(400, result.get("error") or "抖音控制失败")
            if action == "stop":
                douyin_status.save(LAYOUT, {"enabled": False})
            log(f"抖音通道：{action}")
            invalidate_overview()
            return self._json(200, {"ok": True, **_douyin_payload()})
        if path == "/api/douyin/browse" and method == "POST":
            if _pet_health() is None:
                raise ApiError(409, "陪玩核心未运行，先启动核心")
            body = self._read_body()
            try:
                request = urllib.request.Request(
                    f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/douyin/browse",
                    data=json.dumps(body or {}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(request, timeout=180) as response:
                    result = json.loads(response.read().decode("utf-8"))
            except (urllib.error.URLError, OSError, ValueError) as exc:
                raise ApiError(502, f"刷抖音失败：{exc}") from None
            if not result.get("ok"):
                raise ApiError(400, result.get("error") or "刷抖音失败")
            log(f"抖音浏览：{result.get('rounds')} 条")
            invalidate_overview()
            return self._json(200, {"ok": True, "result": result, "douyin": _douyin_payload()})
        if path == "/api/douyin" and method == "PUT":
            body = self._read_body()
            patch = body.get("config") if isinstance(body.get("config"), dict) else body
            try:
                saved = douyin_status.save(LAYOUT, patch, body.get("expectedMtimeNs"))
            except (ValueError, RuntimeError) as exc:
                raise ApiError(400 if isinstance(exc, ValueError) else 409, str(exc)) from None
            log("抖音配置已保存；重启陪玩核心后生效")
            invalidate_overview()
            return self._json(200, {"ok": True, **saved})
        if path == "/api/vision" and method == "GET":
            return self._json(200, {"ok": True, **vision_config.snapshot(LAYOUT)})
        if path == "/api/vision" and method == "PUT":
            body = self._read_body()
            config = body.get("config") if isinstance(body.get("config"), dict) else body
            try:
                saved = vision_config.save(
                    LAYOUT,
                    config,
                    new_key=body.get("apiKey"),
                    clear_key=bool(body.get("clearKey")),
                    expected_mtime_ns=body.get("expectedMtimeNs"),
                )
            except (ValueError, RuntimeError) as exc:
                raise ApiError(400 if isinstance(exc, ValueError) else 409, str(exc)) from None
            log(f"视觉配置已保存（{saved.get('config', {}).get('mode')}）；本地视觉需重启核心生效")
            invalidate_overview()
            return self._json(200, {"ok": True, **saved})
        if path == "/api/vision/test" and method == "POST":
            body = self._read_body()
            try:
                result = vision_config.test(
                    LAYOUT,
                    mode=body.get("mode"),
                    api=body.get("api"),
                    local=body.get("local"),
                )
            except (ValueError, RuntimeError, OSError) as exc:
                raise ApiError(400, str(exc)) from None
            log(f"视觉测试：{result.get('mode')} / {result.get('model')} / {result.get('elapsedMs')}ms")
            return self._json(200, {"ok": True, **result})
        if path == "/api/gateway" and method == "GET":
            gw, mtime = _read_gateway()
            health = _pet_health()
            voices = _load_voices()
            current = str(gw.get("voice_id") or "")
            if current and not any(item.get("id") == current for item in voices):
                voices.append({"id": current, "description": "当前配置（Breeze 未注册）", "registered": False})
            return self._json(
                200,
                {
                    "ok": True,
                    "config": gw,
                    "mtimeNs": mtime,
                    "voices": voices,
                    "petHealth": health,
                    "hostUp": health is not None,
                    "backups": STORE.list_backups("gateway"),
                    "pluginReady": bool(health and health.get("voice")),
                },
            )
        if path == "/api/gateway" and method == "PUT":
            body = self._read_body()
            before, _before_mtime = _read_gateway()
            saved = STORE.save_gateway(body.get("patch") or {}, body.get("expectedMtimeNs"))
            warnings = list(saved.get("warnings") or [])
            voices = _load_voices()
            voice_id = saved["config"].get("voice_id")
            if voice_id and voices and not any(item.get("id") == voice_id for item in voices):
                warnings.append(f"Breeze 当前没有注册音色 {voice_id}，语音合成会失败")
            reload_result = None
            reload_error = None
            if _pet_health() is not None:
                try:
                    reload_result = STORE.reload_gateway()
                except Exception as exc:  # noqa: BLE001
                    reload_error = str(exc)
            QQ.invalidate()
            guard_job = None
            old_bots = before.get("bot_uins") or []
            new_bots = saved["config"].get("bot_uins") or []
            if old_bots != new_bots and (QQ.guard() or {}).get("running"):
                try:
                    guard_job = submit_job("service.restart", "guard", _service_worker("guard", "restart"))["job"]["id"]
                except ApiError as exc:
                    warnings.append(f"守卫需要重启，但当前有任务在跑：{exc.message}")
            invalidate_overview()
            return self._json(
                200,
                {
                    "ok": True,
                    **saved,
                    "warnings": warnings,
                    "reload": reload_result,
                    "reloadError": reload_error,
                    "guardJob": guard_job,
                },
            )
        if path == "/api/backups" and method == "GET":
            kind = (query.get("kind") or ["persona"])[0]
            if kind not in ("persona", "gateway"):
                raise ApiError(400, "kind 只能是 persona/gateway")
            return self._json(200, {"ok": True, "kind": kind, "backups": STORE.list_backups(kind)})
        if path == "/api/backups/restore" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "RESTORE":
                raise ApiError(400, "需要确认 RESTORE")
            kind = str(body.get("kind") or "")
            if kind not in ("persona", "gateway"):
                raise ApiError(400, "kind 只能是 persona/gateway")
            restored = STORE.restore_backup(kind, str(body.get("name") or ""))
            reload_result = None
            reload_error = None
            host_up = _pet_health() is not None
            if host_up:
                try:
                    reload_result = STORE.reload_persona() if kind == "persona" else STORE.reload_gateway()
                except Exception as exc:  # noqa: BLE001
                    reload_error = str(exc)
            if kind == "gateway":
                QQ.invalidate()
            invalidate_overview()
            return self._json(
                200,
                {"ok": True, **restored, "hostUp": host_up, "reload": reload_result, "reloadError": reload_error},
            )
        if path == "/api/voice/preview" and method == "POST":
            return self._preview()
        if path == "/api/actions" and method == "POST":
            return self._actions()
        job_match = re.match(r"^/api/jobs/([A-Za-z0-9_-]+)$", path)
        if job_match and method == "GET":
            job = JOBS.get(job_match.group(1))
            if job is None:
                raise ApiError(404, "任务不存在")
            return self._json(200, {"ok": True, "job": job.snapshot(tail=400)})
        if path == "/api/jobs" and method == "GET":
            return self._json(200, {"ok": True, "jobs": JOBS.recent()})
        if path == "/api/qq" and method == "GET":
            gw, mtime = _read_gateway()
            snapshot = _qq_snapshot(gw, fresh=True)
            return self._json(
                200,
                {"ok": True, "config": gw, "mtimeNs": mtime, "backups": STORE.list_backups("gateway"), **snapshot},
            )
        if path == "/api/stardew" and method == "GET":
            return self._json(200, {"ok": True, **SD.snapshot(fresh=True)})
        if path == "/api/playmode" and method == "GET":
            return self._json(200, {"ok": True, **playmode_snapshot()})
        if path == "/api/activity" and method == "GET":
            return self._json(200, {"ok": True, **read_activity()})
        if path == "/api/model" and method == "GET":
            # The key itself is never returned, only whether one is stored (model_config.view).
            health = _pet_health()
            return self._json(
                200,
                {
                    "ok": True,
                    "model": model_config.view(LAYOUT),
                    "hostUp": health is not None,
                    # What the running host answers with now; it only reads the choice at launch.
                    "runningModel": health.get("model") if health else None,
                },
            )
        if path == "/api/model" and method == "PUT":
            body = self._read_body()
            try:
                model = model_config.validate(body.get("model") or {})
                model_config.save(LAYOUT, model, new_key=body.get("apiKey"), clear_key=bool(body.get("clearKey")))
            except model_config.ModelConfigError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"模型接入已保存：{model['kind']} {model['model']}")
            restart_job = None
            warning = None
            if _pet_health() is not None:
                # The overlay and the key are handed to the host at launch only.
                try:
                    restart_job = submit_job("service.restart", "pet", _service_worker("pet", "restart"))["job"]["id"]
                except ApiError as exc:
                    warning = f"已保存。陪玩核心需要重启才会用上新模型，当前有任务在跑：{exc.message}"
            invalidate_overview()
            return self._json(
                200,
                {"ok": True, "model": model_config.view(LAYOUT, model), "restartJob": restart_job, "warning": warning},
            )
        if path == "/api/model/list" and method == "POST":
            body = self._read_body()
            kind, base = str(body.get("kind") or ""), str(body.get("baseUrl") or "")
            key = str(body.get("apiKey") or "").strip() or model_config.api_key(LAYOUT)
            if not key:
                raise ApiError(400, "请先填写 API Key")
            if kind not in model_config.KINDS:
                raise ApiError(400, "请选择接口类型")
            names, error = model_config.list_models(kind, base, key)
            return self._json(200, {"ok": not error, "models": names, "error": error})
        if path == "/api/model/test" and method == "POST":
            body = self._read_body()
            kind, base = str(body.get("kind") or ""), str(body.get("baseUrl") or "")
            key = str(body.get("apiKey") or "").strip() or model_config.api_key(LAYOUT)
            if not key:
                raise ApiError(400, "请先填写 API Key")
            if kind not in model_config.KINDS:
                raise ApiError(400, "请选择接口类型")
            name = str(body.get("model") or "").strip()
            if not name or any(ch.isspace() for ch in name) or len(name) > 200:
                raise ApiError(400, "请填写模型名称（不能带空格）")
            log(f"模型连接测试：{kind} {name}")
            return self._json(200, {"ok": True, "result": model_config.probe(kind, base, key, name)})
        if path == "/api/localmodels" and method == "GET":
            payload = READ_CACHE.get_or_build(
                "localmodels",
                15.0,
                lambda: {"ok": True, **plugin_status.ollama_snapshot(force=fresh)},
                force=fresh,
            )
            return self._json(200, payload)
        if path == "/api/localmodels/unload" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "UNLOAD":
                raise ApiError(400, "需要确认 UNLOAD")
            try:
                snapshot = plugin_status.unload_model(str(body.get("model") or ""))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"本地模型卸载：{body.get('model')}")
            invalidate_overview()
            return self._json(200, {"ok": True, **snapshot})
        if path == "/api/data" and method == "GET":
            try:
                def _build_data():
                    en = extensions_registry.enabled_map(LAYOUT, PLUGINS.scan(force=fresh))
                    return {
                        "ok": True,
                        **DATA.snapshot(
                            memory_enabled=en.get("ext-fish-memory", True),
                            qq_enabled=en.get("ext-qq", True),
                            force=fresh,
                        ),
                    }
                return self._json(200, READ_CACHE.get_or_build("data", 8.0, _build_data, force=fresh))
            except Exception as exc:  # noqa: BLE001
                raise ApiError(500, f"读取数据管理快照失败：{exc}") from None
        if path == "/api/relationship" and method == "GET":
            return self._json(200, {"ok": True, **DATA.relationship_snapshot()})
        if path == "/api/chat/state" and method == "GET":
            live = _pet_json("/chat/state", timeout=2.0)
            if isinstance(live, dict) and live.get("ok"):
                return self._json(200, live)
            chat_file = PET_DIR / "panel-chat.json"
            stored = {}
            try:
                stored = json.loads(chat_file.read_text("utf-8"))
            except (OSError, ValueError):
                stored = {}
            if not isinstance(stored, dict):
                stored = {}
            model_view = _safe(lambda: model_config.view(LAYOUT), {})
            persona_snap = _safe(lambda: STORE.read_persona(), {"text": ""})
            pet_sess = _safe(lambda: DATA._pet_session(), None)
            return self._json(
                200,
                {
                    "ok": True,
                    "hostUp": False,
                    "policy": stored.get("policy") or "approve",
                    "sessionId": (pet_sess or {}).get("id") or "",
                    "personaReady": bool((persona_snap.get("text") or "").strip()),
                    "model": {"model": model_view.get("model"), "provider": model_view.get("provider")} if model_view.get("configured") else None,
                    "messages": stored.get("messages") if isinstance(stored.get("messages"), list) else [],
                    "activeTurn": None,
                },
            )
        if path == "/api/chat/send" and method == "POST":
            body = self._read_body()
            text = str(body.get("text") or "").strip()
            if not text:
                raise ApiError(400, "消息不能为空")
            if _pet_health() is None:
                raise ApiError(409, "陪玩核心未运行，请先启动核心")
            try:
                res = STORE.post_json(f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/chat/send", {"text": text}, timeout=5.0)
            except urllib.error.HTTPError as exc:
                raw_err = exc.read().decode("utf-8", errors="replace")[:400]
                try:
                    msg = json.loads(raw_err).get("error") or raw_err
                except ValueError:
                    msg = raw_err
                raise ApiError(400, msg or f"发送失败 ({exc.code})") from None
            except Exception as exc:  # noqa: BLE001
                raise ApiError(502, f"核心连接失败：{exc}") from None
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "发送失败")
            return self._json(200, res)
        if path == "/api/chat/approve" and method == "POST":
            body = self._read_body()
            if _pet_health() is None:
                raise ApiError(409, "陪玩核心未运行")
            try:
                res = STORE.post_json(
                    f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/chat/approve",
                    {"id": str(body.get("id") or ""), "allow": bool(body.get("allow"))},
                    timeout=5.0,
                )
            except Exception as exc:  # noqa: BLE001
                raise ApiError(502, f"审批提交失败：{exc}") from None
            if not res.get("ok"):
                raise ApiError(400, res.get("error") or "审批请求已失效")
            return self._json(200, res)
        if path == "/api/chat/policy" and method == "PUT":
            body = self._read_body()
            policy = str(body.get("policy") or "approve").strip()
            if policy not in ("approve", "readonly", "disabled"):
                raise ApiError(400, "不支持的权限模式")
            if _pet_health() is not None:
                try:
                    res = STORE.post_json(
                        f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/chat/policy",
                        {"policy": policy},
                        timeout=5.0,
                    )
                    if res.get("ok"):
                        return self._json(200, res)
                except Exception:
                    pass
            chat_file = PET_DIR / "panel-chat.json"
            try:
                stored = json.loads(chat_file.read_text("utf-8"))
            except (OSError, ValueError):
                stored = {}
            if not isinstance(stored, dict):
                stored = {}
            stored["policy"] = policy
            chat_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = chat_file.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(stored, ensure_ascii=False, indent=2), "utf-8")
            tmp.replace(chat_file)
            return self._json(200, {"ok": True, "policy": policy})
        if path == "/api/chat/clear" and method == "POST":
            if _pet_health() is not None:
                try:
                    res = STORE.post_json(f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/chat/clear", {}, timeout=5.0)
                    if res.get("ok"):
                        return self._json(200, res)
                except Exception:
                    pass
            chat_file = PET_DIR / "panel-chat.json"
            try:
                stored = json.loads(chat_file.read_text("utf-8"))
            except (OSError, ValueError):
                stored = {}
            if not isinstance(stored, dict):
                stored = {}
            stored["messages"] = []
            chat_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = chat_file.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(stored, ensure_ascii=False, indent=2), "utf-8")
            tmp.replace(chat_file)
            return self._json(200, {"ok": True})
        if path == "/api/data/session/reset" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "RESET":
                raise ApiError(400, "需要确认 RESET")
            res = DATA.reset_active_session()
            live_reset = False
            if _pet_health() is not None:
                try:
                    pet_res = STORE.post_json(
                        f"http://127.0.0.1:{SERVICES.ports.get('pet', 6710)}/reset-session",
                        {"sessionId": res["sessionId"]},
                        timeout=10.0,
                    )
                    if isinstance(pet_res, dict) and pet_res.get("sessionId"):
                        res["sessionId"] = pet_res["sessionId"]
                    live_reset = True
                except Exception:
                    pass
            log(f"对话会话已重置：{res.get('oldSessionId')} -> {res.get('sessionId')}")
            invalidate_overview()
            return self._json(200, {"ok": True, "liveReset": live_reset, **res})
        if path == "/api/data/session/delete" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "DELETE":
                raise ApiError(400, "需要确认 DELETE")
            try:
                result = DATA.delete_dsh_session(str(body.get("id") or ""))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"删除历史会话：{result.get('deleted')}")
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/data/memory/clear" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "CLEAR":
                raise ApiError(400, "需要确认 CLEAR")
            result = DATA.clear_all_memories()
            log(f"已清空全部长期记忆：{result.get('clearedCount')} 条")
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/extensions" and method == "GET":
            def _build_extensions():
                cfg_map = {e.get("id"): e for e in (PLUGIN_CFG.list().get("plugins") or []) if isinstance(e, dict) and e.get("id")}
                return extensions_registry.snapshot_extensions(LAYOUT, PLUGINS.scan(force=fresh), cfg_map)
            return self._json(200, READ_CACHE.get_or_build("extensions", 10.0, _build_extensions, force=fresh))
        if path == "/api/extensions/toggle" and method == "POST":
            body = self._read_body()
            try:
                snap = extensions_registry.toggle_extension(LAYOUT, str(body.get("id") or ""), bool(body.get("enabled")), PLUGINS.scan())
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            log(f"扩展{'启用' if body.get('enabled') else '停用'}：{body.get('id')}")
            return self._json(200, snap)
        if path == "/api/ui-prefs" and method == "GET":
            return self._json(200, {"ok": True, **extensions_registry.get_ui_prefs(LAYOUT)})
        if path == "/api/ui-prefs" and method == "PUT":
            body = self._read_body()
            try:
                prefs = extensions_registry.save_ui_prefs(LAYOUT, body)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, {"ok": True, **prefs})
        if path == "/api/dashboard" and method == "GET":
            return self._json(200, extensions_registry.get_dashboard(LAYOUT, PLUGINS.scan(force=fresh)))
        if path == "/api/dashboard" and method == "PUT":
            body = self._read_body()
            try:
                dash = extensions_registry.save_dashboard(LAYOUT, body.get("widgets") or [], PLUGINS.scan())
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            return self._json(200, dash)
        if path == "/api/dashboard/reset" and method == "POST":
            return self._json(200, extensions_registry.reset_dashboard(LAYOUT, PLUGINS.scan()))
        if path == "/api/voice/providers" and method == "GET":
            return self._json(200, providers_config.list_voice_providers(LAYOUT, SERVICES))
        if path == "/api/voice/providers" and method == "PUT":
            body = self._read_body()
            try:
                res = providers_config.save_voice_provider(LAYOUT, SERVICES, body)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/voice/providers/delete" and method == "POST":
            body = self._read_body()
            try:
                res = providers_config.delete_voice_provider(LAYOUT, SERVICES, str(body.get("id") or ""))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/runtime/providers" and method == "GET":
            return self._json(200, providers_config.list_runtime_providers(LAYOUT, SERVICES))
        if path == "/api/runtime/providers" and method == "PUT":
            body = self._read_body()
            try:
                res = providers_config.save_runtime_provider(LAYOUT, SERVICES, body)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/runtime/providers/delete" and method == "POST":
            body = self._read_body()
            try:
                res = providers_config.delete_runtime_provider(LAYOUT, SERVICES, str(body.get("id") or ""))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/stickers" and method == "GET":
            def _build_stickers():
                v_on = (vision_config.read(LAYOUT).get("mode") or "local") != "off"
                return stickers_admin.list_stickers(LAYOUT, SERVICES.ports.get("pet", 6710), v_on)
            return self._json(200, READ_CACHE.get_or_build("stickers", 15.0, _build_stickers, force=fresh))
        if path == "/api/stickers/image" and method == "GET":
            sid = (query.get("id") or [""])[0]
            try:
                raw, mime = stickers_admin.read_image(LAYOUT, sid)
            except ValueError as exc:
                raise ApiError(404, str(exc)) from None
            return self._send(200, raw, mime)
        if path == "/api/stickers/upload" and method == "POST":
            body = self._read_body()
            try:
                res = stickers_admin.upload_sticker(
                    LAYOUT,
                    str(body.get("filename") or "sticker.png"),
                    str(body.get("contentBase64") or ""),
                    body.get("tags"),
                    str(body.get("desc") or ""),
                    SERVICES.ports.get("pet", 6710),
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/stickers/item" and method == "PUT":
            body = self._read_body()
            try:
                res = stickers_admin.update_sticker(
                    LAYOUT,
                    str(body.get("id") or ""),
                    body.get("tags"),
                    body.get("desc"),
                    SERVICES.ports.get("pet", 6710),
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            READ_CACHE.invalidate("stickers")
            return self._json(200, res)
        if path == "/api/stickers/delete" and method == "POST":
            body = self._read_body()
            try:
                res = stickers_admin.delete_sticker(LAYOUT, str(body.get("id") or ""), SERVICES.ports.get("pet", 6710))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/stickers/sync" and method == "POST":
            try:
                res = stickers_admin.sync_qq_stickers(SERVICES.ports.get("pet", 6710))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/stickers/rescan" and method == "POST":
            res = stickers_admin.rescan_stickers(LAYOUT, SERVICES.ports.get("pet", 6710))
            invalidate_overview()
            return self._json(200, res)
        if path == "/api/stickers/auto-tag" and method == "POST":
            body = self._read_body()
            try:
                res = stickers_admin.auto_tag_sticker(LAYOUT, str(body.get("id") or ""), SERVICES.ports.get("pet", 6710))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            READ_CACHE.invalidate("stickers")
            return self._json(200, res)
        if path == "/api/data/backup" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "BACKUP":
                raise ApiError(400, "需要确认 BACKUP")
            result = DATA.backup()
            log(f"数据备份：{result.get('path')}")
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/data/clear" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "CLEAR_DATA":
                raise ApiError(400, "需要确认 CLEAR_DATA")
            raw_scopes = body.get("scopes")
            if not isinstance(raw_scopes, list) or not raw_scopes:
                raise ApiError(400, "至少需要选择一个数据类别")
            try:
                scopes = data_backup.DataBackupManager._validate_scopes(raw_scopes)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            raw_mode = body.get("backupMode")
            backup_mode = "none" if raw_mode is None else raw_mode
            if not isinstance(backup_mode, str) or backup_mode not in data_backup.BACKUP_MODES:
                raise ApiError(400, f"不支持的备份模式：{backup_mode!r}")
            note = "" if body.get("note") is None else str(body.get("note"))
            try:
                result, sync = _run_with_runtime_sync(
                    scopes,
                    "clear",
                    lambda new_sid, before_clear: DATA.backups.clear_scopes(
                        scopes,
                        backup_mode=backup_mode,
                        note=note,
                        new_session_id=new_sid,
                        before_clear=before_clear,
                    ),
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"清空数据：{','.join(scopes)}（backupMode={backup_mode}）")
            invalidate_overview()
            return self._json(200, {"ok": True, **result, "runtimeSync": sync})
        if path == "/api/data/backups" and method == "GET":
            raw_kind = (query.get("kind") or ["all"])[0]
            kind = str(raw_kind or "all").strip() or "all"
            if kind != "all" and kind not in data_backup.ALL_KINDS:
                raise ApiError(400, f"无效的备份筛选类型：{kind!r}")
            try:
                payload = READ_CACHE.get_or_build(
                    f"backups:{kind}",
                    8.0,
                    lambda: {"ok": True, **DATA.backups.list_backups(kind=None if kind == "all" else kind), "currentModel": _current_model_label()},
                    force=fresh,
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            return self._json(200, payload)
        if path == "/api/data/backups/create" and method == "POST":
            body = self._read_body()
            raw_scopes = body.get("scopes")
            scopes = None if raw_scopes is None else raw_scopes
            note = "" if body.get("note") is None else str(body.get("note"))
            try:
                entry = DATA.backups.create_backup(scopes=scopes, kind="manual", note=note)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"创建手动备份：{entry.get('id')}（{','.join(entry.get('scopes') or [])}）")
            invalidate_overview()
            return self._json(200, {"ok": True, "backup": entry})
        if path == "/api/data/backups/restore" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "RESTORE_DATA":
                raise ApiError(400, "需要确认 RESTORE_DATA")
            bid = body.get("id")
            if not isinstance(bid, str) or not bid:
                raise ApiError(400, "缺少备份 ID")
            raw_auto = body.get("autoBackup", True)
            auto_backup = True if raw_auto is None else raw_auto
            if not isinstance(auto_backup, bool):
                raise ApiError(400, "autoBackup 必须是布尔值")
            try:
                entry = DATA.backups.get_backup(bid)
                restorable_scopes = list(entry.get("restorableScopes") or [])
                non_restorable_reasons = dict(entry.get("nonRestorableReasons") or {})
                raw_scopes = body.get("scopes")
                if raw_scopes is None:
                    resolved_scopes = restorable_scopes
                    if not resolved_scopes:
                        raise ValueError("该备份没有可恢复的数据类别")
                else:
                    resolved_scopes = data_backup.DataBackupManager._validate_scopes(raw_scopes)
                for scope in resolved_scopes:
                    if scope not in restorable_scopes:
                        reason = non_restorable_reasons.get(scope)
                        if reason:
                            raise ValueError(f"{scope} 不可恢复：{reason}")
                        raise ValueError(f"该备份不包含可恢复的数据类别：{scope}")
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            try:
                result, sync = _run_with_runtime_sync(
                    resolved_scopes,
                    "restore",
                    lambda _sid, _cb: DATA.backups.restore_backup(
                        bid,
                        scopes=resolved_scopes,
                        auto_backup=auto_backup,
                    ),
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"恢复备份：{bid}（{','.join(resolved_scopes)}）")
            invalidate_overview()
            return self._json(200, {"ok": True, **result, "runtimeSync": sync})
        if path == "/api/data/backups/note" and method == "POST":
            body = self._read_body()
            bid = body.get("id")
            if not isinstance(bid, str) or not bid:
                raise ApiError(400, "缺少备份 ID")
            note = "" if body.get("note") is None else str(body.get("note"))
            try:
                updated = DATA.backups.update_note(bid, note)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"修改备份备注：{bid}")
            READ_CACHE.invalidate_prefix("backups:")
            return self._json(200, {"ok": True, "backup": updated})
        if path == "/api/data/backups/delete" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "DELETE_BACKUP":
                raise ApiError(400, "需要确认 DELETE_BACKUP")
            ids = body.get("ids")
            if not isinstance(ids, list) or not ids:
                raise ApiError(400, "至少需要指定一个要删除的备份 ID")
            try:
                res = DATA.backups.delete_backups(ids)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"删除备份：{res.get('count')} 份（{','.join(res.get('deleted') or [])}）")
            invalidate_overview()
            return self._json(200, {"ok": True, **res})
        if path == "/api/data/backups/prune" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "PRUNE_BACKUP":
                raise ApiError(400, "需要确认 PRUNE_BACKUP")
            raw_keep = body.get("keep", 20)
            keep = 20 if raw_keep is None else raw_keep
            try:
                res = DATA.backups.prune_auto_backups(keep=keep)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"清理旧自动备份：删除 {res.get('deletedCount')} 份，保留 {res.get('keptAutoCount')} 份")
            invalidate_overview()
            return self._json(200, {"ok": True, **res})
        if path == "/api/data/backups/open" and method == "POST":
            body = self._read_body()
            bid = body.get("id")
            if not isinstance(bid, str) or not bid:
                raise ApiError(400, "缺少备份 ID")
            try:
                target = DATA.backups.resolve_backup_dir(bid)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            os.startfile(str(target))  # type: ignore[attr-defined]
            return self._json(200, {"ok": True, "path": str(target)})
        if path == "/api/data/memory/delete" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "DELETE":
                raise ApiError(400, "需要确认 DELETE")
            try:
                result = DATA.delete_memory(str(body.get("file") or ""), str(body.get("id") or ""))
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"删除记忆：{result.get('id')}（{result.get('file')}）")
            READ_CACHE.invalidate("data")
            return self._json(200, {"ok": True, **result})
        if path == "/api/data/memory/annotations" and method == "GET":
            result = memory_annotations.load_annotations(LAYOUT.path("memory_annotations"))
            resp = {"ok": True, "annotations": result["annotations"]}
            if result.get("corrupted"):
                resp["corrupted"] = True
                resp["corruptBackup"] = result.get("corruptBackup")
                log(f"记忆标注文件损坏，已备份至：{result.get('corruptBackup')}")
            return self._json(200, resp)
        if path == "/api/data/memory/annotations" and method == "POST":
            body = self._read_body()
            if "annotations" not in body:
                raise ApiError(400, "缺少 annotations 字段")
            try:
                saved = memory_annotations.save_annotations(
                    LAYOUT.path("memory_annotations"), body.get("annotations")
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            return self._json(200, {"ok": True, "annotations": saved})
        if path == "/api/data/qq/messages" and method == "GET":
            account = (query.get("account") or [""])[0]
            is_group = (query.get("is_group") or ["0"])[0] in ("1", "true", "True")
            session_id = (query.get("session_id") or [""])[0]
            limit = int((query.get("limit") or ["80"])[0] or 80)
            try:
                return self._json(200, {"ok": True, **DATA.qq_messages(account, is_group, session_id, limit)})
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
        if path == "/api/data/qq/delete" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "DELETE-QQ":
                raise ApiError(400, "需要确认 DELETE-QQ")
            if _safe(lambda: SERVICES.port_up(SERVICES.ports.get("snowluma", 5099)), False):
                raise ApiError(409, "SnowLuma 正在运行，请先在 QQ 连接页停止 SnowLuma 再删除消息")
            try:
                result = DATA.delete_qq_messages(
                    str(body.get("account") or ""),
                    bool(body.get("isGroup")),
                    str(body.get("sessionId") or ""),
                    body.get("hashes") or [],
                    bool(body.get("all")),
                )
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            log(f"删除 QQ 消息：{body.get('sessionId')} 删除 {result.get('deleted')} 条")
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/plugins" and method == "GET":
            try:
                payload = READ_CACHE.get_or_build("plugins", 10.0, lambda: {"ok": True, **PLUGINS.scan(force=fresh)}, force=fresh)
                return self._json(200, payload)
            except Exception as exc:  # noqa: BLE001
                raise ApiError(500, f"扫描插件失败：{exc}") from None
        if path == "/api/plugins/config" and method == "GET":
            try:
                payload = READ_CACHE.get_or_build("plugin_configs", 10.0, lambda: {"ok": True, **PLUGIN_CFG.list()}, force=fresh)
                return self._json(200, payload)
            except Exception as exc:  # noqa: BLE001
                raise ApiError(500, f"读取插件配置失败：{exc}") from None
        if path == "/api/plugins/config" and method == "POST":
            body = self._read_body()
            plugin_id = str(body.get("id") or "").strip()
            values = body.get("values")
            if not plugin_id:
                raise ApiError(400, "缺少插件 id")
            if not isinstance(values, dict):
                raise ApiError(400, "values 必须是 JSON 对象")
            result = PLUGIN_CFG.save(plugin_id, values)
            READ_CACHE.invalidate("plugin_configs", "extensions", "plugins")
            log(f"插件配置保存：{plugin_id} -> {', '.join(result.get('saved') or []) or '无'}")
            return self._json(200, {"ok": True, **result})
        if path == "/api/plugins/toggle" and method == "POST":
            body = self._read_body()
            result = toggle_bundle(str(body.get("name") or "").strip(), bool(body.get("enabled")))
            invalidate_overview()
            return self._json(200, {"ok": True, **result})
        if path == "/api/plugins/stardew/toggle" and method == "POST":
            body = self._read_body()
            if body.get("confirm") != "TOGGLE":
                raise ApiError(400, "需要确认 TOGGLE")
            folder = str(body.get("folder") or "").strip()
            enabled = bool(body.get("enabled"))
            try:
                if SD.game_processes():
                    raise ApiError(409, "星露谷 / SMAPI 正在运行，先关闭游戏再切换 Mod")
                result = PLUGINS.toggle_stardew(folder, enabled)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            READ_CACHE.invalidate("plugins")
            log(f"插件切换：{folder} -> {'enabled' if enabled else 'disabled'}")
            return self._json(200, {"ok": True, **result})
        if path == "/api/logs" and method == "GET":
            source = (query.get("source") or [""])[0]
            if not source:
                return self._json(200, {"ok": True, "sources": logs_api.list_sources()})
            try:
                lines = int((query.get("lines") or ["300"])[0])
            except ValueError:
                lines = 300
            try:
                payload = logs_api.tail(LOG_DIR, source, lines)
            except ValueError as exc:
                raise ApiError(400, str(exc)) from None
            return self._json(200, {"ok": True, **payload})
        if path == "/api/open-folder" and method == "POST":
            body = self._read_body()
            targets = {
                "logs": LOG_DIR,
                "backup": LAYOUT.path("backup"),
                "saves": LAYOUT.path("backup") / "saves",
                "data": LAYOUT.data,
                "workspace": LAYOUT.path("workspace"),
                "game": SD.game_dir,
                "bot_plugins": PLUGINS.dsh_plugins,
                "dsh_profile": PLUGINS.dsh_profile,
                "snowluma": PLUGINS.snowluma,
                "stardew_mods": PLUGINS.mods_dir,
                "stardew_mods_disabled": PLUGINS.disabled_dir,
                "ollama": Path(plugin_status.ollama_snapshot().get("path") or "").parent,
                "fish_memory": DATA.fish_dir,
                "dsh_sessions": DATA.dsh_session_dir,
                "qq_data": DATA.qq_data,
                "data_backup": DATA.backup_root,
                "brain": DATA.brain,
                "douyin": LAYOUT.data / "douyin.json",
                "douyin_profile": LAYOUT.data / "douyin-profile",
                "stickers": stickers_admin.stickers_dir(LAYOUT),
            }
            target = targets.get(str(body.get("target") or ""))
            if target is None or not target.exists():
                raise ApiError(404, "目录不存在")
            os.startfile(str(target))  # type: ignore[attr-defined]
            return self._json(200, {"ok": True, "path": str(target)})
        if path == "/api/shutdown" and method == "POST":
            global SHUTTING_DOWN
            body = self._read_body()
            if body.get("confirm") != "QUIT":
                raise ApiError(400, "需要确认 QUIT")
            SHUTTING_DOWN = True
            self._json(200, {"ok": True, "message": "控制台服务正在停止托管进程"})
            threading.Timer(0.4, _shutdown_sequence).start()
            return
        raise ApiError(404, "接口不存在")

    def _preview(self) -> None:
        body = self._read_body()
        text = str(body.get("text") or "").strip()
        if not text:
            raise ApiError(400, "试听文本不能为空")
        if len(text) > 200:
            raise ApiError(400, "试听文本最多 200 字")
        if not SERVICES.port_up(SERVICES.ports.get("speaker", 8090)):
            raise ApiError(409, "发声桥 8090 未运行")
        active_voice = providers_config.active_voice_provider(LAYOUT)
        if active_voice.get("protocol") == "breeze" and not SERVICES.port_up(SERVICES.ports.get("breeze", 8080)):
            raise ApiError(409, "Breeze 8080 未运行")
        if not PREVIEW_LOCK.acquire(blocking=False):
            raise ApiError(429, "上一段试听还没播完")
        try:
            payload = {"text": text}
            voice = str(body.get("voiceId") or "").strip()
            hint = str(body.get("hint") or "").strip()
            if voice:
                payload["voice"] = voice
            if hint:
                payload["instructions"] = hint
            try:
                scale = float(body.get("cfgScale") or 1.0)
            except (TypeError, ValueError):
                scale = 1.0
            if abs(scale - 1.0) > 0.001:
                payload["cfg_scale"] = round(min(2.0, max(0.5, scale)), 2)
            result = STORE.post_json(
                f"http://127.0.0.1:{SERVICES.ports.get('speaker', 8090)}/say",
                payload,
                timeout=120.0,
            )
            return self._json(200, {"ok": True, "duration": result.get("duration"), "voice": voice or None})
        finally:
            PREVIEW_LOCK.release()

    def _actions(self) -> None:
        if SHUTTING_DOWN:
            raise ApiError(503, "控制台正在退出，不能再启动任务")
        body = self._read_body()
        action = str(body.get("action") or "")
        target = str(body.get("target") or "")
        params = body.get("params") or {}
        confirm = str(body.get("confirm") or "")
        if not isinstance(params, dict):
            raise ApiError(400, "params 必须是对象")
        if action in ("service.start", "service.stop", "service.restart"):
            if target not in SERVICES.catalog:
                raise ApiError(400, f"未知服务：{target}")
            if target == "qq_client" or SERVICES.catalog.get(target, {}).get("external"):
                raise ApiError(400, "外部服务只读，不能由面板启停")
            if action == "service.stop" and target == "snowluma" and confirm != "STOP-SNOWLUMA":
                raise ApiError(400, "停止 SnowLuma 需要确认 STOP-SNOWLUMA")
            mode = action.split(".", 1)[1]
            return self._json(200, submit_job(action, target, _service_worker(target, mode)))
        if action in ("core.start", "core.stop"):
            if action == "core.stop" and confirm != "STOP":
                raise ApiError(400, "停止核心需要确认 STOP")
            mode = action.split(".", 1)[1]
            return self._json(200, submit_job(action, "core", _core_worker(mode)))
        if action in ("qq.preflight", "qq.attach", "qq.unload", "qq.connect", "qq.disconnect"):
            if action == "qq.attach" and confirm != "ATTACH":
                raise ApiError(400, "挂接需要确认 ATTACH")
            if action == "qq.connect" and confirm != "CONNECT":
                raise ApiError(400, "连接 QQ 通道需要确认 CONNECT")
            if action == "qq.disconnect" and confirm != "DISCONNECT":
                raise ApiError(400, "断开 QQ 通道需要确认 DISCONNECT")
            if action == "qq.unload":
                if confirm != "UNLOAD":
                    raise ApiError(400, "卸载需要确认 UNLOAD")
                if not params.get("pid"):
                    raise ApiError(400, "缺少 pid")
            kind = action.split(".", 1)[1]
            return self._json(200, submit_job(action, "qq", _qq_worker(kind, params)))
        if action in ("stardew.enter", "stardew.leave"):
            if action == "stardew.enter" and confirm != "ENTER":
                raise ApiError(400, "需要确认 ENTER")
            if action == "stardew.leave" and confirm != "LEAVE":
                raise ApiError(400, "需要确认 LEAVE")
            current = read_activity()
            if action == "stardew.enter" and current["mode"] not in ("chat", "stardew"):
                raise ApiError(409, f"当前是{current['label']}，请先退出其他娱乐模式")
            if action == "stardew.enter" and current["mode"] == "stardew":
                raise ApiError(409, "已经在星露谷模式")
            kind = action.split(".", 1)[1]
            return self._json(200, submit_job(action, "stardew", _stardew_worker(kind, params)))
        if action in ("stardew.launch", "stardew.backup", "stardew.tool"):
            if action == "stardew.launch" and confirm != "LAUNCH":
                raise ApiError(400, "启动游戏需要确认 LAUNCH")
            kind = action.split(".", 1)[1]
            if kind == "tool" and not params.get("name"):
                raise ApiError(400, "缺少工具 name")
            return self._json(200, submit_job(action, "stardew", _stardew_worker(kind, params)))
        raise ApiError(400, "未知动作")


def _shutdown() -> None:
    global HTTPD
    try:
        if HTTPD is not None:
            HTTPD.shutdown()
    except Exception:
        pass


def _shutdown_sequence() -> None:
    """Stop everything the panel owns, then close the server."""
    global SHUTTING_DOWN
    SHUTTING_DOWN = True
    log("退出面板：开始停止托管服务")
    if CONFIG.get("stopServicesOnExit", True):
        try:
            SERVICES.stop_all_for_exit()
        except Exception as exc:  # noqa: BLE001
            log(f"退出面板：停止服务异常：{exc}")
        try:
            SD.stop_game()
        except Exception as exc:  # noqa: BLE001
            log(f"退出面板：关闭游戏/SMAPI 异常：{exc}")
    else:
        log("退出面板：stopServicesOnExit=false，跳过停服（仅用于调试）")
    try:
        JOB.close()
    except Exception as exc:  # noqa: BLE001
        log(f"退出面板：关闭托管 Job 异常：{exc}")
    _shutdown()


def _adopt_existing() -> None:
    if not JOB.enabled:
        log(f"托管 Job 不可用：{JOB.last_error}")
        return
    if CONFIG.get("adoptExisting", True):
        try:
            adopted = SERVICES.adopt_existing()
            log(f"启动接管结果：{adopted or '没有已在运行的服务'}")
        except Exception as exc:  # noqa: BLE001
            log(f"启动接管失败：{exc}")
    if CONFIG.get("adoptGame", True):
        try:
            game_pids = SD.adopt_game()
            log(f"游戏/SMAPI 接管结果：{game_pids or '未运行或未能接管'}")
        except Exception as exc:  # noqa: BLE001
            log(f"游戏/SMAPI 接管失败：{exc}")
    try:
        pids = JOB.pids()
        log(f"托管 Job 当前成员：{len(pids)} 个进程 {pids}")
    except Exception:
        pass


def _write_lifecycle() -> None:
    payload = {
        "panelPid": os.getpid(),
        "panelCreated": PANEL_CREATED,
        "token": LIFECYCLE_TOKEN,
        "startedAt": STARTED_AT,
        "version": VERSION,
        "url": f"http://{HOST}:{PORT}/",
    }
    tmp = LIFECYCLE_FILE.with_name(LIFECYCLE_FILE.name + ".tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, LIFECYCLE_FILE)
    except OSError as exc:
        log(f"写入 lifecycle.json 失败：{exc}")


def _start_watchdog() -> None:
    """Start a detached watchdog that cleans up if this panel process dies."""
    if not CONFIG.get("watchdog", True):
        log("lifecycle watchdog disabled by config")
        return
    _write_lifecycle()
    script = HERE / "lifecycle_watchdog.py"
    if not script.is_file():
        log("lifecycle watchdog script missing")
        return
    pythonw = CONFIG.get("pythonw") or sys.executable
    args = [
        str(pythonw),
        str(script),
        "--config",
        str(CONFIG_PATH),
        "--root",
        str(ROOT),
        "--data",
        str(LAYOUT.data),
        "--panel-pid",
        str(os.getpid()),
        "--panel-created",
        f"{PANEL_CREATED:.6f}",
        "--token",
        LIFECYCLE_TOKEN,
        "--lifecycle",
        str(LIFECYCLE_FILE),
        "--lock",
        str(RUNTIME_DIR / "lifecycle_watchdog.lock"),
    ]
    if CONFIG.get("stopServicesOnExit", True):
        args.append("--stop-services")
        if CONFIG.get("adoptGame", True):
            args.append("--stop-game")
    log_dir = LOG_DIR
    log_dir.mkdir(parents=True, exist_ok=True)
    out_path = log_dir / "lifecycle_watchdog.out.log"
    err_path = log_dir / "lifecycle_watchdog.err.log"

    def launch(flags: int):
        with open(out_path, "ab") as stdout, open(err_path, "ab") as stderr:
            return subprocess.Popen(
                args,
                cwd=str(HERE),
                stdin=subprocess.DEVNULL,
                stdout=stdout,
                stderr=stderr,
                creationflags=flags,
            )

    try:
        proc = launch(CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
    except OSError as exc:
        log(f"watchdog breakaway 启动失败（{exc}），改普通后台启动")
        try:
            proc = launch(CREATE_NO_WINDOW)
        except Exception as exc2:  # noqa: BLE001
            log(f"lifecycle watchdog 启动失败：{exc2}")
            return
    log(f"lifecycle watchdog 已启动 pid={proc.pid} token={LIFECYCLE_TOKEN}")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _warmup() -> None:
    time.sleep(0.25)
    try:
        PLUGINS.scan()
        overview()
        _safe(lambda: DATA.summary_counts(), {})
        log("overview warmup done")
    except Exception as exc:  # noqa: BLE001
        log(f"overview warmup failed: {exc}")


def main() -> int:
    global HTTPD
    if not (STATIC_DIR / "index.html").is_file():
        print("missing control/static/index.html", flush=True)
        return 2
    try:
        HTTPD = Server((HOST, PORT), Handler)
    except OSError as exc:
        print(f"cannot bind {HOST}:{PORT}: {exc}", flush=True)
        return 3
    runtime = RUNTIME_DIR / "runtime.json"  # a runtime file: lives with the token and the lifecycle record, not in the program dir
    try:
        runtime.write_text(
            json.dumps(
                {
                    "port": PORT,
                    "pid": os.getpid(),
                    "startedAt": STARTED_AT,
                    "version": VERSION,
                    "url": f"http://{HOST}:{PORT}/",
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except OSError:
        pass
    log(f"control panel listening on http://{HOST}:{PORT}/ (pid={os.getpid()})")
    _start_watchdog()
    _adopt_existing()
    threading.Thread(target=_warmup, name="warmup", daemon=True).start()
    try:
        HTTPD.serve_forever(poll_interval=0.4)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            HTTPD.server_close()
        except Exception:
            pass
        try:
            runtime.unlink()
        except OSError:
            pass
        try:
            JOB.close()
        except Exception:
            pass
        log("control panel stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
