#!/usr/bin/env python3
"""Generate the machine-specific DSH overlay (``dsh --patch <file>``).

Why this exists
---------------
Plugin packages must not contain paths of a particular machine, so their
``cordis.patch.yml`` only carries portable settings. A few DSH entries, however,
are nothing but facts of this installation and its owner, so they are generated
here into the data dir and handed to DSH with ``--patch``:

* the Stardew MCP server (command, args, cwd, env);
* which model the companion uses (``model.json``, see ``model_config.py``): the
  default-model entry plus the adapter that reaches the owner's API endpoint.
  The API key itself is not part of it; the host reads it from the environment.

How DSH applies an overlay
--------------------------
An overlay is a patch list. An entry whose ``id`` already exists in the profile
replaces that entry's whole ``config`` (no deep merge), so every entry written
here must be complete on its own. ``{"insert": [...]}`` appends entries.

Usage
-----
    python control\\dsh_patch.py            # write <data>\\dsh\\patch.json
    python control\\dsh_patch.py --check    # also verify with `dsh --dump-config`
    python control\\dsh_patch.py --print    # show the overlay, write nothing
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import model_config  # noqa: E402
import paths as cb_paths  # noqa: E402

DSH_MCP_CLIENT = "@deepseek-ai/dsh-mcp-client"
STARDEW_SERVER = Path("stardew") / "src" / "StardewValley-MCP-main" / "mcp-server"


def stardew_entry(root: Path, config: dict, layout: cb_paths.Layout) -> dict | None:
    """The Stardew MCP server entry, or None when its build is not present."""
    server_dir = root / STARDEW_SERVER
    entry_js = server_dir / "build" / "index.js"
    if not entry_js.is_file():
        return None
    bridge = layout.game_dir(config) / "Mods" / "StardewMCPBridge"
    return {
        "id": "mcp-stardew",
        "name": DSH_MCP_CLIENT,
        "config": {
            "serverName": "stardew",
            "transport": "stdio",
            "command": str(config.get("node") or "node"),
            "args": [str(entry_js)],
            "cwd": str(server_dir),
            "env": {
                "STARDEW_BRIDGE_PATH": str(bridge / "bridge_data.json"),
                "STARDEW_ACTION_DIR": str(bridge / "actions"),
            },
            "toolCallTimeoutMs": int(config.get("stardewToolTimeoutMs") or 120000),
            "failOnStartupError": False,
        },
    }


def build_overlay(root: Path, config: dict, layout: cb_paths.Layout, model: dict | None = None) -> list[dict]:
    """The overlay file: a top-level array of loader patches.

    DSH semantics (its own schema text): the file must be a top-level array of
    patch entries; an insert appends entries; any other patch only replaces fields
    of an entry that already exists and is skipped otherwise. So entries that no
    package defines are *inserted* here, and the model selection (owned by
    ``model_config.py``) is applied to the entries the base composition defines.
    """
    inserts: list[dict] = []
    stardew = stardew_entry(Path(root), config, layout)
    if stardew:
        inserts.append(stardew)
    model = model_config.load(layout) if model is None else model
    patches: list[dict] = model_config.dsh_entries(model, layout)
    return ([{"insert": inserts}] if inserts else []) + patches


def overlay_entries(overlay) -> list[dict]:
    """Flatten a patch list into the entries it inserts."""
    items = overlay if isinstance(overlay, list) else []
    found: list[dict] = []
    for item in items:
        if isinstance(item, dict) and isinstance(item.get("insert"), list):
            found.extend(entry for entry in item["insert"] if isinstance(entry, dict))
    return found


def overlay_replacements(overlay) -> list[dict]:
    """The patches that reconfigure an entry the base composition already defines."""
    items = overlay if isinstance(overlay, list) else []
    return [item for item in items if isinstance(item, dict) and "id" in item and isinstance(item.get("config"), dict)]


def _yaml_block(text: str, entry_id: str) -> str:
    """The lines of one composed entry, from its `- id:` up to the next entry."""
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if line.strip() == f"- id: {entry_id}"), -1)
    if start < 0:
        return ""
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("- ")), len(lines))
    return "\n".join(lines[start:end])


def default_output(layout: cb_paths.Layout) -> Path:
    return layout.path("dsh_patch")


def write_overlay(overlay, out) -> Path:
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(overlay, ensure_ascii=False, indent=2)  # JSON is valid YAML
    tmp = out.with_suffix(out.suffix + ".tmp")
    tmp.write_text(text + "\n", encoding="utf-8")
    tmp.replace(out)
    return out


def check_with_dsh(dsh_command: str, profile: str, patch) -> tuple[bool, str]:
    """Ask DSH to compose the profile with our overlay, without booting anything."""
    patch = Path(patch)
    cmd = [dsh_command, "--profile", profile, "--patch", str(patch), "--dump-config"]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=90, shell=True)
    except (OSError, subprocess.SubprocessError) as exc:
        return False, f"could not run dsh: {exc}"
    text = (proc.stdout or b"").decode("utf-8", errors="replace")
    if proc.returncode != 0:
        # DSH prints the reason first and a long stack after it: keep the reason.
        lines = [ln.strip() for ln in ((proc.stderr or b"").decode("utf-8", errors="replace") + text).splitlines()]
        reasons = [ln for ln in lines if ln and not ln.startswith("at ") and "crashpad" not in ln]
        return False, " | ".join(reasons[:4])[-700:] or f"exit {proc.returncode}"
    # The composed tree is YAML; confirm our entries made it in.
    overlay = json.loads(patch.read_text("utf-8"))
    missing = [e["id"] for e in overlay_entries(overlay) if f"- id: {e['id']}" not in text]
    stale = []
    for item in overlay_replacements(overlay):
        block = _yaml_block(text, item["id"])
        if not block:
            stale.append(f"{item['id']} (not in tree)")
            continue
        # A replaced config shows the value we wrote; a skipped patch shows the old one.
        for leaf in _leaf_values(item["config"]):
            if leaf not in block:
                stale.append(f"{item['id']} (value {leaf!r} missing)")
                break
    if missing or stale:
        return False, "overlay not applied: " + ", ".join(missing + stale)
    return True, "ok"


def _leaf_values(node) -> list[str]:
    """Scalar config values as DSH would print them (strings bare or quoted)."""
    if isinstance(node, dict):
        return [value for child in node.values() for value in _leaf_values(child)]
    if isinstance(node, list):
        return [value for child in node for value in _leaf_values(child)]
    return [str(node)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Write the machine-specific DSH overlay.")
    parser.add_argument("--root", help="program dir (defaults to the config's `root`)")
    parser.add_argument("--data", help="data dir (defaults to COMPANIONBOT_DATA / the config)")
    parser.add_argument("--out", help="output file (defaults to <data>\\dsh\\patch.json)")
    parser.add_argument("--profile", help="DSH profile for --check (defaults to the config's dshProfile)")
    parser.add_argument("--print", action="store_true", help="print the overlay and exit")
    parser.add_argument("--check", action="store_true", help="verify with `dsh --dump-config` after writing")
    args = parser.parse_args(argv)

    here, root, config, layout = cb_paths.bootstrap()
    if args.data:
        layout = cb_paths.Layout(root, config, data=layout.resolve(args.data, base=root), config_path=layout.config_path)

    overlay = build_overlay(root, config, layout)
    count = len(overlay_entries(overlay))
    if args.print:
        print(json.dumps(overlay, ensure_ascii=False, indent=2))
        return 0
    out = Path(args.out) if args.out else default_output(layout)
    write_overlay(overlay, out)
    note = "" if count == 1 else "  (Stardew MCP server build not found: stardew tool omitted)"
    print(f"DSH overlay written: {out}  entries={count}{note}")

    if args.check:
        profile = args.profile or str(config.get("dshProfile") or "companion")
        dsh = str(config.get("dshCommand") or "dsh.cmd")
        ok, message = check_with_dsh(dsh, profile, out)
        print(("DSH overlay check: " if ok else "DSH overlay check FAILED: ") + message)
        return 0 if ok else 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
