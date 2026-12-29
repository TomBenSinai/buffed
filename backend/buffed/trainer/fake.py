"""A pretend trainer for tests and UI work. It never contacts Claude."""

import asyncio
from collections.abc import Callable

from ..db import SessionFactory, new_id
from .provider import Event, TrainerError, TrainerStatus, TurnRequest
from .tools import trainer_context

FAILURES = {
    "signed out": TrainerError("signed_out", "Claude is signed out on the server."),
    "usage limit": TrainerError("usage_limit", "Your Claude usage limit is reached.", 4102444800),
    "unavailable": TrainerError("unavailable", "Claude isn't available right now."),
}


class FakeProvider:
    """Say "fail: usage limit" (or another key of FAILURES) to see that error."""

    def __init__(self, sessions: SessionFactory, delay: float = 0.03):
        self.sessions = sessions
        self.delay = delay
        self.requests: list[TurnRequest] = []
        self.forgotten: list[str] = []
        self.state = TrainerStatus("ready", "fake")

    async def status(self, refresh: bool = False) -> TrainerStatus:
        return self.state

    async def run_turn(self, request: TurnRequest, emit: Callable[[Event], None]) -> None:
        self.requests.append(request)
        emit({"type": "session", "session_id": request.session_id or new_id()})
        for name, error in FAILURES.items():
            if request.prompt == f"fail: {name}":
                raise error
        if not request.session_id:
            emit({"type": "tool", "id": "t1", "name": "get_trainer_context", "status": "running"})
            context = trainer_context(self.sessions)
            await asyncio.sleep(self.delay)
            emit({"type": "tool", "id": "t1", "status": "ok"})
            opening = f"It's {context['local_time']}. "
        else:
            opening = ""
        reply = (
            f"{opening}You said: *{request.prompt}*\n\n"
            "I'm the practice trainer, so this is a canned answer:\n\n"
            "- **Row** 3 × 10\n- **Goblet squat** 3 × 12\n- **Plank** 3 × 40 s"
        )
        for word in reply.split(" "):
            if request.stop.is_set():
                return
            emit({"type": "text", "text": word + " "})
            await asyncio.sleep(self.delay)

    def forget_session(self, session_id: str) -> None:
        self.forgotten.append(session_id)
