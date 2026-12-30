#!/usr/bin/env python3
"""Pluggable Voice TTS & Local Runtime provider configurations with optional managed launchers.

Separates protocol selection (Breeze / OpenAI TTS / GPT-SoVITS / custom HTTP; Ollama /
OpenAI-compatible local runtime) from optional OS process lifecycle management
(registered into `<data>/connector.json` so any provider with a launcher command can be
one-click started/stopped and adopted into the panel's Job Object).
"""

from __future__ import annotations

import json
import os
import re
import shlex
from pathlib import Path
from urllib.parse import urlparse

import connector_manifest

VOICE_PROTOCOLS = ("breeze", "openai-tts", "gpt-sovits", "custom-http")
RUNTIME_PROTOCOLS = ("ollama", "openai-compatible")

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{2,40}$")

BUILTIN_VOICE_PRESET = {
    "id": "breeze-local",
    "name": "Breeze TTS 2（内置本地）",
    "builtin": True,
    "protocol": "breeze",
    "baseUrl": "http://127.0.0.1:8080/v1/audio/speech",
    "model": "",
    "defaultVoice": "",
    "responseFormat": "pcm",
    "serviceId": "breeze",
    "launcher": {
        "enabled": True,
        "managedServiceId": "breeze",
        "command": "",
        "args": [],
        "cwd": "",
        "port": 8080,
        "healthPath": "/health",
        "markers": ["breeze-server.exe"],
    },
}

BUILTIN_RUNTIME_PRESET = {
    "id": "ollama-local",
    "name": "Ollama（内置本地）",
    "builtin": True,
    "protocol": "ollama",
    "baseUrl": "http://127.0.0.1:11434",
    "model": "",
    "serviceId": "ollama",
    "launcher": {
        "enabled": True,
        "managedServiceId": "ollama",
        "command": "",
        "args": ["serve"],
        "cwd": "",
        "port": 11434,
        "healthPath": "/api/tags",
        "markers": ["ollama"],
    },
}


def _read_json(path: Path, default):
    try:
        data = json.loads(path.read_text("utf-8-sig"))
        return data if isinstance(data, type(default)) else default
    except (OSError, ValueError):
        return json.loads(json.dumps(default))


def _write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _clean_id(value: str, fallback: str = "") -> str:
    raw = str(value or "").strip()
    if raw and _SAFE_ID_RE.match(raw):
        return raw
    if fallback:
        return fallback
    raise ValueError("提供方 ID 只能包含字母、数字、下划线或横线（2-40 字符）")


def _clean_url(value: str) -> str:
    url = str(value or "").strip().rstrip("/")
    if not (url.startswith("http://") or url.startswith("https://")):
        raise ValueError("接口地址必须以 http:// 或 https:// 开头")
    return url


def _clean_launcher(raw: dict | None, base_url: str) -> dict:
    src = raw if isinstance(raw, dict) else {}
    enabled = bool(src.get("enabled"))
    command = str(src.get("command") or "").strip()
    args_raw = src.get("args")
    if isinstance(args_raw, str):
        args = [a for a in shlex.split(args_raw, posix=False) if a]
    elif isinstance(args_raw, list):
        args = [str(a).strip() for a in args_raw if str(a).strip()]
    else:
        args = []
    cwd = str(src.get("cwd") or "").strip()
    parsed = urlparse(base_url) if base_url else None
    default_port = (parsed.port if parsed and parsed.port else 0)
    try:
        port = int(src.get("port") if src.get("port") not in (None, "") else default_port)
    except (TypeError, ValueError):
        raise ValueError("启动器端口必须是整数") from None
    if enabled:
        if not command:
            raise ValueError("启用托管启动器时必须填写启动命令或可执行文件路径")
        if not (1024 <= port <= 65535):
            raise ValueError("启用托管启动器时端口必须在 1024-65535 之间")
    health_path = str(src.get("healthPath") or "/health").strip() or "/health"
    if not health_path.startswith("/"):
        health_path = "/" + health_path
    markers_raw = src.get("markers")
    if isinstance(markers_raw, str):
        markers = [m.strip() for m in markers_raw.split(",") if m.strip()]
    elif isinstance(markers_raw, list):
        markers = [str(m).strip() for m in markers_raw if str(m).strip()]
    else:
        markers = []
    if not markers and command:
        first_tok = shlex.split(command, posix=False)[0].strip('"')
        markers = [Path(first_tok).name or first_tok]
    return {
        "enabled": enabled,
        "command": command,
        "args": args,
        "cwd": cwd,
        "port": port,
        "healthPath": health_path,
        "markers": markers,
    }


