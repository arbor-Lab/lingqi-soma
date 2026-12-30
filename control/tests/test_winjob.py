#!/usr/bin/env python3
"""Verify the Windows Job Object kills its members when the handle closes."""

from __future__ import annotations

import os
import subprocess
import sys
import time
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

from winjob import WinJob  # noqa: E402


class WinJobTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_kill_on_close(self):
        logs: list[str] = []
        job = WinJob(log=logs.append)
        if not job.enabled:
            self.skipTest(f"job object unavailable: {job.last_error}")
        child = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(60)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            self.assertTrue(job.assign(child.pid))
            self.assertTrue(job.is_member(child.pid))
            self.assertIn(child.pid, job.pids())
            job.close()
            deadline = time.time() + 8
            while time.time() < deadline and child.poll() is None:
                time.sleep(0.1)
            self.assertIsNotNone(child.poll(), "child should die when the job handle closes")
        finally:
            try:
                job.close()
            except Exception:
                pass
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_assign_tree_and_ids(self):
        logs: list[str] = []
        job = WinJob(log=logs.append)
        if not job.enabled:
            self.skipTest(f"job object unavailable: {job.last_error}")
        parent = subprocess.Popen(
            [
                sys.executable,
                "-c",
                "import subprocess,sys,time; subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); time.sleep(60)",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            assigned = job.assign_tree(parent.pid)
            self.assertIn(parent.pid, assigned)
            time.sleep(0.5)
            self.assertIn(parent.pid, job.pids())
        finally:
            job.close()
            if parent.poll() is None:
                parent.kill()
                parent.wait(timeout=5)


    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_child_spawned_before_parent_assignment(self):
        """Race the panel must survive: the launcher spawns cmd/game before the
        launcher itself is assigned, so the child does not inherit the job.
        A later assign_tree (StardewStatus.adopt_missing) picks it up."""
        job = WinJob()
        if not job.enabled:
            self.skipTest(f"job object unavailable: {job.last_error}")
        parent = subprocess.Popen(
            [
                sys.executable,
                "-c",
                "import subprocess,sys,time; "
                "p=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); "
                "print(p.pid, flush=True); time.sleep(60)",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        try:
            child_pid = int(parent.stdout.readline().strip())
            self.assertTrue(job.assign(parent.pid))  # parent only, child already exists
            self.assertFalse(
                job.is_member(child_pid), "child spawned before assignment must not inherit the job"
            )
            assigned = job.assign_tree(parent.pid)
            self.assertIn(child_pid, assigned)
            self.assertTrue(job.is_member(child_pid))
        finally:
            job.close()
            if parent.poll() is None:
                parent.kill()
                parent.wait(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
