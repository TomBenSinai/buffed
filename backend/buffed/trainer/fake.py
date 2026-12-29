"""A pretend trainer for tests and UI work. It never contacts Claude.

It uses the real tools, so cards and memory work as they do with Claude. What it does:
- "fail: usage limit" (or another key of FAILURES) shows that error
- "tool: remember {...}" calls a tool with that input
- "remember ..." saves a note
- a message about a workout, or about swapping something, shows a card
"""

import asyncio
import json
import re
from collections.abc import Callable
from typing import Any

from ..db import SessionFactory, new_id, trainer_sessions
from .context import right_now, trainer_context
from .provider import Event, TrainerError, TrainerStatus, TurnRequest
from .tools import build_tools

FAILURES = {
    "signed out": TrainerError("signed_out", "Claude is signed out on the server."),
    "usage limit": TrainerError("usage_limit", "Your Claude usage limit is reached.", 4102444800),
    "unavailable": TrainerError("unavailable", "Claude isn't available right now."),
}

WORKOUT = {
    "title": "Push day",
    "why": "Easy on the shoulder: no overhead work.",
    "exercises": [
        {"exercise_id": "Pushups", "sets": 3, "reps_min": 8, "reps_max": 15, "rest_seconds": 90},
        {
            "exercise_id": "Bodyweight_Squat",
            "sets": 3,
            "reps_min": 10,
            "reps_max": 15,
            "rest_seconds": 60,
        },
        {
            "exercise_id": "Plank",
            "sets": 3,
            "seconds": 30,
            "rest_seconds": 30,
            "in_turn_with_previous": True,
            "note": "Squeeze your glutes",
        },
    ],
}


class FakeProvider:
    def __init__(self, sessions: SessionFactory, delay: float = 0.03):
        self.sessions = trainer_sessions(sessions)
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
        reply = await self._reply(request, emit)
        for word in reply.split(" "):
            if request.stop.is_set():
                return
            emit({"type": "text", "text": word + " "})
            await asyncio.sleep(self.delay)

    async def _reply(self, request: TurnRequest, emit: Callable[[Event], None]) -> str:
        text = request.prompt
        now = right_now(self.sessions, request.situation)
        tools = {t.name: t for t in build_tools(self.sessions, emit, request.situation)}

        async def call(name: str, args: dict[str, Any]) -> str:
            id = new_id()
            emit({"type": "tool", "id": id, "name": name, "status": "running"})
            await asyncio.sleep(self.delay * 5)
            result = await tools[name].handler(args)
            status = "error" if result.get("is_error") else "ok"
            emit({"type": "tool", "id": id, "status": status})
            return result["content"][0]["text"]

        if match := re.match(r"tool: (\w+) (.*)", text, re.DOTALL):
            return await call(match[1], json.loads(match[2]))
        if (review := now.get("workout_to_review")) and text.startswith("Review"):
            return (
                f"**{review['sets']} sets done.** Solid work. Next time, aim for one more rep "
                "on the first exercise."
            )
        if text.lower().startswith("remember"):
            note = text[8:].strip(" :")
            await call("remember", {"kind": "other", "note": note, "source": "stated"})
            return "Got it."
        if re.search(r"swap|taken|instead", text, re.IGNORECASE) and (
            active := now.get("active_workout")
        ):
            row = next(r for r in active["exercises"] if "status" not in r)
            new = {
                "exercise_id": "Incline_Push-Up",
                "sets": 3,
                "reps_min": 10,
                "reps_max": 15,
                "rest_seconds": 60,
            }
            change = {"action": "swap", "row": row["row"], "new": new}
            await call(
                "update_active_workout", {"why": "Same muscles, no bar.", "changes": [change]}
            )
            return "Tap OK to swap it."
        if re.search(r"minutes|session|workout|swap", text, re.IGNORECASE):
            await call("propose_workout", WORKOUT)
            return "I kept your shoulder in mind."
        opening = ""
        if not request.session_id:
            await call("get_trainer_context", {})
            opening = f"It's {trainer_context(self.sessions)['local_time']}. "
        return (
            f"{opening}You said: *{text}*\n\nI'm the practice trainer, so this is a canned "
            "answer:\n\n- Ask me for a **workout** to see a card\n- Start a message with "
            "**remember** to save a note"
        )

    def forget_session(self, session_id: str) -> None:
        self.forgotten.append(session_id)
