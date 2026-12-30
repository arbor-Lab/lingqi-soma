#!/usr/bin/env python3
"""Schema-driven plugin configuration for the CompanionBot panel.

A plugin bundle may ship a ``plugin.config.json`` manifest describing its own
JSON-backed settings.  The panel discovers those manifests, renders a form from
the declared schema, and writes values back into the declared JSON store with a
backup.  Panel-local adapters for third-party plugins live in
``control/plugin-configs/`` using the same format.

Manifest (version 1)::

    {
      "id": "dsh-fish-memory",
      "title": "鱼の记忆",
      "description": "长期记忆的参数。",
      "store": {
        "type": "file",
        "path": "~/.dsh/fish-memory-config.json",
        "root": "policy",
        "mirror": ["~/.dsh/fish-memory/*.json"]
      },
      "fields": [
        {"key": "maxItems", "type": "integer", "title": "最多注入几条",
         "min": 1, "max": 12, "default": 6, "group": "检索"}
      ],
      "reload": {"type": "http", "method": "POST", "url": "http://127.0.0.1:6710/reload-config"}
    }

Only fields listed in the manifest can be read or written; everything else in
the store is preserved.  ``root`` names the object inside the JSON file that
holds the fields; an empty root means the file top level.
"""

from __future__ import annotations

import glob
import json
import os
from datetime import datetime
from pathlib import Path

from paths import Layout

MANIFEST_SUFFIX = ".plugin-config.json"
FIELD_TYPES = {"number", "integer", "boolean", "string", "textarea", "select", "stringlist"}


class PluginConfigError(RuntimeError):
    """A manifest, store, or submitted value is unusable."""


class FieldError(ValueError):
    """One field failed validation; the message is user facing."""


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]


def _read_json(path: Path):
    try:
        return json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        raise PluginConfigError(f"读取 {path} 失败：{exc}") from None


def _write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


