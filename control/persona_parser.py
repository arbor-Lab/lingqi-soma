#!/usr/bin/env python3
"""Split a free-form persona prompt into structured card fields via the configured model API."""

from __future__ import annotations

import json
import re
import time
from urllib.parse import urlparse

import model_config
import paths as cb_paths

MAX_PROMPT_CHARS = 20000
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
CARD_KEYS = ("name", "tagline", "core", "style", "examples", "background", "rules")
BODY_KEYS = ("core", "style", "examples", "background", "rules")

SYSTEM_PROMPT = """你是一个极其克制的文本结构分拣器，负责把用户提交的整段人物设定/提示词原封不动地分拣到指定 JSON 栏位中。

必须严格输出合法 JSON 对象，且只包含这 7 个字符串键：
{
  "name": "",
  "tagline": "",
  "core": "",
  "style": "",
  "examples": "",
  "background": "",
  "rules": ""
}

各栏位职责：
- name：角色名字（仅在原文明确写出时提取；没写则留空 ""）。
- tagline：卡片列表用的一句话简介（≤30字；仅根据原文已有事实极简提炼，绝不虚构新设定；原文太短无法提炼可留空 ""）。
- core：核心身份、性格底色、职业/身份处境、待人态度与内心逻辑。
- style：说话方式、句长、标点、语气词、语言习惯、日常作息与真人感表现。
- examples：原文中明确给出的真实对话例句或典型口吻短句（每行一条，去掉多余引号和列表符号；若原文没有给出具体例句，严格留空 ""）。
- background：她与对方（用户）的关系定位、称呼与自称、认识经过、共同经历或特定人物关系背景。
- rules：明确禁忌、雷点、边界条件、记忆原则、不可编造的红线或其他补充要求。

绝对铁律（违反即失败）：
1. 【严格无损】core / style / examples / background / rules 五栏必须逐字保留原文句子与表述！你可以剥离纯结构性的空标题（如 "## 说话风格"、"【雷点】"），但不能丢失任何正文信息。
2. 【禁止画蛇添足】绝对不要扩写、润色、改写人称、脑补原文没写的设定，绝对不要擅自添加"你不是AI/不要扮演/以下是设定"之类的套话！
3. 【宁缺毋滥】原文没有提到的栏位，必须严格输出空字符串 ""。
4. 【仅输出 JSON】不要输出任何解释文字、前缀或后缀。"""


