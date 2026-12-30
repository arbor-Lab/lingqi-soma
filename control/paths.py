#!/usr/bin/env python3
"""Where CompanionBot keeps its files.

Three locations, kept apart on purpose:

* program dir (``root``)  - the application itself; never written to at runtime.
* data dir   (``data``)   - everything that belongs to the user: config, secrets,
                            persona, relationship state, logs, backups.
* external dirs           - owned by other programs (DSH profile/sessions, the
                            Steam game folder, Ollama models); never managed here.

Nothing in the source tree may contain a machine-specific absolute path. Such
values live only in ``<data>\\config.json`` and may use these placeholders:
``${root}``, ``${data}``, ``${home}``, ``${appdata}``, ``${temp}``, ``${env:NAME}``.

The data dir is resolved in this order:

0. a not-yet-migrated install: the config sits in ``control/``, names no data dir and no
   environment variable is set, so state stays flat around it (``data == root``);
1. ``COMPANIONBOT_DATA`` environment variable;
2. ``dataDir`` in the config file;
3. a ``data`` folder next to the program (portable mode);
4. ``%APPDATA%\\CompanionBot``.

The same order is implemented four more times and must stay in sync: ``tools/cb_env.ps1``,
``dsh-plugins/*/lib/locations.js``, ``search/service.mjs`` and ``desktop/main.js``.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

APP_NAME = "CompanionBot"
ENV_DATA = "COMPANIONBOT_DATA"
ENV_ROOT = "COMPANIONBOT_ROOT"
ENV_CONFIG = "COMPANIONBOT_CONFIG"
# Panel directory override (used by the packaged backend and by test runs).
ENV_CONTROL = "COMPANIONBOT_CONTROL"

_PLACEHOLDER = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::([A-Za-z_][A-Za-z0-9_]*))?\}")


def is_absolute(value: str) -> bool:
    return bool(re.match(r"^[A-Za-z]:[\\/]|^\\\\|^/", str(value)))


def default_data_dir(root: Path, env=None) -> Path:
    """Data dir when neither the environment nor the config names one."""
    env = os.environ if env is None else env
    portable = Path(root) / "data"
    if portable.is_dir():
        return portable
    base = env.get("APPDATA") or (Path(env.get("USERPROFILE") or Path.home()) / "AppData" / "Roaming")
    return Path(base) / APP_NAME


def workspace_dir_name(path) -> str:
    """Mirror DSH's workspace-key rule (see dsh-fish-memory ``工作区目录名``).

    DSH stores sessions under ``<DSH_HOME>/sessions/<key>/<session id>/`` and the
    memory plugin under ``<DSH_HOME>/fish-memory/ws_<key>.json``. The key is
    derived from the working directory, so moving the working directory means
    renaming both. The rule must stay byte-identical or one workspace splits in two.
    """
    text = str(path or "").strip()
    if not text:
        return ""
    if re.match(r"^--.*--$", text):
        return text
    out = []
    sep_run = False
    for ch in text:
        if ch in "/\\:":
            if not sep_run:
                out.append("-")
            sep_run = True
        elif ch != "~" and re.match(r"[A-Za-z0-9._-]", ch):
            out.append(ch)
            sep_run = False
        else:
            out.append("~" + format(ord(ch), "X").zfill(4))
            sep_run = False
    readable = re.sub(r"^-+", "", "".join(out)) or "root"
    return "--" + readable[:251] + "--"


class Layout:
    """Maps logical names to real locations.

    ``data`` defaults to the program dir when nothing says otherwise, so callers
    that build a ``Layout`` by hand (tests, tools) keep the legacy flat layout.
    """

    #: logical name -> callable(layout) -> default location
    DEFAULTS = {
        "logs": lambda l: l.data / "logs",
        "pet": lambda l: l.data / "pet",
        "persona": lambda l: l.data / "persona.txt",
        "persona_full": lambda l: l.data / "persona_full.txt",
        "persona_examples": lambda l: l.data / "persona_examples.txt",
        "companion": lambda l: l.data / "companion.json",
        "qq_config": lambda l: l.data / "qq.json",
        "voice_config": lambda l: l.data / "voice.json",
        "douyin_config": lambda l: l.data / "douyin.json",
        "brain_config": lambda l: l.data / "brain.json",
        "model": lambda l: l.data / "model.json",
        "secrets": lambda l: l.data / "secrets.json",
        "search_token": lambda l: l.data / "search" / "token.txt",
        "voice_out": lambda l: l.data / "voice" / "qq_voice",
        "qq_secrets": lambda l: l.data / "qq",
        "plugin_configs": lambda l: l.root / "control" / "plugin-configs",
        "backup": lambda l: l.data / "backup",
        "legacy": lambda l: l.data / "legacy",
        "dsh_patch": lambda l: l.data / "dsh" / "patch.json",
        "memory_annotations": lambda l: l.data / "memory-annotations.json",
        "cache": lambda l: l.data / "cache",
        "workspace": lambda l: l.data / "workspace",
    }

    def __init__(self, root, config: dict | None = None, data=None, env=None, config_path=None):
        self.env = os.environ if env is None else env
        self.config_path = Path(config_path) if config_path else None
        self.root = Path(root).resolve()
        config = dict(config or {})
        chosen = data or config.get("dataDir") or self.env.get(ENV_DATA) or ""
        if not str(chosen).strip():
            chosen = str(self.root)
        self.data = self.resolve(str(chosen), base=self.root)
        self.overrides = dict(config.get("paths") or {})

    # ------------------------------------------------------------------ paths
    def expand(self, value) -> str:
        """Expand ``${...}`` placeholders and ``%VAR%`` inside a string."""
        text = str(value)

        def repl(match: re.Match) -> str:
            name, env_name = match.group(1), match.group(2)
            if env_name:
                return self.env.get(env_name, "")
            known = {
                "root": str(self.root),
                "data": str(self.data),
                "home": str(Path(self.env.get("USERPROFILE") or Path.home())),
                "appdata": self.env.get("APPDATA") or "",
                "temp": self.env.get("TEMP") or "",
            }
            return known.get(name, "")

        text = _PLACEHOLDER.sub(repl, text)
        if "%" in text:
            text = os.path.expandvars(text)
        # A substituted Windows path may mix separators; normalise only path-like results.
        if re.match(r"^[A-Za-z]:[\\/]|^\\\\", text) and "/" in text:
            text = os.path.normpath(text)
        return text

    def resolve(self, value, base: Path | None = None) -> Path:
        """Turn a configured value into an absolute, normalised path."""
        text = self.expand(value).strip()
        if not text:
            raise ValueError("empty path")
        candidate = Path(text)
        if not candidate.is_absolute():
            candidate = Path(base or self.data) / candidate
        return Path(os.path.normpath(str(candidate)))

    def path(self, key: str) -> Path:
        if key in self.overrides and str(self.overrides[key]).strip():
            return self.resolve(self.overrides[key])
        if key in self.DEFAULTS:
            return Path(self.DEFAULTS[key](self))
        return self.resolve(key)

    # -------------------------------------------------------------- conveniences
    def dsh_profile_dir(self, config: dict | None = None) -> Path:
        name = str((config or {}).get("dshProfile") or "companion")
        return self.resolve((config or {}).get("dshProfileDir") or (Path.home() / ".dsh" / "profiles" / name))

    @staticmethod
    def default_game_dir(env=None) -> Path:
        """Usual Steam location; only a guess, `gameDir` in the config wins."""
        env = os.environ if env is None else env
        base = env.get("ProgramFiles(x86)") or (Path(env.get("SystemDrive") or "C:") / "Program Files (x86)")
        return Path(base) / "Steam" / "steamapps" / "common" / "Stardew Valley"

    def game_dir(self, config: dict | None = None) -> Path:
        value = str((config or {}).get("gameDir") or "").strip()
        return self.resolve(value) if value else self.default_game_dir(self.env)

    def child_env(self, extra: dict | None = None) -> dict:
        """Environment for child processes so they find the same data dir."""
        env = dict(self.env)
        env.update({ENV_ROOT: str(self.root), ENV_DATA: str(self.data)})
        if self.env.get(ENV_CONFIG):
            env[ENV_CONFIG] = self.env[ENV_CONFIG]
        if extra:
            env.update({k: str(v) for k, v in extra.items()})
        return env


def _read_json(path: Path) -> dict:
    try:
        raw = path.read_text("utf-8-sig")
    except OSError:
        return {}
    try:
        data = json.loads(raw)
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _resolve_values(layout: Layout, value):
    if isinstance(value, dict):
        return {k: _resolve_values(layout, v) for k, v in value.items()}
    if isinstance(value, list):
        return [_resolve_values(layout, v) for v in value]
    if isinstance(value, str) and "${" in value:
        return layout.expand(value)
    return value


def bootstrap(env=None, control_dir: Path | None = None):
    """Work out (control dir, root, config, layout) for a panel process."""
    env = os.environ if env is None else env
    here = Path(control_dir or env.get(ENV_CONTROL) or Path(__file__).resolve().parent).resolve()
    root = Path(env.get(ENV_ROOT) or here.parent).resolve()

    candidates = []
    if env.get(ENV_CONFIG):
        candidates.append(Path(env[ENV_CONFIG]))
    if env.get(ENV_CONTROL):
        candidates.append(here / "config.json")
    # Same order as tools\cb_env.ps1: a data dir named in the environment may carry its
    # own config (portable copy, packaged app). Without this the scripts and the panel
    # would read two different files as soon as the data dir is not the default one.
    if env.get(ENV_DATA):
        candidates.append(Path(env[ENV_DATA]) / "config.json")
    candidates.append(default_data_dir(root, env) / "config.json")
    candidates.append(here / "config.json")

    config_path = None
    config: dict = {}
    for candidate in candidates:
        data = _read_json(candidate)
        if data:
            config_path, config = candidate, data
            break

    # Not migrated yet: the config still sits beside the panel code and names no data
    # dir, so all state is laid out flat around it. Keep that until `migrate_to_data_dir`.
    legacy = config_path is not None and config_path.parent == here and not config.get("dataDir")

    probe = Layout(root, {}, env=env, data=root)
    chosen = env.get(ENV_DATA) or config.get("dataDir")
    if chosen:
        data_dir = probe.resolve(str(chosen), base=root)
    elif legacy:
        data_dir = root
    else:
        data_dir = default_data_dir(root, env)

    layout = Layout(root, config, data=data_dir, env=env)
    config = _resolve_values(layout, config)
    layout = Layout(root, config, data=data_dir, env=env, config_path=config_path)
    return here, root, config, layout
