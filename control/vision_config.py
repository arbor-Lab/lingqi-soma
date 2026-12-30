#!/usr/bin/env python3
"""Vision capability settings: API provider or a local Ollama vision model."""

from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime

KEY_NAME = "VISION_API_KEY"
TEST_IMAGE = (
    "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAClklEQVR4nO3cP0sbYRzA8Sc1KiWFikqVFpHiouLk4CsI4qtwd9VJBWenBMEXIEJWAzoJKjrqoAEHl5ZuqbVESlNjin9S2mxKi6EN39z1+5lueEKO+/K7u+WexLvh4SDOM/C/ZQCeEwAzAMwAMAPADAAzAMwAMAPADABLPmXR0NlZ888knt6PjPx5gRMAMwDMADADROEh3OiD5X821OALixMAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADwAwAMwDMADADRPAjvX8olU6/nJ4OITwfH78+Pg4hfM3lXi0vV09P6wsqe3tf1tY6R0d75uZCMhnu7i4WFjrHxh7/6tv2doigxFO2rXzw5V8zvpJ8e3T0YWLi8XHdQD7/cWbm9vw8NTn5Ymrq0+zs71biGr1W8AQ8UVtPT6Kjoz4Qd6VSiJFoBChls29yucrBQXlr6/rwMMRIKwZItLe/Xl+vH19mMtVCoZzPX+3uptLp3vn5q52dy9XVEBetGKB2c1P89Yyta+vubh8crJ6clDc2Kvv7A5ubcQoQhdfQWq0vm0329/883a6u22IxxEir34K+FwqlTObz0lLfykqtWg339xeLiyFGWuU1NDYavVZRuAXFmgFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGYAmAFgBoAZAGaACG5Z9mBTKP0NJwBmAJgBYAaIwraVah4nAGYAmAFgBoAZAGYAmAFgBoAZAGaAwPoBfBGP+rRfGOAAAAAASUVORK5CYII="
)
OPENAI_DEFAULT = "https://api.openai.com/v1"
ANTHROPIC_DEFAULT = "https://api.anthropic.com"
LOCAL_DEFAULT = "http://127.0.0.1:11434"

DEFAULTS = {
    "mode": "local",
    "api": {
        "kind": "openai-compatible",
        "baseUrl": OPENAI_DEFAULT,
        "model": "gpt-4o-mini",
    },
    "local": {
        "runtimeId": "ollama-local",
        "protocol": "ollama",
        "baseUrl": LOCAL_DEFAULT,
        "model": "qwen2.5vl:7b",
        "keepAlive": "45s",
    },
}


def _path(layout):
    return layout.data / "vision.json"


