#!/usr/bin/env python3
"""Verify StardewStatus.adopt_missing puts a late-appearing game process in the job."""

from __future__ import annotations

import os
import subprocess
import sys
import time
import unittest
from pathlib import Path

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import stardew_status as ss  # noqa: E402
from winjob import WinJob  # noqa: E402


class AdoptMissingTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_adopt_missing_assigns_game_pid(self):
        job = WinJob()
        if not job.enabled:
            self.skipTest(f"job object unavailable: {job.last_error}")
        child = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            # Build a Stardew without running __init__ (it needs services/config).
            st = object.__new__(ss.Stardew)
            st.job = job
            st._last_adopt = 0.0
            st._cache = (0.0, {})
            st.log = lambda _message: None
            st.game_processes = lambda: [{"pid": child.pid, "name": "StardewModdingAPI.exe"}]

            assigned = st.adopt_missing()
            self.assertIn(child.pid, assigned)
            self.assertTrue(job.is_member(child.pid))

            # Second call is throttled and must be a no-op, not an error.
            self.assertEqual(st.adopt_missing(), [])

            # Bypassing the throttle stays idempotent.
            st._last_adopt = 0.0
            self.assertEqual(st.adopt_missing(), [])
        finally:
            job.close()  # closing the job kills only the dummy child
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
