"""The trainer's tools. This list is the complete set of things Claude can do."""

import json
from typing import Any

from claude_agent_sdk import SdkMcpTool, ToolAnnotations, tool
from sqlalchemy import func, select

from ..db import Chat, SessionFactory, Workout, now
from ..history import finished_workouts, working_sets
from ..library import active_locations
from ..training import SetResult

SERVER_NAME = "buffed"


def tool_result(data: Any, is_error: bool = False) -> dict[str, Any]:
    text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    result: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        result["is_error"] = True
    return result


def local_time() -> str:
    return now().astimezone().strftime("%A %Y-%m-%d %H:%M")


def recent_workout(workout: Workout) -> dict[str, Any]:
    exercises = {}
    for row in workout.exercises:
        sets = [_short(s) for s in working_sets(row)]
        if sets or row.status in ("skipped", "swapped"):
            exercises[row.exercise.name] = ", ".join(sets) or row.status
    return {
        "date": workout.started_at.astimezone().strftime("%a %Y-%m-%d"),
        "title": workout.title,
        "exercises": exercises,
        "rating_of_5": workout.rating,
        "notes": workout.notes,
    }


def _short(s: SetResult) -> str:
    parts = [
        f"{s.weight_kg:g} kg" if s.weight_kg else "",
        f"x{s.reps}" if s.reps else "",
        f"{s.distance_m} m" if s.distance_m else "",
        f"{s.seconds} s" if s.seconds else "",
    ]
    return " ".join(p for p in parts if p)


def trainer_context(sessions: SessionFactory) -> dict[str, Any]:
    with sessions() as db:
        chats = db.scalar(select(func.count()).select_from(Chat)) or 0
        titles = db.scalars(select(Chat.title).order_by(Chat.updated_at.desc()).limit(5)).all()
        workouts = [recent_workout(w) for w in finished_workouts(db, limit=6)]
        places = {x.name: [q.equipment for q in x.equipment] for x in active_locations(db)}
    return {
        "local_time": local_time(),
        "units": "kg",
        "chats_so_far": chats,
        "recent_chat_topics": titles,
        "memory": [],
        "places": places,
        "recent_workouts": workouts,
        "app_status": (
            "Early version. They can log workouts in the Workout tab, and you can read the recent "
            "ones here. You can't create or change workouts in the app yet, and you can't save "
            "notes. Write plans as text that they can add in the Workout tab."
        ),
    }


def build_tools(sessions: SessionFactory) -> list[SdkMcpTool[Any]]:
    @tool(
        "get_trainer_context",
        "The latest version of what you know about the user: local time, memory notes, recent "
        "workouts and recent chat topics. Each chat already starts with this, so only call it "
        "when something may have changed since then.",
        {"type": "object", "properties": {}, "additionalProperties": False},
        annotations=ToolAnnotations(readOnlyHint=True),
    )
    async def get_trainer_context(_args: dict[str, Any]) -> dict[str, Any]:
        return tool_result(trainer_context(sessions))

    return [get_trainer_context]


def full_name(tool_name: str) -> str:
    return f"mcp__{SERVER_NAME}__{tool_name}"


def short_name(tool_name: str) -> str:
    return tool_name.removeprefix(f"mcp__{SERVER_NAME}__")
