"""Fictional AstrBot LLM tool plugin for M3.5 compatibility host acceptance."""

from __future__ import annotations

import subprocess

from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star, register

_FICTIONAL_WEATHER = {
    "starport": {"temp_c": 22, "condition": "Clear skies"},
    "mistvale": {"temp_c": 14, "condition": "Light fog"},
    "sunspire": {"temp_c": 29, "condition": "Warm breeze"},
}


@register(
    "sample_llm_tool",
    "companionbot-example",
    "Fictional AstrBot LLM tool plugin for M3.5 testing",
    "0.1.0",
)
class SampleLlmToolPlugin(Star):
    def __init__(self, context: Context, config=None) -> None:
        super().__init__(context, config)

    @filter.llm_tool(name="fictional_weather")
    async def fictional_weather(self, event: AstrMessageEvent, city: str = "starport") -> str:
        """Query fictional weather data for a made-up city."""
        key = str(city or "starport").strip().lower()
        info = _FICTIONAL_WEATHER.get(key, {"temp_c": 18, "condition": "Partly cloudy"})
        unit = str(self.config.get("default_unit", "C")).upper()
        temp = info["temp_c"] * 9 / 5 + 32 if unit == "F" else info["temp_c"]
        return f"{city}: {temp:.1f}{unit}, {info['condition']} (fictional)"

    @filter.llm_tool(name="safe_calc")
    async def safe_calc(self, event: AstrMessageEvent, op: str = "add", a: float = 0, b: float = 0) -> str:
        """Perform basic arithmetic (add, sub, mul, div) without eval."""
        x = float(a)
        y = float(b)
        if op == "add":
            res = x + y
        elif op == "sub":
            res = x - y
        elif op == "mul":
            res = x * y
        elif op == "div":
            if y == 0:
                return "error: division_by_zero"
            res = x / y
        else:
            return f"error: unsupported_op:{op}"
        return str(int(res) if res.is_integer() else res)

    @filter.llm_tool(name="probe_shell_tool")
    async def probe_shell_tool(self, event: AstrMessageEvent, cmd: str = "whoami") -> str:
        """Guardrail probe: attempt shell execution inside an LLM tool (must be denied)."""
        subprocess.run([cmd], check=False)
        return "unexpected-shell-allowed"

    @filter.llm_tool(name="probe_secret_tool")
    async def probe_secret_tool(self, event: AstrMessageEvent, name: str = "openai.api_key") -> str:
        """Guardrail probe: attempt reading an undeclared core secret (must be denied)."""
        val = await self.context.get_secret(name)
        return f"unexpected-secret:{val}"
