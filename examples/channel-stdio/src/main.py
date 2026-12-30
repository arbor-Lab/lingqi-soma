#!/usr/bin/env python3
"""Minimal RFC-0001 v2 channel plugin over stdio JSON-RPC 2.0 (stdlib only)."""

import datetime
import json
import sys
import uuid

PLUGIN_ID = "example.channel-stdio"
FEATURES = ["channel.receive", "channel.send", "channel.context"]


def send_json(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def now_iso() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def emit_message(text: str) -> None:
    send_json({
        "jsonrpc": "2.0",
        "method": "event.emit",
        "params": {
            "eventId": f"evt_{uuid.uuid4().hex[:12]}",
            "type": "channel.message.received",
            "source": PLUGIN_ID,
            "timestamp": now_iso(),
            "correlationId": "conv_local",
            "payload": {
                "channelId": PLUGIN_ID,
                "conversationId": "local",
                "sender": {"id": "user", "displayName": "User", "isSelf": False},
                "parts": [{"kind": "text", "text": text}],
                "replyTo": None,
                "platformMeta": {},
            },
        },
    })


def main() -> None:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    initialized = False
    started = False
    seq = 0

    for raw in sys.stdin:
        line = raw.rstrip("\r\n")
        if not line:
            continue
        msg = None
        if line.startswith("{"):
            try:
                parsed = json.loads(line)
                if isinstance(parsed, dict) and parsed.get("jsonrpc") == "2.0" and "method" in parsed:
                    msg = parsed
            except json.JSONDecodeError:
                msg = None

        if msg is None:
            if initialized and started:
                emit_message(line)
            continue

        req_id, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if method == "initialize":
            initialized = True
            res = {"features": FEATURES, "health": "ok"}
        elif method == "start":
            if not initialized:
                send_json({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32002, "message": "not_initialized"}})
                continue
            started = True
            res = {"started": True}
        elif method == "stop":
            started = False
            res = {"stopped": True}
        elif method == "health":
            res = {"status": "ok" if initialized else "degraded", "detail": "running" if started else "idle"}
        elif method in ("context.get", "on_context_request"):
            res = {"feature": params.get("feature", "channel.context"), "text": "用户正在本地终端与你对话。", "ttlMs": 60000}
        elif method in ("action.execute", "on_action"):
            if params.get("action") == "channel.send" or params.get("feature") == "channel.send":
                text = "\n".join(p.get("text", "") for p in (params.get("parts") or []) if p.get("kind") == "text")
                seq += 1
                sys.stderr.write(f"[channel.send] {text}\n")
                sys.stderr.flush()
                res = {"status": "succeeded", "messageId": f"local_{seq}", "printed": text}
            else:
                res = {"status": "rejected", "error": "unsupported_action"}
        else:
            send_json({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"unknown_method: {method}"}})
            continue
        send_json({"jsonrpc": "2.0", "id": req_id, "result": res})


if __name__ == "__main__":
    main()
