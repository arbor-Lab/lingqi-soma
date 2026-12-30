"""AstrBot message component shims and RFC-0001 MessagePart converters."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class BaseMessageComponent:
    type: str = "unknown"

    def to_part(self) -> dict[str, Any]:
        return {"kind": "unknown", "text": str(self)}


@dataclass
class Plain(BaseMessageComponent):
    text: str = ""
    type: str = field(default="Plain", init=False)

    def to_part(self) -> dict[str, Any]:
        return {"kind": "text", "text": str(self.text)}


@dataclass
class Image(BaseMessageComponent):
    file: str = ""
    url: str = ""
    type: str = field(default="Image", init=False)

    @classmethod
    def fromURL(cls, url: str) -> "Image":
        return cls(url=url)

    @classmethod
    def fromFileSystem(cls, path: str) -> "Image":
        return cls(file=path)

    def to_part(self) -> dict[str, Any]:
        uri = self.url or self.file
        part: dict[str, Any] = {"kind": "image"}
        if uri:
            part["uri"] = str(uri)
        return part


@dataclass
class Record(BaseMessageComponent):
    file: str = ""
    url: str = ""
    type: str = field(default="Record", init=False)

    def to_part(self) -> dict[str, Any]:
        uri = self.url or self.file
        part: dict[str, Any] = {"kind": "audio"}
        if uri:
            part["uri"] = str(uri)
        return part


@dataclass
class File(BaseMessageComponent):
    name: str = ""
    file: str = ""
    url: str = ""
    type: str = field(default="File", init=False)

    def to_part(self) -> dict[str, Any]:
        uri = self.url or self.file
        part: dict[str, Any] = {"kind": "file"}
        if uri:
            part["uri"] = str(uri)
        if self.name:
            part["filename"] = str(self.name)
        return part


@dataclass
class At(BaseMessageComponent):
    qq: str = ""
    name: str = ""
    type: str = field(default="At", init=False)

    def to_part(self) -> dict[str, Any]:
        label = self.name or self.qq
        return {"kind": "text", "text": f"@{label}" if label else "@"}


@dataclass
class Reply(BaseMessageComponent):
    id: str = ""
    text: str = ""
    type: str = field(default="Reply", init=False)

    def to_part(self) -> dict[str, Any]:
        return {"kind": "text", "text": str(self.text or "")}


def parts_to_components(parts: list[dict[str, Any]] | None) -> list[BaseMessageComponent]:
    comps: list[BaseMessageComponent] = []
    for p in parts or []:
        if not isinstance(p, dict):
            continue
        kind = p.get("kind")
        if kind == "text":
            comps.append(Plain(text=str(p.get("text", ""))))
        elif kind == "image":
            comps.append(Image(url=str(p.get("uri", ""))))
        elif kind == "audio":
            comps.append(Record(url=str(p.get("uri", ""))))
        elif kind == "file":
            comps.append(File(name=str(p.get("filename", "")), url=str(p.get("uri", ""))))
        else:
            comps.append(Plain(text=str(p.get("text", f"[{kind or 'unknown'}]"))))
    return comps


def components_to_parts(components: list[Any] | None) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    for c in components or []:
        if isinstance(c, BaseMessageComponent):
            parts.append(c.to_part())
        elif isinstance(c, str):
            parts.append({"kind": "text", "text": c})
        elif isinstance(c, dict) and "kind" in c:
            parts.append(c)
        else:
            parts.append({"kind": "text", "text": str(c)})
    return parts
