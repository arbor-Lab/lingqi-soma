#!/usr/bin/env python3
"""The model behind the companion: what the owner fills in, where it lives, how it reaches DSH.

The companion does not sign in to any account. Its model is whatever API the owner
enters in the panel, stored in the data dir as two files:

* ``model.json``    the choice: provider kind, endpoint, model id, reasoning effort;
* ``secrets.json``  the API key, under ``MODEL_API_KEY``. Never returned by the API,
                    never written to a profile or a log.

The key is handed to the DSH host as the environment variable ``COMPANIONBOT_MODEL_API_KEY``
at launch; DSH resolves it through its credential seam (``apiKeyEnv``), so it never
appears in a DSH config file either. ``dsh_entries()`` turns the choice into overlay
patches that ``dsh_patch.py`` merges into the ``--patch`` file.

Three kinds are supported, each mapped onto an adapter DSH ships:

* ``deepseek``          ``dsh-llm-deepseek-api-key``  (route ``deepseek-official``; speaks the
                        Messages protocol: ``POST <origin>/v1/messages``, key in ``x-api-key``)
* ``openai-compatible`` ``dsh-llm-pi-ai`` custom route (Chat Completions gateways, relays,
                        vLLM, Ollama, ...)
* ``anthropic``         ``dsh-llm-pi-ai`` ``anthropic`` route

What the panel sends when the owner tests a connection is the same request the host will send,
so a passing test means the companion will answer.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from pathlib import Path

import paths as cb_paths

KEY_NAME = "MODEL_API_KEY"
KEY_ENV = "COMPANIONBOT_MODEL_API_KEY"
ANTHROPIC_VERSION = "2023-06-01"
PROBE_PROMPT = "只回复两个字：收到"
#: The reasoning-effort values a generic adapter takes; DeepSeek's own adapter accepts fewer.
EFFORTS = ("off", "minimal", "low", "medium", "high")
DEEPSEEK_EFFORTS = ("off", "low", "high", "max")

#: kind -> (label, DSH route name, endpoint when the owner leaves it empty, help text)
KINDS = {
    "deepseek": {
        "label": "DeepSeek",
        "provider": "deepseek-official",
        "defaultBaseUrl": "https://api.deepseek.com",
        "help": "官方 API Key（platform.deepseek.com）。走 Messages 协议，自定义地址也要兼容该协议。",
    },
    "openai-compatible": {
        "label": "OpenAI 兼容",
        "provider": "companion",
        "defaultBaseUrl": "https://api.openai.com/v1",
        "help": "任何 Chat Completions 接口：OpenAI、Moonshot、硅基流动、中转站、vLLM、Ollama（/v1）等。地址一般以 /v1 结尾。",
    },
    "anthropic": {
        "label": "Anthropic",
        "provider": "anthropic",
        "defaultBaseUrl": "https://api.anthropic.com",
        "help": "Claude 官方 API Key（console.anthropic.com）。",
    },
}
EFFORT_LABELS = {"off": "关闭（聊天最省，推荐）", "minimal": "最低", "low": "低", "medium": "中", "high": "高", "max": "最大"}


def efforts(kind: str) -> tuple[str, ...]:
    """Reasoning-effort values DSH's adapter for this kind accepts, ``""`` (unset) aside."""
    return DEEPSEEK_EFFORTS if kind == "deepseek" else EFFORTS


def uses_messages(kind: str) -> bool:
    """Kinds whose adapter speaks the Messages protocol rather than Chat Completions."""
    return kind in ("deepseek", "anthropic")


class ModelConfigError(ValueError):
    """The owner's input cannot be used; the message is shown in the panel as is."""