def _read_json(path):
    try:
        data = json.loads(path.read_text("utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
    tmp.replace(path)


def read(layout):
    raw = _read_json(_path(layout))
    config = json.loads(json.dumps(DEFAULTS))
    if raw.get("mode") in ("off", "api", "local"):
        config["mode"] = raw["mode"]
    for section in ("api", "local"):
        if isinstance(raw.get(section), dict):
            config[section].update({k: v for k, v in raw[section].items() if k in config[section]})
    return config


def api_key(layout):
    return str(_read_json(layout.path("secrets")).get(KEY_NAME) or "").strip()


def _mtime(layout):
    try:
        return int(_path(layout).stat().st_mtime_ns)
    except OSError:
        return 0


def _clean_url(value, default):
    text = str(value or "").strip() or default
    if not (text.startswith("http://") or text.startswith("https://")):
        raise ValueError("地址必须是 http(s)")
    return text.rstrip("/")


def save(layout, patch, new_key=None, clear_key=False, expected_mtime_ns=None):
    if not isinstance(patch, dict):
        raise ValueError("配置必须是对象")
    current = read(layout)
    if expected_mtime_ns is not None:
        try:
            if abs(int(expected_mtime_ns) - _mtime(layout)) > 4096:
                raise RuntimeError("vision.json 已被外部修改，请刷新后再保存")
        except (TypeError, ValueError):
            pass
    mode = str(patch.get("mode") or current["mode"])
    if mode not in ("off", "api", "local"):
        raise ValueError("mode 必须是 off/api/local")
    config = {"mode": mode, "api": dict(current["api"]), "local": dict(current["local"])}
    if isinstance(patch.get("api"), dict):
        api = patch["api"]
        kind = str(api.get("kind") or current["api"].get("kind") or "openai-compatible")
        if kind not in ("openai-compatible", "anthropic"):
            raise ValueError("API 类型只支持 openai-compatible / anthropic")
        config["api"].update({
            "kind": kind,
            "baseUrl": _clean_url(api.get("baseUrl"), OPENAI_DEFAULT if kind == "openai-compatible" else ANTHROPIC_DEFAULT),
            "model": str(api.get("model") or current["api"].get("model") or "").strip(),
        })
        if not config["api"]["model"]:
            raise ValueError("API 视觉模型不能为空")
    if isinstance(patch.get("local"), dict):
        local = patch["local"]
        proto = str(local.get("protocol") or current["local"].get("protocol") or "ollama").strip()
        if proto not in ("ollama", "openai-compatible"):
            raise ValueError("本地协议只支持 ollama / openai-compatible")
        config["local"].update({
            "runtimeId": str(local.get("runtimeId") or current["local"].get("runtimeId") or "ollama-local").strip()[:48],
            "protocol": proto,
            "baseUrl": _clean_url(local.get("baseUrl"), LOCAL_DEFAULT),
            "model": str(local.get("model") or current["local"].get("model") or "").strip(),
            "keepAlive": str(local.get("keepAlive") or current["local"].get("keepAlive") or "45s").strip(),
        })
        if not config["local"]["model"]:
            raise ValueError("本地视觉模型不能为空")
    backup = layout.path("backup") / "control" / f"vision-{datetime.now():%Y%m%d-%H%M%S-%f}.json"
    if _path(layout).exists():
        backup.parent.mkdir(parents=True, exist_ok=True)
        backup.write_bytes(_path(layout).read_bytes())
    _write_json(_path(layout), config)
    # The local router reads these from brain.json; keep the local-vision switch in sync.
    brain_path = layout.path("brain_config")
    brain = _read_json(brain_path)
    local = brain.get("local") if isinstance(brain.get("local"), dict) else {}
    local["visionEnabled"] = mode == "local"
    local["visionModel"] = config["local"]["model"]
    local["visionKeepAlive"] = config["local"]["keepAlive"]
    if mode == "local":
        local["baseUrl"] = config["local"]["baseUrl"]
    brain["local"] = local
    _write_json(brain_path, brain)
    secrets = _read_json(layout.path("secrets"))
    if clear_key:
        secrets.pop(KEY_NAME, None)
        _write_json(layout.path("secrets"), secrets)
    elif new_key is not None and str(new_key).strip():
        secrets[KEY_NAME] = str(new_key).strip()
        _write_json(layout.path("secrets"), secrets)
    return {"config": config, "mtimeNs": _mtime(layout), "backup": str(backup) if backup.exists() else "", "keySet": bool(api_key(layout))}


def _local_models(base_url, timeout=4):
    try:
        request = urllib.request.Request(f"{base_url.rstrip('/')}/api/tags", headers={"Accept": "application/json"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
        return [str(item.get("name")) for item in (data.get("models") or []) if item.get("name")]
    except Exception:
        return []


def snapshot(layout):
    config = read(layout)
    models = _local_models(config["local"]["baseUrl"])
    return {
        "config": config,
        "mode": config["mode"],
        "keySet": bool(api_key(layout)),
        "mtimeNs": _mtime(layout),
        "path": str(_path(layout)),
        "localModels": models,
        "localModelAvailable": bool(config["local"].get("model") in models),
        "brainPath": str(layout.path("brain_config")),
    }


def _openai_url(base):
    base = base.rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/v1"):
        return base + "/chat/completions"
    return base + "/v1/chat/completions"


def _call_api(config, key, prompt, timeout=60, image_b64=TEST_IMAGE, mime="image/png"):
    kind = config.get("kind")
    base = config.get("baseUrl")
    model = config.get("model")
    if not key:
        raise ValueError("没有保存 API Key")
    image = f"data:{mime};base64," + image_b64
    if kind == "anthropic":
        url = base.rstrip("/") + "/v1/messages"
        headers = {"Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"}
        payload = {
            "model": model,
            "max_tokens": 220,
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": prompt},
                {"type": "image", "source": {"type": "base64", "media_type": mime, "data": image_b64}},
            ]}],
        }
    else:
        url = _openai_url(base)
        headers = {"Content-Type": "application/json", "Authorization": f"Bearer {key}"}
        payload = {
            "model": model,
            "max_tokens": 220,
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": image}},
            ]}],
        }
    request = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        raise ValueError(f"HTTP {exc.code}: {detail}") from None
    if kind == "anthropic":
        text = "".join(str(part.get("text") or "") for part in (data.get("content") or []) if isinstance(part, dict))
    else:
        content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content")
        if isinstance(content, list):
            text = "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
        else:
            text = str(content or "")
    return text.strip()


