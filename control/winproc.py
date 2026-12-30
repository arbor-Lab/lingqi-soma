#!/usr/bin/env python3
"""Fast Windows process helpers for the control panel."""

from __future__ import annotations

import csv
import io
import subprocess
import time

import psutil

CREATE_NO_WINDOW = 0x08000000


def _decode(raw: bytes) -> str:
    if not raw:
        return ""
    for encoding in ("utf-8", "gbk"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def qq_processes() -> list[dict]:
    """Enumerate QQ.exe fast via tasklist, then enrich only those PIDs with psutil.

    Scanning every process with psutil takes seconds on a busy desktop; tasklist
    returns the small QQ set in milliseconds, and the ppid/create_time lookups are
    then only a handful of cheap calls.
    """
    pids: list[int] = []
    try:
        result = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq QQ.exe", "/FO", "CSV", "/NH"],
            capture_output=True,
            timeout=4,
            creationflags=CREATE_NO_WINDOW,
        )
        for row in csv.reader(io.StringIO(_decode(result.stdout))):
            if len(row) >= 2 and (row[0] or "").strip().lower() == "qq.exe":
                pid = (row[1] or "").strip()
                if pid.isdigit():
                    pids.append(int(pid))
    except Exception:
        pids = []
    if not pids:
        return []
    processes: list[dict] = []
    for pid in sorted(set(pids)):
        try:
            proc = psutil.Process(pid)
            processes.append(
                {
                    "pid": pid,
                    "ppid": proc.ppid(),
                    "name": proc.name(),
                    "started": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(proc.create_time())),
                }
            )
        except (psutil.Error, OSError):
            continue
    return processes
