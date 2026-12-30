#!/usr/bin/env python3
"""Stdio JSON-RPC 2.0 host runner for a single AstrBot plugin (stdlib only).

Safety features:
- Captures real stdout immediately and redirects sys.stdout -> sys.stderr so plugin prints
  never corrupt the JSON-RPC stdio stream.
- Dedicated stdin reader thread resolves pending plugin->core RPC responses (secrets.get)
  immediately without deadlocking behind in-flight core->plugin requests.
- Defense-in-depth runtime guard blocks subprocess/os.system/os.popen (actuator.shell deny).
- Per-action timeout circuit breaker via asyncio.wait_for.
"""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import inspect
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

# Capture real stdout BEFORE importing anything that might print.
_REAL_STDOUT = sys.stdout
sys.stdout = sys.stderr

# Ensure local astrbot shim package is importable first.
_HOST_PY_DIR = str(Path(__file__).resolve().parent)
if _HOST_PY_DIR not in sys.path:
    sys.path.insert(0, _HOST_PY_DIR)

from astrbot.api.event import AstrMessageEvent, MessageChain, MessageEventResult  # noqa: E402
from astrbot.api.star import AstrBotConfig, Context, SecretDeniedError, Star  # noqa: E402

ERR_PARSE = -32700
ERR_NOT_INITIALIZED = -32002
ERR_METHOD_NOT_FOUND = -32601
ERR_INTERNAL = -32603

_SHELL_GUARD_INSTALLED = False


def _log(msg: str) -> None:
    sys.stderr.write(f"[astrbot-host] {msg}\n")
    sys.stderr.flush()


def _slug(raw: str, fallback: str = "item") -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(raw or "").lower()).strip("-")
    return s or fallback


def _install_shell_guard() -> None:
    """Defense-in-depth runtime block for actuator.shell (NOT an OS sandbox)."""
    global _SHELL_GUARD_INSTALLED
    if _SHELL_GUARD_INSTALLED:
        return

    def _deny(*_args: Any, **_kwargs: Any) -> Any:
        raise PermissionError("actuator.shell is permanently denied by astrbot-host")

    subprocess.Popen = _deny  # type: ignore[assignment]
    subprocess.run = _deny  # type: ignore[assignment]
    subprocess.call = _deny  # type: ignore[assignment]
    subprocess.check_call = _deny  # type: ignore[assignment]
    subprocess.check_output = _deny  # type: ignore[assignment]
    os.system = _deny  # type: ignore[assignment]
    os.popen = _deny  # type: ignore[assignment]
    _SHELL_GUARD_INSTALLED = True


def _serialize_result_item(item: Any) -> dict[str, Any]:
    if isinstance(item, MessageEventResult):
        return {"parts": item.to_parts(), "text": item.get_plain_text()}
    if isinstance(item, MessageChain):
        parts = item.to_parts()
        text = "".join(p.get("text", "") for p in parts if p.get("kind") == "text")
        return {"parts": parts, "text": text}
    if isinstance(item, str):
        return {"parts": [{"kind": "text", "text": item}], "text": item}
    if isinstance(item, dict) and "parts" in item:
        return item
    text = json.dumps(item, ensure_ascii=False) if not isinstance(item, (int, float, bool)) else str(item)
    return {"parts": [{"kind": "text", "text": text}], "text": text}


async def _collect_handler_output(result: Any) -> list[dict[str, Any]]:
    collected: list[dict[str, Any]] = []
    if inspect.isasyncgen(result):
        async for item in result:
            if item is not None:
                collected.append(_serialize_result_item(item))
    elif inspect.isgenerator(result):
        for item in result:
            if item is not None:
                collected.append(_serialize_result_item(item))
    elif inspect.isawaitable(result):
        awaited = await result
        if inspect.isasyncgen(awaited):
            async for item in awaited:
                if item is not None:
                    collected.append(_serialize_result_item(item))
        elif inspect.isgenerator(awaited):
            for item in awaited:
                if item is not None:
                    collected.append(_serialize_result_item(item))
        elif awaited is not None:
            collected.append(_serialize_result_item(awaited))
    elif result is not None:
        collected.append(_serialize_result_item(result))
    return collected


