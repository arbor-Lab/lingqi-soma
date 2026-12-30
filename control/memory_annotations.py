#!/usr/bin/env python3
"""Persistent storage for CompanionBot memory-graph annotations.

Stores user annotations (confirmed / correctedText / updatedAt) in
``<data>/memory-annotations.json`` with schema:

    {"version": 1, "annotations": { "<rawId>": { ... } }}

Writes are atomic (unique temp file + fsync + os.replace) and serialized
with a per-path threading.Lock. Corrupted files on disk are never silently
overwritten: they are backed up beside the original file first.
"""

from __future__ import annotations

import json
import math
import os
import secrets
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path

SCHEMA_VERSION = 1
MAX_ANNOTATIONS = 5000
MAX_KEY_LEN = 128
MAX_CORRECTED_TEXT_LEN = 500
ALLOWED_FIELDS = frozenset({"confirmed", "correctedText", "updatedAt"})

_LOCKS_GUARD = threading.Lock()
_PATH_LOCKS: dict[str, threading.Lock] = {}


def _lock_for(path: Path) -> threading.Lock:
    key = os.path.normcase(str(path.resolve()))
    with _LOCKS_GUARD:
        lock = _PATH_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _PATH_LOCKS[key] = lock
        return lock


def validate_annotations(raw) -> dict[str, dict]:
    """Validate and normalize an annotations mapping.

    Raises ``ValueError`` on any schema or limit violation.
    """
    if not isinstance(raw, dict):
        raise ValueError("annotations 必须是对象")
    if len(raw) > MAX_ANNOTATIONS:
        raise ValueError(f"标注条数超过上限（最多 {MAX_ANNOTATIONS} 条）")

    cleaned: dict[str, dict] = {}
    for key, val in raw.items():
        if not isinstance(key, str) or not key.strip() or len(key) > MAX_KEY_LEN:
            raise ValueError(f"标注键必须为非空字符串且长度不超过 {MAX_KEY_LEN}")
        if not isinstance(val, dict):
            raise ValueError(f"标注项 {key!r} 必须是对象")

        extra = set(val.keys()) - ALLOWED_FIELDS
        if extra:
            bad = ", ".join(sorted(str(k) for k in extra))
            raise ValueError(f"标注项 {key!r} 包含非法字段：{bad}")

        entry: dict = {}
        if "confirmed" in val:
            confirmed = val["confirmed"]
            if not isinstance(confirmed, bool):
                raise ValueError(f"标注项 {key!r} 的 confirmed 必须是布尔值")
            entry["confirmed"] = confirmed

        if "correctedText" in val:
            text = val["correctedText"]
            if not isinstance(text, str):
                raise ValueError(f"标注项 {key!r} 的 correctedText 必须是字符串")
            if len(text) > MAX_CORRECTED_TEXT_LEN:
                raise ValueError(
                    f"标注项 {key!r} 的 correctedText 长度不能超过 {MAX_CORRECTED_TEXT_LEN}"
                )
            entry["correctedText"] = text

        if "updatedAt" in val:
            ts = val["updatedAt"]
            if isinstance(ts, bool) or not isinstance(ts, (int, float)) or not math.isfinite(ts):
                raise ValueError(f"标注项 {key!r} 的 updatedAt 必须是有限数字")
            entry["updatedAt"] = ts

        cleaned[key] = entry
    return cleaned


def _backup_corrupt_file(path: Path) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = path.with_name(f"{path.name}.corrupt.{stamp}.{secrets.token_hex(2)}.bak")
    try:
        os.replace(path, backup)
    except OSError:
        shutil.copy2(path, backup)
        try:
            path.unlink()
        except OSError:
            pass
    return backup


def _parse_existing_file(path: Path) -> dict[str, dict]:
    raw_text = path.read_text("utf-8")
    payload = json.loads(raw_text)
    if not isinstance(payload, dict):
        raise ValueError("顶层结构必须是对象")
    if "annotations" not in payload:
        raise ValueError("缺少 annotations 字段")
    return validate_annotations(payload["annotations"])


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    try:
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def load_annotations(path: Path) -> dict:
    """Load annotations from ``path``.

    Returns ``{"annotations": dict, "corrupted": bool}``; if the file was
    corrupted, it is backed up first and ``"corruptBackup"`` holds the backup
    file path.
    """
    target = Path(path)
    with _lock_for(target):
        if not target.exists():
            return {"annotations": {}, "corrupted": False}
        try:
            annotations = _parse_existing_file(target)
        except (OSError, ValueError):
            backup = _backup_corrupt_file(target)
            return {
                "annotations": {},
                "corrupted": True,
                "corruptBackup": str(backup),
            }
        return {"annotations": annotations, "corrupted": False}


def save_annotations(path: Path, raw_annotations) -> dict[str, dict]:
    """Validate and atomically save ``raw_annotations`` to ``path``.

    Raises ``ValueError`` before touching disk if validation fails. If an
    existing file on disk is corrupted, backs it up before replacing.
    """
    cleaned = validate_annotations(raw_annotations)
    target = Path(path)
    payload = {
        "version": SCHEMA_VERSION,
        "annotations": cleaned,
    }
    with _lock_for(target):
        if target.is_file():
            try:
                _parse_existing_file(target)
            except (OSError, ValueError):
                _backup_corrupt_file(target)
        _atomic_write_json(target, payload)
    return cleaned
