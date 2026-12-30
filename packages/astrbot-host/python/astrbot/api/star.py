"""AstrBot Star, Context, AstrBotConfig, and register shims."""

from __future__ import annotations

from typing import Any, Awaitable, Callable


class SecretDeniedError(PermissionError):
    """Raised when core denies secrets.get (JSON-RPC -32004)."""


class AstrBotConfig(dict):
    """Dictionary wrapper matching AstrBotConfig read/update interface."""

    def __init__(self, initial: dict[str, Any] | None = None) -> None:
        super().__init__(initial if isinstance(initial, dict) else {})

    def save_config(self) -> None:
        # Config persistence is owned by the host core via onConfigChanged.
        return None


class Context:
    """Restricted context surface injected into AstrBot Star plugins."""

    def __init__(
        self,
        *,
        config: AstrBotConfig | None = None,
        secret_getter: Callable[[str], Awaitable[str | None]] | None = None,
        event_emitter: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self._config = config if config is not None else AstrBotConfig()
        self._secret_getter = secret_getter
        self._event_emitter = event_emitter

    def get_config(self) -> AstrBotConfig:
        return self._config

    async def get_secret(self, name: str) -> str | None:
        if self._secret_getter is None:
            raise SecretDeniedError(f'secret "{name}" denied: no secret bridge available')
        return await self._secret_getter(str(name))

    def emit_event(self, envelope: dict[str, Any]) -> None:
        if self._event_emitter is not None:
            self._event_emitter(envelope)


class Star:
    """Base class for AstrBot plugins."""

    def __init__(self, context: Context, config: AstrBotConfig | None = None) -> None:
        self.context = context
        self.config = config if config is not None else context.get_config()

    async def terminate(self) -> None:
        return None


def register(name: str, author: str, desc: str, version: str, repo: str = ""):
    def _decorator(cls: type) -> type:
        setattr(
            cls,
            "_astrbot_star_meta",
            {
                "name": str(name),
                "author": str(author),
                "desc": str(desc),
                "version": str(version),
                "repo": str(repo),
            },
        )
        return cls

    return _decorator
