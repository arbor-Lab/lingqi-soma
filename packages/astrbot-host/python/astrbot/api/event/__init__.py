"""AstrBot event, MessageChain, MessageEventResult, and filter decorator shims."""

from __future__ import annotations

import inspect
from dataclasses import dataclass, field
from typing import Any, Callable

from astrbot.api.message_components import (
    BaseMessageComponent,
    Image,
    Plain,
    components_to_parts,
    parts_to_components,
)


class EventMessageType:
    ALL = "all"
    PRIVATE_MESSAGE = "private"
    GROUP_MESSAGE = "group"


@dataclass
class MessageSenderShim:
    user_id: str = ""
    nickname: str = ""
    is_self: bool = False


@dataclass
class MessageObjShim:
    message: list[BaseMessageComponent] = field(default_factory=list)
    sender: MessageSenderShim = field(default_factory=MessageSenderShim)
    session_id: str = ""
    message_id: str = ""
    group_id: str = ""
    message_str: str = ""


class MessageChain:
    def __init__(self, chain: list[BaseMessageComponent] | None = None) -> None:
        self.chain: list[BaseMessageComponent] = list(chain) if chain else []

    def message(self, text: str) -> "MessageChain":
        self.chain.append(Plain(text=str(text)))
        return self

    def file_image(self, path: str) -> "MessageChain":
        self.chain.append(Image.fromFileSystem(str(path)))
        return self

    def url_image(self, url: str) -> "MessageChain":
        self.chain.append(Image.fromURL(str(url)))
        return self

    def to_parts(self) -> list[dict[str, Any]]:
        return components_to_parts(self.chain)


class MessageEventResult:
    def __init__(
        self,
        chain: list[BaseMessageComponent] | None = None,
        use_t2i: bool | None = None,
    ) -> None:
        self.chain: list[BaseMessageComponent] = list(chain) if chain else []
        self.use_t2i = use_t2i

    def message(self, text: str) -> "MessageEventResult":
        self.chain.append(Plain(text=str(text)))
        return self

    def to_parts(self) -> list[dict[str, Any]]:
        parts = components_to_parts(self.chain)
        return parts or [{"kind": "text", "text": ""}]

    def get_plain_text(self) -> str:
        return "".join(c.text for c in self.chain if isinstance(c, Plain))


class AstrMessageEvent:
    """Normalized AstrBot event built from an RFC-0001 channel.message.received envelope."""

    def __init__(
        self,
        envelope: dict[str, Any] | None = None,
        *,
        message_str: str = "",
        channel_id: str = "unknown",
        conversation_id: str = "default",
        sender_id: str = "user",
        sender_name: str = "User",
        is_self: bool = False,
        parts: list[dict[str, Any]] | None = None,
        platform_meta: dict[str, Any] | None = None,
    ) -> None:
        env = envelope if isinstance(envelope, dict) else {}
        payload = env.get("payload") if isinstance(env.get("payload"), dict) else {}
        sender = payload.get("sender") if isinstance(payload.get("sender"), dict) else {}

        self.raw_event = env
        self.channel_id = str(payload.get("channelId") or channel_id)
        self.conversation_id = str(payload.get("conversationId") or conversation_id)
        self.platform_meta: dict[str, Any] = (
            dict(payload["platformMeta"])
            if isinstance(payload.get("platformMeta"), dict)
            else dict(platform_meta or {})
        )
        self._sender_id = str(sender.get("id") or sender_id)
        self._sender_name = str(sender.get("displayName") or sender_name)
        self._is_self = bool(sender.get("isSelf", is_self))
        raw_parts = payload.get("parts") if isinstance(payload.get("parts"), list) else (parts or [])
        components = parts_to_components(raw_parts)
        if not message_str:
            message_str = "".join(c.text for c in components if isinstance(c, Plain)).strip()
        self.message_str = message_str
        self.unified_msg_origin = f"{self.channel_id}:{self.conversation_id}"
        self.message_obj = MessageObjShim(
            message=components,
            sender=MessageSenderShim(
                user_id=self._sender_id,
                nickname=self._sender_name,
                is_self=self._is_self,
            ),
            session_id=self.conversation_id,
            message_id=str(self.platform_meta.get("messageId") or env.get("eventId") or ""),
            group_id=str(self.platform_meta.get("groupId") or ""),
            message_str=self.message_str,
        )
        self._stopped = False

    def get_sender_id(self) -> str:
        return self._sender_id

    def get_sender_name(self) -> str:
        return self._sender_name

    def get_message_str(self) -> str:
        return self.message_str

    def get_message_outline(self) -> str:
        return self.message_str

    def get_group_id(self) -> str:
        return self.message_obj.group_id

    def plain_result(self, text: str) -> MessageEventResult:
        return MessageEventResult([Plain(text=str(text))])

    def image_result(self, uri: str) -> MessageEventResult:
        return MessageEventResult([Image.fromURL(str(uri))])

    def chain_result(self, chain: list[BaseMessageComponent] | MessageChain) -> MessageEventResult:
        items = chain.chain if isinstance(chain, MessageChain) else list(chain)
        return MessageEventResult(items)

    def stop_event(self) -> None:
        self._stopped = True

    def is_stopped(self) -> bool:
        return self._stopped


def _attach_handler(fn: Callable[..., Any], meta: dict[str, Any]) -> Callable[..., Any]:
    existing = list(getattr(fn, "_astrbot_handlers", []))
    existing.append(meta)
    setattr(fn, "_astrbot_handlers", existing)
    return fn


class _FilterNamespace:
    EventMessageType = EventMessageType

    @staticmethod
    def command(command_name: str, alias: set[str] | list[str] | None = None):
        aliases = [str(a) for a in (alias or [])]

        def _decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            return _attach_handler(
                fn,
                {
                    "kind": "command",
                    "command": str(command_name).lstrip("/"),
                    "aliases": [a.lstrip("/") for a in aliases],
                },
            )

        return _decorator

    @staticmethod
    def llm_tool(name: str | None = None):
        def _decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            sig = inspect.signature(fn)
            params: list[dict[str, Any]] = []
            for p_name, p in sig.parameters.items():
                if p_name in ("self", "event"):
                    continue
                params.append(
                    {
                        "name": p_name,
                        "annotation": str(p.annotation) if p.annotation is not inspect.Parameter.empty else "Any",
                        "required": p.default is inspect.Parameter.empty,
                        "default": None if p.default is inspect.Parameter.empty else p.default,
                    }
                )
            return _attach_handler(
                fn,
                {
                    "kind": "llm_tool",
                    "name": str(name or fn.__name__),
                    "doc": inspect.getdoc(fn) or "",
                    "params": params,
                },
            )

        return _decorator

    @staticmethod
    def event_message_type(event_type: str = EventMessageType.ALL):
        def _decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            return _attach_handler(
                fn,
                {
                    "kind": "event_message_type",
                    "event_type": str(event_type or EventMessageType.ALL),
                },
            )

        return _decorator

    @staticmethod
    def regex(pattern: str):
        def _decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
            return _attach_handler(
                fn,
                {
                    "kind": "regex",
                    "pattern": str(pattern),
                },
            )

        return _decorator


filter = _FilterNamespace()
