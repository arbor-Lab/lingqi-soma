#!/usr/bin/env python3
"""Read-only smoke test for a running control panel.

Usage: python control/tests/smoke_api.py [--base http://127.0.0.1:8123]
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import paths as cb_paths  # noqa: E402

# Same location resolution as the panel: <data dir>\control\.session-token.
TOKEN_FILE = cb_paths.bootstrap()[3].data / "control" / ".session-token"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:8123")
    args = parser.parse_args()
    base = args.base.rstrip("/")
    token = TOKEN_FILE.read_text("utf-8").strip()
    failures = 0

    def call(path: str, timeout: float = 30.0):
        request = urllib.request.Request(base + path, headers={"X-Control-Token": token})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def check(name: str, fn):
        nonlocal failures
        try:
            detail = fn()
            print(f"PASS  {name}" + (f"  ({detail})" if detail else ""))
        except Exception as exc:  # noqa: BLE001
            failures += 1
            print(f"FAIL  {name}: {exc}")

    check("ping", lambda: call("/api/ping", 5).get("version"))
    check("overview", lambda: f"{len(call('/api/overview').get('services', []))} services")
    check("services", lambda: f"{len(call('/api/services').get('services', []))} services")
    check("persona", lambda: f"{call('/api/persona').get('length')} chars")
    check("gateway", lambda: f"{len(call('/api/gateway').get('voices', []))} voices")
    check("qq", lambda: f"attached={bool(call('/api/qq', 40).get('snowluma', {}).get('loaded'))}")
    check("stardew", lambda: f"bridge={bool(call('/api/stardew', 40).get('bridge', {}).get('up'))}")
    check("logs sources", lambda: f"{len(call('/api/logs').get('sources', []))} sources")
    check("log tail", lambda: f"{len(call('/api/logs?source=pet_qq&lines=20').get('lines', []))} lines")
    check("backups", lambda: f"{len(call('/api/backups?kind=gateway').get('backups', []))} backups")
    def post(path: str, payload: dict, timeout: float = 60.0):
        data = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            base + path,
            data=data,
            headers={"X-Control-Token": token, "Content-Type": "application/json; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    check("search status", lambda: f"serviceUp={bool(call('/api/search').get('service', {}).get('up'))}")
    check(
        "browser disabled",
        lambda: "browser=" + str(call("/api/search").get("service", {}).get("health", {}).get("browser")),
    )
    check(
        "search query",
        lambda: f"{len(((post('/api/search/query', {'site': 'web', 'q': '深度求索', 'limit': 2}) or {}).get('result') or {}).get('results') or [])} results",
    )

    try:
        with urllib.request.urlopen(base + "/", timeout=5) as response:
            html = response.read().decode("utf-8")
        if token in html:
            print("PASS  index token injection")
        else:
            failures += 1
            print("FAIL  index token injection")
    except Exception as exc:  # noqa: BLE001
        failures += 1
        print(f"FAIL  index: {exc}")

    print("")
    if failures:
        print(f"{failures} FAILURE(S)")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
