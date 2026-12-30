#!/usr/bin/env python3
"""Tests for API-driven persona prompt parsing and server routing."""

from __future__ import annotations

import http.client
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

CONTROL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROL))

import model_config  # noqa: E402
import paths as cb_paths  # noqa: E402
import persona_parser  # noqa: E402
import server  # noqa: E402


class PersonaParserUnitTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.layout = cb_paths.Layout(self.root, data=self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_requires_configured_model_and_key_without_local_fallback(self):
        with self.assertRaises(persona_parser.PersonaParseError) as ctx:
            persona_parser.parse_persona_prompt("我是林晚，安静温柔。", self.layout)
        self.assertEqual(ctx.exception.status, 400)
        self.assertIn("尚未配置模型接口", str(ctx.exception))

        model_config.save(self.layout, {"kind": "deepseek", "model": "deepseek-chat"})
        with self.assertRaises(persona_parser.PersonaParseError) as ctx2:
            persona_parser.parse_persona_prompt("我是林晚，安静温柔。", self.layout)
        self.assertEqual(ctx2.exception.status, 400)
        self.assertIn("API Key", str(ctx2.exception))

    def test_rejects_empty_or_non_string_prompt(self):
        with self.assertRaises(persona_parser.PersonaParseError):
            persona_parser.parse_persona_prompt("   ", self.layout)
        with self.assertRaises(persona_parser.PersonaParseError):
            persona_parser.parse_persona_prompt(123, self.layout)

    def test_parses_deepseek_messages_with_thinking_block(self):
        model_config.save(
            self.layout,
            {"kind": "deepseek", "model": "deepseek-reasoner"},
            new_key="sk-test-123",
        )
        raw_prompt = "名字叫小栖，毒舌心软。说话短句。平时会说：你又熬夜了。"
        captured = {}

        def fake_req(method, url, headers, payload, timeout=90):
            captured["url"] = url
            captured["headers"] = headers
            captured["payload"] = payload
            body = {
                "content": [
                    {"type": "thinking", "thinking": "先分析一下"},
                    {
                        "type": "text",
                        "text": json.dumps(
                            {
                                "name": "小栖",
                                "tagline": "毒舌心软",
                                "core": "名字叫小栖，毒舌心软。",
                                "style": "说话短句。",
                                "examples": "你又熬夜了。",
                                "background": "",
                                "rules": "",
                            },
                            ensure_ascii=False,
                        ),
                    },
                ]
            }
            return 200, body, ""

        res = persona_parser.parse_persona_prompt(raw_prompt, self.layout, requester=fake_req)
        self.assertTrue(captured["url"].endswith("/v1/messages"))
        self.assertEqual(captured["headers"]["x-api-key"], "sk-test-123")
        self.assertEqual(res["fields"]["name"], "小栖")
        self.assertEqual(res["fields"]["examples"], "你又熬夜了。")
        self.assertEqual(res["fields"]["background"], "")
        self.assertEqual(res["warnings"], [])

    def test_parses_openai_compatible_with_code_fence_and_array_examples(self):
        model_config.save(
            self.layout,
            {"kind": "openai-compatible", "model": "qwen2.5:14b", "baseUrl": "http://127.0.0.1:11434/v1"},
        )
        raw_prompt = "我是沈念，在图书馆兼职。平时很少主动打字，但熟了会发语音。"

        def fake_req(method, url, headers, payload, timeout=90):
            self.assertTrue(url.endswith("/chat/completions"))
            self.assertEqual(headers, {})
            content = (
                "```json\n"
                + json.dumps(
                    {
                        "name": "沈念",
                        "tagline": "图书馆兼职",
                        "core": "我是沈念，在图书馆兼职。",
                        "style": "平时很少主动打字，但熟了会发语音。",
                        "examples": ["书放回原处了", "等下下班"],
                        "background": "",
                        "rules": "",
                    },
                    ensure_ascii=False,
                )
                + "\n```"
            )
            return 200, {"choices": [{"message": {"content": content}}]}, ""

        res = persona_parser.parse_persona_prompt(raw_prompt, self.layout, requester=fake_req)
        self.assertEqual(res["fields"]["name"], "沈念")
        self.assertEqual(res["fields"]["examples"], "书放回原处了\n等下下班")
        self.assertEqual(res["model"], "openai-compatible/qwen2.5:14b")

    def test_fidelity_warnings_and_error_cases(self):
        model_config.save(self.layout, {"kind": "deepseek", "model": "deepseek-chat"}, new_key="sk-test")

        # 1. HTTP error -> 502
        with self.assertRaises(persona_parser.PersonaParseError) as err_http:
            persona_parser.parse_persona_prompt(
                "一段有效内容",
                self.layout,
                requester=lambda *a, **kw: (401, None, "bad key"),
            )
        self.assertEqual(err_http.exception.status, 502)
        self.assertIn("API Key", str(err_http.exception))

        # 2. Invalid JSON -> 502
        with self.assertRaises(persona_parser.PersonaParseError) as err_json:
            persona_parser.parse_persona_prompt(
                "一段有效内容",
                self.layout,
                requester=lambda *a, **kw: (200, {"content": [{"type": "text", "text": "not json"}]}, ""),
            )
        self.assertEqual(err_json.exception.status, 502)

        # 3. Shrink + missing name + missing core warnings
        long_input = "甲" * 100
        res_shrink = persona_parser.parse_persona_prompt(
            long_input,
            self.layout,
            requester=lambda *a, **kw: (
                200,
                {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {
                                    "name": "",
                                    "tagline": "",
                                    "core": "",
                                    "style": "甲" * 20,
                                    "examples": "",
                                    "background": "",
                                    "rules": "",
                                }
                            ),
                        }
                    ]
                },
                "",
            ),
        )
        joined = " | ".join(res_shrink["warnings"])
        self.assertIn("少了约", joined)
        self.assertIn("未识别到角色名字", joined)
        self.assertIn("核心身份与性格栏为空", joined)

        # 4. Expansion warning
        res_expand = persona_parser.parse_persona_prompt(
            "短设定",
            self.layout,
            requester=lambda *a, **kw: (
                200,
                {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {
                                    "name": "阿宁",
                                    "tagline": "",
                                    "core": "模型自己脑补了很多很多字" * 4,
                                    "style": "",
                                    "examples": "",
                                    "background": "",
                                    "rules": "",
                                },
                                ensure_ascii=False,
                            ),
                        }
                    ]
                },
                "",
            ),
        )
        self.assertTrue(any("多了约" in w for w in res_expand["warnings"]))


