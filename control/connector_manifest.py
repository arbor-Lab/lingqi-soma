#!/usr/bin/env python3
"""Connector manifest: the facts the panel needs about each managed service.

The panel used to hard-code every service (name, ports, process markers, health URL,
start command) inside `services.py`, so adding or removing a connector meant editing
application code. Everything of that kind now lives in `connector.json` in the data
directory, and this module only knows how to read it, fill defaults and resolve the
placeholders.

Adding a connector = adding an entry to `connector.json`. No file under `control/`
changes.

Schema of one entry (all keys optional except `id`, `name` and `start` for something
the panel starts):

    id             stable id used in URLs and the API
    name           display name
    subtitle       one line under the name
    group          "core" services are started together by the big button
    enabled        false hides it from the panel and refuses start/stop
    ports          [{"key": "breeze", "default": 8080, "required": true}]
                   the first one is the primary port
    markers        substrings that must appear in the process command line, so the
                   panel never kills an unrelated process holding the port
    health         {"kind": "http", "portKey": "breeze", "path": "/health",
                    "okWhen": "any" | "status-ok"} or {"kind": "port"} or {"kind": "none"}
    stateRule      "health" (port up + healthy), "all-ports-and-health",
                   "first-port", "health-status-ok"; detectors override it
    detector       "guard-lock" | "qq-client" — services whose liveness is not a port
    start          {"kind": "powershell"|"python"|"node", "script": "...",
                    "args": [...], "cwd": "...", "nodeExe": "..."}
    ready          {"seconds": 75, "kind": "health"|"port"|"lockfile"}
    logs           {"out": "...", "err": "..."}, and `logTail` for the panel's tail
    links          [{"label": "...", "url": "http://127.0.0.1:{breeze}/"}]
    note           free text shown in the card
    external       true = the panel never starts or stops it (e.g. the QQ client)
    requires       ["snowluma"] — only startable when that service is up

Placeholders available in strings: {root}, {profile}, {py}, {node}, {ps}, and every
port key ({breeze}, {pet}, {petGui}, {snowluma}, {onebot}, {stardewMcp}).
"""

from __future__ import annotations

import json
from pathlib import Path

MANIFEST_NAME = "connector.json"

