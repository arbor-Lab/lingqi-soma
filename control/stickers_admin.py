#!/usr/bin/env python3
"""Sticker library admin for the CompanionBot panel.

Works directly on `<data>/stickers/index.json` and disk image files even when
`dsh-pet` is offline, and notifies the running core HTTP endpoint whenever online
so prompt tags update cleanly without forcing a core restart.
"""

from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import os
import re
import shutil
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

import vision_config

ALLOWED_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
MAX_BYTES = 4 * 1024 * 1024
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"


def stickers_dir(layout) -> Path:
    return Path(layout.data) / "stickers"


def index_path(layout) -> Path:
    return stickers_dir(layout) / "index.json"


def _cache_dir(layout) -> Path:
    return stickers_dir(layout) / ".cache"


def _normalize_tags(raw) -> list[str]:
    if isinstance(raw, list):
        parts = raw
    elif isinstance(raw, str):
        parts = re.split(r"[\s,，、/|]+", raw)
    else:
        parts = []
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        t = str(p or "").strip()[:12]
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def _tag_from_name(name: str) -> list[str]:
    stem = Path(name).stem
    m = re.match(r"^\[([^\]]{1,12})\]", stem)
    if m:
        return _normalize_tags([m.group(1)])
    m2 = re.match(r"^([^\s_\-.]{1,8})[_\-\s]", stem)
    return _normalize_tags([m2.group(1)]) if m2 else []


def _read_index(layout) -> dict:
    p = index_path(layout)
    try:
        raw = json.loads(p.read_text("utf-8"))
        if isinstance(raw, dict):
            items = raw.get("items") if isinstance(raw.get("items"), list) else []
            return {
                "version": int(raw.get("version") or 1),
                "lastSyncAt": raw.get("lastSyncAt"),
                "items": [it for it in items if isinstance(it, dict) and (it.get("id") or it.get("path") or it.get("url"))],
            }
        if isinstance(raw, list):
            return {"version": 1, "lastSyncAt": None, "items": [it for it in raw if isinstance(it, dict)]}
    except (OSError, ValueError):
        pass
    return {"version": 1, "lastSyncAt": None, "items": []}


def _write_index(layout, data: dict) -> None:
    p = index_path(layout)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def _backup_index(layout) -> str:
    p = index_path(layout)
    if not p.is_file():
        return ""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dst = layout.path("backup") / "control" / "stickers" / f"index-{stamp}.json"
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(p, dst)
    return str(dst)


def _scan_local_into_index(layout) -> dict:
    sdir = stickers_dir(layout)
    sdir.mkdir(parents=True, exist_ok=True)
    data = _read_index(layout)
    known = {it.get("id"): it for it in data["items"] if it.get("id")}
    local_items = []
    for path in sorted(sdir.rglob("*")):
        if not path.is_file():
            continue
        rel_parts = path.relative_to(sdir).parts
        if any(part.startswith(".") for part in rel_parts):
            continue
        if path.suffix.lower() not in ALLOWED_EXT:
            continue
        try:
            size = path.stat().st_size
        except OSError:
            continue
        if not size or size > MAX_BYTES:
            continue
        item_id = f"file:{path}"
        old = known.get(item_id) or {}
        # Stolen images are registered under stolen:<md5>; keep them as source='stolen'
        if old:
            pass
        stolen_match = next(
            (it for it in data["items"] if it.get("source") == "stolen" and it.get("path") and os.path.normcase(str(it["path"])) == os.path.normcase(str(path))),
            None,
        )
        if stolen_match:
            continue
        hint_tags = _normalize_tags([rel_parts[0]]) if len(rel_parts) > 1 else _tag_from_name(path.name)
        tags = _normalize_tags(old.get("tags") if old.get("tags") else hint_tags)
        local_items.append({
            "id": item_id,
            "source": "file",
            "path": str(path),
            "tags": tags,
            "bytes": size,
            "desc": str(old.get("desc") or ""),
            "addedAt": old.get("addedAt"),
        })
    remote = [it for it in data["items"] if it.get("source") != "file"]
    next_items = local_items + remote
    if next_items != data["items"]:
        data["items"] = next_items
        _write_index(layout, data)
    else:
        data["items"] = next_items
    return data


def summary(layout) -> dict:
    """Fast read-only summary for build_overview without rewriting index.json."""
    data = _read_index(layout)
    items = data.get("items") or []
    by_source = {"file": 0, "market": 0, "stolen": 0}
    tags_set: set[str] = set()
    for it in items:
        src = str(it.get("source") or "file")
        by_source[src] = by_source.get(src, 0) + 1
        tags_set.update(_normalize_tags(it.get("tags") or []))
    return {"count": len(items), "bySource": by_source, "tagsCount": len(tags_set)}