class AstrBotRunner:
    def __init__(self, plugin_dir: Path, default_timeout_ms: int = 1000) -> None:
        self.plugin_dir = plugin_dir.resolve()
        self.default_timeout_ms = max(50, int(default_timeout_ms))
        self._write_lock = threading.Lock()
        self._rpc_seq = 1
        self._pending_core: dict[int, tuple[asyncio.AbstractEventLoop, asyncio.Future[Any]]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None

        self.initialized = False
        self.started = False
        self.config = AstrBotConfig({})
        self.context: Context | None = None
        self.instance: Star | None = None
        self.features: list[str] = []
        self.commands: dict[str, dict[str, Any]] = {}
        self.tools: dict[str, dict[str, Any]] = {}
        self.regex_handlers: list[dict[str, Any]] = []
        self.message_handlers: list[dict[str, Any]] = []
        self.action_timeout_ms = self.default_timeout_ms

    def _send_json(self, obj: dict[str, Any]) -> None:
        line = json.dumps(obj, ensure_ascii=False)
        with self._write_lock:
            _REAL_STDOUT.write(line + "\n")
            _REAL_STDOUT.flush()

    def _emit_event(self, envelope: dict[str, Any]) -> None:
        self._send_json({"jsonrpc": "2.0", "method": "event.emit", "params": envelope})

    async def _call_core_secret(self, name: str) -> str | None:
        assert self._loop is not None
        req_id = self._rpc_seq
        self._rpc_seq += 1
        fut: asyncio.Future[Any] = self._loop.create_future()
        self._pending_core[req_id] = (self._loop, fut)
        self._send_json(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "secrets.get",
                "params": {"name": name},
            }
        )
        try:
            resp = await asyncio.wait_for(fut, timeout=2.5)
        except asyncio.TimeoutError as exc:
            self._pending_core.pop(req_id, None)
            raise SecretDeniedError(f'secret "{name}" request timed out') from exc
        if isinstance(resp, dict) and "error" in resp:
            err = resp["error"]
            msg = err.get("message", "secret_denied") if isinstance(err, dict) else str(err)
            raise SecretDeniedError(msg)
        result = resp.get("result") if isinstance(resp, dict) else None
        if isinstance(result, dict):
            val = result.get("value")
            return None if val is None else str(val)
        return None

    def _load_plugin(self, config_dict: dict[str, Any]) -> list[str]:
        main_py = self.plugin_dir / "main.py"
        if not main_py.exists():
            raise FileNotFoundError(f"main.py not found in {self.plugin_dir}")

        if str(self.plugin_dir) not in sys.path:
            sys.path.insert(0, str(self.plugin_dir))

        spec = importlib.util.spec_from_file_location("astrbot_loaded_plugin", str(main_py))
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Unable to load plugin spec from {main_py}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        star_cls: type[Star] | None = None
        for _name, obj in vars(module).items():
            if inspect.isclass(obj) and issubclass(obj, Star) and obj is not Star:
                star_cls = obj
                break
        if star_cls is None:
            raise RuntimeError(f"No Star subclass found in {main_py}")

        self.config = AstrBotConfig(config_dict)
        if "actionTimeoutMs" in config_dict:
            try:
                self.action_timeout_ms = max(50, int(config_dict["actionTimeoutMs"]))
            except (TypeError, ValueError):
                pass

        self.context = Context(
            config=self.config,
            secret_getter=self._call_core_secret,
            event_emitter=self._emit_event,
        )
        # Try Star(context, config); fall back to Star(context) for legacy plugins.
        init_sig = inspect.signature(star_cls.__init__)
        if len(init_sig.parameters) >= 3 or any(
            p.kind == inspect.Parameter.VAR_POSITIONAL for p in init_sig.parameters.values()
        ):
            self.instance = star_cls(self.context, self.config)
        else:
            self.instance = star_cls(self.context)

        self.commands.clear()
        self.tools.clear()
        self.regex_handlers.clear()
        self.message_handlers.clear()
        features: list[str] = []

        for attr_name in dir(self.instance):
            if attr_name.startswith("__"):
                continue
            attr = getattr(self.instance, attr_name, None)
            metas = getattr(attr, "_astrbot_handlers", None)
            if not metas:
                continue
            for meta in metas:
                kind = meta.get("kind")
                if kind == "command":
                    cmd = str(meta["command"]).lstrip("/")
                    entry = {"command": cmd, "fn": attr, "aliases": meta.get("aliases", [])}
                    self.commands[cmd.lower()] = entry
                    self.commands[_slug(cmd, "cmd")] = entry
                    for alias in entry["aliases"]:
                        clean_alias = str(alias).lstrip("/")
                        self.commands[clean_alias.lower()] = entry
                        self.commands[_slug(clean_alias, "cmd")] = entry
                    fid = f"command.{_slug(cmd, 'cmd')}"
                    if fid not in features:
                        features.append(fid)
                elif kind == "llm_tool":
                    tname = str(meta["name"])
                    self.tools[tname] = {"name": tname, "fn": attr, "meta": meta}
                    self.tools[_slug(tname, "tool")] = {"name": tname, "fn": attr, "meta": meta}
                    fid = f"tool.{_slug(tname, 'tool')}"
                    if fid not in features:
                        features.append(fid)
                elif kind == "regex":
                    self.regex_handlers.append(
                        {"pattern": re.compile(str(meta["pattern"])), "fn": attr}
                    )
                elif kind == "event_message_type":
                    self.message_handlers.append(
                        {"event_type": str(meta.get("event_type", "all")), "fn": attr}
                    )

        if self.commands or self.regex_handlers or self.message_handlers:
            for fid in ("astrbot.message.handle", "astrbot.events"):
                if fid not in features:
                    features.append(fid)

        # Install defense-in-depth shell guard after module import.
        _install_shell_guard()
        self.features = features
        return features

    async def _invoke_with_timeout(self, coro_factory: Any, timeout_ms: int | None = None) -> Any:
        limit = max(50, int(timeout_ms if timeout_ms is not None else self.action_timeout_ms))
        return await asyncio.wait_for(coro_factory(), timeout=limit / 1000.0)

    async def _run_command(
        self,
        cmd_key: str,
        event: AstrMessageEvent,
        timeout_ms: int | None = None,
    ) -> dict[str, Any]:
        entry = self.commands.get(cmd_key.lower())
        if not entry:
            return {"status": "rejected", "errorCode": "unknown_command", "error": f"unknown command: {cmd_key}"}

        async def _exec() -> list[dict[str, Any]]:
            return await _collect_handler_output(entry["fn"](event))

        replies = await self._invoke_with_timeout(_exec, timeout_ms)
        return {
            "status": "succeeded",
            "data": {
                "handled": True,
                "command": entry["command"],
                "replies": replies,
            },
        }

    async def _run_tool(
        self,
        tool_key: str,
        args: dict[str, Any],
        timeout_ms: int | None = None,
    ) -> dict[str, Any]:
        entry = self.tools.get(tool_key)
        if not entry:
            return {"status": "rejected", "errorCode": "unknown_tool", "error": f"unknown tool: {tool_key}"}

        fn = entry["fn"]
        sig = inspect.signature(fn)
        call_kwargs: dict[str, Any] = {}
        dummy_event = AstrMessageEvent(message_str="")
        if "event" in sig.parameters:
            call_kwargs["event"] = dummy_event
        for p_name, p in sig.parameters.items():
            if p_name == "event":
                continue
            if p_name in args:
                call_kwargs[p_name] = args[p_name]
            elif p.kind == inspect.Parameter.VAR_KEYWORD:
                call_kwargs.update(args)

        async def _exec() -> list[dict[str, Any]]:
            return await _collect_handler_output(fn(**call_kwargs))

        outputs = await self._invoke_with_timeout(_exec, timeout_ms)
        text = outputs[0]["text"] if outputs else ""
        return {
            "status": "succeeded",
            "data": {
                "tool": entry["name"],
                "output": text,
                "outputs": outputs,
            },
        }

    async def _handle_message(
        self,
        raw_envelope: dict[str, Any],
        timeout_ms: int | None = None,
    ) -> dict[str, Any]:
        event = AstrMessageEvent(raw_envelope)
        text = event.get_message_str().strip()
        if text.startswith("/"):
            cmd_token = text[1:].split(None, 1)[0].lower()
            if cmd_token in self.commands:
                return await self._run_command(cmd_token, event, timeout_ms)

        replies: list[dict[str, Any]] = []
        matched = False
        for entry in self.regex_handlers:
            if entry["pattern"].search(text):
                matched = True
                out = await self._invoke_with_timeout(
                    lambda e=entry: _collect_handler_output(e["fn"](event)),
                    timeout_ms,
                )
                replies.extend(out)
                if event.is_stopped():
                    break

        if not event.is_stopped():
            for entry in self.message_handlers:
                evt_type = entry["event_type"].lower()
                if evt_type in ("all", "eventmessagetype.all") or evt_type in event.conversation_id.lower():
                    matched = True
                    out = await self._invoke_with_timeout(
                        lambda e=entry: _collect_handler_output(e["fn"](event)),
                        timeout_ms,
                    )
                    replies.extend(out)
                    if event.is_stopped():
                        break

        return {
            "status": "succeeded",
            "data": {
                "handled": bool(event.is_stopped() or (matched and len(replies) > 0)),
                "replies": replies,
            },
        }

    async def handle_request(self, msg: dict[str, Any]) -> None:
        req_id = msg.get("id")
        method = msg.get("method")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        if method == "initialize":
            cfg = params.get("config") if isinstance(params.get("config"), dict) else {}
            try:
                features = self._load_plugin(cfg)
                self.initialized = True
                res = {"features": features, "health": "ok"}
                if req_id is not None:
                    self._send_json({"jsonrpc": "2.0", "id": req_id, "result": res})
            except Exception as exc:
                _log(f"initialize failed: {exc}")
                if req_id is not None:
                    self._send_json(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "error": {"code": ERR_INTERNAL, "message": str(exc)},
                        }
                    )
            return

        if not self.initialized or self.instance is None:
            if req_id is not None:
                self._send_json(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": ERR_NOT_INITIALIZED, "message": "not_initialized"},
                    }
                )
            return

        if method == "start":
            self.started = True
            if req_id is not None:
                self._send_json({"jsonrpc": "2.0", "id": req_id, "result": {"started": True}})
            return

        if method == "stop":
            self.started = False
            try:
                await _collect_handler_output(self.instance.terminate())
            except Exception as exc:
                _log(f"terminate error: {exc}")
            if req_id is not None:
                self._send_json({"jsonrpc": "2.0", "id": req_id, "result": {"stopped": True}})
            return

        if method == "health":
            status = "ok"
            detail = (
                f"running (commands={len({v['command'] for v in self.commands.values()})}, "
                f"tools={len({v['name'] for v in self.tools.values()})})"
                if self.started
                else "initialized"
            )
            if req_id is not None:
                self._send_json(
                    {"jsonrpc": "2.0", "id": req_id, "result": {"status": status, "detail": detail}}
                )
            return

        if method == "onConfigChanged":
            cfg = params.get("config") if isinstance(params.get("config"), dict) else {}
            self.config.clear()
            self.config.update(cfg)
            if "actionTimeoutMs" in cfg:
                try:
                    self.action_timeout_ms = max(50, int(cfg["actionTimeoutMs"]))
                except (TypeError, ValueError):
                    pass
            if req_id is not None:
                self._send_json(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {"applied": True, "restartRequired": False},
                    }
                )
            return

        if method == "context.get":
            feature = str(params.get("feature") or "")
            text = ""
            if hasattr(self.instance, "get_context") and callable(getattr(self.instance, "get_context")):
                try:
                    out = await _collect_handler_output(
                        getattr(self.instance, "get_context")(params.get("conversationId", ""))
                    )
                    text = out[0]["text"] if out else ""
                except Exception as exc:
                    _log(f"get_context failed: {exc}")
            if req_id is not None:
                self._send_json(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {"feature": feature, "text": text, "ttlMs": 30000},
                    }
                )
            return

        if method == "action.execute":
            started = time.monotonic()
            action = str(params.get("action") or params.get("feature") or "")
            action_params = params.get("params") if isinstance(params.get("params"), dict) else {}
            timeout_ms = action_params.get("timeoutMs")
            try:
                if action == "astrbot.message.handle":
                    raw_env = action_params.get("event") if isinstance(action_params.get("event"), dict) else {}
                    res = await self._handle_message(raw_env, timeout_ms)
                elif action.startswith("command."):
                    cmd_name = action[len("command.") :]
                    raw_env = action_params.get("event") if isinstance(action_params.get("event"), dict) else None
                    if raw_env is None:
                        text = str(action_params.get("text") or f"/{cmd_name}")
                        raw_env = {
                            "eventId": "evt_direct",
                            "type": "channel.message.received",
                            "source": "astrbot.direct",
                            "payload": {
                                "channelId": "direct",
                                "conversationId": "direct",
                                "sender": {"id": "user", "displayName": "User", "isSelf": False},
                                "parts": [{"kind": "text", "text": text}],
                            },
                        }
                    res = await self._run_command(cmd_name, AstrMessageEvent(raw_env), timeout_ms)
                elif action.startswith("tool."):
                    tool_key = action[len("tool.") :]
                    res = await self._run_tool(tool_key, action_params, timeout_ms)
                else:
                    res = {"status": "rejected", "errorCode": "unsupported_action", "error": f"unsupported_action: {action}"}
            except asyncio.TimeoutError:
                limit = int(timeout_ms if timeout_ms is not None else self.action_timeout_ms)
                res = {
                    "status": "failed",
                    "errorCode": "timeout",
                    "error": f'action "{action}" timed out after {limit}ms',
                }
            except SecretDeniedError as exc:
                res = {"status": "rejected", "errorCode": "secret_denied", "error": str(exc)}
            except PermissionError as exc:
                res = {"status": "rejected", "errorCode": "permission_denied", "error": str(exc)}
            except Exception as exc:
                res = {"status": "failed", "errorCode": "plugin_error", "error": str(exc)}

            res["durationMs"] = int((time.monotonic() - started) * 1000)
            if req_id is not None:
                self._send_json({"jsonrpc": "2.0", "id": req_id, "result": res})
            return

        if req_id is not None:
            self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": ERR_METHOD_NOT_FOUND, "message": f"unknown_method: {method}"},
                }
            )

    def dispatch_stdin_line(self, line: str) -> None:
        trimmed = line.strip()
        if not trimmed:
            return
        try:
            msg = json.loads(trimmed)
        except json.JSONDecodeError:
            self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": ERR_PARSE, "message": "parse_error"},
                }
            )
            return

        if not isinstance(msg, dict):
            return

        # Response to a plugin -> core RPC request (e.g. secrets.get): resolve immediately!
        if (
            "method" not in msg
            and isinstance(msg.get("id"), int)
            and ("result" in msg or "error" in msg)
        ):
            entry = self._pending_core.pop(msg["id"], None)
            if entry is not None:
                loop, fut = entry
                if not fut.done():
                    loop.call_soon_threadsafe(fut.set_result, msg)
            return

        if "method" in msg and self._loop is not None:
            self._loop.call_soon_threadsafe(
                lambda m=msg: asyncio.create_task(self.handle_request(m))
            )

    async def serve(self) -> None:
        self._loop = asyncio.get_running_loop()
        done_event = asyncio.Event()

        def _reader() -> None:
            try:
                for line in sys.stdin:
                    self.dispatch_stdin_line(line)
            finally:
                if self._loop is not None:
                    self._loop.call_soon_threadsafe(done_event.set)

        thread = threading.Thread(target=_reader, daemon=True)
        thread.start()
        await done_event.wait()


def main() -> None:
    parser = argparse.ArgumentParser(description="CompanionBot AstrBot compatibility host runner")
    parser.add_argument("--plugin-dir", required=True, help="Path to AstrBot plugin directory")
    parser.add_argument("--timeout-ms", type=int, default=1000, help="Default action timeout (ms)")
    args = parser.parse_args()

    runner = AstrBotRunner(Path(args.plugin_dir), default_timeout_ms=args.timeout_ms)
    try:
        asyncio.run(runner.serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
