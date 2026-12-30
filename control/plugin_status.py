#!/usr/bin/env python3
"""Local plugin / mod inventory for CompanionBot.

Reads the DSH Ji profile, local dsh-plugins, SnowLuma distribution, and SMAPI
mods. The only write operation is moving a Stardew mod between the enabled
Mods folder and the local mods_disabled folder; the server must reject that
while the game is running.
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from datetime import datetime
from pathlib import Path

from paths import Layout


def _read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return default


def _safe_folder(name: str) -> str:
    value = str(name or "").strip()
    if not value or value in {".", ".."} or "/" in value or "\\" in value or Path(value).name != value:
        raise ValueError("非法的 Mod 目录名")
    return value


def _manifest_for(folder: Path) -> Path | None:
    direct = folder / "manifest.json"
    if direct.is_file():
        return direct
    try:
        for child in folder.iterdir():
            if child.is_dir():
                nested = child / "manifest.json"
                if nested.is_file():
                    return nested
    except OSError:
        pass
    return None


_OLLAMA_LOCK = threading.Lock()
_OLLAMA_CACHE: tuple[float, dict | None] = (0.0, None)
# Cache binary lookup & --version once per process so polling never blocks 2s spawning ollama.exe.
_OLLAMA_META: dict | None = None
_CREATE_NO_WINDOW = 0x08000000


def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.4):
            return True
    except OSError:
        return False


def _get_json(url: str, timeout: float = 1.2):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def unload_model(model: str) -> dict:
    """Ask Ollama to unload a resident model, then return a fresh snapshot."""
    global _OLLAMA_CACHE
    name = str(model or "").strip()
    if not name:
        raise ValueError("缺少模型名")
    snapshot = ollama_snapshot(force=True)
    if not snapshot.get("installed"):
        raise ValueError("没有检测到 Ollama")
    if not snapshot.get("running"):
        raise ValueError("Ollama 未运行")
    loaded = {item.get("name") for item in snapshot.get("loaded", [])}
    if name not in loaded:
        raise ValueError("该模型当前没有驻留显存")
    exe = snapshot.get("path")
    try:
        subprocess.run(
            [exe, "stop", name],
            capture_output=True,
            timeout=15,
            creationflags=_CREATE_NO_WINDOW,
        )
    except Exception:
        # Fallback to the API: keep_alive=0 unloads without generating text.
        try:
            request = urllib.request.Request(
                "http://127.0.0.1:11434/api/generate",
                data=json.dumps({"model": name, "keep_alive": 0}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=10):
                pass
        except Exception as exc:
            raise ValueError(f"卸载模型失败：{exc}") from None
    _OLLAMA_CACHE = (0.0, None)
    return ollama_snapshot(force=True)


def _ollama_binary_meta() -> tuple[str | None, str | None]:
    global _OLLAMA_META
    with _OLLAMA_LOCK:
        if _OLLAMA_META is not None:
            return _OLLAMA_META["exe"], _OLLAMA_META["version"]
    exe = shutil.which("ollama")
    if not exe:
        candidate = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
        if candidate.is_file():
            exe = str(candidate)
    version = None
    if exe:
        try:
            proc = subprocess.run(
                [exe, "--version"],
                capture_output=True,
                timeout=2,
                creationflags=_CREATE_NO_WINDOW,
            )
            raw = (proc.stdout or proc.stderr or b"").decode("utf-8", errors="replace").strip()
            version = raw.replace("ollama version is ", "").strip() or None
        except Exception:
            pass
    with _OLLAMA_LOCK:
        _OLLAMA_META = {"exe": exe, "version": version}
    return exe, version


def ollama_snapshot(force: bool = False) -> dict:
    global _OLLAMA_CACHE
    now = time.time()
    if not force:
        with _OLLAMA_LOCK:
            if _OLLAMA_CACHE[1] is not None and now - _OLLAMA_CACHE[0] < 8.0:
                return _OLLAMA_CACHE[1]
    exe, version = _ollama_binary_meta()
    running = _port_open(11434)
    models: list[dict] = []
    loaded: list[dict] = []
    if running:
        tags = _get_json("http://127.0.0.1:11434/api/tags")
        for item in (tags or {}).get("models", []) if isinstance(tags, dict) else []:
            models.append({
                "name": item.get("name"),
                "size": item.get("size"),
                "modifiedAt": item.get("modified_at"),
            })
        ps = _get_json("http://127.0.0.1:11434/api/ps")
        for item in (ps or {}).get("models", []) if isinstance(ps, dict) else []:
            loaded.append({
                "name": item.get("name"),
                "size": item.get("size"),
                "sizeVRAM": item.get("size_vram"),
                "contextLength": item.get("context_length"),
            })
    result = {
        "installed": bool(exe),
        "running": running,
        "version": version,
        "path": exe,
        "endpoint": "http://127.0.0.1:11434",
        "models": models,
        "loaded": loaded,
    }
    with _OLLAMA_LOCK:
        _OLLAMA_CACHE = (time.time(), result)
    return result


class PluginScanner:
    def __init__(self, root, config: dict | None = None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.layout = layout or Layout(self.root, self.config)
        self.dsh_profile_name = str(self.config.get("dshProfile") or "companion")
        self.dsh_profile = self.layout.dsh_profile_dir(self.config)
        self.dsh_plugins = self.root / "dsh-plugins"
        self.snowluma = self.root / "qq" / "SnowLuma"
        self.game_dir = self.layout.game_dir(self.config)
        self.mods_dir = self.game_dir / "Mods"
        self.disabled_dir = self.layout.path("mods_disabled")
        self.relationship_file = self.layout.path("pet") / "relationship.json"
        self._scan_lock = threading.Lock()
        self._scan_cache: tuple[float, dict | None] = (0.0, None)

    def invalidate(self) -> None:
        with self._scan_lock:
            self._scan_cache = (0.0, None)

    # ------------------------------------------------------------- profile
    def _profile(self) -> dict:
        return _read_json(self.dsh_profile / "package.json", {}) or {}

    def _profile_info(self) -> dict:
        profile = self._profile()
        dsh = profile.get("dsh") or {}
        return {
            "name": self.dsh_profile_name,
            "path": str(self.dsh_profile),
            "bundles": sorted((dsh.get("profile") or {}).get("bundles") or []),
        }

    # --------------------------------------------------------------- bot
    def _bot_plugins(self, profile: dict) -> list[dict]:
        bundles = set(((profile.get("dsh") or {}).get("profile") or {}).get("bundles") or [])
        deps = profile.get("dependencies") or {}
        plugins: list[dict] = []
        seen: set[str] = set()

        if self.dsh_plugins.is_dir():
            for folder in sorted(self.dsh_plugins.iterdir()):
                pkg_path = folder / "package.json"
                if not folder.is_dir() or not pkg_path.is_file():
                    continue
                pkg = _read_json(pkg_path, {}) or {}
                name = str(pkg.get("name") or folder.name)
                seen.add(name)
                item = {
                    "id": name,
                    "name": name,
                    "title": pkg.get("displayName") or name,
                    "version": str(pkg.get("version") or "?"),
                    "description": str(pkg.get("description") or ""),
                    "kind": "bot-plugin",
                    "source": "local",
                    "path": str(folder),
                    "enabled": name in bundles,
                    "canToggle": False,
                }
                if name == "dsh-relationship":
                    relationship = _read_json(self.relationship_file, {}) or {}
                    if relationship:
                        item["detail"] = {
                            "label": "好感度",
                            "score": relationship.get("score"),
                            "mood": relationship.get("mood"),
                            "updatedAt": relationship.get("updatedAt"),
                        }
                plugins.append(item)

        # Profile-only npm plugins (e.g. dsh-fish-memory) are not in dsh-plugins.
        for name in sorted(deps):
            if name in seen or str(name).startswith("@deepseek-ai/"):
                continue
            pkg_path = self.dsh_profile / "node_modules" / name / "package.json"
            if not pkg_path.is_file():
                continue
            pkg = _read_json(pkg_path, {}) or {}
            seen.add(name)
            plugins.append({
                "id": name,
                "name": name,
                "title": pkg.get("displayName") or name,
                "version": str(pkg.get("version") or "?"),
                "description": str(pkg.get("description") or ""),
                "kind": "bot-plugin",
                "source": "profile",
                "path": str(pkg_path.parent),
                "enabled": name in bundles,
                "canToggle": False,
            })

        plugins.sort(key=lambda item: (not item.get("enabled"), item.get("name", "")))
        return plugins

    # ---------------------------------------------------------------- qq
    def _qq_runtime(self) -> list[dict]:
        pkg = _read_json(self.snowluma / "package.json", {}) or {}
        if not pkg and not self.snowluma.is_dir():
            return []
        return [{
            "id": "snowluma",
            "name": "SnowLuma",
            "title": "SnowLuma",
            "version": str(pkg.get("version") or "?"),
            "description": "QQ runtime / OneBot v11 distribution",
            "kind": "qq-runtime",
            "source": "local",
            "path": str(self.snowluma),
            "enabled": True,
            "canToggle": False,
        }]

    # ------------------------------------------------------------ stardew
    def _stardew_one(self, folder: Path, enabled: bool) -> dict | None:
        manifest_path = _manifest_for(folder)
        if manifest_path is None:
            return None
        manifest = _read_json(manifest_path, {}) or {}
        unique = str(manifest.get("UniqueID") or manifest.get("UniqueId") or folder.name)
        return {
            "id": unique,
            "name": str(manifest.get("Name") or folder.name),
            "folder": folder.name,
            "version": str(manifest.get("Version") or "?"),
            "author": str(manifest.get("Author") or ""),
            "description": str(manifest.get("Description") or ""),
            "uniqueId": unique,
            "entryDll": str(manifest.get("EntryDll") or ""),
            "kind": "stardew-mod",
            "source": "enabled" if enabled else "disabled",
            "path": str(folder),
            "enabled": enabled,
            "canToggle": True,
        }

    def _stardew(self) -> list[dict]:
        mods: list[dict] = []
        for root, enabled in ((self.mods_dir, True), (self.disabled_dir, False)):
            if not root.is_dir():
                continue
            for folder in sorted(root.iterdir()):
                if not folder.is_dir():
                    continue
                item = self._stardew_one(folder, enabled)
                if item:
                    mods.append(item)
        mods.sort(key=lambda item: (not item.get("enabled"), item.get("name", "")))
        return mods

    # -------------------------------------------------------------- scan
    def scan(self, force: bool = False) -> dict:
        now = time.time()
        if not force:
            with self._scan_lock:
                if self._scan_cache[1] is not None and now - self._scan_cache[0] < 15.0:
                    return self._scan_cache[1]
        profile = self._profile()
        bot = self._bot_plugins(profile)
        qq = self._qq_runtime()
        stardew = self._stardew()
        ollama = ollama_snapshot(force=force)
        optional = [{
            "id": "ollama",
            "name": "Ollama",
            "title": "Ollama（可选）",
            "version": ollama.get("version") or "?",
            "description": "本地模型运行时；安装后可以作为离线推理/规划插件选择。",
            "kind": "optional-plugin",
            "source": "local",
            "path": ollama.get("path") or "",
            "enabled": bool(ollama.get("running")),
            "installed": bool(ollama.get("installed")),
            "running": bool(ollama.get("running")),
            "canToggle": False,
        }]
        result = {
            "scanAt": datetime.now().astimezone().isoformat(timespec="seconds"),
            "profile": self._profile_info(),
            "bot": bot,
            "qq": qq,
            "stardew": stardew,
            "ollama": ollama,
            "optional": optional,
            "roots": {
                "botPlugins": str(self.dsh_plugins),
                "profile": str(self.dsh_profile),
                "snowluma": str(self.snowluma),
                "stardewMods": str(self.mods_dir),
                "stardewDisabled": str(self.disabled_dir),
            },
            "counts": {
                "bot": len(bot),
                "botEnabled": sum(1 for item in bot if item.get("enabled")),
                "qq": len(qq),
                "stardew": len(stardew),
                "stardewEnabled": sum(1 for item in stardew if item.get("enabled")),
                "stardewDisabled": sum(1 for item in stardew if not item.get("enabled")),
                "optional": len(optional),
            },
        }
        with self._scan_lock:
            self._scan_cache = (time.time(), result)
        return result

    # ------------------------------------------------------------- toggle
    def toggle_stardew(self, folder: str, enabled: bool) -> dict:
        name = _safe_folder(folder)
        source_root = self.disabled_dir if enabled else self.mods_dir
        target_root = self.mods_dir if enabled else self.disabled_dir
        source = source_root / name
        target = target_root / name
        if not source.is_dir():
            raise ValueError("找不到 Mod 目录")
        if target.exists():
            raise ValueError("目标目录已存在")
        try:
            if source.parent.resolve() != source_root.resolve() or target.parent.resolve() != target_root.resolve():
                raise ValueError("Mod 目录不在允许的位置")
        except OSError as exc:
            raise ValueError(f"路径检查失败：{exc}") from None
        target_root.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source), str(target))
        self.invalidate()
        return {
            "folder": name,
            "enabled": bool(enabled),
            "path": str(target),
        }