# The shipped default. Editing the data-dir copy is how a user adds a connector; this
# entry list only exists so a fresh install has something to show.
DEFAULT_CONNECTORS = {
    "version": 1,
    "services": [
        {
            "id": "breeze",
            "name": "Breeze TTS",
            "subtitle": "本地语音合成 · Vulkan",
            "group": "core",
            "ports": [{"key": "breeze", "default": 8080}],
            "markers": ["breeze-server.exe"],
            "health": {"kind": "http", "portKey": "breeze", "path": "/health", "okWhen": "any"},
            "stateRule": "health",
            "start": {"kind": "powershell", "script": "start_breeze.ps1"},
            "ready": {"seconds": 75, "kind": "health"},
            "logs": {"out": "control-breeze.out.log", "err": "control-breeze.err.log"},
            "logTail": "breeze.err.log",
            "links": [{"label": "打开 Breeze WebUI", "url": "http://127.0.0.1:{breeze}/"}],
            "note": "实测常驻约 3.7GB 显存；打游戏前可停掉，或交给「游玩模式」自动降档。",
        },
        {
            "id": "speaker",
            "name": "发声桥",
            "subtitle": "TTS → 扬声器 / QQ 语音条",
            "group": "core",
            "ports": [{"key": "speaker", "default": 8090}],
            "markers": ["say_server.py"],
            "health": {"kind": "http", "portKey": "speaker", "path": "/health", "okWhen": "any"},
            "stateRule": "health",
            "start": {"kind": "python", "script": "speaker/say_server.py"},
            "ready": {"seconds": 15, "kind": "health"},
            "logs": {"out": "speaker.log", "err": "speaker.err.log"},
            "logTail": "speaker.err.log",
            "note": "语音合成失败时会自动退回纯文字。",
        },
        {
            "id": "pet",
            "name": "陪玩核心",
            "subtitle": "DSH profile={profile} · 人格 / 记忆 / QQ 会话",
            "group": "core",
            "ports": [
                {"key": "pet", "default": 6710},
                {"key": "petGui", "default": 1120},
            ],
            "markers": ["--profile", "{profile}", "--port", "{petGui}"],
            "health": {"kind": "http", "portKey": "pet", "path": "/health", "okWhen": "any"},
            "stateRule": "all-ports-and-health",
            "start": {
                "kind": "powershell",
                "script": "start_pet.ps1",
                "args": ["-NoBreeze", "-NoSpeaker", "-GuiPort", "{petGui}", "-ChannelPort", "{pet}"],
            },
            "ready": {"seconds": 120, "kind": "health"},
            "logs": {"out": "control-pet-start.out.log", "err": "control-pet-start.err.log"},
            "logTail": "pet_host.err.log",
            "note": "重启会短暂中断 QQ 回复；会话与记忆保存在数据目录的 pet 目录。",
            "plugin": "dsh-pet",
        },
        {
            "id": "snowluma",
            "name": "QQ 通道",
            "subtitle": "SnowLuma WebUI / OneBot",
            "group": "qq",
            "ports": [
                {"key": "snowluma", "default": 5099},
                {"key": "onebot", "default": 3000},
            ],
            "markers": ["snowluma", "index.mjs"],
            "health": {"kind": "port"},
            "stateRule": "first-port",
            "start": {
                "kind": "node",
                "script": "index.mjs",
                "cwd": "qq/SnowLuma",
                "nodeExe": "qq/SnowLuma/node.exe",
            },
            "ready": {"seconds": 25, "kind": "port"},
            "logs": {"out": "snowluma_stack.out.log", "err": "snowluma_stack.err.log"},
            "logTail": "snowluma_stack.err.log",
            "links": [{"label": "打开 SnowLuma", "url": "http://127.0.0.1:{snowluma}/"}],
            "note": "QQ 客户端需要你自己登录小号；面板不会自动打开/登录 QQ。",
            "plugin": "dsh-connector-qq",
            "degradedNote": "SnowLuma 在跑，但 OneBot {onebot} 未监听：还没有挂接 QQ（或刚重启需要重新挂接）。",
        },
        {
            "id": "stardew_mcp",
            "name": "星露谷桥",
            "subtitle": "Stardew MCP · 游戏工具",
            "group": "game",
            "ports": [{"key": "stardewMcp", "default": 8096}],
            "markers": ["mcp_bridge.py"],
            "health": {"kind": "http", "portKey": "stardewMcp", "path": "/health", "okWhen": "status-ok"},
            "stateRule": "health-status-ok",
            "start": {"kind": "python", "script": "stardew/mcp_bridge.py"},
            "ready": {"seconds": 40, "kind": "health"},
            "logs": {"out": "mcp_bridge.out.log", "err": "mcp_bridge.err.log"},
            "logTail": "mcp_bridge.err.log",
            "note": "游戏没开时桥也能运行，但快捷动作会等游戏状态更新。",
            "plugin": "dsh-connector-stardew",
        },
        {
            "id": "guard",
            "name": "QQ 守卫",
            "subtitle": "账号 watchdog · 每 2 秒复核 UIN",
            "group": "qq",
            "ports": [],
            "markers": ["qq_uin_guard.ps1"],
            "detector": "guard-lock",
            "start": {"kind": "powershell", "script": "tools/qq_uin_guard.ps1"},
            "ready": {"seconds": 10, "kind": "lockfile"},
            "logs": {"out": "qq_guard.out.log", "err": "qq_guard.err.log"},
            "logTail": "qq_guard.err.log",
            "note": "只允许小号；发现别的账号被挂接会立刻 unload。",
            "requires": ["snowluma"],
        },
        {
            "id": "qq_client",
            "name": "QQ 客户端",
            "subtitle": "手动登录 · 面板只读",
            "group": "qq",
            "ports": [],
            "markers": [],
            "detector": "qq-client",
            "external": True,
            "note": "面板绝不打开或登录 QQ；挂接请用 QQ 面板的「预检 → 挂接」。",
        },
        {
            "id": "ollama",
            "name": "Ollama",
            "subtitle": "本地视觉 / 本地模型运行时",
            "group": "runtime",
            "ports": [{"key": "ollama", "default": 11434}],
            "markers": ["ollama"],
            "health": {"kind": "http", "portKey": "ollama", "path": "/api/tags", "okWhen": "any"},
            "stateRule": "health",
            "detector": "none",
            "external": False,
            "start": {"kind": "exe", "exe": "{ollama}", "args": ["serve"]},
            "ready": {"seconds": 25, "kind": "health"},
            "logs": {"out": "ollama.out.log", "err": "ollama.err.log"},
            "logTail": "ollama.err.log",
            "note": "本地视觉或本地模型使用；不需要时可停止以释放显存。",
            "plugin": "dsh-local-router",
            "managedBy": "ext-vision",
        },
    ],
}


