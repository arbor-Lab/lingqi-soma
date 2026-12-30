#!/usr/bin/env python3
"""Whitelisted log tail for the control panel."""

from __future__ import annotations

import time
from pathlib import Path

SOURCES = {
    "thoughts": {"file": "thoughts.log", "label": "内心想法"},
    "pet_qq": {"file": "pet_qq.log", "label": "陪玩对话（pet_qq）"},
    "pet_host": {"file": "pet_host.out.log", "label": "陪玩核心输出"},
    "pet_host_err": {"file": "pet_host.err.log", "label": "陪玩核心错误"},
    "breeze": {"file": "breeze.log", "label": "Breeze 输出"},
    "breeze_err": {"file": "breeze.err.log", "label": "Breeze 错误"},
    "speaker": {"file": "speaker.log", "label": "发声桥输出"},
    "speaker_err": {"file": "speaker.err.log", "label": "发声桥错误"},
    "mcp_bridge": {"file": "mcp_bridge.log", "label": "星露谷桥"},
    "qq_guard": {"file": "qq_guard.log", "label": "QQ 守卫"},
    "snowluma": {"file": "snowluma_stack.out.log", "label": "SnowLuma 输出"},
    "snowluma_err": {"file": "snowluma_stack.err.log", "label": "SnowLuma 错误"},
    "stardew_smapi": {"file": "stardew_smapi.out.log", "label": "星露谷 SMAPI"},
    "stardew_smapi_err": {"file": "stardew_smapi.err.log", "label": "星露谷 SMAPI 错误"},
    "control": {"file": "control.log", "label": "控制台"},
    "save_backup": {"file": "save_backup.log", "label": "存档备份"},
}


def _decode(raw: bytes) -> str:
    if not raw:
        return ""
    # SMAPI writes UTF-16LE when its console output is redirected to a file.
    if raw[:2] == b"\xff\xfe":
        return raw.decode("utf-16-le", errors="replace")
    if raw[:2] == b"\xfe\xff":
        return raw.decode("utf-16-be", errors="replace")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            return raw.decode("gbk", errors="replace")
        except Exception:
            return raw.decode("utf-8", errors="replace")


def list_sources() -> list[dict]:
    return [{"id": key, "label": value["label"]} for key, value in SOURCES.items()]


def tail(logs_dir, source: str, lines: int = 300) -> dict:
    entry = SOURCES.get(source)
    if not entry:
        raise ValueError(f"未知日志源：{source}")
    path = Path(logs_dir) / entry["file"]
    limit = max(1, min(int(lines or 300), 2000))
    if not path.is_file():
        return {
            "source": source,
            "label": entry["label"],
            "path": str(path),
            "exists": False,
            "lines": [],
            "truncated": False,
            "mtime": None,
        }
    try:
        size = path.stat().st_size
        with open(path, "rb") as handle:
            handle.seek(max(0, size - 512 * 1024))
            raw = handle.read()
    except OSError as exc:
        return {
            "source": source,
            "label": entry["label"],
            "path": str(path),
            "exists": True,
            "lines": [f"读取失败：{exc}"],
            "truncated": False,
            "mtime": None,
        }
    text = _decode(raw)
    all_lines = text.splitlines()
    selected = all_lines[-limit:]
    return {
        "source": source,
        "label": entry["label"],
        "path": str(path),
        "exists": True,
        "lines": selected,
        "truncated": len(all_lines) > limit,
        "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(path.stat().st_mtime)),
    }
