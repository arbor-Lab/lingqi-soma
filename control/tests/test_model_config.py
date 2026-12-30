#!/usr/bin/env python3
"""Tests for control/model_config.py and its overlay pieces in dsh_patch.py (local HTTP only)."""

import json
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "control"))

import dsh_patch  # noqa: E402
import model_config as mc  # noqa: E402
import paths  # noqa: E402

GOOD_KEY = "sk-test-0123456789"


class FakeApi:
    """A small endpoint standing in for the three kinds: lists models, answers, rejects the wrong key.

    ``style`` picks the reply shape: "data" / "models" are Chat Completions list styles, "messages"
    makes POST answer in the Messages protocol (what DeepSeek's and Anthropic's adapters speak).
    """

    def __init__(self, style="data"):
        self.style = style
        self.requests = []
        api = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, payload):
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def heads(self):  # header names are case-insensitive, so they are recorded in lower case
                return {name.lower(): value for name, value in self.headers.items()}

            def authorized(self):
                expected = f"Bearer {GOOD_KEY}" if api.style != "messages" else GOOD_KEY  # x-api-key carries a Messages key
                given = self.headers.get("Authorization" if api.style != "messages" else "x-api-key")
                if given != expected:
                    self.reply(401, {"error": {"message": "Invalid API key"}})
                    return False
                return True

            def do_GET(self):
                api.requests.append(("GET", self.path, self.heads()))
                if not self.authorized():
                    return
                if api.style == "data":
                    self.reply(200, {"object": "list", "data": [{"id": "m-b"}, {"id": "m-a"}]})
                elif api.style == "models":
                    self.reply(200, {"models": {"m-a": {"name": "A"}, "m-b": {}}})
                else:
                    self.reply(200, {"object": "list", "data": [{"id": "m-a", "object": "model"}]})

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                api.requests.append(("POST", self.path, payload, self.heads()))
                if not self.authorized():
                    return
                if payload.get("model") == "missing-model":
                    self.reply(404, {"error": {"message": "Model not found"}})
                    return
                if api.style == "messages":
                    self.reply(200, {"id": "msg_1", "type": "message", "role": "assistant", "content": [{"type": "text", "text": "收到"}]})
                    return
                self.reply(200, {"choices": [{"message": {"role": "assistant", "content": "收到"}}]})

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.url = self.origin + "/v1"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


