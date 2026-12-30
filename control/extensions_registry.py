#!/usr/bin/env python3
"""First-class Extensions catalog, sidebar favorites/aliases, and editable Overview widgets.

Roles:
- ``core``     : Infrastructure plugins (dsh-pet, dsh-local-router, dsh-voice) hidden from
                 main extension cards and shown read-only inside the System Core foldout.
- ``bundled``  : Transport connectors merged into their parent capability extension
                 (dsh-connector-qq -> ext-qq, etc.) so there are never duplicate switches.
- ``extension``: User-facing installable/toggleable capabilities, each optionally providing
                 a dedicated workspace view, sidebar favorite/alias pin, and Overview widget.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

CORE_PLUGIN_IDS = {"dsh-pet", "dsh-local-router", "dsh-voice"}
BUNDLED_CONNECTOR_MAP = {
    "dsh-connector-qq": "ext-qq",
    "dsh-connector-douyin": "ext-douyin",
    "dsh-connector-stardew": "ext-stardew",
}

BUILTIN_EXTENSIONS = [
    {
        "id": "ext-qq",
        "title": "QQ 渠道",
        "category": "channel",
        "icon": "i-qq",
        "description": "SnowLuma / OneBot 消息通道、小号守卫与 QQ 参数设置。",
        "plugin": "dsh-connector-qq",
        "view": "qq",
        "configurable": True,
        "widgets": ["ext-qq:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-douyin",
        "title": "抖音渠道",
        "category": "channel",
        "icon": "i-douyin",
        "description": "内置抖音浏览器、自主刷视频/分享卡片与私信双通道。",
        "plugin": "dsh-connector-douyin",
        "view": "douyin",
        "configurable": True,
        "widgets": ["ext-douyin:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-stardew",
        "title": "星露谷联机",
        "category": "channel",
        "icon": "i-sprout",
        "description": "星露谷控制台、SMAPI Mods 与游戏存档备份管理。",
        "plugin": "dsh-connector-stardew",
        "view": "stardew",
        "configurable": True,
        "widgets": ["ext-stardew:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-voice",
        "title": "语音合成",
        "category": "capability",
        "icon": "i-wave",
        "description": "内置 Breeze TTS 2 预设，支持自由切换或托管自定义 TTS 引擎。",
        "plugin": "dsh-voice",
        "view": "voice",
        "configurable": True,
        "widgets": ["ext-voice:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-vision",
        "title": "视觉与本地算力",
        "category": "capability",
        "icon": "i-eye",
        "description": "Ollama 一键启停、显存卸载、云端与自定义本地视觉对接。",
        "plugin": "dsh-local-router",
        "view": "vision",
        "configurable": True,
        "widgets": ["ext-vision:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-stickers",
        "title": "表情包管理",
        "category": "capability",
        "icon": "i-sticker",
        "description": "表情包缩略图库、标签维护、QQ 收藏同步、自动偷图与 AI 标注。",
        "plugin": "",
        "view": "stickers",
        "configurable": True,
        "widgets": ["ext-stickers:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-relationship",
        "title": "好感与关系",
        "category": "persona",
        "icon": "i-user",
        "description": "陪伴关系值、等级、心情与好感参数配置（绑定关系状态小组件）。",
        "plugin": "dsh-relationship",
        "view": "relationship",
        "configurable": True,
        "widgets": ["ext-relationship:card"],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
    {
        "id": "ext-fish-memory",
        "title": "长期记忆",
        "category": "persona",
        "icon": "i-database",
        "description": "dsh-fish-memory 检索策略、记忆注入与衰减参数；启用后在「记忆与会话」可管理。",
        "plugin": "dsh-fish-memory",
        "view": "plugin-config",
        "pluginConfigId": "dsh-fish-memory",
        "configurable": True,
        "widgets": [],
        "source": "builtin",
        "installed": True,
        "downloadUrl": "",
    },
]

BUILTIN_WIDGETS = [
    {"id": "core-status", "title": "核心与模型", "category": "system", "defaultSpan": 1, "extId": ""},
    {"id": "vram-budget", "title": "显存预算", "category": "system", "defaultSpan": 1, "extId": ""},
    {"id": "sessions-summary", "title": "记忆与会话", "category": "system", "defaultSpan": 1, "extId": ""},
    {"id": "processes", "title": "运行进程", "category": "system", "defaultSpan": 2, "extId": ""},
    {"id": "ext-relationship:card", "title": "关系状态", "category": "extension", "defaultSpan": 1, "extId": "ext-relationship"},
    {"id": "ext-qq:card", "title": "QQ 渠道", "category": "extension", "defaultSpan": 1, "extId": "ext-qq"},
    {"id": "ext-douyin:card", "title": "抖音渠道", "category": "extension", "defaultSpan": 1, "extId": "ext-douyin"},
    {"id": "ext-stardew:card", "title": "星露谷状态", "category": "extension", "defaultSpan": 1, "extId": "ext-stardew"},
    {"id": "ext-voice:card", "title": "语音合成", "category": "extension", "defaultSpan": 1, "extId": "ext-voice"},
    {"id": "ext-vision:card", "title": "视觉与算力", "category": "extension", "defaultSpan": 1, "extId": "ext-vision"},
    {"id": "ext-stickers:card", "title": "表情包库", "category": "extension", "defaultSpan": 1, "extId": "ext-stickers"},
]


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


def _extensions_path(layout) -> Path:
    return Path(layout.data) / "extensions.json"


def _prefs_path(layout) -> Path:
    return Path(layout.data) / "ui-prefs.json"


def _dashboard_path(layout) -> Path:
    return Path(layout.data) / "dashboard.json"


def _load_extensions_state(layout, plugins_snapshot: dict | None = None) -> dict:
    path = _extensions_path(layout)
    if path.is_file():
        raw = _read_json(path, {})
        if isinstance(raw.get("enabled"), dict):
            return raw
    # First-run migration: mirror existing mounted bundles so current users lose nothing.
    bot_plugins = {
        p.get("name"): bool(p.get("enabled"))
        for p in (plugins_snapshot or {}).get("bot") or []
        if isinstance(p, dict) and p.get("name")
    }
    enabled = {}
    for ext in BUILTIN_EXTENSIONS:
        pname = ext.get("plugin") or ""
        if pname and pname in bot_plugins:
            enabled[ext["id"]] = bot_plugins[pname]
        else:
            enabled[ext["id"]] = True
    state = {"version": 1, "enabled": enabled}
    try:
        _write_json(path, state)
    except OSError:
        pass
    return state


def snapshot_extensions(layout, plugins_snapshot: dict | None = None, plugin_configs: dict | None = None) -> dict:
    plugins_snapshot = plugins_snapshot or {}
    bot_list = [p for p in (plugins_snapshot.get("bot") or []) if isinstance(p, dict)]
    bot_by_name = {p.get("name"): p for p in bot_list if p.get("name")}
    cfg_map = plugin_configs or {}

    ext_state = _load_extensions_state(layout, plugins_snapshot)
    enabled_map = ext_state.get("enabled") or {}
    prefs = get_ui_prefs(layout)
    fav_set = set(prefs.get("favorites") or [])
    aliases = prefs.get("aliases") or {}

    items = []
    known_plugin_names = set(CORE_PLUGIN_IDS) | set(BUNDLED_CONNECTOR_MAP.keys())
    for meta in BUILTIN_EXTENSIONS:
        pname = meta.get("plugin") or ""
        if pname:
            known_plugin_names.add(pname)
        plugin_entry = bot_by_name.get(pname) if pname else None
        is_enabled = bool(enabled_map.get(meta["id"], True))
        ext_id = meta["id"]
        alias = str(aliases.get(ext_id) or "").strip()
        items.append({
            **meta,
            "enabled": is_enabled,
            "favorite": ext_id in fav_set,
            "alias": alias,
            "displayName": alias or meta["title"],
            "hasSchemaConfig": bool((meta.get("pluginConfigId") or pname) in cfg_map),
            "pluginVersion": plugin_entry.get("version") if plugin_entry else "",
            "pluginMounted": bool(plugin_entry and plugin_entry.get("enabled")) if pname else True,
        })

    # Include any custom/third-party DSH plugins not covered by built-in roles.
    for p in bot_list:
        name = str(p.get("name") or "")
        if not name or name in known_plugin_names or name.startswith("@deepseek-ai/"):
            continue
        ext_id = f"ext-plugin:{name}"
        is_enabled = bool(enabled_map.get(ext_id, p.get("enabled", True)))
        alias = str(aliases.get(ext_id) or "").strip()
        title = str(p.get("title") or name)
        items.append({
            "id": ext_id,
            "title": title,
            "category": "other",
            "icon": "i-plug",
            "description": str(p.get("description") or ""),
            "plugin": name,
            "view": "plugin-config",
            "pluginConfigId": name,
            "configurable": name in cfg_map,
            "widgets": [],
            "source": p.get("source") or "local",
            "installed": True,
            "downloadUrl": "",
            "enabled": is_enabled,
            "favorite": ext_id in fav_set,
            "alias": alias,
            "displayName": alias or title,
            "hasSchemaConfig": name in cfg_map,
            "pluginVersion": str(p.get("version") or ""),
            "pluginMounted": bool(p.get("enabled")),
        })

    core_plugins = []
    for p in bot_list:
        name = str(p.get("name") or "")
        if name in CORE_PLUGIN_IDS or name in BUNDLED_CONNECTOR_MAP:
            core_plugins.append({
                "name": name,
                "title": p.get("title") or name,
                "version": p.get("version") or "?",
                "description": p.get("description") or "",
                "enabled": bool(p.get("enabled")),
                "role": "core" if name in CORE_PLUGIN_IDS else "bundled",
                "ownerExtId": BUNDLED_CONNECTOR_MAP.get(name, ""),
            })

    return {
        "ok": True,
        "extensions": items,
        "corePlugins": core_plugins,
        "prefs": prefs,
    }


def enabled_map(layout, plugins_snapshot: dict | None = None) -> dict[str, bool]:
    state = _load_extensions_state(layout, plugins_snapshot)
    out = {ext["id"]: True for ext in BUILTIN_EXTENSIONS}
    for k, v in (state.get("enabled") or {}).items():
        out[str(k)] = bool(v)
    return out


def toggle_extension(layout, ext_id: str, enabled: bool, plugins_snapshot: dict | None = None) -> dict:
    eid = str(ext_id or "").strip()
    if not eid:
        raise ValueError("缺少扩展 id")
    state = _load_extensions_state(layout, plugins_snapshot)
    state.setdefault("enabled", {})[eid] = bool(enabled)
    _write_json(_extensions_path(layout), state)
    return snapshot_extensions(layout, plugins_snapshot)


def get_ui_prefs(layout) -> dict:
    path = _prefs_path(layout)
    if path.is_file():
        raw = _read_json(path, {})
        favs = [str(x).strip() for x in (raw.get("favorites") or []) if str(x).strip()]
        aliases = {
            str(k).strip(): str(v).strip()[:24]
            for k, v in (raw.get("aliases") or {}).items()
            if str(k).strip() and str(v).strip()
        }
        return {"version": 1, "favorites": favs, "aliases": aliases}
    default = {
        "version": 1,
        "favorites": ["ext-qq", "ext-douyin", "ext-stickers"],
        "aliases": {},
    }
    try:
        _write_json(path, default)
    except OSError:
        pass
    return default


def save_ui_prefs(layout, patch: dict) -> dict:
    if not isinstance(patch, dict):
        raise ValueError("偏好设置必须是对象")
    current = get_ui_prefs(layout)
    if "favorites" in patch:
        if not isinstance(patch["favorites"], list):
            raise ValueError("favorites 必须是数组")
        seen = set()
        favs = []
        for x in patch["favorites"]:
            sid = str(x or "").strip()
            if sid and sid not in seen:
                seen.add(sid)
                favs.append(sid)
        current["favorites"] = favs
    if "aliases" in patch:
        if not isinstance(patch["aliases"], dict):
            raise ValueError("aliases 必须是对象")
        aliases = dict(current["aliases"])
        for k, v in patch["aliases"].items():
            eid = str(k or "").strip()
            if not eid:
                continue
            val = str(v or "").strip()[:24]
            if val:
                aliases[eid] = val
            else:
                aliases.pop(eid, None)
        current["aliases"] = aliases
    _write_json(_prefs_path(layout), current)
    return current


def available_widgets(layout, plugins_snapshot: dict | None = None) -> list[dict]:
    en = enabled_map(layout, plugins_snapshot)
    out = []
    for w in BUILTIN_WIDGETS:
        ext_id = w.get("extId") or ""
        if ext_id and not en.get(ext_id, False):
            continue
        out.append(dict(w))
    return out


def default_dashboard_widgets(layout, plugins_snapshot: dict | None = None) -> list[dict]:
    en = enabled_map(layout, plugins_snapshot)
    widgets = [
        {"id": "core-status", "span": 1},
        {"id": "vram-budget", "span": 1},
    ]
    if en.get("ext-relationship", False):
        widgets.append({"id": "ext-relationship:card", "span": 1})
    widgets.append({"id": "sessions-summary", "span": 1})
    widgets.append({"id": "processes", "span": 2})
    return widgets


def get_dashboard(layout, plugins_snapshot: dict | None = None) -> dict:
    avail = available_widgets(layout, plugins_snapshot)
    avail_by_id = {w["id"]: w for w in avail}
    path = _dashboard_path(layout)
    if path.is_file():
        raw = _read_json(path, {})
        items = raw.get("widgets") if isinstance(raw.get("widgets"), list) else []
    else:
        items = default_dashboard_widgets(layout, plugins_snapshot)
        try:
            _write_json(path, {"version": 1, "widgets": items})
        except OSError:
            pass
    active = []
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        wid = str(item.get("id") or "").strip()
        if not wid or wid in seen or wid not in avail_by_id:
            continue
        seen.add(wid)
        span = 2 if int(item.get("span") or avail_by_id[wid]["defaultSpan"]) == 2 else 1
        active.append({"id": wid, "span": span, "title": avail_by_id[wid]["title"], "category": avail_by_id[wid]["category"], "extId": avail_by_id[wid]["extId"]})
    return {
        "ok": True,
        "widgets": active,
        "available": avail,
    }


def save_dashboard(layout, widgets: list, plugins_snapshot: dict | None = None) -> dict:
    if not isinstance(widgets, list):
        raise ValueError("widgets 必须是数组")
    avail_by_id = {w["id"]: w for w in available_widgets(layout, plugins_snapshot)}
    clean = []
    seen = set()
    for item in widgets:
        if not isinstance(item, dict):
            continue
        wid = str(item.get("id") or "").strip()
        if not wid or wid in seen or wid not in avail_by_id:
            continue
        seen.add(wid)
        span = 2 if int(item.get("span") or avail_by_id[wid]["defaultSpan"]) == 2 else 1
        clean.append({"id": wid, "span": span})
    _write_json(_dashboard_path(layout), {"version": 1, "widgets": clean})
    return get_dashboard(layout, plugins_snapshot)


def reset_dashboard(layout, plugins_snapshot: dict | None = None) -> dict:
    items = default_dashboard_widgets(layout, plugins_snapshot)
    _write_json(_dashboard_path(layout), {"version": 1, "widgets": items})
    return get_dashboard(layout, plugins_snapshot)
