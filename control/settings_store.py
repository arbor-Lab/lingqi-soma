#!/usr/bin/env python3
"""Read/write the live companion configuration with validation and backups."""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

from paths import Layout

UIN_RE = re.compile(r"^\d{5,12}$")
VOICE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
PROC_RE = re.compile(r"^[A-Za-z0-9_.\- ]{1,64}$")
BACKUP_RE = re.compile(r"^[a-z]+-\d{8}-\d{6}-\d{3}(-\d+)?\.(json|txt)$")

ALLOWED_GATEWAY_KEYS = {
    "master_uins",
    "bot_uins",
    "onebot_api",
    "onebot_token",
    "dry_run",
    "group_keyword",
    "silent_strangers",
    "quote_reply",
    "line_gap_sec",
    "voice_enabled",
    "voice_chance",
    "voice_max_chars",
    "voice_id",
    "voice_hint",
    "voice_cfg_scale",
    "suppress_voice_on_process",
    "tts_synth",
}

# The settings used to live in one companion.json. They now split by owner — the QQ
# channel, the voice policy, the local brain — so a plugin only has to understand the
# file it actually uses. The panel keeps reading and writing them as one object; this
# table is the only place that knows which key belongs where.
QQ_ONLY_KEYS = {
    "master_uins",
    "bot_uins",
    "onebot_api",
    "onebot_token",
    "dry_run",
    "group_keyword",
    "silent_strangers",
    "quote_reply",
    "line_gap_sec",
    "router",
    "port",
    "no_send",
    "reply_prefix",
}
VOICE_ONLY_KEYS = {
    "voice_enabled",
    "voice_chance",
    "voice_max_chars",
    "voice_id",
    "voice_hint",
    "voice_cfg_scale",
    "suppress_voice_on_process",
    "tts_synth",
    "voice_min_level",
}
BRAIN_ONLY_KEYS = {"local", "legacy"}
SPLIT_MARKER = "__split__"
# The OneBot token is a credential, so it lives in secrets.json next to the model key
# instead of in qq.json, which the owner reads and edits by hand.
QQ_TOKEN_SECRET = "QQ_ONEBOT_TOKEN"


class ValidationError(ValueError):
    pass


class ConflictError(RuntimeError):
    pass


def _now_stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]


def _name_time(name: str) -> datetime | None:
    match = re.match(r"^[a-z]+-(\d{8}-\d{6}-\d{3})", name)
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%Y%m%d-%H%M%S-%f").astimezone()
    except ValueError:
        return None


