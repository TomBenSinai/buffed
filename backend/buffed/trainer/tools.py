"""The trainer's tools. This list is the complete set of things Claude can do."""

import json
from typing import Any

from claude_agent_sdk import SdkMcpTool, ToolAnnotations, tool
from sqlalchemy import func, select

from ..db import Chat, SessionFactory, now

SERVER_NAME = "buffed"


def tool_result(data: Any, is_error: bool = False) -> dict[str, Any]:
    text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    result: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        result["is_error"] = True
    return result


def local_time() -> str:
    return now().astimezone().strftime("%A %Y-%m-%d %H:%M")


def trainer_context(sessions: SessionFactory) -> dict[str, Any]:
    with sessions() as db:
        chats = db.scalar(select(func.count()).select_from(Chat)) or 0
        titles = db.scalars(select(Chat.title).order_by(Chat.updated_at.desc()).limit(5)).all()
    return {
        "local_time": local_time(),
        "units": "kg",
        "chats_so_far": chats,
        "recent_chat_topics": titles,
        "memory": [],
        "recent_workouts": [],
        "app_status": (
            "Early version. Workout logging, workout cards and memory don't exist yet, so there "
            "is no training history to read and nothing can be saved."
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