class PersonaParseRouteTests(unittest.TestCase):
    def test_parse_route_dispatches_before_dynamic_id_route(self):
        srv = server.Server(("127.0.0.1", 0), server.Handler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            mocked = {
                "fields": {
                    "name": "许霁宁",
                    "tagline": "大二计算机",
                    "core": "许霁宁，大二。",
                    "style": "",
                    "examples": "",
                    "background": "",
                    "rules": "",
                },
                "model": "deepseek/deepseek-chat",
                "latencyMs": 120,
                "warnings": [],
                "stats": {"rawChars": 8, "parsedChars": 7, "ratio": 0.875},
            }
            with mock.patch.object(server.persona_parser, "parse_persona_prompt", return_value=mocked) as m:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                conn.request(
                    "POST",
                    "/api/personas/parse",
                    body=json.dumps({"text": "许霁宁，大二。"}).encode("utf-8"),
                    headers={"X-Control-Token": server.TOKEN, "Content-Type": "application/json"},
                )
                resp = conn.getresponse()
                data = json.loads(resp.read().decode("utf-8"))
                conn.close()
            self.assertEqual(resp.status, 200)
            self.assertTrue(data["ok"])
            self.assertEqual(data["fields"]["name"], "许霁宁")
            m.assert_called_once()
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