def _as_bool(value, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValidationError(f"{name} 必须是 true/false")
    return value


def _as_float(value, name: str, low: float, high: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{name} 必须是数字") from None
    if not low <= number <= high:
        raise ValidationError(f"{name} 必须在 {low} 到 {high} 之间")
    return number


def _as_int(value, name: str, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{name} 必须是整数") from None
    if not low <= number <= high:
        raise ValidationError(f"{name} 必须在 {low} 到 {high} 之间")
    return number


def _as_text(value, name: str, low: int, high: int) -> str:
    if not isinstance(value, str):
        raise ValidationError(f"{name} 必须是字符串")
    text = value.strip()
    if not low <= len(text) <= high:
        raise ValidationError(f"{name} 长度必须在 {low} 到 {high} 之间")
    return text


def _as_url(value, name: str) -> str:
    text = _as_text(value, name, 1, 400)
    if not re.match(r"^https?://[^\s]+$", text):
        raise ValidationError(f"{name} 必须是 http(s) 地址")
    return text.rstrip("/")


def _as_uin_list(value, name: str, max_items: int = 10) -> list[str]:
    if isinstance(value, str):
        parts = re.split(r"[,，\s]+", value)
    elif isinstance(value, (list, tuple)):
        parts = value
    else:
        raise ValidationError(f"{name} 必须是数组或逗号分隔字符串")
    result: list[str] = []
    for item in parts:
        text = str(item).strip()
        if not text:
            continue
        if not UIN_RE.match(text):
            raise ValidationError(f"{name} 里有不是 5-12 位数字的 QQ 号：{text}")
        if text not in result:
            result.append(text)
    if not result:
        raise ValidationError(f"{name} 至少要有一个 QQ 号")
    if len(result) > max_items:
        raise ValidationError(f"{name} 最多 {max_items} 个")
    return result


def _as_proc_list(value, name: str) -> list[str]:
    if isinstance(value, str):
        parts = re.split(r"[,，\s]+", value)
    elif isinstance(value, (list, tuple)):
        parts = value
    else:
        raise ValidationError(f"{name} 必须是数组或逗号分隔字符串")
    result: list[str] = []
    for item in parts:
        text = str(item).strip()
        if not text:
            continue
        if not PROC_RE.match(text):
            raise ValidationError(f"{name} 里有非法的进程名：{text}")
        if text.lower() not in [x.lower() for x in result]:
            result.append(text)
    if len(result) > 20:
        raise ValidationError(f"{name} 最多 20 个")
    return result


def _mtime_matches(expected_mtime_ns, current_mtime_ns) -> bool:
    """Compare file mtimes while tolerating JavaScript Number rounding.

    mtimeNs is around 1.7e18, above Number.MAX_SAFE_INTEGER; a round-trip
    through JSON/JS can lose a few hundred nanoseconds. Real external edits
    change mtime by much more than this tolerance.
    """
    if expected_mtime_ns is None:
        return True
    try:
        return abs(int(expected_mtime_ns) - int(current_mtime_ns)) <= 4096
    except (TypeError, ValueError):
        return False


class Store:
    def __init__(self, root, config: dict | None = None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.layout = layout or Layout(self.root, self.config)
        # The companion's runtime config (QQ / voice / filters) and the persona are
        # the owner's private data and live in the data dir, never in the program dir.
        self.gateway_path = self.layout.path("companion")
        # Split config: one file per owner. `gateway_path` stays as the legacy name.
        self.qq_path = self.layout.path("qq_config")
        self.voice_path = self.layout.path("voice_config")
        self.brain_path = self.layout.path("brain_config")
        self.secrets_path = self.layout.path("secrets")
        self.persona_path = self.layout.path("persona")
        self.persona_examples_path = self.layout.path("persona_examples")
        self.personas_path = self.persona_path.with_name("personas.json")
        self.state_path = self.layout.path("pet") / "pet-state.json"
        self.backup_dir = self.layout.path("backup") / "control"
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        self._write_lock = threading.Lock()

    # ---------------------------------------------------------------- files
    @staticmethod
    def mtime_ns(path: Path) -> int:
        try:
            return int(path.stat().st_mtime_ns)
        except OSError:
            return 0

    @staticmethod
    def read_json_file(path: Path, default=None):
        try:
            with open(path, "r", encoding="utf-8-sig") as handle:
                return json.load(handle)
        except (OSError, ValueError):
            return default

    def _atomic_write(self, path: Path, data: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}-{threading.get_ident()}")
        with open(tmp, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)

    def _backup(self, path: Path, kind: str) -> str | None:
        if not path.exists():
            return None
        stamp = _now_stamp()
        dest = self.backup_dir / f"{kind}-{stamp}{path.suffix}"
        counter = 0
        while dest.exists():
            counter += 1
            dest = self.backup_dir / f"{kind}-{stamp}-{counter}{path.suffix}"
        shutil.copy2(path, dest)
        try:
            os.utime(dest, None)
        except OSError:
            pass
        self._prune(kind, keep=30)
        return dest.name

    def _prune(self, kind: str, keep: int = 30) -> None:
        try:
            files = list(self.backup_dir.glob(f"{kind}-*"))
        except OSError:
            return
        files = [p for p in files if p.is_file()]
        files.sort(
            key=lambda p: (_name_time(p.name) or datetime.fromtimestamp(p.stat().st_mtime).astimezone()),
            reverse=True,
        )
        for stale in files[keep:]:
            try:
                stale.unlink()
            except OSError:
                pass

    def _target_for(self, kind: str) -> Path:
        if kind == "persona":
            return self.persona_path
        if kind == "gateway":
            return self.gateway_path
        raise ValidationError(f"未知的配置类型：{kind}")

    def list_backups(self, kind: str) -> list[dict]:
        self._target_for(kind)
        result = []
        try:
            files = list(self.backup_dir.glob(f"{kind}-*"))
        except OSError:
            return result
        for path in files:
            if not path.is_file() or not BACKUP_RE.match(path.name):
                continue
            try:
                stat = path.stat()
            except OSError:
                continue
            when = _name_time(path.name) or datetime.fromtimestamp(stat.st_mtime).astimezone()
            result.append(
                {
                    "name": path.name,
                    "mtime": when.isoformat(timespec="seconds"),
                    "size": stat.st_size,
                    "kind": kind,
                    "_ts": when.timestamp(),
                }
            )
        result.sort(key=lambda item: item["_ts"], reverse=True)
        for item in result:
            item.pop("_ts", None)
        return result

    def backup_file(self, kind: str, name: str) -> Path:
        if Path(name).name != name or not BACKUP_RE.match(name):
            raise ValidationError("备份文件名不合法")
        path = self.backup_dir / name
        if not path.is_file():
            raise ValidationError(f"备份不存在：{name}")
        return path

    def restore_backup(self, kind: str, name: str) -> dict:
        source = self.backup_file(kind, name)
        if kind != "gateway":
            target = self._target_for(kind)
            with self._write_lock:
                current_backup = self._backup(target, kind)
                data = source.read_bytes()
                self._atomic_write(target, data)
                if kind == "persona" and self.personas_path.is_file():
                    restored_text = data.decode("utf-8", errors="replace").strip()
                    store_data = self._read_personas_raw_locked()
                    active_id = store_data.get("activeId") or ""
                    for item in store_data.get("items") or []:
                        if item.get("id") == active_id:
                            item["core"] = restored_text
                            item["address"] = ""
                            item["style"] = ""
                            item["background"] = ""
                            item["rules"] = ""
                            item["legacyRaw"] = True
                            item["updatedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
                            break
                    self._write_personas_locked(store_data)
            return {
                "kind": kind,
                "name": name,
                "mtimeNs": self.mtime_ns(target),
                "previousBackup": current_backup,
            }
        data = self.read_json_file(source, {})
        if not isinstance(data, dict):
            raise ValidationError(f"备份不是合法 JSON：{name}")
        groups = {group: {} for _, _, group in self._groups()}
        token = None
        if data.get(SPLIT_MARKER):
            for _, _, group in self._groups():
                if isinstance(data.get(group), dict):
                    groups[group] = data[group]
        else:
            # Backups taken before the split are one flat object.
            for key, value in data.items():
                if key == "onebot_token":
                    continue
                if key in VOICE_ONLY_KEYS:
                    groups["voice"][key] = value
                elif key in BRAIN_ONLY_KEYS:
                    groups["brain"][key] = value
                else:
                    groups["qq"][key] = value
            token = data.get("onebot_token")
        written: list[str] = []
        with self._write_lock:
            current_backup = self._backup_gateway()
            for path, _, group in self._groups():
                if not groups[group]:
                    continue
                payload = json.dumps(groups[group], ensure_ascii=False, indent=2).encode("utf-8") + b"\n"
                self._atomic_write(path, payload)
                written.append(path.name)
            if token:
                secrets = self.read_json_file(self.secrets_path, {})
                if not isinstance(secrets, dict):
                    secrets = {}
                secrets[QQ_TOKEN_SECRET] = str(token)
                self._atomic_write(self.secrets_path, json.dumps(secrets, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")
                written.append(self.secrets_path.name)
            new_mtime = max(self.mtime_ns(path) for path, _, _ in self._groups())
        return {
            "kind": kind,
            "name": name,
            "mtimeNs": new_mtime,
            "previousBackup": current_backup,
            "files": written,
        }

    # -------------------------------------------------------------- persona
    @staticmethod
    def _merge_address_into_background(address: str, background: str) -> str:
        addr = str(address or "").strip()
        bg = str(background or "").strip()
        if not addr:
            return bg
        if not bg:
            return addr
        if addr in bg:
            return bg
        return f"{addr}\n\n{bg}"

    @staticmethod
    def normalize_examples_lines(raw: str) -> list[str]:
        lines: list[str] = []
        for line in str(raw or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            cleaned = re.sub(r"^\s*[-*•·]\s*", "", line).strip()
            if not cleaned or cleaned.startswith("#"):
                continue
            lines.append(cleaned)
            if len(lines) >= 50:
                break
        return lines

    @classmethod
    def compile_persona_examples(cls, item: dict) -> str:
        lines = cls.normalize_examples_lines(item.get("examples") or "")
        if not lines:
            return ""
        return "\n".join(lines) + "\n"

    @classmethod
    def compile_persona(cls, item: dict) -> str:
        """Render a structured persona card into natural text read by the core."""
        name = str(item.get("name") or "").strip()
        core = str(item.get("core") or "").strip()
        address = str(item.get("address") or "").strip()
        style = str(item.get("style") or "").strip()
        background = cls._merge_address_into_background(address, str(item.get("background") or ""))
        rules = str(item.get("rules") or "").strip()
        if item.get("legacyRaw") and not any((address, style, background, rules)):
            text = core
        else:
            parts = []
            if name and name not in core[:80]:
                parts.append(f"我是{name}。")
            if core:
                parts.append(core)
            if background:
                parts.append(background)
            if style:
                parts.append(style)
            if rules:
                parts.append(rules)
            text = "\n\n".join(parts).strip()
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        if text and not text.endswith("\n"):
            text += "\n"
        return text

    @staticmethod
    def _validate_persona_card(payload) -> dict:
        if not isinstance(payload, dict):
            raise ValidationError("人格参数必须是 JSON 对象")
        name = _as_text(payload.get("name", ""), "名字", 1, 40)
        core = _as_text(payload.get("core", ""), "核心身份与性格", 1, 16000)
        tagline = _as_text(payload.get("tagline", ""), "一句话简介", 0, 80)
        address = _as_text(payload.get("address", ""), "称呼与自称", 0, 500)
        style = _as_text(payload.get("style", ""), "说话风格与口癖", 0, 4000)
        examples = _as_text(payload.get("examples", ""), "说话样例", 0, 4000)
        raw_background = _as_text(payload.get("background", ""), "关系、称呼与日常背景", 0, 8000)
        background = Store._merge_address_into_background(address, raw_background)
        if len(background) > 8000:
            raise ValidationError("关系、称呼与日常背景 长度必须在 0 到 8000 之间")
        rules = _as_text(payload.get("rules", ""), "底线、雷点与补充", 0, 8000)
        card = {
            "name": name,
            "tagline": tagline,
            "core": core,
            "style": style,
            "examples": examples,
            "background": background,
            "rules": rules,
            "legacyRaw": False,
        }
        compiled = Store.compile_persona(card)
        if not compiled.strip():
            raise ValidationError("人格正文不能为空")
        if len(compiled) > 20000:
            raise ValidationError("编译后人设总长度不能超过 20000 字")
        return card

    @staticmethod
    def _normalize_persona_item(raw: dict) -> dict | None:
        if not isinstance(raw, dict):
            return None
        pid = str(raw.get("id") or "").strip()
        name = str(raw.get("name") or "").strip()[:40]
        core = str(raw.get("core") or "").strip()
        if not pid or not name or not core:
            return None
        background = Store._merge_address_into_background(
            str(raw.get("address") or "").strip(),
            str(raw.get("background") or "").strip(),
        )
        return {
            "id": pid,
            "name": name,
            "tagline": str(raw.get("tagline") or "").strip()[:80],
            "core": core,
            "style": str(raw.get("style") or "").strip(),
            "examples": str(raw.get("examples") or "").strip(),
            "background": background,
            "rules": str(raw.get("rules") or "").strip(),
            "legacyRaw": bool(raw.get("legacyRaw")),
            "updatedAt": str(raw.get("updatedAt") or ""),
        }

    def _read_personas_raw_locked(self) -> dict:
        raw = self.read_json_file(self.personas_path, None)
        if isinstance(raw, dict) and isinstance(raw.get("items"), list):
            items = []
            seen = set()
            for entry in raw["items"]:
                norm = self._normalize_persona_item(entry)
                if norm and norm["id"] not in seen:
                    seen.add(norm["id"])
                    items.append(norm)
            active_id = str(raw.get("activeId") or "").strip()
            if active_id not in {it["id"] for it in items}:
                active_id = items[0]["id"] if items else ""
            return {"version": 1, "activeId": active_id, "items": items}
        return {"version": 1, "activeId": "", "items": []}

    def _write_personas_locked(self, data: dict) -> None:
        payload = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8") + b"\n"
        self._atomic_write(self.personas_path, payload)

    def _load_personas_locked(self) -> dict:
        if self.personas_path.is_file():
            return self._read_personas_raw_locked()
        try:
            existing = self.persona_path.read_text("utf-8")
        except OSError:
            existing = ""
        if existing.strip():
            try:
                existing_examples = self.persona_examples_path.read_text("utf-8").strip()
            except OSError:
                existing_examples = ""
            now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
            data = {
                "version": 1,
                "activeId": "default",
                "items": [
                    {
                        "id": "default",
                        "name": "默认人格",
                        "tagline": "从现有 persona.txt 自动导入",
                        "core": existing.strip(),
                        "style": "",
                        "examples": existing_examples,
                        "background": "",
                        "rules": "",
                        "legacyRaw": True,
                        "updatedAt": now_iso,
                    }
                ],
            }
            self._write_personas_locked(data)
            return data
        return {"version": 1, "activeId": "", "items": []}

    def _persona_item_view(self, item: dict, active: bool) -> dict:
        compiled = self.compile_persona(item)
        return {
            **item,
            "active": active,
            "compiled": compiled,
            "compiledLength": len(compiled),
            "examplesCount": len(self.normalize_examples_lines(item.get("examples") or "")),
        }

    def _persona_views(self, data: dict) -> list[dict]:
        active_id = data.get("activeId") or ""
        return [self._persona_item_view(item, item["id"] == active_id) for item in (data.get("items") or [])]

    def _write_active_persona_txt_locked(self, item: dict) -> tuple[str | None, int]:
        compiled = self.compile_persona(item)
        backup = self._backup(self.persona_path, "persona")
        self._atomic_write(self.persona_path, compiled.encode("utf-8"))
        examples_txt = self.compile_persona_examples(item)
        if examples_txt:
            self._atomic_write(self.persona_examples_path, examples_txt.encode("utf-8"))
        elif self.persona_examples_path.exists():
            self.persona_examples_path.unlink(missing_ok=True)
        return backup, self.mtime_ns(self.persona_path)

    def list_personas(self) -> dict:
        with self._write_lock:
            data = self._load_personas_locked()
        items = self._persona_views(data)
        active = next((it for it in items if it["active"]), None)
        return {
            "activeId": data.get("activeId") or "",
            "activeName": active["name"] if active else "",
            "activeCompiledLength": active["compiledLength"] if active else 0,
            "items": items,
            "path": str(self.persona_path),
            "mtimeNs": self.mtime_ns(self.persona_path),
            "backups": self.list_backups("persona"),
        }

    def create_persona(self, payload: dict) -> dict:
        card = self._validate_persona_card(payload)
        now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
        with self._write_lock:
            data = self._load_personas_locked()
            existing_ids = {it["id"] for it in data["items"]}
            pid = f"p-{uuid.uuid4().hex[:8]}"
            while pid in existing_ids:
                pid = f"p-{uuid.uuid4().hex[:8]}"
            item = {"id": pid, **card, "updatedAt": now_iso}
            data["items"].append(item)
            became_active = False
            backup = None
            mtime_ns = self.mtime_ns(self.persona_path)
            if not data["activeId"]:
                data["activeId"] = pid
                became_active = True
                backup, mtime_ns = self._write_active_persona_txt_locked(item)
            self._write_personas_locked(data)
        view = self._persona_item_view(item, became_active)
        return {
            "item": view,
            "isActive": became_active,
            "backup": backup,
            "mtimeNs": mtime_ns,
            "warnings": [] if view["compiledLength"] >= 100 else ["人设偏短（少于 100 字），确认是有意为之"],
            **self.list_personas(),
        }

    def update_persona(self, persona_id: str, payload: dict) -> dict:
        pid = str(persona_id or "").strip()
        card = self._validate_persona_card(payload)
        now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
        with self._write_lock:
            data = self._load_personas_locked()
            idx = next((i for i, it in enumerate(data["items"]) if it["id"] == pid), -1)
            if idx < 0:
                raise ValidationError("人格不存在")
            item = {"id": pid, **card, "updatedAt": now_iso}
            data["items"][idx] = item
            is_active = data.get("activeId") == pid
            backup = None
            mtime_ns = self.mtime_ns(self.persona_path)
            if is_active:
                backup, mtime_ns = self._write_active_persona_txt_locked(item)
            self._write_personas_locked(data)
        view = self._persona_item_view(item, is_active)
        return {
            "item": view,
            "isActive": is_active,
            "backup": backup,
            "mtimeNs": mtime_ns,
            "warnings": [] if view["compiledLength"] >= 100 else ["人设偏短（少于 100 字），确认是有意为之"],
            **self.list_personas(),
        }

    def activate_persona(self, persona_id: str) -> dict:
        pid = str(persona_id or "").strip()
        with self._write_lock:
            data = self._load_personas_locked()
            item = next((it for it in data["items"] if it["id"] == pid), None)
            if not item:
                raise ValidationError("人格不存在")
            data["activeId"] = pid
            backup, mtime_ns = self._write_active_persona_txt_locked(item)
            self._write_personas_locked(data)
        view = self._persona_item_view(item, True)
        return {
            "item": view,
            "backup": backup,
            "mtimeNs": mtime_ns,
            "compiledLength": view["compiledLength"],
            **self.list_personas(),
        }

    def duplicate_persona(self, persona_id: str) -> dict:
        pid = str(persona_id or "").strip()
        now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
        with self._write_lock:
            data = self._load_personas_locked()
            src = next((it for it in data["items"] if it["id"] == pid), None)
            if not src:
                raise ValidationError("人格不存在")
            existing_ids = {it["id"] for it in data["items"]}
            new_id = f"p-{uuid.uuid4().hex[:8]}"
            while new_id in existing_ids:
                new_id = f"p-{uuid.uuid4().hex[:8]}"
            suffix = "（副本）"
            base_name = src["name"][: max(1, 40 - len(suffix))]
            copy_item = {
                **src,
                "id": new_id,
                "name": f"{base_name}{suffix}",
                "updatedAt": now_iso,
            }
            data["items"].append(copy_item)
            self._write_personas_locked(data)
        return {
            "item": self._persona_item_view(copy_item, False),
            **self.list_personas(),
        }

    def delete_persona(self, persona_id: str) -> dict:
        pid = str(persona_id or "").strip()
        with self._write_lock:
            data = self._load_personas_locked()
            items = data["items"]
            target = next((it for it in items if it["id"] == pid), None)
            if not target:
                raise ValidationError("人格不存在")
            if pid == data.get("activeId"):
                raise ValidationError("不能删除当前正在启用的人格，请先切换到其他人格")
            if len(items) <= 1:
                raise ValidationError("至少保留一张人格卡片")
            data["items"] = [it for it in items if it["id"] != pid]
            self._write_personas_locked(data)
        return self.list_personas()

    def read_persona(self) -> dict:
        try:
            text = self.persona_path.read_text("utf-8")
        except OSError:
            text = ""
        return {
            "text": text,
            "path": str(self.persona_path),
            "mtimeNs": self.mtime_ns(self.persona_path),
            "length": len(text),
            "backups": self.list_backups("persona"),
        }

    def save_persona(self, text, expected_mtime_ns=None) -> dict:
        if not isinstance(text, str):
            raise ValidationError("人设必须是字符串")
        normalized = text.replace("\r\n", "\n").replace("\r", "\n")
        if not normalized.strip():
            raise ValidationError("人设不能为空")
        if len(normalized) > 20000:
            raise ValidationError("人设最多 20000 字")
        if not normalized.endswith("\n"):
            normalized += "\n"
        with self._write_lock:
            current = self.mtime_ns(self.persona_path)
            if not _mtime_matches(expected_mtime_ns, current):
                raise ConflictError("人设文件已被外部修改，请刷新后重试")
            backup = self._backup(self.persona_path, "persona")
            self._atomic_write(self.persona_path, normalized.encode("utf-8"))
            new_mtime = self.mtime_ns(self.persona_path)
            if self.personas_path.is_file():
                data = self._read_personas_raw_locked()
                active_id = data.get("activeId") or ""
                for item in data.get("items") or []:
                    if item.get("id") == active_id:
                        item["core"] = normalized.strip()
                        item["style"] = ""
                        item["background"] = ""
                        item["rules"] = ""
                        item["legacyRaw"] = True
                        item["updatedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
                        break
                self._write_personas_locked(data)
        return {
            "mtimeNs": new_mtime,
            "length": len(normalized),
            "backup": backup,
            "warnings": [] if len(normalized) >= 100 else ["人设偏短（少于 100 字），确认是有意为之"],
        }

    # -------------------------------------------------------------- gateway
    def _groups(self) -> tuple[tuple[Path, set, str], ...]:
        """(file, keys that belong there, group name) — order matters for merging."""
        return (
            (self.qq_path, QQ_ONLY_KEYS, "qq"),
            (self.voice_path, VOICE_ONLY_KEYS, "voice"),
            (self.brain_path, BRAIN_ONLY_KEYS, "brain"),
        )

    def _legacy(self) -> dict:
        data = self.read_json_file(self.gateway_path, {})
        return data if isinstance(data, dict) else {}

    def ensure_split(self) -> list[str]:
        """Write the three files once from the legacy companion.json, then retire it.

        Idempotent: a machine that already has qq.json/voice.json is left alone. The
        legacy file is renamed, not deleted, so a hand-made copy can always be recovered.
        """
        if any(path.exists() for path, _, _ in self._groups()):
            return []
        legacy = self._legacy()
        if not legacy:
            return []
        written: list[str] = []
        groups = {name: {} for _, _, name in self._groups()}
        token = legacy.get("onebot_token")
        for key, value in legacy.items():
            if key == "onebot_token":
                continue
            if key in VOICE_ONLY_KEYS:
                groups["voice"][key] = value
            elif key in BRAIN_ONLY_KEYS:
                groups["brain"][key] = value
            else:
                # Unknown keys stay with the channel that owns the file, so nothing is lost.
                groups["qq"][key] = value
        if token:
            secrets = self.read_json_file(self.secrets_path, {})
            if not isinstance(secrets, dict):
                secrets = {}
            secrets[QQ_TOKEN_SECRET] = str(token)
            self._atomic_write(self.secrets_path, json.dumps(secrets, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")
            written.append(str(self.secrets_path))
        for path, _, name in self._groups():
            payload = groups[name]
            if not payload:
                continue
            self._atomic_write(path, json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")
            written.append(str(path))
        stamp = _now_stamp()
        try:
            self.gateway_path.replace(self.gateway_path.with_name(f"companion.legacy-{stamp}.json"))
        except OSError:
            pass
        return written

    def read_gateway(self) -> tuple[dict, int]:
        self.ensure_split()
        merged: dict = {}
        mtimes = [0]
        for path, _, _ in self._groups():
            data = self.read_json_file(path, {})
            if isinstance(data, dict):
                merged.update(data)
            mtimes.append(self.mtime_ns(path))
        if not merged:
            merged = self._legacy()
        secrets = self.read_json_file(self.secrets_path, {})
        if isinstance(secrets, dict) and secrets.get(QQ_TOKEN_SECRET):
            # The credential wins over anything a hand-edited qq.json might still say.
            merged["onebot_token"] = str(secrets[QQ_TOKEN_SECRET])
        return merged, max(mtimes)

    def gateway_snapshot(self) -> dict:
        """One object holding all three files — what a gateway backup contains."""
        snapshot: dict = {SPLIT_MARKER: True}
        for path, _, name in self._groups():
            data = self.read_json_file(path, {})
            snapshot[name] = data if isinstance(data, dict) else {}
        return snapshot

    def _backup_gateway(self) -> str | None:
        if not any(path.exists() for path, _, _ in self._groups()) and not self.gateway_path.exists():
            return None
        stamp = _now_stamp()
        dest = self.backup_dir / f"gateway-{stamp}.json"
        counter = 0
        while dest.exists():
            counter += 1
            dest = self.backup_dir / f"gateway-{stamp}-{counter}.json"
        data = json.dumps(self.gateway_snapshot(), ensure_ascii=False, indent=2).encode("utf-8") + b"\n"
        self._atomic_write(dest, data)
        try:
            os.utime(dest, None)
        except OSError:
            pass
        self._prune("gateway", keep=30)
        return dest.name

    def validate_gateway_patch(self, patch) -> dict:
        if not isinstance(patch, dict):
            raise ValidationError("配置补丁必须是 JSON 对象")
        clean: dict = {}
        for key, value in patch.items():
            if key not in ALLOWED_GATEWAY_KEYS:
                raise ValidationError(f"不支持的配置字段：{key}")
            if key in ("master_uins", "bot_uins"):
                clean[key] = _as_uin_list(value, key, 10 if key == "master_uins" else 5)
            elif key == "onebot_api":
                clean[key] = _as_url(value, key)
            elif key == "onebot_token":
                clean[key] = _as_text(value, key, 0, 256)
            elif key in ("dry_run", "silent_strangers", "quote_reply", "voice_enabled"):
                clean[key] = _as_bool(value, key)
            elif key == "group_keyword":
                clean[key] = _as_text(value, key, 0, 32)
            elif key == "line_gap_sec":
                clean[key] = round(_as_float(value, key, 0.0, 10.0), 2)
            elif key == "voice_chance":
                clean[key] = round(_as_float(value, key, 0.0, 1.0), 2)
            elif key == "voice_max_chars":
                clean[key] = _as_int(value, key, 1, 200)
            elif key == "voice_id":
                text = _as_text(value, key, 1, 64)
                if not VOICE_ID_RE.match(text):
                    raise ValidationError("voice_id 只能包含字母、数字、点、下划线和短横线")
                clean[key] = text
            elif key == "voice_hint":
                clean[key] = _as_text(value, key, 0, 500)
            elif key == "voice_cfg_scale":
                clean[key] = round(_as_float(value, key, 0.5, 2.0), 2)
            elif key == "suppress_voice_on_process":
                clean[key] = _as_proc_list(value, key)
            elif key == "tts_synth":
                clean[key] = _as_url(value, key)
        return clean

    def save_gateway(self, patch, expected_mtime_ns=None) -> dict:
        clean = self.validate_gateway_patch(patch)
        warnings: list[str] = []
        self.ensure_split()
        with self._write_lock:
            current, current_mtime = self.read_gateway()
            if not _mtime_matches(expected_mtime_ns, current_mtime):
                raise ConflictError("QQ / 语音配置已被外部修改，请刷新后重试")
            backup = self._backup_gateway()
            merged = dict(current)
            merged.update(clean)
            written: list[str] = []
            if "onebot_token" in clean:
                secrets = self.read_json_file(self.secrets_path, {})
                if not isinstance(secrets, dict):
                    secrets = {}
                secrets[QQ_TOKEN_SECRET] = str(clean["onebot_token"])
                self._atomic_write(self.secrets_path, json.dumps(secrets, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")
                written.append(self.secrets_path.name)
            for path, keys, _ in self._groups():
                subset = {key: merged[key] for key in keys if key in merged and key != "onebot_token"}
                if not any(key in clean and key != "onebot_token" for key in keys):
                    continue
                self._atomic_write(path, json.dumps(subset, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")
                written.append(path.name)
            new_mtime = max(self.mtime_ns(path) for path, _, _ in self._groups())
        if "voice_chance" in clean and clean["voice_chance"] >= 1:
            warnings.append("语音概率为 100%，每条都会尝试发语音")
        return {
            "mtimeNs": new_mtime,
            "backup": backup,
            "warnings": warnings,
            "patch": clean,
            "config": merged,
            "files": written,
        }

    # ------------------------------------------------------------------ pet
    def read_pet_state(self) -> dict:
        data = self.read_json_file(self.state_path, None)
        if not isinstance(data, dict):
            return {"present": False}
        return {"present": True, "state": data, "path": str(self.state_path)}

    # --------------------------------------------------------------- remote
    @staticmethod
    def post_json(url: str, payload: dict | None = None, timeout: float = 8.0) -> dict:
        body = json.dumps(payload or {}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
        return json.loads(raw.decode("utf-8")) if raw else {}

    def reload_persona(self, base: str = "http://127.0.0.1:6710") -> dict:
        return self.post_json(base.rstrip("/") + "/reload-persona")

    def reload_gateway(self, base: str = "http://127.0.0.1:6710") -> dict:
        return self.post_json(base.rstrip("/") + "/reload-config")
