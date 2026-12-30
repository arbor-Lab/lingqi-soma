#!/usr/bin/env python3
"""Tests for control/migrate_to_data_dir.py (pure helpers; never touch the real data)."""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from compression import zstd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "control"))

import migrate_to_data_dir as mig  # noqa: E402
import paths  # noqa: E402

TRANSCRIPT = [
    '{"type":"permission/preset","seq":0,"data":{"preset":"workspace-write"}}\n{"type":"sandbox/mode","seq":1}\n',
    '{"type":"user/message","seq":2,"data":{"text":"Current working directory: \\"{cwd}\\". 历史原文"}}\n',
]


def make_log(cwd: Path) -> bytes:
    """A session log shaped like DSH writes it: one zstd frame per write."""
    header = json.dumps({"type": "session", "version": 4, "id": "s1", "cwd": cwd.as_posix(), "isSeeded": False}) + "\n"
    body = [line.replace("{cwd}", cwd.as_posix()) for line in TRANSCRIPT]
    return b"".join(zstd.compress(frame.encode("utf-8")) for frame in [header] + body)


class BuildConfigTests(unittest.TestCase):
    def test_root_is_dropped_and_backup_stays_in_the_program_dir(self):
        old = {"panel": {"port": 8123}, "root": "D:\\x", "python": "py.exe", "gameDir": "E:\\g", "saveName": "S"}
        new = mig.build_config(old, "dsh.cmd")
        self.assertNotIn("root", new)
        self.assertEqual(new["paths"]["backup"], "${root}/backup")
        self.assertEqual(new["dshCommand"], "dsh.cmd")
        self.assertEqual(new["python"], "py.exe")
        self.assertEqual(new["saveName"], "S")

    def test_existing_override_and_dsh_command_are_kept(self):
        new = mig.build_config({"paths": {"backup": "${data}/bak"}, "dshCommand": "mine.cmd"}, "other.cmd")
        self.assertEqual(new["paths"]["backup"], "${data}/bak")
        self.assertEqual(new["dshCommand"], "other.cmd")


class MoveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def test_move_file_and_merge_dir(self):
        src = self.tmp / "src"
        (src / "a").mkdir(parents=True)
        (src / "a" / "x.txt").write_text("1", "utf-8")
        (src / "b.txt").write_text("2", "utf-8")
        out = []
        for file in list(mig.iter_files(src)):
            out.append(mig.move_file(file, self.tmp / "dst" / file.relative_to(src), True))
        self.assertTrue((self.tmp / "dst" / "a" / "x.txt").is_file())
        self.assertFalse((src / "b.txt").exists())
        self.assertEqual(len(out), 2)

    def test_identical_file_is_deduplicated_and_a_differing_one_is_kept(self):
        a = self.tmp / "a.txt"
        a.write_text("same", "utf-8")
        b = self.tmp / "b.txt"
        b.write_text("same", "utf-8")
        mig.move_file(a, b, True)
        self.assertFalse(a.exists())
        c = self.tmp / "c.txt"
        c.write_text("other", "utf-8")
        mig.move_file(c, b, True)
        self.assertEqual(b.read_text("utf-8"), "same")
        kept = [p for p in self.tmp.glob("b.conflict-*.txt")]
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0].read_text("utf-8"), "other")

    def test_merge_dir_removes_the_emptied_source(self):
        src = self.tmp / "s"
        src.mkdir()
        (src / "f.log").write_text("x", "utf-8")
        mig.merge_dir(src, self.tmp / "d", True)
        self.assertFalse(src.exists())
        self.assertTrue((self.tmp / "d" / "f.log").is_file())


class DshWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.dsh = self.tmp / ".dsh"
        self.old = self.tmp / "app" / "pet"
        self.new = self.tmp / "data" / "workspace"
        old_key = paths.workspace_dir_name(str(self.old))
        (self.dsh / "sessions" / old_key / "s1").mkdir(parents=True)
        (self.dsh / "sessions" / old_key / "s1" / "session.v4.jsonl.zstd").write_bytes(make_log(self.old))
        untouched = self.dsh / "sessions" / old_key / "s2"
        untouched.mkdir()
        (untouched / "session.v4.jsonl.zstd").write_bytes(make_log(self.tmp / "somewhere-else"))
        fish = self.dsh / "fish-memory"
        fish.mkdir()
        (fish / f"ws_{old_key}.json").write_text('{"version": 2}', "utf-8")
        (fish / f"ws_{old_key}.json.bak").write_text('{"version": 1}', "utf-8")
        index = self.dsh / "storages" / "session_projcache" / "sessions"
        index.mkdir(parents=True)
        (index / "s1.json").write_text(
            json.dumps({"version": 7, "record": {"identity": {"cwd": self.old.as_posix(), "other": "保持"}}}, indent=2),
            "utf-8",
        )
        # An unrelated session (the DSH agent's own workspace) must not be touched.
        (index / "other.json").write_text(
            json.dumps({"record": {"identity": {"cwd": (self.tmp / "app").as_posix()}}}, indent=2), "utf-8"
        )
        self.archive = self.tmp / "backup" / "migration-test"

    def test_dry_run_changes_nothing(self):
        lines = mig.migrate_dsh_workspace(self.old, self.new, self.archive, False, self.dsh)
        self.assertTrue(any("index records: 1" in line for line in lines))
        self.assertTrue(any("session logs to repoint: 1" in line for line in lines), lines)
        self.assertFalse(self.archive.exists())
        self.assertFalse((self.dsh / "sessions" / paths.workspace_dir_name(str(self.new))).exists())

    def test_apply_rewrites_the_session_header_and_keeps_the_transcript(self):
        new_key = paths.workspace_dir_name(str(self.new))
        mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        log = self.dsh / "sessions" / new_key / "s1" / "session.v4.jsonl.zstd"
        frames = mig.decode_frames(log.read_bytes())
        self.assertEqual(len(frames), 1 + len(TRANSCRIPT))
        self.assertEqual(json.loads(frames[0])["cwd"], self.new.as_posix())
        # every other frame is byte-identical, old path in the history included
        original = mig.decode_frames(make_log(self.old))
        self.assertEqual(frames[1:], original[1:])
        self.assertIn(self.old.as_posix().encode(), frames[2])
        # the log of another workspace was moved but left alone
        self.assertEqual(
            (self.dsh / "sessions" / new_key / "s2" / "session.v4.jsonl.zstd").read_bytes(), make_log(self.tmp / "somewhere-else")
        )
        # the archived original still points at the old workspace
        kept = mig.decode_frames((self.archive / "sessions" / "s1" / "session.v4.jsonl.zstd").read_bytes())
        self.assertEqual(json.loads(kept[0])["cwd"], self.old.as_posix())

    def test_resumes_when_the_folder_was_renamed_but_the_header_was_not(self):
        """What an interrupted run leaves: files renamed, logs still naming the old cwd."""
        mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        new_key = paths.workspace_dir_name(str(self.new))
        log = self.dsh / "sessions" / new_key / "s1" / "session.v4.jsonl.zstd"
        (self.archive / "sessions" / "s1" / "session.v4.jsonl.zstd").replace(log)  # put the original back
        lines = mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        self.assertTrue(any("session logs to repoint: 1" in line for line in lines), lines)
        self.assertEqual(json.loads(mig.decode_frames(log.read_bytes())[0])["cwd"], self.new.as_posix())

    def test_damaged_log_stops_the_migration_before_anything_moves(self):
        (self.dsh / "sessions" / paths.workspace_dir_name(str(self.old)) / "s1" / "session.v4.jsonl.zstd").write_bytes(b"\x28\xb5\x2f\xfdbroken")
        with self.assertRaises(mig.MigrationError):
            mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        self.assertTrue((self.dsh / "fish-memory" / f"ws_{paths.workspace_dir_name(str(self.old))}.json").is_file())
        self.assertFalse(self.archive.exists())

    def test_apply_renames_and_rewrites_the_index(self):
        new_key = paths.workspace_dir_name(str(self.new))
        mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        old_key = paths.workspace_dir_name(str(self.old))
        self.assertFalse((self.dsh / "sessions" / old_key).exists())
        self.assertTrue((self.dsh / "sessions" / new_key / "s1" / "session.v4.jsonl.zstd").is_file())
        self.assertTrue((self.dsh / "fish-memory" / f"ws_{new_key}.json").is_file())
        self.assertTrue((self.dsh / "fish-memory" / f"ws_{new_key}.json.bak").is_file())
        self.assertFalse((self.dsh / "fish-memory" / f"ws_{old_key}.json").exists())
        index = self.dsh / "storages" / "session_projcache" / "sessions"
        record = json.loads((index / "s1.json").read_text("utf-8"))
        self.assertEqual(record["record"]["identity"]["cwd"], self.new.as_posix())
        self.assertEqual(record["record"]["identity"]["other"], "保持")
        other = json.loads((index / "other.json").read_text("utf-8"))
        self.assertEqual(other["record"]["identity"]["cwd"], (self.tmp / "app").as_posix())
        # archive holds the untouched originals
        self.assertTrue((self.archive / "session-index" / "s1.json").is_file())
        self.assertTrue((self.archive / "sessions" / "s1" / "session.v4.jsonl.zstd").is_file())
        self.assertEqual(
            json.loads((self.archive / "session-index" / "s1.json").read_text("utf-8"))["record"]["identity"]["cwd"],
            self.old.as_posix(),
        )

    def test_second_run_is_a_no_op(self):
        mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        lines = mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)
        self.assertTrue(any("nothing to move" in line for line in lines), lines)

    def test_refuses_when_both_session_folders_exist(self):
        (self.dsh / "sessions" / paths.workspace_dir_name(str(self.new))).mkdir(parents=True)
        with self.assertRaises(mig.MigrationError):
            mig.migrate_dsh_workspace(self.old, self.new, self.archive, True, self.dsh)


class StreamAndPortTests(unittest.TestCase):
    def test_decode_frames_reads_every_frame_and_rejects_garbage(self):
        payload = b"".join(zstd.compress(part) for part in (b"a" * 10, b"", b"x" * 5000))
        self.assertEqual(mig.decode_frames(payload), [b"a" * 10, b"", b"x" * 5000])
        with self.assertRaises(mig.MigrationError):
            mig.decode_frames(payload[:-3])  # truncated last frame
        with self.assertRaises(mig.MigrationError):
            mig.decode_frames(b"not zstd")
    def test_closed_port_is_not_listening(self):
        import socket

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        self.assertFalse(mig.listening(port))

    def test_open_port_is_listening(self):
        import socket

        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        try:
            self.assertTrue(mig.listening(server.getsockname()[1]))
        finally:
            server.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
