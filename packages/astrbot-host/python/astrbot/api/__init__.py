"""Public astrbot.api shim namespace (stdlib only, logger bound to stderr)."""

from __future__ import annotations

import logging
import sys

from astrbot.api.event import (
    AstrMessageEvent,
    EventMessageType,
    MessageChain,
    MessageEventResult,
    filter,
)
from astrbot.api.message_components import At, File, Image, Plain, Record, Reply
from astrbot.api.star import AstrBotConfig, Context, SecretDeniedError, Star, register


def _build_stderr_logger() -> logging.Logger:
    log = logging.getLogger("astrbot.shim")
    if not log.handlers:
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter("[astrbot-shim] %(levelname)s %(message)s"))
        log.addHandler(handler)
    log.setLevel(logging.INFO)
    log.propagate = False
    return log


logger = _build_stderr_logger()

__all__ = [
    "AstrBotConfig",
    "AstrMessageEvent",
    "At",
    "Context",
    "EventMessageType",
    "File",
    "Image",
    "MessageChain",
    "MessageEventResult",
    "Plain",
    "Record",
    "Reply",
    "SecretDeniedError",
    "Star",
    "filter",
    "logger",
    "register",
]
