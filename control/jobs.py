#!/usr/bin/env python3
"""Small in-process job registry for long-running control actions."""

from __future__ import annotations

import threading
import traceback
import uuid
from datetime import datetime


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Job:
    def __init__(self, action: str, target: str, worker):
        self.id = uuid.uuid4().hex[:12]
        self.action = action
        self.target = target
        self.status = "running"
        self.started_at = now_iso()
        self.ended_at = None
        self.progress = 0
        self.phase = ""
        self.output: list[str] = []
        self.result = None
        self.error = None
        self._worker = worker
        self._lock = threading.Lock()

    def set_progress(self, percent: int, phase: str | None = None) -> None:
        """Update job completion percentage (0..100) and optional phase label."""
        try:
            pct = max(0, min(100, int(percent)))
        except (TypeError, ValueError):
            pct = self.progress
        with self._lock:
            self.progress = pct
            if phase is not None:
                self.phase = str(phase).strip()

    def log(self, text) -> None:
        line = str(text).rstrip()
        if not line:
            return
        with self._lock:
            self.output.append(line)
            if len(self.output) > 2000:
                self.output = self.output[-2000:]

    def snapshot(self, tail: int = 400) -> dict:
        with self._lock:
            lines = self.output[-max(1, int(tail)) :]
            progress = self.progress
            phase = self.phase
        return {
            "id": self.id,
            "action": self.action,
            "target": self.target,
            "status": self.status,
            "progress": progress,
            "phase": phase,
            "startedAt": self.started_at,
            "endedAt": self.ended_at,
            "output": "\n".join(lines),
            "result": self.result,
            "error": self.error,
        }

    def run(self) -> None:
        try:
            result = self._worker(self)
            self.result = result if isinstance(result, dict) else {"value": result}
            with self._lock:
                self.progress = 100
                if not self.phase:
                    self.phase = "完成"
            self.status = "ok"
        except Exception as exc:  # noqa: BLE001 - the job reports the error to the UI
            self.status = "error"
            self.error = str(exc) or exc.__class__.__name__
            self.log("ERROR: " + self.error)
            self.log(traceback.format_exc())
        finally:
            self.ended_at = now_iso()


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def submit(self, action: str, target: str, worker) -> Job:
        job = Job(action, target, worker)
        with self._lock:
            self._jobs[job.id] = job
            if len(self._jobs) > 120:
                for stale in sorted(self._jobs.values(), key=lambda j: j.started_at)[:40]:
                    if stale.status != "running":
                        self._jobs.pop(stale.id, None)
        threading.Thread(target=job.run, name=f"job-{job.id}", daemon=True).start()
        return job

    def get(self, job_id: str):
        with self._lock:
            return self._jobs.get(job_id)

    def active_for(self, target: str):
        with self._lock:
            return next((j for j in self._jobs.values() if j.status == "running" and j.target == target), None)

    def recent(self, limit: int = 12) -> list[dict]:
        with self._lock:
            jobs = sorted(self._jobs.values(), key=lambda j: j.started_at, reverse=True)[:limit]
        return [j.snapshot(tail=40) for j in jobs]