def _secret_key(kind: str, pid: str) -> str:
    return f"{kind.upper()}_PROVIDER_KEY_{pid.upper()}"


def _sync_custom_service(layout, services, sid: str, title: str, subtitle: str, group: str, managed_by: str, launcher: dict) -> None:
    if launcher.get("enabled") and launcher.get("command"):
        port_key = sid.replace("-", "_")
        entry = {
            "id": sid,
            "name": title,
            "subtitle": subtitle,
            "group": group,
            "ports": [{"key": port_key, "default": int(launcher["port"])}],
            "markers": launcher["markers"],
            "health": {"kind": "http", "portKey": port_key, "path": launcher["healthPath"], "okWhen": "any"},
            "stateRule": "health",
            "start": {
                "kind": "command",
                "command": launcher["command"],
                "args": launcher.get("args") or [],
                **({"cwd": launcher["cwd"]} if launcher.get("cwd") else {}),
            },
            "ready": {"seconds": 30, "kind": "health"},
            "logs": {"out": f"control-{sid}.out.log", "err": f"control-{sid}.err.log"},
            "logTail": f"control-{sid}.err.log",
            "managedBy": managed_by,
            "enabled": True,
        }
        connector_manifest.upsert_service(layout, entry)
    else:
        connector_manifest.remove_service(layout, sid)
    if services is not None:
        services.reload_manifest()


# ------------------------------------------------------------------ voice
def _voice_path(layout) -> Path:
    return Path(layout.data) / "voice_providers.json"


def _load_voice_raw(layout) -> dict:
    raw = _read_json(_voice_path(layout), {})
    providers = [dict(BUILTIN_VOICE_PRESET)]
    seen = {BUILTIN_VOICE_PRESET["id"]}
    for item in raw.get("providers") or []:
        if not isinstance(item, dict):
            continue
        pid = str(item.get("id") or "").strip()
        if not pid or pid in seen:
            continue
        seen.add(pid)
        providers.append(item)
    active = str(raw.get("activeId") or BUILTIN_VOICE_PRESET["id"]).strip()
    if active not in seen:
        active = BUILTIN_VOICE_PRESET["id"]
    return {"version": 1, "activeId": active, "providers": providers}


def list_voice_providers(layout, services=None, service_statuses: list[dict] | None = None) -> dict:
    data = _load_voice_raw(layout)
    secrets = _read_json(layout.path("secrets"), {})
    raw_statuses = service_statuses if service_statuses is not None else (services.status_all() if services else [])
    statuses = {s["id"]: s for s in raw_statuses}
    out = []
    for item in data["providers"]:
        pid = item["id"]
        sid = item.get("serviceId") or (f"voice_{pid}" if (item.get("launcher") or {}).get("enabled") else "")
        svc = statuses.get(sid) if sid else None
        out.append({
            **item,
            "keySet": bool(secrets.get(_secret_key("voice", pid))),
            "serviceId": sid,
            "serviceStatus": svc,
        })
    return {"ok": True, "activeId": data["activeId"], "providers": out, "protocols": list(VOICE_PROTOCOLS)}


