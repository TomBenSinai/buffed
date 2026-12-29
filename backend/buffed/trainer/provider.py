"""What the rest of the app knows about the AI trainer.

Only `claude.py` knows about the Claude Agent SDK. Everything else, including
the tests, talks to this small interface.
"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

ErrorCode = Literal["signed_out", "usage_limit", "billing", "unavailable", "locked_down"]
State = Literal["ready", "signed_out", "wrong_login", "usage_limit", "unavailable"]

Event = dict[str, Any]
"""One of:
{"type": "session", "session_id": str}
{"type": "text", "text": str}                                   a piece of the reply
{"type": "tool", "id": str, "name": str, "status": "running" | "ok" | "error"}
{"type": "card", "card": dict}      something to show and tap: see plans.py for the kinds
{"type": "notice", "code": "usage_warning" | "paid_usage", "resets_at": int | None}
"""


@dataclass
class Situation:
    """What is open on the phone right now."""

    place_id: str | None = None
    plan: dict[str, Any] | None = None
    """A plan that isn't started yet. It only exists on the phone, so the phone sends it along."""
    review_id: str | None = None
    """The finished workout this message is about."""


@dataclass
class TurnRequest:
    prompt: str
    model: str
    session_id: str | None = None
    history: list[tuple[str, str]] = field(default_factory=list)
    """(role, text) of earlier messages, used only if the session is gone."""
    situation: Situation = field(default_factory=Situation)
    stop: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class TrainerStatus:
    state: State
    auth_mode: str
    login_expires_at: str | None = None
    resets_at: int | None = None


class TrainerError(Exception):
    """The turn failed. Text that already arrived is still valid."""

    def __init__(self, code: ErrorCode, message: str, resets_at: int | None = None):
        super().__init__(message)
        self.code, self.message, self.resets_at = code, message, resets_at

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "resets_at": self.resets_at}


class TrainerProvider(Protocol):
    async def status(self, refresh: bool = False) -> TrainerStatus:
        """Must be passive: never start a session or a login."""
        ...

    async def run_turn(self, request: TurnRequest, emit: Callable[[Event], None]) -> None:
        """Answer one message. Returns when done or stopped, raises TrainerError on failure."""
        ...

    def forget_session(self, session_id: str) -> None:
        """Delete the provider's own copy of a chat."""
        ...