def _core_post(pet_port: int, path: str, payload: dict | None = None, timeout: float = 20.0) -> dict | None:
    if not pet_port:
        return None
    req = urllib.request.Request(
        f"http://127.0.0.1:{int(pet_port)}{path}",
        data=json.dumps(payload or {}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def list_stickers(layout, pet_port: int = 0, vision_enabled: bool = True) -> dict:
    data = _scan_local_into_index(layout)
    items = data.get("items") or []
    by_source = {"file": 0, "market": 0, "stolen": 0}
    tags_set: set[str] = set()
    clean_items = []
    for it in items:
        src = str(it.get("source") or "file")
        by_source[src] = by_source.get(src, 0) + 1
        tlist = _normalize_tags(it.get("tags") or [])
        tags_set.update(tlist)
        clean_items.append({
            "id": str(it.get("id") or ""),
            "source": src,
            "tags": tlist,
            "desc": str(it.get("desc") or ""),
            "name": Path(str(it.get("path") or it.get("id") or "")).name,
            "addedAt": it.get("addedAt"),
            "hasFile": bool(it.get("path") and Path(str(it.get("path"))).is_file()),
            "hasUrl": bool(it.get("url")),
        })
    return {
        "ok": True,
        "dir": str(stickers_dir(layout)),
        "count": len(clean_items),
        "bySource": by_source,
        "tags": sorted(tags_set),
        "lastSyncAt": data.get("lastSyncAt"),
        "visionEnabled": bool(vision_enabled),
        "items": clean_items,
    }


def _find_item(layout, sticker_id: str) -> tuple[dict, dict]:
    sid = str(sticker_id or "")
    data = _read_index(layout)
    for it in data["items"]:
        if it.get("id") == sid:
            return data, it
    raise ValueError("找不到该表情包")


def _sniff_mime(raw: bytes, hint: str = "") -> str:
    if raw.startswith(b"\x89PNG"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if raw.startswith(b"RIFF") and b"WEBP" in raw[:16]:
        return "image/webp"
    guessed, _ = mimetypes.guess_type(hint)
    return guessed or "image/png"


def read_image(layout, sticker_id: str) -> tuple[bytes, str]:
    _data, item = _find_item(layout, sticker_id)
    local_path = item.get("path")
    if local_path:
        base = stickers_dir(layout).resolve()
        target = Path(str(local_path)).resolve()
        if not str(target).lower().startswith(str(base).lower()):
            raise ValueError("图片路径不在表情包目录内")
        if not target.is_file():
            raise ValueError("表情包图片文件不存在")
        raw = target.read_bytes()
        return raw, _sniff_mime(raw, target.name)

    url = str(item.get("url") or "").strip()
    if not url:
        raise ValueError("表情包缺少图片源")
    key = hashlib.md5(url.encode("utf-8")).hexdigest()
    cdir = _cache_dir(layout)
    cdir.mkdir(parents=True, exist_ok=True)
    cached = cdir / f"{key}.bin"
    if cached.is_file():
        raw = cached.read_bytes()
        return raw, _sniff_mime(raw)

    last_err = None
    for hdrs in ({"User-Agent": UA, "Accept": "image/*,*/*"}, {"User-Agent": UA, "Accept": "image/*,*/*", "Referer": "https://q.qq.com/"}):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=12) as resp:
                raw = resp.read(MAX_BYTES + 1)
            if not raw or len(raw) > MAX_BYTES:
                raise ValueError("图片大小异常")
            cached.write_bytes(raw)
            return raw, _sniff_mime(raw)
        except Exception as exc:  # noqa: BLE001
            last_err = exc
    raise ValueError(f"拉取远程表情失败：{last_err}")


def upload_sticker(layout, filename: str, content_b64: str, tags=None, desc: str = "", pet_port: int = 0) -> dict:
    clean_name = Path(str(filename or "sticker.png")).name
    ext = Path(clean_name).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise ValueError("仅支持 png / jpg / gif / webp 格式")
    b64 = str(content_b64 or "").strip()
    if "," in b64 and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    try:
        raw = base64.b64decode(b64, validate=True)
    except Exception:
        raise ValueError("图片编码不合法") from None
    if not raw or len(raw) > MAX_BYTES:
        raise ValueError("图片不能为空且不能超过 4MB")

    digest = hashlib.md5(raw).hexdigest()
    sdir = stickers_dir(layout)
    sdir.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff_-]+", "_", Path(clean_name).stem).strip("_")[:24] or "up"
    dest = sdir / f"{stem}_{digest[:8]}{ext}"
    if not dest.is_file():
        dest.write_bytes(raw)

    tag_list = _normalize_tags(tags)
    data = _scan_local_into_index(layout)
    sid = f"file:{dest}"
    for it in data["items"]:
        if it.get("id") == sid:
            if tag_list:
                it["tags"] = tag_list
            if desc:
                it["desc"] = str(desc).strip()[:160]
            it["addedAt"] = it.get("addedAt") or datetime.now().astimezone().isoformat(timespec="seconds")
    _write_index(layout, data)
    _core_post(pet_port, "/reload-stickers", {})
    return {"ok": True, "id": sid, "path": str(dest), "tags": tag_list}


def update_sticker(layout, sticker_id: str, tags=None, desc: str | None = None, pet_port: int = 0) -> dict:
    data, item = _find_item(layout, sticker_id)
    _backup_index(layout)
    if tags is not None:
        item["tags"] = _normalize_tags(tags)
    if desc is not None:
        item["desc"] = str(desc).strip()[:160]
    _write_index(layout, data)
    _core_post(pet_port, "/stickers/update", {"id": sticker_id, "tags": item.get("tags", []), "desc": item.get("desc", "")})
    return {"ok": True, "item": item}


def delete_sticker(layout, sticker_id: str, pet_port: int = 0) -> dict:
    data, item = _find_item(layout, sticker_id)
    _backup_index(layout)
    data["items"] = [it for it in data["items"] if it.get("id") != sticker_id]
    if item.get("source") in ("file", "stolen") and item.get("path"):
        base = stickers_dir(layout).resolve()
        target = Path(str(item["path"])).resolve()
        if str(target).lower().startswith(str(base).lower()) and target.is_file():
            target.unlink()
    _write_index(layout, data)
    _core_post(pet_port, "/stickers/delete", {"id": sticker_id})
    return {"ok": True, "deleted": sticker_id, "count": len(data["items"])}


def sync_qq_stickers(pet_port: int) -> dict:
    res = _core_post(pet_port, "/stickers/sync", {}, timeout=30.0)
    if res is None:
        raise ValueError("陪玩核心离线，无法同步 QQ 收藏表情（请先启动核心并连接 QQ）")
    if not res.get("ok"):
        raise ValueError(res.get("error") or "同步 QQ 收藏失败")
    return res


def rescan_stickers(layout, pet_port: int = 0) -> dict:
    res = _core_post(pet_port, "/reload-stickers", {}, timeout=15.0)
    data = _scan_local_into_index(layout)
    return res or {"ok": True, "count": len(data["items"])}


def auto_tag_sticker(layout, sticker_id: str, pet_port: int = 0) -> dict:
    raw, mime = read_image(layout, sticker_id)
    b64 = base64.b64encode(raw).decode("ascii")
    prompt = (
        "你在整理聊天表情包库。请观察这张表情包里的画面、动作、神态与文字，"
        "严格返回一个 JSON 对象：{\"tags\": [\"标签1\", \"标签2\"], \"desc\": \"一句简短中文描述\"}。"
        "要求：tags 给 1 到 3 个常用聊天情绪/场景词（每个 2-6 字，如 开心、无语、抱抱、委屈、赞、惊讶），不要输出 markdown 代码块或多余解释。"
    )
    res = vision_config.describe_image_base64(layout, b64, prompt, mime=mime)
    text = str(res.get("text") or "").strip()
    tags: list[str] = []
    desc = ""
    m = re.search(r"\{[\s\S]*\}", text)
    if m:
        try:
            parsed = json.loads(m.group(0))
            tags = _normalize_tags(parsed.get("tags") or [])[:3]
            desc = str(parsed.get("desc") or "").strip()[:160]
        except ValueError:
            pass
    if not tags:
        # Fallback if the vision model replied with plain text
        parts = [p.strip(" \t\n\"'[]") for p in re.split(r"[,，、\s]+", text) if 1 < len(p.strip()) <= 8]
        tags = _normalize_tags(parts)[:3]
        desc = text[:120]
    updated = update_sticker(layout, sticker_id, tags=tags, desc=desc, pet_port=pet_port)
    return {
        "ok": True,
        "item": updated["item"],
        "visionModel": res.get("model"),
        "elapsedMs": res.get("elapsedMs"),
    }