def manifest_path(layout) -> Path:
    return Path(layout.data) / MANIFEST_NAME


def _upgrade_legacy_ollama(data: dict) -> bool:
    """Upgrade the shipped pre-modular `ollama` entry so Ollama can be launched on demand."""
    changed = False
    for entry in data.get("services") or []:
        if not isinstance(entry, dict) or entry.get("id") != "ollama":
            continue
        if entry.get("external") is True and not entry.get("start"):
            entry["group"] = "runtime"
            entry["stateRule"] = "health"
            entry["external"] = False
            entry["start"] = {"kind": "exe", "exe": "{ollama}", "args": ["serve"]}
            entry["ready"] = {"seconds": 25, "kind": "health"}
            entry["logs"] = {"out": "ollama.out.log", "err": "ollama.err.log"}
            entry["logTail"] = "ollama.err.log"
            entry["managedBy"] = "ext-vision"
            changed = True
    return changed


def load_manifest(layout) -> dict:
    """Read the data-dir copy; write the shipped default on first run."""
    path = manifest_path(layout)
    try:
        data = json.loads(path.read_text("utf-8"))
        if isinstance(data, dict) and isinstance(data.get("services"), list):
            if _upgrade_legacy_ollama(data):
                try:
                    save_manifest(layout, data)
                except OSError:
                    pass
            return data
    except (OSError, ValueError):
        pass
    data = json.loads(json.dumps(DEFAULT_CONNECTORS))
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    except OSError:
        pass
    return data


def save_manifest(layout, data: dict) -> Path:
    path = manifest_path(layout)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    tmp.replace(path)
    return path


def upsert_service(layout, entry: dict) -> Path:
    """Insert or replace one service definition in `<data>/connector.json`."""
    sid = str(entry.get("id") or "").strip()
    if not sid:
        raise ValueError("缺少服务 id")
    data = load_manifest(layout)
    services = [item for item in (data.get("services") or []) if not (isinstance(item, dict) and item.get("id") == sid)]
    services.append(json.loads(json.dumps(entry)))
    data["services"] = services
    return save_manifest(layout, data)


def remove_service(layout, sid: str) -> bool:
    """Remove a custom service definition from `<data>/connector.json`."""
    target = str(sid or "").strip()
    if not target:
        return False
    data = load_manifest(layout)
    before = list(data.get("services") or [])
    after = [item for item in before if not (isinstance(item, dict) and item.get("id") == target)]
    if len(after) == len(before):
        return False
    data["services"] = after
    save_manifest(layout, data)
    return True


def entry_enabled(entry: dict) -> bool:
    return bool(entry.get("enabled", True))


def entries(data: dict) -> list[dict]:
    out = []
    for entry in data.get("services") or []:
        if isinstance(entry, dict) and entry.get("id"):
            out.append(entry)
    return out