def _call_local(config, prompt, timeout=120, image_b64=TEST_IMAGE, mime="image/png"):
    base = config.get("baseUrl") or LOCAL_DEFAULT
    proto = str(config.get("protocol") or "ollama").lower()
    if proto == "openai-compatible":
        url = _openai_url(base)
        payload = {
            "model": config.get("model"),
            "max_tokens": 220,
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{image_b64}"}},
            ]}],
        }
        request = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:500]
            raise ValueError(f"本地视觉 HTTP {exc.code}: {detail}") from None
        content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content")
        if isinstance(content, list):
            return "".join(str(part.get("text") or "") for part in content if isinstance(part, dict)).strip()
        return str(content or "").strip()

    payload = {
        "model": config.get("model"),
        "stream": False,
        "keep_alive": config.get("keepAlive") or "45s",
        "messages": [{"role": "user", "content": prompt, "images": [image_b64]}],
        "options": {"num_ctx": 4096, "temperature": 0.2},
    }
    request = urllib.request.Request(
        f"{base.rstrip('/')}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        raise ValueError(f"Ollama HTTP {exc.code}: {detail}") from None
    return str((data.get("message") or {}).get("content") or "").strip()


def describe_image_base64(layout, image_b64: str, prompt: str, mime: str = "image/png", mode=None, api=None, local=None) -> dict:
    """Analyze a base64-encoded image using the configured vision provider."""
    config = read(layout)
    if mode:
        config["mode"] = mode
    if isinstance(api, dict):
        config["api"].update({k: v for k, v in api.items() if k in config["api"]})
    if isinstance(local, dict):
        config["local"].update({k: v for k, v in local.items() if k in config["local"]})
    target = config["mode"]
    if target == "off":
        raise ValueError("视觉能力当前是关闭状态")
    started = time.time()
    if target == "api":
        text = _call_api(config["api"], api_key(layout), prompt, image_b64=image_b64, mime=mime)
        model = config["api"].get("model")
        provider = config["api"].get("kind")
    else:
        text = _call_local(config["local"], prompt, image_b64=image_b64, mime=mime)
        model = config["local"].get("model")
        provider = config["local"].get("protocol") or "ollama"
    return {
        "ok": True,
        "mode": target,
        "provider": provider,
        "model": model,
        "text": text,
        "elapsedMs": int((time.time() - started) * 1000),
    }


def test(layout, mode=None, api=None, local=None, prompt="用一句中文说明这张图片里有什么；只回答一句。"):
    return describe_image_base64(layout, TEST_IMAGE, prompt, mime="image/png", mode=mode, api=api, local=local)