# ------------------------------------------------------------------ files
def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text("utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def load(layout: cb_paths.Layout) -> dict | None:
    """The stored choice, or None before the owner has entered anything."""
    raw = _read_json(layout.path("model"))
    return validate(raw) if raw else None


def api_key(layout: cb_paths.Layout) -> str:
    return str(_read_json(layout.path("secrets")).get(KEY_NAME) or "").strip()


def key_env(layout: cb_paths.Layout) -> dict[str, str]:
    """Environment for the host process: the key, when there is one."""
    key = api_key(layout)
    return {KEY_ENV: key} if key else {}


def endpoint(kind: str, base_url) -> str:
    base = str(base_url or "").strip() or KINDS[kind]["defaultBaseUrl"]
    return base.rstrip("/")


# ------------------------------------------------------------------ validation
def validate(body: dict) -> dict:
    kind = str(body.get("kind") or "").strip()
    if kind not in KINDS:
        raise ModelConfigError("请选择接口类型")
    model = str(body.get("model") or "").strip()
    if not model or len(model) > 200 or any(ch.isspace() for ch in model):
        raise ModelConfigError("请填写模型名称（不能带空格）")
    base = str(body.get("baseUrl") or "").strip()
    if base and not str(base).lower().startswith(("http://", "https://")):
        raise ModelConfigError("接口地址必须以 http:// 或 https:// 开头")
    effort = str(body.get("reasoningEffort") or "").strip()
    if effort and effort not in efforts(kind):
        raise ModelConfigError("推理强度只能是 " + " / ".join(efforts(kind)))
    out = {"kind": kind, "model": model}
    if base and base.rstrip("/") != KINDS[kind]["defaultBaseUrl"]:
        out["baseUrl"] = base.rstrip("/")
    if effort:
        out["reasoningEffort"] = effort
    for field, low, high in (("contextWindow", 1024, 200_000_000), ("maxTokens", 16, 4_000_000)):
        value = body.get(field)
        if value in (None, "", 0):
            continue
        try:
            number = int(value)
        except (TypeError, ValueError):
            raise ModelConfigError("上下文窗口和输出上限要填整数") from None
        if not low <= number <= high:
            raise ModelConfigError(f"{field} 超出合理范围（{low}–{high}）")
        out[field] = number
    return out


def save(layout: cb_paths.Layout, model: dict, new_key: str | None = None, clear_key: bool = False) -> None:
    """Store the choice; the key only changes when the owner typed one or asked to clear it."""
    if new_key is not None and new_key.strip():
        secrets = _read_json(layout.path("secrets"))
        secrets[KEY_NAME] = new_key.strip()
        _write_json(layout.path("secrets"), secrets)
    elif clear_key:
        secrets = _read_json(layout.path("secrets"))
        secrets.pop(KEY_NAME, None)
        _write_json(layout.path("secrets"), secrets)
    _write_json(layout.path("model"), model)


def view(layout: cb_paths.Layout, model: dict | None = None) -> dict:
    """What the panel may see: everything about the choice, only *whether* there is a key."""
    model = load(layout) if model is None else model
    if model is None:
        return {"configured": False, "keySet": bool(api_key(layout)), "kinds": _kinds_view()}
    kind = KINDS[model["kind"]]
    return {
        "configured": True,
        "kind": model["kind"],
        "kindLabel": kind["label"],
        "provider": kind["provider"],
        "baseUrl": model.get("baseUrl") or "",
        "effectiveBaseUrl": endpoint(model["kind"], model.get("baseUrl")),
        "model": model["model"],
        "reasoningEffort": model.get("reasoningEffort", ""),
        "contextWindow": model.get("contextWindow") or 0,
        "maxTokens": model.get("maxTokens") or 0,
        "keySet": bool(api_key(layout)),
        "kinds": _kinds_view(),
    }


def _kinds_view() -> list[dict]:
    return [
        {"id": name, "label": kind["label"], "defaultBaseUrl": kind["defaultBaseUrl"], "help": kind["help"],
         "efforts": [{"id": value, "label": EFFORT_LABELS[value]} for value in efforts(name)]}
        for name, kind in KINDS.items()
    ]


# ------------------------------------------------------------------ DSH overlay
def dsh_entries(model: dict, layout: cb_paths.Layout) -> list[dict]:
    """Overlay patches that make DSH use this model. Empty when nothing is configured.

    Two shapes, both documented by DSH's own schema: ``{"id": ..., "config": ...}`` replaces
    the config of an entry that the base composition already defines, ``{"insert": [...]}``
    appends an entry that no package provides yet. All three kinds use the first shape:
    DSH's own base composition already carries the default-model entry and both adapters.
    """
    if not model:
        return []
    kind = KINDS[model["kind"]]
    patches: list[dict] = []
    default = {"provider": kind["provider"], "model": model["model"]}
    # pi-ai routes (openai-compatible/companion) only accept an effort the model
    # declares; deepseek-flash via Chat Completions declares none, so omit it there.
    if model.get("reasoningEffort") and model["kind"] != "openai-compatible":
        default["reasoningEffort"] = model["reasoningEffort"]
    patches.append({"id": "agent-default-model", "name": "@deepseek-ai/dsh-agent-default-model", "config": default})

    if model["kind"] == "deepseek":
        adapter = {"apiKeyEnv": KEY_ENV}
        if model.get("reasoningEffort"):
            adapter["reasoningEffort"] = model["reasoningEffort"]
        if model.get("baseUrl"):
            adapter["baseURL"] = model["baseUrl"]
        if model.get("contextWindow"):
            # Replaces the adapter's built-in catalogue, so the entry is declared with the window the owner gave.
            adapter["models"] = [{"id": model["model"], "name": model["model"], "contextWindow": int(model["contextWindow"])}]
        if model.get("maxTokens"):
            adapter["maxTokens"] = int(model["maxTokens"])
        # Not an insert: DSH's own base composition already defines `llm-deepseek`, reading
        # DEEPSEEK_API_KEY. It is replaced here so the route reads our variable instead; a
        # second entry with the same id would leave the two fighting over one route.
        patches.append({"id": "llm-deepseek", "name": "@deepseek-ai/dsh-llm-deepseek-api-key", "config": adapter})
    else:
        route: dict = {"apiKeyEnv": KEY_ENV}
        if model["kind"] == "openai-compatible":
            # A gateway pi-ai's catalogue knows nothing about: protocol, endpoint and model list are ours to declare.
            route.update({"displayName": "CompanionBot", "api": "openai-completions", "baseURL": endpoint(model["kind"], model.get("baseUrl"))})
            entry = {"id": model["model"], "name": model["model"]}
            if model.get("contextWindow"):
                entry["contextWindow"] = int(model["contextWindow"])
            route["models"] = [entry]
            if model.get("maxTokens"):
                route["defaultMaxTokens"] = int(model["maxTokens"])
        elif model.get("baseUrl"):
            route["baseURL"] = model["baseUrl"]  # anthropic: catalogue defaults unless the owner points elsewhere
        patches.append({"id": "llm-pi-ai", "name": "@deepseek-ai/dsh-llm-pi-ai", "config": {"providers": {kind["provider"]: route}}})
    return patches


# ------------------------------------------------------------------ connection test
def _request(method: str, url: str, headers: dict, payload: dict | None = None, timeout: int = 30) -> tuple[int, dict | list | None, str]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": "CompanionBot", **headers})
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - owner-entered http(s) endpoint
            body = resp.read(4_000_000).decode("utf-8", errors="replace")
            return resp.status, json.loads(body) if body else None, ""
    except urllib.error.HTTPError as exc:
        with exc:
            text = exc.read(2000).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(text)
            text = str(((parsed.get("error") or {}).get("message")) if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict) else parsed)
        except ValueError:
            pass
        return exc.code, None, " ".join(text.split())[:300]
    except (urllib.error.URLError, OSError, ValueError) as exc:
        return 0, None, str(getattr(exc, "reason", exc))[:300]


