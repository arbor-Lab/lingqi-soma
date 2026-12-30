#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MCP 桥 (stdio JSON-RPC -> 本地 HTTP)
StardewValley-MCP 的 MCP Server 只提供 stdio 传输，本桥把它拉起来并暴露成 HTTP，
供指令路由/网关调用。

接口:
  GET  /health          服务与握手状态
  GET  /tools           已注册工具清单
  POST /call            {"name":"stardew_move_to","arguments":{...}}  -> 工具原始返回
"""

import json
import os
import subprocess
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# One resolver for every location (program dir / data dir): control/paths.py.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "control"))
import paths as cb_paths  # noqa: E402

_ROOT, _CONFIG_PATH, CONFIG, LAYOUT = None, None, None, None


def _load_locations():
    """Resolve once; values come from the environment and config.json, never from literals."""
    global _ROOT, _CONFIG_PATH, CONFIG, LAYOUT, NODE, SERVER_JS, MOD_DIR, LOG_DIR, PORT
    here, _ROOT, CONFIG, LAYOUT = cb_paths.bootstrap()
    _CONFIG_PATH = LAYOUT.config_path or (here / "config.json")
    NODE = str(CONFIG.get("node") or "node")
    SERVER_JS = str(_ROOT / "stardew" / "src" / "StardewValley-MCP-main" / "mcp-server" / "build" / "index.js")
    MOD_DIR = str(LAYOUT.game_dir(CONFIG) / "Mods" / "StardewMCPBridge")
    LOG_DIR = str(LAYOUT.path("logs"))
    PORT = int((CONFIG.get("ports") or {}).get("stardewMcp") or 8096)


NODE = "node"
SERVER_JS = str(Path(__file__).resolve().parent / "src" / "StardewValley-MCP-main" / "mcp-server" / "build" / "index.js")
MOD_DIR = ""
LOG_DIR = str(Path(__file__).resolve().parent.parent / "logs")
PORT = 8096


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, "mcp_bridge.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


class McpClient:
    def __init__(self):
        env = dict(os.environ)
        env["STARDEW_BRIDGE_PATH"] = os.path.join(MOD_DIR, "bridge_data.json")
        env["STARDEW_ACTION_DIR"] = os.path.join(MOD_DIR, "actions")
        os.makedirs(env["STARDEW_ACTION_DIR"], exist_ok=True)
        self.proc = subprocess.Popen(
            [NODE, SERVER_JS],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env, text=True, encoding="utf-8", errors="replace", bufsize=1,
            cwd=os.path.dirname(SERVER_JS),
        )
        self._id = 0
        self._lock = threading.Lock()
        self._pending = {}
        self._ready = threading.Event()
        self.tools = []
        self.tool_schema = {}
        self.stderr_tail = []
        threading.Thread(target=self._reader, daemon=True).start()
        threading.Thread(target=self._err_reader, daemon=True).start()

    def _err_reader(self):
        for line in self.proc.stderr:
            line = line.rstrip()
            if line:
                self.stderr_tail.append(line)
                del self.stderr_tail[:-40]

    def _reader(self):
        for line in self.proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            mid = msg.get("id")
            if mid is None:
                continue
            with self._lock:
                fut = self._pending.pop(mid, None)
            if fut:
                fut["result"] = msg
                fut["event"].set()

    def request(self, method, params=None, timeout=90):
        with self._lock:
            self._id += 1
            mid = self._id
            fut = {"event": threading.Event(), "result": None}
            self._pending[mid] = fut
        payload = {"jsonrpc": "2.0", "id": mid, "method": method}
        if params is not None:
            payload["params"] = params
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        if not fut["event"].wait(timeout):
            with self._lock:
                self._pending.pop(mid, None)
            raise TimeoutError(f"{method} timeout after {timeout}s")
        return fut["result"]

    def notify(self, method, params=None):
        payload = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()

    def handshake(self):
        r = self.request("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {"roots": {"listChanged": False}, "sampling": {}},
            "clientInfo": {"name": "fish-mcp-bridge", "version": "0.1.0"},
        }, timeout=60)
        log(f"initialize -> {json.dumps(r.get('result', {}), ensure_ascii=False)[:200]}")
        self.notify("notifications/initialized")
        t = self.request("tools/list", {}, timeout=60)
        self.tools = t.get("result", {}).get("tools", [])
        self.tool_schema = {x["name"]: x for x in self.tools}
        log(f"tools/list -> {len(self.tools)} tools: " + ", ".join(sorted(self.tool_schema)))
        self._ready.set()

    def call(self, name, arguments, timeout=120):
        t0 = time.time()
        r = self.request("tools/call", {"name": name, "arguments": arguments or {}}, timeout=timeout)
        ms = int((time.time() - t0) * 1000)
        if "error" in r:
            return {"ok": False, "ms": ms, "error": r["error"]}
        res = r.get("result", {})
        texts = []
        for c in res.get("content", []):
            if c.get("type") == "text":
                texts.append(c.get("text", ""))
        return {"ok": not res.get("isError", False), "ms": ms, "text": "\n".join(texts)}


CLIENT = None


def ensure_client():
    global CLIENT
    if CLIENT is None or CLIENT.proc.poll() is not None:
        log("spawning MCP server...")
        CLIENT = McpClient()
        CLIENT.handshake()
    return CLIENT


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _json(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/health"):
            c = CLIENT
            return self._json(200, {
                "status": "ok" if (c and c._ready.is_set() and c.proc.poll() is None) else "down",
                "port": PORT,
                "tool_count": len(c.tools) if c else 0,
                "stderr_tail": (c.stderr_tail[-5:] if c else []),
            })
        if self.path.startswith("/tools"):
            c = ensure_client()
            return self._json(200, {"tools": [{"name": x["name"], "description": x.get("description", "")[:120],
                                               "input": x.get("inputSchema", {})} for x in c.tools]})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.startswith("/call"):
            return self._json(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            p = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception as e:
            return self._json(400, {"error": f"bad_json:{e}"})
        name = p.get("name")
        if not name:
            return self._json(400, {"error": "need name"})
        try:
            c = ensure_client()
            if name not in c.tool_schema:
                return self._json(404, {"error": f"unknown_tool:{name}",
                                        "available": sorted(c.tool_schema)})
            return self._json(200, c.call(name, p.get("arguments") or {}))
        except Exception as e:
            log("call failed: " + traceback.format_exc())
            return self._json(500, {"ok": False, "error": str(e),
                                    "stderr_tail": (CLIENT.stderr_tail[-8:] if CLIENT else [])})

    def log_message(self, fmt, *a):
        pass


if __name__ == "__main__":
    _load_locations()
    log(f"mcp bridge starting on {PORT}")
    threading.Thread(target=lambda: (time.sleep(0.5), ensure_client()), daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