class PluginConfig:
    """Discover plugin config manifests and read/write the declared stores."""

    def __init__(self, root, config: dict | None = None, layout=None):
        self.root = Path(root)
        self.config = config or {}
        self.layout = layout or Layout(self.root, self.config)
        control = Path(os.environ.get("COMPANIONBOT_CONTROL") or Path(__file__).resolve().parent)
        self.control = control
        self.panel_manifest_dir = control / "plugin-configs"
        self.backup_dir = self.layout.path("backup") / "plugin-config"
        self.local_plugins = self.root / "dsh-plugins"
        self.profile_modules = self.layout.dsh_profile_dir(self.config) / "node_modules"

    # ------------------------------------------------------------ discovery
    def _manifest_paths(self) -> list[Path]:
        found: list[Path] = []
        for base, pattern in (
            (self.panel_manifest_dir, f"*{MANIFEST_SUFFIX}"),
            (self.local_plugins, f"*/plugin.config.json"),
            (self.profile_modules, f"*/plugin.config.json"),
        ):
            try:
                for item in sorted(base.glob(pattern)):
                    # `_template...` documents the format; it is not a live plugin.
                    if item.is_file() and not item.name.startswith("_"):
                        found.append(item)
            except OSError:
                continue
        return found

    def manifests(self) -> list[dict]:
        """Read every manifest, ignoring broken ones with a diagnostic."""
        result: list[dict] = []
        seen: set[str] = set()
        errors: list[str] = []
        for path in self._manifest_paths():
            try:
                raw = _read_json(path)
                if not isinstance(raw, dict):
                    raise PluginConfigError("清单不是 JSON 对象")
                manifest = self._normalise(raw, path)
            except PluginConfigError as exc:
                errors.append(f"{path.name}: {exc}")
                continue
            if manifest["id"] in seen:
                continue
            seen.add(manifest["id"])
            result.append(manifest)
        if errors:
            result.append({"id": "__errors__", "title": "配置清单错误", "errors": errors})
        return result

    def _normalise(self, raw: dict, path: Path) -> dict:
        ident = str(raw.get("id") or "").strip()
        if not ident:
            raise PluginConfigError("缺少 id")
        store = raw.get("store") or {}
        if not isinstance(store, dict) or str(store.get("type") or "file") != "file":
            raise PluginConfigError("目前只支持 store.type=file")
        store_path = str(store.get("path") or "").strip()
        if not store_path:
            raise PluginConfigError("store.path 不能为空")
        fields = raw.get("fields")
        if not isinstance(fields, list) or not fields:
            raise PluginConfigError("fields 必须是非空数组")
        clean_fields = []
        keys: set[str] = set()
        for index, field in enumerate(fields):
            item = self._normalise_field(field, index)
            if item["key"] in keys:
                raise PluginConfigError(f"字段重复：{item['key']}")
            keys.add(item["key"])
            clean_fields.append(item)
        reload_spec = raw.get("reload")
        if reload_spec is not None and (not isinstance(reload_spec, dict) or not reload_spec.get("url")):
            raise PluginConfigError("reload 必须是带 url 的对象")
        return {
            "id": ident,
            "title": str(raw.get("title") or ident),
            "description": str(raw.get("description") or ""),
            "source": str(path),
            "store": {
                "path": self._resolve(store_path),
                "root": str(store.get("root") or ""),
                "mirror": [self._resolve(str(item)) for item in (store.get("mirror") or [])],
            },
            "fields": clean_fields,
            "reload": reload_spec,
            "restartHint": str(raw.get("restartHint") or ""),
        }

    @staticmethod
    def _normalise_field(field, index: int) -> dict:
        if not isinstance(field, dict):
            raise PluginConfigError(f"第 {index + 1} 个字段不是对象")
        key = str(field.get("key") or "").strip()
        if not key:
            raise PluginConfigError(f"第 {index + 1} 个字段缺少 key")
        kind = str(field.get("type") or "string").strip()
        if kind not in FIELD_TYPES:
            raise PluginConfigError(f"字段 {key} 的 type 不支持：{kind}")
        item = {
            "key": key,
            "type": kind,
            "title": str(field.get("title") or key),
            "description": str(field.get("description") or ""),
            "group": str(field.get("group") or ""),
            "unit": str(field.get("unit") or ""),
            "default": field.get("default"),
            "secret": bool(field.get("secret")),
        }
        for numeric in ("min", "max", "step"):
            if field.get(numeric) is not None:
                try:
                    item[numeric] = float(field[numeric])
                except (TypeError, ValueError):
                    raise PluginConfigError(f"字段 {key} 的 {numeric} 不是数字") from None
        if kind == "select":
            options = field.get("options")
            if not isinstance(options, list) or not options:
                raise PluginConfigError(f"字段 {key} 的 select 缺少 options")
            item["options"] = [
                {"value": option, "label": str(option)}
                if not isinstance(option, dict)
                else {"value": option.get("value"), "label": str(option.get("label") or option.get("value"))}
                for option in options
            ]
        if field.get("multiline"):
            item["multiline"] = True
        return item

    def _resolve(self, value: str) -> str:
        text = str(value or "").strip()
        if not text:
            return ""
        # Manifests may name locations symbolically: ${data}, ${root}, ${home}, ${env:NAME}.
        if "${" in text:
            text = self.layout.expand(text)
        if text.startswith("~/"):
            text = str(Path.home() / text[2:])
        candidate = Path(text)
        if not candidate.is_absolute():
            candidate = self.root / candidate
        return str(candidate)

    # --------------------------------------------------------------- values
    def _root_get(self, data, root: str):
        if not root:
            return data
        node = data
        for part in root.split("."):
            if not isinstance(node, dict) or part not in node:
                return None
            node = node[part]
        return node

    def _root_merge(self, data, root: str, patch: dict) -> dict:
        if not isinstance(data, dict):
            data = {}
        if not root:
            return {**data, **patch}
        parts = root.split(".")
        node = data
        for part in parts[:-1]:
            child = node.get(part)
            if not isinstance(child, dict):
                child = {}
            node[part] = child
            node = child
        current = node.get(parts[-1])
        if not isinstance(current, dict):
            current = {}
        node[parts[-1]] = {**current, **patch}
        return data

    def read(self, manifest: dict) -> dict:
        path = Path(manifest["store"]["path"])
        data = _read_json(path)
        if data is None:
            data = {}
        section = self._root_get(data, manifest["store"]["root"])
        if not isinstance(section, dict):
            section = {}
        values: dict = {}
        missing: list[str] = []
        for field in manifest["fields"]:
            key = field["key"]
            if field["secret"]:
                values[key] = ""
                continue
            if key in section:
                values[key] = section[key]
            else:
                values[key] = field.get("default")
                missing.append(key)
        return {
            "values": values,
            "defaults": missing,
            "file": str(path),
            "exists": path.exists(),
        }

    # --------------------------------------------------------------- write
    def list(self) -> dict:
        manifests = self.manifests()
        clean = [item for item in manifests if item.get("id") != "__errors__"]
        broken = next((item["errors"] for item in manifests if item.get("id") == "__errors__"), [])
        entries = []
        for manifest in clean:
            try:
                state = self.read(manifest)
            except PluginConfigError as exc:
                state = {"values": {}, "defaults": [], "file": manifest["store"]["path"], "exists": False, "error": str(exc)}
            entries.append({
                "id": manifest["id"],
                "title": manifest["title"],
                "description": manifest["description"],
                "fields": manifest["fields"],
                "store": manifest["store"],
                "reload": manifest["reload"],
                "restartHint": manifest["restartHint"],
                **state,
            })
        return {"plugins": entries, "broken": broken}

    def save(self, plugin_id: str, values: dict) -> dict:
        if not isinstance(values, dict) or not values:
            raise PluginConfigError("没有要保存的字段")
        manifest = next((item for item in self.manifests() if item.get("id") == plugin_id), None)
        if manifest is None or manifest.get("id") == "__errors__":
            raise PluginConfigError(f"没有找到插件配置：{plugin_id}")
        by_key = {field["key"]: field for field in manifest["fields"]}
        patch: dict = {}
        for key, value in values.items():
            field = by_key.get(key)
            if field is None:
                raise PluginConfigError(f"不允许修改字段：{key}")
            if field["secret"] and value in ("", None):
                continue
            patch[key] = self._validate(field, value)
        if not patch:
            return {"id": plugin_id, "saved": [], "written": [], "backups": [], "reload": None, "warnings": ["没有改动"]}

        warnings: list[str] = []
        backups: list[str] = []
        written: list[str] = []
        main = Path(manifest["store"]["path"])
        targets = [main]
        for pattern in manifest["store"]["mirror"]:
            for match in glob.glob(pattern):
                candidate = Path(match)
                if candidate.is_file() and candidate.resolve() != main.resolve():
                    targets.append(candidate)
        for target in targets:
            try:
                data = _read_json(target)
            except PluginConfigError as exc:
                warnings.append(str(exc))
                continue
            is_main = target == main
            if data is None:
                if not is_main:
                    continue
                data = {}
            if not is_main:
                section = self._root_get(data, manifest["store"]["root"])
                if not isinstance(section, dict) and manifest["store"]["root"]:
                    continue
                if not isinstance(data, dict):
                    warnings.append(f"跳过 {target.name}：不是 JSON 对象")
                    continue
            backup = self._backup(target)
            if backup:
                backups.append(backup)
            _write_json(target, self._root_merge(data, manifest["store"]["root"], patch))
            written.append(str(target))
        reload_result = None
        if manifest["reload"]:
            reload_result = self._reload(manifest["reload"])
            if not reload_result.get("ok"):
                warnings.append(f"已写入，但热重载失败：{reload_result.get('error')}")
        return {
            "id": plugin_id,
            "saved": sorted(patch),
            "written": written,
            "backups": backups,
            "reload": reload_result,
            "restartHint": manifest["restartHint"],
            "warnings": warnings,
        }

    def _validate(self, field: dict, value):
        key = field["key"]
        kind = field["type"]
        if kind in ("number", "integer"):
            if isinstance(value, bool) or value is None or value == "":
                raise FieldError(f"{field['title']} 需要一个数字")
            try:
                number = float(value)
            except (TypeError, ValueError):
                raise FieldError(f"{field['title']} 需要一个数字") from None
            if kind == "integer" and abs(number - round(number)) > 1e-9:
                raise FieldError(f"{field['title']} 需要整数")
            if "min" in field and number < field["min"]:
                raise FieldError(f"{field['title']} 不能小于 {field['min']:g}")
            if "max" in field and number > field["max"]:
                raise FieldError(f"{field['title']} 不能大于 {field['max']:g}")
            return int(round(number)) if kind == "integer" else number
        if kind == "boolean":
            if not isinstance(value, bool):
                raise FieldError(f"{field['title']} 需要 true/false")
            return value
        if kind == "select":
            allowed = [option["value"] for option in field.get("options") or []]
            if value not in allowed:
                raise FieldError(f"{field['title']} 不是可选项")
            return value
        if kind == "stringlist":
            if isinstance(value, str):
                value = [item.strip() for item in value.replace("，", ",").split(",") if item.strip()]
            if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
                raise FieldError(f"{field['title']} 需要字符串列表")
            return value
        # string / textarea
        if not isinstance(value, str):
            raise FieldError(f"{field['title']} 需要文本")
        limit = 20000 if kind == "textarea" else 2000
        if len(value) > limit:
            raise FieldError(f"{field['title']} 太长（上限 {limit} 字）")
        return value

    def _backup(self, path: Path) -> str | None:
        if not path.exists():
            return None
        target = self.backup_dir / _stamp() / path.name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(path.read_bytes())
        return str(target)

    @staticmethod
    def _reload(spec: dict) -> dict:
        url = str(spec.get("url") or "")
        method = str(spec.get("method") or "POST").upper()
        timeout = float(spec.get("timeout") or 5)
        body = spec.get("body")
        payload = json.dumps(body if body is not None else {}, ensure_ascii=False).encode("utf-8")
        try:
            import urllib.request

            request = urllib.request.Request(
                url,
                data=payload if method != "GET" else None,
                method=method,
                headers={"Content-Type": "application/json; charset=utf-8"},
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8", errors="replace")
            return {"ok": True, "url": url, "response": raw[:400]}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "url": url, "error": str(exc)}
