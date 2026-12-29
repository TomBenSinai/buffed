"""Settings from the environment, and the guard against accidental API billing."""

import logging
import os
from collections.abc import MutableMapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

log = logging.getLogger("buffed")

AuthMode = Literal["subscription", "api_key"]

DEFAULT_MODEL = "claude-opus-5-6"
MODELS = {
    "claude-opus-5-6": "Opus 5.6",
    "claude-sonnet-5-6": "Sonnet 5.6",
    "claude-haiku-5-5": "Haiku 5.5",
}


@dataclass(frozen=True)
class Config:
    data_dir: Path
    claude_dir: Path
    """Claude Code's own folder. It holds the login, which this app never opens."""
    workspace_dir: Path
    """An empty folder Claude Code runs in."""
    backup_dir: Path
    static_dir: Path | None = None
    provider: Literal["claude", "fake"] = "claude"
    auth_mode: AuthMode = "subscription"
    api_key: str | None = field(default=None, repr=False)
    default_model: str = DEFAULT_MODEL
    secure_cookies: bool = True
    ignored_env: tuple[str, ...] = ()
    """Names (never values) of credential variables that were removed at startup."""
    extra_claude_env: dict[str, str] = field(default_factory=dict, repr=False)
    """Used by tests to point the real binary at a stub API."""

    @property
    def database_url(self) -> str:
        return f"sqlite:///{self.data_dir / 'buffed.db'}"


def scrub_claude_env(environ: MutableMapping[str, str]) -> tuple[str, ...]:
    """Remove every ANTHROPIC_* and CLAUDE_* variable and return their names.

    Claude Code prefers an API key or token from the environment over the
    subscription login, so a stray one could silently bill the API. The Agent
    SDK passes this process's environment on, so they have to go from here.
    """
    found = tuple(sorted(k for k in environ if k.upper().startswith(("ANTHROPIC_", "CLAUDE_"))))
    for key in found:
        del environ[key]
    return found


def load_config(environ: MutableMapping[str, str] | None = None) -> Config:
    env = os.environ if environ is None else environ
    claude_dir = Path(env.get("CLAUDE_CONFIG_DIR") or "/claude")
    removed = tuple(k for k in scrub_claude_env(env) if k != "CLAUDE_CONFIG_DIR")

    mode = env.get("BUFFED_CLAUDE_AUTH") or "subscription"
    if mode not in ("subscription", "api_key"):
        raise SystemExit("BUFFED_CLAUDE_AUTH must be 'subscription' or 'api_key'")
    api_key = env.pop("BUFFED_ANTHROPIC_API_KEY", None) or None
    if mode == "api_key" and not api_key:
        raise SystemExit("BUFFED_CLAUDE_AUTH=api_key also needs BUFFED_ANTHROPIC_API_KEY")
    if mode == "subscription" and api_key:
        removed += ("BUFFED_ANTHROPIC_API_KEY",)
        api_key = None
    if removed:
        log.warning("Ignored Claude variables from the environment: %s", ", ".join(removed))

    provider = env.get("BUFFED_PROVIDER") or "claude"
    if provider not in ("claude", "fake"):
        raise SystemExit("BUFFED_PROVIDER must be 'claude' or 'fake'")
    static = env.get("BUFFED_STATIC_DIR")
    data_dir = Path(env.get("BUFFED_DATA_DIR") or "/data")
    return Config(
        data_dir=data_dir,
        backup_dir=Path(env.get("BUFFED_BACKUP_DIR") or data_dir / "backups"),
        claude_dir=claude_dir,
        workspace_dir=Path(env.get("BUFFED_WORKSPACE_DIR") or "/tmp/workspace"),
        static_dir=Path(static) if static else None,
        provider=provider,
        auth_mode=mode,
        api_key=api_key,
        default_model=env.get("BUFFED_MODEL") or DEFAULT_MODEL,
        secure_cookies=(env.get("BUFFED_INSECURE_COOKIES") or "").lower() not in ("1", "true"),
        ignored_env=removed,
    )
