#!/usr/bin/env python3
"""Move the user's files out of the program dir into the data dir (one-time).

Why
---
CompanionBot started as a folder where code and personal data (persona, QQ
numbers, relationship state, logs) were mixed. For a program that is installed
and updated, the two must be separate:

* program dir  read-only application files
* data dir     everything that belongs to the user (``%APPDATA%\\CompanionBot`` by
               default, or any folder given with ``--data``)

What it does
------------
1. refuses while any CompanionBot service is listening;
2. writes ``<data>\\config.json`` from the old ``control\\config.json`` (the program
   dir is derived from now on, backups stay where they are);
3. moves persona, relationship state, companion settings, credentials, voice
   files, logs, backups and the retired chat history into the data dir;
4. moves the DSH workspace: renames the session folder and the memory file to
   the key of the new workspace dir and rewrites ``cwd`` in the session index,
   so the companion keeps its conversation and memory;
5. archives ``control\\config.json`` and the touched DSH files under
   ``backup\\migration-<stamp>`` and writes ``<data>\\.migrated.json``.

Everything is backed up before it is touched; nothing is deleted except the
retired ``brain.py`` (a copy is in ``backup\\``). Re-running is safe: steps whose
source is gone are skipped.

Usage
-----
    python control\\migrate_to_data_dir.py                 # dry run: print the plan
    python control\\migrate_to_data_dir.py --apply         # -> %APPDATA%\\CompanionBot
    python control\\migrate_to_data_dir.py --apply --portable   # -> <program dir>\\data
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

try:
    from compression import zstd  # standard library since Python 3.14
except ImportError:  # pragma: no cover
    zstd = None

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import paths as cb_paths  # noqa: E402

# (path relative to the program dir, path relative to the data dir)
FILE_MOVES = [
    ("brain/persona.txt", "persona.txt"),
    ("brain/persona_full.txt", "persona_full.txt"),
    ("brain/config.json", "legacy/brain-config.json"),
    ("brain/history.jsonl", "legacy/history.jsonl"),
    ("brain/memory.json", "legacy/memory.json"),
    ("brain/state.json", "legacy/state.json"),
    ("pet/pet-state.json", "pet/pet-state.json"),
    ("pet/affection.json", "pet/affection.json"),
    ("pet/activity.json", "pet/activity.json"),
    ("pet/play-mode.json", "pet/play-mode.json"),
    ("pet/play-mode-state.json", "pet/play-mode-state.json"),
    ("pet/bridge_data.backup.json", "pet/bridge_data.backup.json"),
    ("qq/gateway_config.json", "companion.json"),
    ("qq/webui_token.txt", "qq/webui_token.txt"),
    ("qq/webui_password.txt", "qq/webui_password.txt"),
    ("search/token.txt", "search/token.txt"),
    ("search/config.json", "search/config.json"),
    ("speaker/_now_playing.wav", "speaker/_now_playing.wav"),
    ("control/voice-cache.json", "cache/voice-cache.json"),
    ("control/.session-token", "control/.session-token"),
]
DIR_MOVES = [
    ("speaker/qq_voice", "voice/qq_voice"),
    ("logs", "logs"),
    ("mods_disabled", "mods_disabled"),
    ("control/backup", "backup/control"),
]
# Historical leftovers: kept with the user's data, no longer part of the program.
DIR_MOVES_LEGACY = [
    ("brain", "legacy/brain"),
    ("search/shots", "legacy/search-shots"),
    ("control/shots", "legacy/control-shots"),
]
RETIRED_CODE = ["brain/brain.py"]
# Services that must be down before files move.
PORT_KEYS = ("pet", "petGui", "speaker", "breeze", "search", "stardewMcp")


class MigrationError(RuntimeError):
    pass


def listening(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def stamp() -> str:
    return dt.datetime.now().strftime("%Y%m%d-%H%M%S")


def build_config(old: dict, dsh_command: str) -> dict:
    """The data-dir config: same values, without `root` (derived from now on)."""
    new = {key: value for key, value in old.items() if key != "root"}
    new["paths"] = dict(new.get("paths") or {})
    # Existing backups stay where they are: the program dir keeps a backup/ folder
    # only because nothing else writes there.
    new["paths"].setdefault("backup", "${root}/backup")
    if dsh_command:
        new["dshCommand"] = dsh_command
    return new


def iter_files(folder: Path):
    for item in sorted(folder.rglob("*")):
        if item.is_file():
            yield item


def move_file(src: Path, dst: Path, apply: bool) -> str:
    """Move one file. If both exist and differ, keep both (the newcomer gets a suffix)."""
    if dst.exists():
        if src.read_bytes() == dst.read_bytes():
            if apply:
                src.unlink()
            return f"same   {src} == {dst} (removed duplicate)"
        conflict = dst.with_name(f"{dst.stem}.conflict-{stamp()}{dst.suffix}")
        if apply:
            shutil.move(str(src), str(conflict))
        return f"KEEP-BOTH {src} -> {conflict.name}"
    if apply:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
    return f"move   {src} -> {dst}"


def merge_dir(src: Path, dst: Path, apply: bool) -> list[str]:
    """Move every file of ``src`` into ``dst``, then drop the directories left empty."""
    out = []
    for file in list(iter_files(src)):
        out.append(move_file(file, dst / file.relative_to(src), apply))
    if apply and src.is_dir():
        # Deepest first, so a folder that only held folders goes too.
        for folder in sorted((p for p in src.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            if not any(folder.iterdir()):
                folder.rmdir()
        if not any(src.iterdir()):
            src.rmdir()
    return out


def find_session_records(dsh_home: Path, old_cwd: Path) -> list[tuple[Path, int]]:
    """Session index files whose identity.cwd is the old workspace."""
    folder = dsh_home / "storages" / "session_projcache" / "sessions"
    needles = (json.dumps(old_cwd.as_posix()), json.dumps(str(old_cwd)))
    found = []
    for file in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            text = file.read_text("utf-8")
        except OSError:
            continue
        hits = sum(text.count(needle) for needle in needles)
        if hits:
            found.append((file, hits))
    return found


# A session log is a run of zstd frames, one per write; frame 0 holds the session
# header ({"type":"session", ...,"cwd":...}), which DSH checks against the folder
# it is read from. The transcript frames are history and are never rewritten.
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
SKIPPABLE_MAGIC = b"\x18\x4d\x2a\x50"
SESSION_LOG = "session.v4.jsonl.zstd"


def decode_frames(buf: bytes) -> list[bytes]:
    """Decompress every frame of a concatenated zstd stream, in order."""
    if zstd is None:
        raise MigrationError("rewriting session logs needs Python 3.14+ (compression.zstd)")
    out: list[bytes] = []
    pos = 0
    while pos < len(buf):
        magic = buf[pos:pos + 4]
        if magic[:3] == SKIPPABLE_MAGIC[:3] and magic[3] & 0xF0 == 0x50:
            pos += 8 + int.from_bytes(buf[pos + 4:pos + 8], "little")
            continue
        if magic != ZSTD_MAGIC:
            raise MigrationError(f"not a zstd stream at byte {pos}")
        descriptor = buf[pos + 4]
        single = bool(descriptor & 0x20)
        size_code = descriptor >> 6
        end = pos + 5 + (0 if single else 1) + (0, 1, 2, 4)[descriptor & 0x03]
        end += ((1, 2, 4, 8) if single else (0, 2, 4, 8))[size_code]  # frame content size field
        while True:  # block header: last-block bit, type, size
            if end + 3 > len(buf):
                raise MigrationError(f"truncated zstd frame at byte {pos}")
            block = int.from_bytes(buf[end:end + 3], "little")
            end += 3
            end += 1 if (block >> 1) & 3 == 1 else block >> 3
            if block & 1:
                break
        if descriptor & 0x04:
            end += 4  # content checksum
        if end > len(buf):
            raise MigrationError(f"truncated zstd frame at byte {pos}")
        try:
            out.append(zstd.decompress(buf[pos:end]))
        except Exception as exc:  # noqa: BLE001 - any decoder complaint means the log is unusable
            raise MigrationError(f"unreadable zstd frame at byte {pos}: {exc}") from exc
        pos = end
    return out


def repoint_session_logs(sessions: Path, old_cwd: Path, new_cwd: Path, apply: bool, archive: Path | None = None) -> list[str]:
    """Point the header of each session log at the new workspace."""
    out = []
    old_values = (old_cwd.as_posix(), str(old_cwd))
    new_field = json.dumps(new_cwd.as_posix()).encode("ascii")
    for path in sorted(sessions.glob(f"*/{SESSION_LOG}")) if sessions.is_dir() else []:
        frames = decode_frames(path.read_bytes())
        header, sep, rest = frames[0].partition(b"\n")
        record = json.loads(header)
        if record.get("cwd") not in old_values:
            continue
        old_field = json.dumps(record["cwd"]).encode("ascii")
        if header.count(old_field) != 1:
            raise MigrationError(f"{path}: unexpected session header")
        patched = header.replace(old_field, new_field)
        unchanged = json.loads(patched)
        unchanged["cwd"] = record["cwd"]
        if unchanged != record or not sep:
            raise MigrationError(f"{path}: the session header could not be rewritten safely")
        frames[0] = patched + sep + rest
        if apply:
            data = b"".join(zstd.compress(frame) for frame in frames)
            if decode_frames(data) != frames:
                raise MigrationError(f"{path}: the rewritten log did not read back")
            if archive is not None:
                keep = archive / "sessions" / path.parent.name / SESSION_LOG
                if not keep.is_file():
                    keep.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, keep)
            path.write_bytes(data)
        out.append(f"{'rewrite' if apply else 'would rewrite'} cwd in session {path.parent.name[:8]}")
    return out


def migrate_dsh_workspace(old_cwd: Path, new_cwd: Path, archive: Path, apply: bool, dsh_home: Path | None = None) -> list[str]:
    """Keep the companion's conversation and memory across the workspace move."""
    dsh_home = dsh_home or Path(os.environ.get("USERPROFILE") or Path.home()) / ".dsh"
    old_key = cb_paths.workspace_dir_name(str(old_cwd))
    new_key = cb_paths.workspace_dir_name(str(new_cwd))
    sessions_old = dsh_home / "sessions" / old_key
    sessions_new = dsh_home / "sessions" / new_key
    fish_old = dsh_home / "fish-memory" / f"ws_{old_key}.json"
    fish_new = dsh_home / "fish-memory" / f"ws_{new_key}.json"
    records = find_session_records(dsh_home, old_cwd)
    # Logs whose header still names the old workspace, wherever they sit: this is
    # also what an interrupted run leaves behind, so the function can be resumed.
    stale = len(repoint_session_logs(sessions_old, old_cwd, new_cwd, False)) + len(
        repoint_session_logs(sessions_new, old_cwd, new_cwd, False)
    )
    out = [f"workspace key: {old_key} -> {new_key}"]
    if not sessions_old.is_dir() and not records and not fish_old.is_file() and not stale:
        out.append("nothing to move (no sessions, memory or index entries for the old workspace)")
        return out
    if sessions_new.is_dir() and sessions_old.is_dir():
        raise MigrationError(f"both session folders exist: {sessions_old} and {sessions_new}")
    if fish_new.is_file() and fish_old.is_file():
        raise MigrationError(f"both memory files exist: {fish_old} and {fish_new}")
    out.append(f"sessions: {sum(1 for _ in sessions_old.iterdir()) if sessions_old.is_dir() else 0} folder(s), "
               f"memory file: {'yes' if fish_old.is_file() else 'no'}, index records: {len(records)}, "
               f"session logs to repoint: {stale}")

    if not apply:
        return out

    # 1) archive everything that is about to be renamed or rewritten
    archive.mkdir(parents=True, exist_ok=True)
    if sessions_old.is_dir():
        shutil.copytree(sessions_old, archive / "sessions", dirs_exist_ok=True)
    for file in sorted(fish_old.parent.glob(fish_old.name + "*")) if fish_old.is_file() else []:
        shutil.copy2(file, archive / file.name)
    (archive / "session-index").mkdir(parents=True, exist_ok=True)
    for file, _hits in records:
        shutil.copy2(file, archive / "session-index" / file.name)

    # 2) rewrite cwd in the session index (textual, so everything else stays byte-identical)
    needles = (json.dumps(old_cwd.as_posix()), json.dumps(str(old_cwd)))
    replacements = (json.dumps(new_cwd.as_posix()), json.dumps(str(new_cwd)))
    for file, _hits in records:
        text = file.read_text("utf-8")
        for old, new in zip(needles, replacements):
            text = text.replace(old, new)
        file.write_text(text, "utf-8")

    # 3) rename the session folder and the memory file(s)
    if sessions_old.is_dir():
        sessions_old.rename(sessions_new)
    for file in sorted(fish_old.parent.glob(fish_old.name + "*")):
        suffix = file.name[len(fish_old.name):]
        file.rename(fish_old.with_name(fish_new.name + suffix))
    # 4) the cwd inside each session log (after the rename, so both folders are covered)
    out.extend(repoint_session_logs(sessions_new, old_cwd, new_cwd, True, archive))
    out.append(f"archived the previous state to {archive}")
    return out


