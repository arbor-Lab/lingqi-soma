#!/usr/bin/env python3
"""Tests for Job progress tracking, read cache TTL/invalidation, and static UI hygiene."""

from __future__ import annotations

import re
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import jobs  # noqa: E402
import server  # noqa: E402


class JobProgressTests(unittest.TestCase):
    def test_set_progress_clamps_and_snapshots(self):
        job = jobs.Job("core.start", "core", lambda _j: {"ok": True})
        snap0 = job.snapshot()
        self.assertEqual(snap0["progress"], 0)
        self.assertEqual(snap0["phase"], "")

        job.set_progress(-15, "准备中")
        self.assertEqual(job.snapshot()["progress"], 0)
        self.assertEqual(job.snapshot()["phase"], "准备中")

        job.set_progress(64, "启动发声桥")
        snap1 = job.snapshot()
        self.assertEqual(snap1["progress"], 64)
        self.assertEqual(snap1["phase"], "启动发声桥")

        job.set_progress(180)
        self.assertEqual(job.snapshot()["progress"], 100)
        self.assertEqual(job.snapshot()["phase"], "启动发声桥")

    def test_job_run_marks_100_on_success(self):
        def worker(j):
            j.set_progress(40, "进行中")
            return {"done": True}

        job = jobs.Job("core.start", "core", worker)
        job.run()
        snap = job.snapshot()
        self.assertEqual(snap["status"], "ok")
        self.assertEqual(snap["progress"], 100)
        self.assertEqual(snap["phase"], "进行中")

    def test_core_start_and_stop_emit_monotonic_progress(self):
        recorded: list[tuple[int, str]] = []

        class RecordingJob:
            def __init__(self):
                self.logs: list[str] = []

            def set_progress(self, pct, phase=None):
                recorded.append((int(pct), str(phase or "")))

            def log(self, text):
                self.logs.append(str(text))

        job = RecordingJob()
        with (
            mock.patch.object(server.SERVICES, "start", side_effect=lambda sid, j=None, _progress_range=None: {"ok": True, "sid": sid}),
            mock.patch.object(server.SERVICES, "port_up", return_value=True),
        ):
            server.SERVICES.core_start(job)

        self.assertTrue(len(recorded) >= 2)
        pcts = [p for p, _ in recorded]
        self.assertEqual(pcts, sorted(pcts))
        self.assertGreaterEqual(pcts[-1], 90)

        recorded.clear()
        with mock.patch.object(server.SERVICES, "stop", side_effect=lambda sid, j=None, _progress_range=None: {"ok": True, "sid": sid}):
            server.SERVICES.core_stop(job)
        self.assertTrue(len(recorded) >= 2)
        stop_pcts = [p for p, _ in recorded]
        self.assertEqual(stop_pcts, sorted(stop_pcts))


class ReadCacheTests(unittest.TestCase):
    def test_ttl_hit_force_bypass_and_invalidation(self):
        cache = server._ReadCache()
        calls = {"n": 0}

        def build():
            calls["n"] += 1
            return {"count": calls["n"]}

        first = cache.get_or_build("ext", 10.0, build)
        second = cache.get_or_build("ext", 10.0, build)
        self.assertEqual(first, {"count": 1})
        self.assertEqual(second, {"count": 1})
        self.assertEqual(calls["n"], 1)

        forced = cache.get_or_build("ext", 10.0, build, force=True)
        self.assertEqual(forced, {"count": 2})

        cache.invalidate("ext")
        after_inv = cache.get_or_build("ext", 10.0, build)
        self.assertEqual(after_inv, {"count": 3})

        cache.get_or_build("backups:all", 10.0, build)
        cache.get_or_build("backups:manual", 10.0, build)
        cache.invalidate_prefix("backups:")
        self.assertEqual(cache.get_or_build("backups:all", 10.0, build)["count"], 6)

    def test_ttl_expiry_and_invalidate_overview(self):
        cache = server._ReadCache()
        calls = {"n": 0}

        def build():
            calls["n"] += 1
            return calls["n"]

        self.assertEqual(cache.get_or_build("short", 0.02, build), 1)
        time.sleep(0.05)
        self.assertEqual(cache.get_or_build("short", 0.02, build), 2)

        server.READ_CACHE.get_or_build("probe", 30.0, lambda: "cached")
        server.invalidate_overview()
        self.assertEqual(server.READ_CACHE.get_or_build("probe", 30.0, lambda: "fresh"), "fresh")


class StaticUiHygieneTests(unittest.TestCase):
    def test_index_html_constraints_and_elements(self):
        html = (CONTROL / "static" / "index.html").read_text("utf-8")
        self.assertIn("__CONTROL_TOKEN__", html)
        self.assertIn('id="app-titlebar"', html)
        self.assertIn('id="cmd-palette-modal"', html)
        self.assertIn('id="titlebar-core-btn"', html)
        self.assertIn('id="titlebar-pin-btn"', html)
        # Strict CSP: no external http(s) script/style/font tags, no inline <script>
        self.assertNotRegex(html, r"<(?:script|link)\b[^>]*\b(?:src|href)=['\"]https?://")
        self.assertNotRegex(html, r"<script(?![^>]*\bsrc=)[^>]*>")
        assets = re.findall(r'/static/([a-zA-Z0-9._-]+)', html)
        self.assertEqual(set(assets), {"styles.css", "app.js", "memory-graph.js"})


if __name__ == "__main__":
    unittest.main()