class ValidationTests(unittest.TestCase):
    def test_full_choice_round_trips_and_the_key_stays_out_of_view(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = paths.Layout(tmp, {})
            model = mc.validate({"kind": "deepseek", "model": "deepseek-flash", "reasoningEffort": "off", "apiKey": "ignored"})
            mc.save(layout, model, new_key="  " + GOOD_KEY + " ")
            self.assertEqual(mc.load(layout), {"kind": "deepseek", "model": "deepseek-flash", "reasoningEffort": "off"})
            self.assertEqual(mc.api_key(layout), GOOD_KEY)
            self.assertEqual(mc.key_env(layout), {mc.KEY_ENV: GOOD_KEY})
            shown = json.dumps(mc.view(layout), ensure_ascii=False)
            self.assertTrue(mc.view(layout)["keySet"])
            self.assertNotIn(GOOD_KEY, shown)
            self.assertNotIn(GOOD_KEY, Path(tmp, "model.json").read_text("utf-8"))
            # a later save without a key keeps the stored one; clear_key removes it
            mc.save(layout, mc.validate({"kind": "deepseek", "model": "deepseek-chat"}))
            self.assertEqual(mc.api_key(layout), GOOD_KEY)
            mc.save(layout, mc.validate({"kind": "deepseek", "model": "deepseek-chat"}), clear_key=True)
            self.assertEqual(mc.key_env(layout), {})

    def test_default_endpoint_is_not_stored_and_invalid_input_is_named(self):
        model = mc.validate({"kind": "openai-compatible", "model": "g", "baseUrl": "https://api.openai.com/v1/"})
        self.assertNotIn("baseUrl", model)
        self.assertEqual(mc.endpoint("openai-compatible", model.get("baseUrl")), "https://api.openai.com/v1")
        for bad in ({}, {"kind": "nope", "model": "x"}, {"kind": "deepseek"}, {"kind": "deepseek", "model": "a b"},
                    {"kind": "deepseek", "model": "m", "baseUrl": "api.deepseek.com"},
                    {"kind": "deepseek", "model": "m", "reasoningEffort": "ultra"},
                    {"kind": "deepseek", "model": "m", "reasoningEffort": "medium"},  # DSH's DeepSeek adapter takes off/low/high/max only
                    {"kind": "openai-compatible", "model": "m", "reasoningEffort": "max"},
                    {"kind": "openai-compatible", "model": "m", "contextWindow": "big"}):
            with self.subTest(bad=bad), self.assertRaises(mc.ModelConfigError):
                mc.validate(bad)
        self.assertEqual(mc.validate({"kind": "deepseek", "model": "m", "reasoningEffort": "max"})["reasoningEffort"], "max")

    def test_nothing_configured(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = paths.Layout(tmp, {})
            self.assertIsNone(mc.load(layout))
            self.assertFalse(mc.view(layout)["configured"])
            self.assertEqual(mc.dsh_entries(None, layout), [])


class OverlayTests(unittest.TestCase):
    def test_deepseek_uses_the_api_key_adapter_and_the_default_model(self):
        layout = paths.Layout(".", {})
        patches = mc.dsh_entries({"kind": "deepseek", "model": "deepseek-v4-pro", "reasoningEffort": "low"}, layout)
        self.assertEqual(patches[0]["id"], "agent-default-model")
        self.assertEqual(patches[0]["config"], {"provider": "deepseek-official", "model": "deepseek-v4-pro", "reasoningEffort": "low"})
        # A replacement, not an insert: DSH's base already defines this entry (reading DEEPSEEK_API_KEY).
        self.assertEqual(patches[1], {"id": "llm-deepseek", "name": "@deepseek-ai/dsh-llm-deepseek-api-key",
                                      "config": {"apiKeyEnv": mc.KEY_ENV, "reasoningEffort": "low"}})

    def test_deepseek_custom_endpoint_carries_window_and_output_limit(self):
        patches = mc.dsh_entries({"kind": "deepseek", "model": "relay-ds", "baseUrl": "http://127.0.0.1:8000", "contextWindow": 65536, "maxTokens": 8192},
                                 paths.Layout(".", {}))
        self.assertEqual(patches[1]["config"], {
            "apiKeyEnv": mc.KEY_ENV,
            "baseURL": "http://127.0.0.1:8000",
            "models": [{"id": "relay-ds", "name": "relay-ds", "contextWindow": 65536}],
            "maxTokens": 8192,
        })

    def test_custom_gateway_declares_protocol_endpoint_and_model(self):
        layout = paths.Layout(".", {})
        model = {"kind": "openai-compatible", "model": "relay-x", "baseUrl": "http://127.0.0.1:8000/v1", "contextWindow": 32768, "maxTokens": 4096}
        patches = mc.dsh_entries(model, layout)
        route = patches[1]["config"]["providers"]["companion"]
        self.assertEqual(route["api"], "openai-completions")
        self.assertEqual(route["baseURL"], "http://127.0.0.1:8000/v1")
        self.assertEqual(route["models"], [{"id": "relay-x", "name": "relay-x", "contextWindow": 32768}])
        self.assertEqual(route["defaultMaxTokens"], 4096)
        self.assertEqual(patches[0]["config"]["provider"], "companion")

    def test_anthropic_takes_the_catalogue_defaults(self):
        patches = mc.dsh_entries({"kind": "anthropic", "model": "claude-sonnet-4-5"}, paths.Layout(".", {}))
        self.assertEqual(patches[1], {"id": "llm-pi-ai", "name": "@deepseek-ai/dsh-llm-pi-ai",
                                      "config": {"providers": {"anthropic": {"apiKeyEnv": mc.KEY_ENV}}}})

    def test_overlay_and_the_check_helpers(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = paths.Layout(tmp, {}, data=tmp)
            self.assertEqual(dsh_patch.build_overlay(tmp, {}, layout), [])
            mc.save(layout, mc.validate({"kind": "deepseek", "model": "deepseek-flash"}), new_key=GOOD_KEY)
            overlay = dsh_patch.build_overlay(tmp, {"node": "node", "gameDir": tmp}, layout)
            self.assertEqual([p.get("id") for p in dsh_patch.overlay_replacements(overlay)], ["agent-default-model", "llm-deepseek"])
            self.assertEqual(dsh_patch.overlay_entries(overlay), [])  # nothing to append: DSH's base has both entries
            self.assertNotIn(GOOD_KEY, json.dumps(overlay))
            composed = "x\n- id: agent-default-model\n  name: '@deepseek-ai/dsh-agent-default-model'\n  config:\n    provider: deepseek-official\n    model: deepseek-flash\n- id: other\n  config:\n    provider: deepseek-account\n"
            block = dsh_patch._yaml_block(composed, "agent-default-model")
            self.assertIn("deepseek-official", block)
            self.assertNotIn("deepseek-account", block)
            self.assertEqual(dsh_patch._leaf_values({"a": "x", "b": {"c": 3}, "d": ["y"]}), ["x", "3", "y"])


class EndpointTests(unittest.TestCase):
    def test_list_and_probe_against_a_local_endpoint(self):
        for style in ("data", "models"):
            with self.subTest(style=style), FakeApi(style) as api:
                names, error = mc.list_models("openai-compatible", api.url + "/", GOOD_KEY)
                self.assertEqual((names, error), (["m-a", "m-b"], ""))
                result = mc.probe("openai-compatible", api.url, GOOD_KEY, "m-a")
                self.assertTrue(result["ok"], result)
                self.assertEqual(result["reply"], "收到")
                self.assertEqual(api.requests[-1][2]["model"], "m-a")
                self.assertEqual(api.requests[0][1], "/v1/models")

    def test_messages_kinds_use_the_request_the_host_sends(self):
        """DeepSeek's and Anthropic's adapters post to <origin>/v1/messages with the key in x-api-key."""
        with FakeApi("messages") as api:
            names, error = mc.list_models("deepseek", api.origin, GOOD_KEY)
            self.assertEqual((names, error), (["m-a"], ""))
            self.assertEqual(api.requests[0][1], "/models")
            result = mc.probe("deepseek", api.origin, GOOD_KEY, "m-a")
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["reply"], "收到")
            method, path, payload, headers = api.requests[-1]
            self.assertEqual((method, path), ("POST", "/v1/messages"))
            self.assertEqual((headers.get("x-api-key"), headers.get("Authorization")), (GOOD_KEY, None))
            self.assertNotIn("stream", payload)
            self.assertTrue(mc.probe("anthropic", api.origin, GOOD_KEY, "m-a")["ok"])
            self.assertTrue(mc.probe("deepseek", api.origin, "sk-wrong", "m-a")["error"].startswith("API Key"))

    def test_wrong_key_and_unknown_model_are_explained(self):
        with FakeApi() as api:
            names, error = mc.list_models("openai-compatible", api.url, "sk-wrong")
            self.assertEqual(names, [])
            self.assertIn("Invalid API key", error)
            wrong = mc.probe("openai-compatible", api.url, "sk-wrong", "m-a")
            self.assertTrue(wrong["error"].startswith("API Key"))
            missing = mc.probe("openai-compatible", api.url, GOOD_KEY, "missing-model")
            self.assertTrue(missing["error"].startswith("接口地址或模型名不对"))
            unreachable = mc.probe("openai-compatible", "http://127.0.0.1:9/v1", GOOD_KEY, "m-a")
            self.assertTrue(unreachable["error"].startswith("连不上"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
