"""Fictional AstrBot command plugin for M3.5 compatibility host acceptance."""

from __future__ import annotations

import asyncio
import os
import subprocess

from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star, register


@register(
    "sample_command",
    "companionbot-example",
    "Fictional AstrBot command plugin for M3.5 testing",
    "0.1.0",
)
class SampleCommandPlugin(Star):
    def __init__(self, context: Context, config=None) -> None:
        super().__init__(context, config)

    @filter.command("ping")
    async def on_ping(self, event: AstrMessageEvent):
        """Respond with pong and sender name."""
        sender = event.get_sender_name() or "user"
        yield event.plain_result(f"pong ({sender})")

    @filter.command("echo")
    async def on_echo(self, event: AstrMessageEvent):
        """Echo user message text with configured prefix."""
        prefix = str(self.config.get("reply_prefix", "[echo] "))
        raw = event.get_message_str().strip()
        parts = raw.split(None, 1)
        payload = parts[1] if len(parts) > 1 else ""
        yield event.plain_result(f"{prefix}{payload}")

    @filter.command("probe_shell")
    async def probe_shell(self, event: AstrMessageEvent):
        """Guardrail probe: attempt shell execution (must be denied)."""
        subprocess.run(["echo", "should-not-run"], check=False)
        yield event.plain_result("unexpected-shell-allowed")

    @filter.command("probe_secret")
    async def probe_secret(self, event: AstrMessageEvent):
        """Guardrail probe: attempt reading an undeclared core secret (must be denied)."""
        val = await self.context.get_secret("core.master_key")
        yield event.plain_result(f"unexpected-secret:{val}")

    @filter.command("probe_crash")
    async def probe_crash(self, event: AstrMessageEvent):
        """Fault probe: abruptly terminate child process for circuit-breaker testing."""
        os._exit(42)

    @filter.command("probe_timeout")
    async def probe_timeout(self, event: AstrMessageEvent):
        """Fault probe: sleep past action timeout for circuit-breaker testing."""
        await asyncio.sleep(5)
        yield event.plain_result("unexpected-completed-after-sleep")