def active_voice_provider(layout) -> dict:
    data = _load_voice_raw(layout)
    for item in data["providers"]:
        if item["id"] == data["activeId"]:
            return item
    return dict(BUILTIN_VOICE_PRESET)


def save_voice_provider(layout, services, payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("参数必须是对象")
    data = _load_voice_raw(layout)
    if payload.get("activeId") and len(payload) == 1:
        pid = str(payload["activeId"]).strip()
        if not any(p["id"] == pid for p in data["providers"]):
            raise ValueError(f"未找到语音提供方：{pid}")
        data["activeId"] = pid
        _write_json(_voice_path(layout), data)
        return list_voice_providers(layout, services)

    pid = _clean_id(payload.get("id") or "")
    if pid == BUILTIN_VOICE_PRESET["id"]:
        raise ValueError("内置 Breeze TTS 2 预设不可覆盖，请新建自定义提供方")
    name = str(payload.get("name") or pid).strip()[:60]
    protocol = str(payload.get("protocol") or "openai-tts").strip()
    if protocol not in VOICE_PROTOCOLS:
        raise ValueError(f"不支持的语音协议：{protocol}")
    base_url = _clean_url(payload.get("baseUrl") or "")
    launcher = _clean_launcher(payload.get("launcher"), base_url)
    sid = f"voice_{pid}" if launcher["enabled"] else ""
    entry = {
        "id": pid,
        "name": name,
        "builtin": False,
        "protocol": protocol,
        "baseUrl": base_url,
        "model": str(payload.get("model") or "").strip()[:80],
        "defaultVoice": str(payload.get("defaultVoice") or "").strip()[:80],
        "responseFormat": str(payload.get("responseFormat") or "wav").strip().lower()[:12] or "wav",
        "serviceId": sid,
        "launcher": launcher,
    }
    data["providers"] = [p for p in data["providers"] if p["id"] != pid]
    data["providers"].append(entry)
    if payload.get("activate", True):
        data["activeId"] = pid
    _write_json(_voice_path(layout), data)

    secrets = _read_json(layout.path("secrets"), {})
    skey = _secret_key("voice", pid)
    if payload.get("clearKey"):
        secrets.pop(skey, None)
        _write_json(layout.path("secrets"), secrets)
    elif payload.get("apiKey") is not None and str(payload.get("apiKey")).strip():
        secrets[skey] = str(payload.get("apiKey")).strip()
        _write_json(layout.path("secrets"), secrets)

    _sync_custom_service(layout, services, f"voice_{pid}", f"语音 · {name}", f"{protocol} · 自定义启动器", "voice", "ext-voice", launcher)
    return list_voice_providers(layout, services)


def delete_voice_provider(layout, services, provider_id: str) -> dict:
    pid = str(provider_id or "").strip()
    if pid == BUILTIN_VOICE_PRESET["id"]:
        raise ValueError("内置 Breeze TTS 2 预设不能删除")
    data = _load_voice_raw(layout)
    before = len(data["providers"])
    data["providers"] = [p for p in data["providers"] if p["id"] != pid]
    if len(data["providers"]) == before:
        raise ValueError(f"未找到语音提供方：{pid}")
    if data["activeId"] == pid:
        data["activeId"] = BUILTIN_VOICE_PRESET["id"]
    _write_json(_voice_path(layout), data)
    _sync_custom_service(layout, services, f"voice_{pid}", "", "", "voice", "ext-voice", {"enabled": False})
    return list_voice_providers(layout, services)


# ----------------------------------------------------------- local runtimes
def _runtime_path(layout) -> Path:
    return Path(layout.data) / "runtime_providers.json"


def _load_runtime_raw(layout) -> dict:
    raw = _read_json(_runtime_path(layout), {})
    providers = [dict(BUILTIN_RUNTIME_PRESET)]
    seen = {BUILTIN_RUNTIME_PRESET["id"]}
    for item in raw.get("providers") or []:
        if not isinstance(item, dict):
            continue
        pid = str(item.get("id") or "").strip()
        if not pid or pid in seen:
            continue
        seen.add(pid)
        providers.append(item)
    active = str(raw.get("activeId") or BUILTIN_RUNTIME_PRESET["id"]).strip()
    if active not in seen:
        active = BUILTIN_RUNTIME_PRESET["id"]
    return {"version": 1, "activeId": active, "providers": providers}


def list_runtime_providers(layout, services=None, service_statuses: list[dict] | None = None) -> dict:
    data = _load_runtime_raw(layout)
    raw_statuses = service_statuses if service_statuses is not None else (services.status_all() if services else [])
    statuses = {s["id"]: s for s in raw_statuses}
    out = []
    for item in data["providers"]:
        pid = item["id"]
        sid = item.get("serviceId") or (f"runtime_{pid}" if (item.get("launcher") or {}).get("enabled") else "")
        svc = statuses.get(sid) if sid else None
        out.append({
            **item,
            "serviceId": sid,
            "serviceStatus": svc,
        })
    return {"ok": True, "activeId": data["activeId"], "providers": out, "protocols": list(RUNTIME_PROTOCOLS)}


def save_runtime_provider(layout, services, payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("参数必须是对象")
    data = _load_runtime_raw(layout)
    if payload.get("activeId") and len(payload) == 1:
        pid = str(payload["activeId"]).strip()
        if not any(p["id"] == pid for p in data["providers"]):
            raise ValueError(f"未找到本地算力提供方：{pid}")
        data["activeId"] = pid
        _write_json(_runtime_path(layout), data)
        return list_runtime_providers(layout, services)

    pid = _clean_id(payload.get("id") or "")
    if pid == BUILTIN_RUNTIME_PRESET["id"]:
        raise ValueError("内置 Ollama 预设不可覆盖，请新建自定义算力提供方")
    name = str(payload.get("name") or pid).strip()[:60]
    protocol = str(payload.get("protocol") or "openai-compatible").strip()
    if protocol not in RUNTIME_PROTOCOLS:
        raise ValueError(f"不支持的本地推理协议：{protocol}")
    base_url = _clean_url(payload.get("baseUrl") or "")
    launcher = _clean_launcher(payload.get("launcher"), base_url)
    sid = f"runtime_{pid}" if launcher["enabled"] else ""
    entry = {
        "id": pid,
        "name": name,
        "builtin": False,
        "protocol": protocol,
        "baseUrl": base_url,
        "model": str(payload.get("model") or "").strip()[:120],
        "serviceId": sid,
        "launcher": launcher,
    }
    data["providers"] = [p for p in data["providers"] if p["id"] != pid]
    data["providers"].append(entry)
    if payload.get("activate", True):
        data["activeId"] = pid
    _write_json(_runtime_path(layout), data)

    _sync_custom_service(layout, services, f"runtime_{pid}", f"算力 · {name}", f"{protocol} · 本地推理", "runtime", "ext-vision", launcher)
    return list_runtime_providers(layout, services)


def delete_runtime_provider(layout, services, provider_id: str) -> dict:
    pid = str(provider_id or "").strip()
    if pid == BUILTIN_RUNTIME_PRESET["id"]:
        raise ValueError("内置 Ollama 预设不能删除")
    data = _load_runtime_raw(layout)
    before = len(data["providers"])
    data["providers"] = [p for p in data["providers"] if p["id"] != pid]
    if len(data["providers"]) == before:
        raise ValueError(f"未找到本地算力提供方：{pid}")
    if data["activeId"] == pid:
        data["activeId"] = BUILTIN_RUNTIME_PRESET["id"]
    _write_json(_runtime_path(layout), data)
    _sync_custom_service(layout, services, f"runtime_{pid}", "", "", "runtime", "ext-vision", {"enabled": False})
    return list_runtime_providers(layout, services)