class PersonaParseError(RuntimeError):
    """Error raised when persona prompt parsing fails."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _is_local_endpoint(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host in LOCAL_HOSTS


def _extract_reply_text(kind: str, body) -> str:
    if model_config.uses_messages(kind):
        parts = body.get("content") if isinstance(body, dict) else None
        if not isinstance(parts, list):
            return ""
        texts = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            ptype = part.get("type")
            if ptype and ptype != "text":
                continue
            if part.get("text"):
                texts.append(str(part["text"]))
        return "".join(texts).strip()
    try:
        content = body["choices"][0]["message"].get("content")
        return str(content or "").strip()
    except (TypeError, KeyError, IndexError, AttributeError):
        return ""


def _extract_json_object(text: str) -> dict:
    cleaned = str(text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
        cleaned = cleaned.strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start >= 0 and end > start:
        try:
            parsed = json.loads(cleaned[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except ValueError:
            pass
    raise PersonaParseError("模型返回格式不是合法 JSON，请重试或手动复制编辑", status=502)


def _normalize_value(key: str, value) -> str:
    if value is None:
        return ""
    if key == "examples" and isinstance(value, list):
        lines = [str(item or "").strip() for item in value]
        text = "\n".join(line for line in lines if line)
    elif isinstance(value, list):
        text = "\n".join(str(item or "").strip() for item in value if str(item or "").strip())
    elif isinstance(value, dict):
        text = json.dumps(value, ensure_ascii=False)
    else:
        text = str(value)
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if key == "name":
        return text[:40].strip()
    if key == "tagline":
        return text[:80].strip()
    return text


def _compact_len(text: str) -> int:
    return len(re.sub(r"\s+", "", str(text or "")))


def _build_warnings(raw_text: str, fields: dict[str, str]) -> tuple[list[str], dict]:
    raw_chars = _compact_len(raw_text)
    parsed_chars = sum(_compact_len(fields[k]) for k in BODY_KEYS)
    ratio = (parsed_chars / raw_chars) if raw_chars > 0 else 1.0
    warnings: list[str] = []
    if ratio < 0.72:
        pct = max(1, round((1.0 - ratio) * 100))
        warnings.append(f"划分后正文比原文少了约 {pct}%，可能有段落遗漏，建议对照原文核对")
    elif ratio > 1.25:
        pct = max(1, round((ratio - 1.0) * 100))
        warnings.append(f"划分后正文比原文多了约 {pct}%，模型可能有所扩写，建议对照原文删减")
    if not fields["name"]:
        warnings.append("原文中未识别到角色名字，请手动填写")
    if not fields["core"]:
        warnings.append("核心身份与性格栏为空，保存前请核对补充")
    stats = {"rawChars": raw_chars, "parsedChars": parsed_chars, "ratio": round(ratio, 3)}
    return warnings, stats


def parse_persona_prompt(raw_text: str, layout: cb_paths.Layout, requester=None) -> dict:
    """Call the currently configured model API to split a persona prompt without embellishing it."""
    if not isinstance(raw_text, str):
        raise PersonaParseError("提交的提示词必须是文本", status=400)
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise PersonaParseError("请先粘贴或输入需要划分的人格提示词", status=400)
    if len(text) > MAX_PROMPT_CHARS:
        raise PersonaParseError(f"提示词长度不能超过 {MAX_PROMPT_CHARS} 字", status=400)

    model = model_config.load(layout)
    if not model:
        raise PersonaParseError("尚未配置模型接口，请先在「模型设置」中配置模型后再使用智能划分", status=400)

    kind = model["kind"]
    base = model_config.endpoint(kind, model.get("baseUrl"))
    key = model_config.api_key(layout)
    if not key and not _is_local_endpoint(base):
        raise PersonaParseError("尚未填写模型 API Key，请先在「模型设置」中填写后再试", status=400)

    headers = model_config._auth(kind, key) if key else (
        {"anthropic-version": model_config.ANTHROPIC_VERSION} if model_config.uses_messages(kind) else {}
    )
    user_prompt = f"请把下面这段原始人格提示词按要求严格无损分拣为 JSON：\n\n<<<PROMPT\n{text}\nPROMPT>>>"
    max_tokens = min(8192, max(2048, len(text) * 2 + 512))

    if model_config.uses_messages(kind):
        url = f"{base}/v1/messages"
        payload = {
            "model": model["model"],
            "max_tokens": max_tokens,
            "temperature": 0.1,
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": user_prompt}],
        }
    else:
        url = f"{base}/chat/completions"
        payload = {
            "model": model["model"],
            "max_tokens": max_tokens,
            "temperature": 0.1,
            "stream": False,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
        }

    req_fn = requester or model_config._request
    started = time.time()
    status, body, error = req_fn("POST", url, headers, payload, timeout=90)
    latency_ms = int((time.time() - started) * 1000)

    if status != 200:
        if status in (401, 403):
            raise PersonaParseError("模型 API Key 不对或没有权限（" + (error or f"HTTP {status}") + "）", status=502)
        if status == 404:
            raise PersonaParseError("模型接口地址或模型名不对（" + (error or "404") + "）", status=502)
        if status == 0:
            raise PersonaParseError("连不上模型接口地址：" + (error or "网络错误"), status=502)
        raise PersonaParseError("调用模型划分失败：" + (error or f"HTTP {status}"), status=502)

    reply_text = _extract_reply_text(kind, body)
    if not reply_text:
        raise PersonaParseError("模型未返回有效文本内容，请重试", status=502)

    parsed_obj = _extract_json_object(reply_text)
    fields = {k: _normalize_value(k, parsed_obj.get(k)) for k in CARD_KEYS}
    if not any(fields[k] for k in BODY_KEYS):
        raise PersonaParseError("模型未能从原文中分拣出有效正文内容，请重试或手动编辑", status=502)

    warnings, stats = _build_warnings(text, fields)
    return {
        "fields": fields,
        "model": f"{kind}/{model['model']}",
        "latencyMs": latency_ms,
        "warnings": warnings,
        "stats": stats,
    }