def _auth(kind: str, key: str) -> dict:
    if uses_messages(kind):
        return {"x-api-key": key, "anthropic-version": ANTHROPIC_VERSION}
    return {"Authorization": f"Bearer {key}"}


def list_models(kind: str, base_url: str, key: str) -> tuple[list[str], str]:
    """Model ids the endpoint offers, as the panel's dropdown shows them."""
    base = endpoint(kind, base_url)
    if kind == "anthropic":
        status, body, error = _request("GET", f"{base}/v1/models?limit=1000", _auth(kind, key), timeout=20)
    else:
        # DeepSeek's documented listing is GET <origin>/models with x-api-key; Chat Completions gateways answer /models with Bearer.
        status, body, error = _request("GET", f"{base}/models", _auth(kind, key), timeout=20)
    if status != 200:
        return [], error or f"HTTP {status}"
    # OpenAI style is {"data": [{"id": ...}]}; some gateways answer {"models": {"<id>": {...}}} instead.
    items = body.get("data") if isinstance(body, dict) else body
    if not isinstance(items, (list, dict)) and isinstance(body, dict):
        items = body.get("models")
    if isinstance(items, dict):
        items = [{"id": name} for name in items]
    names = sorted({str(item["id"]) for item in items if isinstance(item, dict) and item.get("id")}) if isinstance(items, list) else []
    return names, "" if names else "接口没有返回模型列表"


def probe(kind: str, base_url: str, key: str, model: str) -> dict:
    """One real request to the endpoint with the given model. Never raises."""
    base = endpoint(kind, base_url)
    started = time.time()
    if uses_messages(kind):  # the same URL and body DSH's Messages adapters send
        url, payload = f"{base}/v1/messages", {"model": model, "max_tokens": 32, "messages": [{"role": "user", "content": PROBE_PROMPT}]}
    else:
        url, payload = f"{base}/chat/completions", {"model": model, "max_tokens": 32, "stream": False, "messages": [{"role": "user", "content": PROBE_PROMPT}]}
    status, body, error = _request("POST", url, _auth(kind, key), payload, timeout=90)
    out = {"ok": status == 200, "status": status, "latencyMs": int((time.time() - started) * 1000), "reply": "", "error": error}
    if status != 200:
        if status in (401, 403):
            out["error"] = "API Key 不对或没有权限（" + (error or f"HTTP {status}") + "）"
        elif status == 404:
            out["error"] = "接口地址或模型名不对（" + (error or "404") + "）"
        elif status == 0:
            out["error"] = "连不上接口地址：" + (error or "网络错误")
        return out
    try:
        if uses_messages(kind):
            out["reply"] = "".join(str(part.get("text") or "") for part in body["content"] if isinstance(part, dict))[:60]
        else:
            out["reply"] = str(body["choices"][0]["message"].get("content") or "")[:60]
    except (TypeError, KeyError, IndexError, AttributeError):
        out["reply"] = ""
    if not out["reply"]:
        out["note"] = "接口已接受请求，但没有返回文本（推理模型可能把长度用在了思考上）"
    return out