def verify_from_scratch(target: Path) -> dict:
    """A fresh interpreter must resolve the data dir and config without the old file."""
    code = (
        "import sys, json; sys.path.insert(0, sys.argv[1]); import paths; "
        "h, r, c, l = paths.bootstrap(); "
        "print(json.dumps({'data': str(l.data), 'backup': str(l.path('backup')), "
        "'python': c.get('python'), 'persona': str(l.path('persona'))}))"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("COMPANIONBOT_")}
    proc = subprocess.run([sys.executable, "-c", code, str(HERE)], capture_output=True, text=True, env=env)
    if proc.returncode != 0:
        raise MigrationError("verification failed: " + (proc.stderr or proc.stdout).strip()[-400:])
    return json.loads(proc.stdout.strip().splitlines()[-1])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Move the user's files into the data dir.")
    parser.add_argument("--apply", action="store_true", help="actually move files (default: dry run)")
    parser.add_argument("--portable", action="store_true",
                        help="use <program dir>\\data instead of %%APPDATA%%\\CompanionBot (e.g. a USB stick)")
    parser.add_argument("--dsh-command", default="", help="DSH CLI to record in the new config (dsh.cmd)")
    args = parser.parse_args(argv)

    here, root, config, layout = cb_paths.bootstrap()
    # The marker lives in the data dir. While the layout is still flat that is the
    # program dir, hence the explicit `target` when it is written at the end.
    if layout.data != root and (layout.data / ".migrated.json").is_file():
        print(f"already migrated: data dir is {layout.data}")
        return 0
    if layout.data != root:
        raise MigrationError(f"data dir is {layout.data} but no migration marker exists; inspect by hand")
    old_config_path = layout.config_path or here / "config.json"
    if not old_config_path.is_file():
        raise MigrationError("control/config.json not found: nothing to migrate")

    ports = dict(config.get("ports") or {})
    panel_port = int((config.get("panel") or {}).get("port") or 8123)
    busy = [f"{key}={ports.get(key)}" for key in PORT_KEYS if ports.get(key) and listening(int(ports[key]))]
    if listening(panel_port):
        busy.append(f"panel={panel_port}")
    if busy:
        raise MigrationError("services are still running, stop them first: " + ", ".join(busy))

    # The data dir must be one the panel finds again by itself: the portable folder
    # next to the program, or the default per-user location. Anything else has to be
    # announced through COMPANIONBOT_DATA and needs no migration script.
    target = (root / "data") if args.portable else cb_paths.default_data_dir(root)
    if args.portable and (root / "data" / "config.json").is_file():
        raise MigrationError(f"{root / 'data'} already holds a config; inspect it by hand")
    new_workspace = target / "workspace"
    archive = (root / "backup") / f"migration-{stamp()}"

    print(f"program dir : {root}")
    print(f"data dir    : {target}")
    print(f"archive     : {archive}")
    print("")
    lines: list[str] = []
    for rel in RETIRED_CODE:
        if (root / rel).is_file():
            lines.append(f"delete {root / rel}  (retired code, a copy is in backup\\)")
    for src_rel, dst_rel in FILE_MOVES:
        src, dst = root / src_rel, target / dst_rel
        if src.is_file():
            lines.append(move_file(src, dst, False))
    for src_rel, dst_rel in DIR_MOVES:
        src, dst = root / src_rel, target / dst_rel
        if src.is_dir():
            lines.extend(merge_dir(src, dst, False))
    for src_rel, dst_rel in DIR_MOVES_LEGACY:
        src, dst = root / src_rel, target / dst_rel
        if src.is_dir() and any(p.name not in {Path(r).name for r in RETIRED_CODE} for p in src.iterdir()):
            count = sum(1 for p in iter_files(src) if p.name not in {Path(r).name for r in RETIRED_CODE})
            lines.append(f"move   {src}\\* -> {dst}\\  ({count} file(s))")
    lines.append(f"write  {target / 'config.json'}  (from {old_config_path}, without `root`)")
    lines.append(f"create {new_workspace}")
    lines.extend(migrate_dsh_workspace(root / "pet", new_workspace, archive, False))
    lines.append(f"archive {old_config_path} -> {archive}\\control-config.json, then remove it from control\\")
    print("\n".join("  " + line for line in lines))
    print(f"\n{len(lines)} step(s).")

    if not args.apply:
        print("\nDry run: nothing was changed. Re-run with --apply.")
        return 0

    target.mkdir(parents=True, exist_ok=True)
    archive.mkdir(parents=True, exist_ok=True)
    shutil.copy2(old_config_path, archive / "control-config.json")

    # 1) The new config is written and verified first: a fresh interpreter must
    #    resolve the data dir from it on its own. Nothing has moved yet, so a
    #    failure here leaves the old layout fully intact.
    new_config = build_config(config, args.dsh_command)
    config_out = target / "config.json"
    config_out.write_text(json.dumps(new_config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    state = verify_from_scratch(target)
    if Path(state["data"]) != target or not state.get("python"):
        config_out.unlink()
        raise MigrationError(f"the new config did not resolve as expected: {state}")
    if Path(state["backup"]) != (root / "backup").resolve():
        print(f"note: backups resolve to {state['backup']}")

    # 2) Move the user's files.
    done: list[str] = []
    for rel in RETIRED_CODE:
        if (root / rel).is_file():
            (root / rel).unlink()
            done.append(f"delete {root / rel}")
    for src_rel, dst_rel in FILE_MOVES:
        src, dst = root / src_rel, target / dst_rel
        if src.is_file():
            done.append(move_file(src, dst, True))
    for src_rel, dst_rel in DIR_MOVES:
        src, dst = root / src_rel, target / dst_rel
        if src.is_dir():
            done.extend(merge_dir(src, dst, True))
    for src_rel, dst_rel in DIR_MOVES_LEGACY:
        src, dst = root / src_rel, target / dst_rel
        if src.is_dir() and any(src.iterdir()):
            done.extend(merge_dir(src, dst, True))
    for rel in ("brain", "pet"):
        folder = root / rel
        if folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()
            done.append(f"remove empty {folder}")

    # 3) The DSH workspace (sessions, memory, session index).
    new_workspace.mkdir(parents=True, exist_ok=True)
    done.extend(migrate_dsh_workspace(root / "pet", new_workspace, archive, True))

    # Only now is the old config retired: with both present the flat layout would win again.
    old_config_path.unlink()
    done.append(f"remove {old_config_path}")

    (target / ".migrated.json").write_text(
        json.dumps(
            {
                "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
                "from": str(root),
                "data": str(target),
                "archive": str(archive),
                "steps": len(done),
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print("\n".join("  " + line for line in done))
    print(f"\nMigrated. Data dir: {target}")
    print(f"Archive of the previous state: {archive}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except MigrationError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
