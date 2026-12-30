"""The trainer's tools. This list is the complete set of things Claude can do.

The tools read the database and show cards. The only thing they can write is
memory notes: `trainer_sessions` makes SQLite refuse everything else.
"""

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any, Literal

from claude_agent_sdk import SdkMcpTool, ToolAnnotations, tool
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select

from ..db import Exercise, Location, MemoryNote, SessionFactory
from ..history import active_workout, exercise_history, personal_records, progress
from ..memory import INSTRUCTION, MAX_NOTES, Full, Kind, Text, add_note, note_dict
from .context import trainer_context, working_weights
from .plans import (
    Problem,
    Proposal,
    Strict,
    Update,
    change_card,
    find_exercise,
    workout_card,
)
from .provider import Event, Situation

log = logging.getLogger("buffed.tools")

SERVER_NAME = "buffed"
SEARCH_LIMIT = 15


class Nothing(Strict):
    pass


class Search(Strict):
    text: str = Field("", max_length=80, description="Words from the name")
    muscle: str | None = Field(None, description="Main muscle, such as chest or quadriceps")
    equipment: str | None = Field(None, description="Such as barbell, dumbbell or body only")
    place: str | None = Field(None, description="Only what this place has the equipment for")


class OneExercise(Strict):
    exercise_id: str


class Records(Strict):
    exercise_id: str | None = Field(None, description="Leave out for all exercises")


class Remember(Strict):
    kind: Kind
    note: Text = Field(description="One fact in a few words, written so it's clear months later")
    source: Literal["stated", "inferred"] = Field(
        description="stated: the user said it. inferred: you concluded it"
    )


class UpdateMemory(Strict):
    id: str = Field(min_length=8, description="The note's id from memory")
    note: Text
    kind: Kind | None = None


class Forget(Strict):
    id: str = Field(min_length=8, description="The note's id from memory")


def build_tools(
    sessions: SessionFactory,
    emit: Callable[[Event], None],
    situation: Situation | None = None,
) -> list[SdkMcpTool[Any]]:
    """`sessions` must come from `trainer_sessions`."""
    situation = situation or Situation()
    tools: list[SdkMcpTool[Any]] = []

    def add(name: str, description: str, model: type[BaseModel], read_only: bool = True):
        def register(run: Callable[[Any], Any]):
            async def handler(args: dict[str, Any]) -> dict[str, Any]:
                try:
                    return _result(run(model.model_validate(args)))
                except ValidationError as error:
                    return _result(_explain(error), is_error=True)
                except Problem as problem:
                    return _result(str(problem), is_error=True)
                except Exception:
                    log.exception("The tool %s crashed", name)
                    return _result("This didn't work because of a problem in the app.", True)

            wrap: Callable[[Callable[..., Awaitable[Any]]], SdkMcpTool[Any]] = tool(
                name,
                description,
                schema(model),
                annotations=ToolAnnotations(readOnlyHint=read_only),
            )
            tools.append(wrap(handler))
            return run

        return register

    def show(card: dict[str, Any]) -> None:
        emit({"type": "card", "card": card})

    @add(
        "get_trainer_context",
        "The latest version of what you know about the user: memory, recent workouts, working "
        "weights, sets per muscle, habits. Each chat already starts with this, so only call it "
        "when something may have changed since then.",
        Nothing,
    )
    def _context(_args: Nothing) -> Any:
        return trainer_context(sessions, situation)

    @add(
        "search_exercises",
        "Find exercise ids. Only needed when common_exercise_ids has nothing suitable.",
        Search,
    )
    def _search(args: Search) -> Any:
        with sessions() as db:
            return _find(db, args, situation.place_id)

    @add(
        "get_exercise_history",
        "The last sessions and best results of one exercise.",
        OneExercise,
    )
    def _history(args: OneExercise) -> Any:
        with sessions() as db:
            exercise = find_exercise(db, args.exercise_id)
            history = exercise_history(db, exercise.id)
            del history["trend"]  # made for the chart, and in the sessions already
            return {"name": exercise.name, **history}

    @add(
        "get_personal_records",
        "Best weight, estimated 1RM, reps, time and distance per exercise.",
        Records,
    )
    def _records(args: Records) -> Any:
        with sessions() as db:
            if args.exercise_id:
                find_exercise(db, args.exercise_id)
            return personal_records(db, args.exercise_id) or "No finished workouts yet."

    @add(
        "propose_workout",
        "Show the user a workout as a card they can edit and start. Use this for every workout "
        "you plan, and again with the complete new version when they ask for a change before "
        "starting. Nothing is saved or started until they tap Start.",
        Proposal,
    )
    def _propose(args: Proposal) -> Any:
        with sessions() as db:
            if active_workout(db):
                raise Problem(
                    "They are in the middle of a workout. Use update_active_workout, or tell "
                    "them to finish it first."
                )
            card, remarks = workout_card(db, args, situation.place_id)
        show(card)
        return {
            "shown": "The card is on their screen. Don't repeat its contents.",
            "estimated_minutes": card["minutes"],
            **({"adjusted": remarks} if remarks else {}),
        }

    @add(
        "update_active_workout",
        "Suggest a change to the workout they are doing now: swap, add, skip or adjust an "
        "exercise. They see the change and it only happens when they tap OK. Rows are in "
        "active_workout.",
        Update,
    )
    def _update(args: Update) -> Any:
        with sessions() as db:
            workout = active_workout(db)
            if not workout:
                raise Problem("No workout is running. Use propose_workout instead.")
            card, remarks = change_card(db, args, workout)
        show(card)
        return {
            "shown": "They see the change and still have to tap OK. Don't say it's done.",
            **({"adjusted": remarks} if remarks else {}),
        }

    @add(
        "remember",
        "Save a lasting fact about the user for all future chats: goals, likes, dislikes, "
        "equipment, schedule, limitations. Kind instruction is for how they want you to work "
        "from now on, such as 'always end with abs'. Not for one-off things such as "
        "today's mood, and not for workout results, which are saved already.",
        Remember,
        read_only=False,
    )
    def _remember(args: Remember) -> Any:
        _only_from_user(args.kind, args.source)
        with sessions() as db:
            try:
                note = note_dict(add_note(db, args.kind, args.note, args.source))
            except Full:
                raise Problem(f"Memory is full ({MAX_NOTES} notes). Forget one first.") from None
        show(_memory_card("saved", note))
        return {"saved": note["id"][:8]}

    @add("update_memory", "Change a memory note that is no longer right.", UpdateMemory, False)
    def _update_memory(args: UpdateMemory) -> Any:
        with sessions() as db:
            stored = _note(db, args.id)
            kind = args.kind or stored.kind
            _only_from_user(kind, stored.source)
            stored.text, stored.kind = args.note, kind
            db.commit()
            note = note_dict(stored)
        show(_memory_card("changed", note))
        return {"changed": note["id"][:8]}

    @add("forget", "Delete a memory note that is wrong or no longer matters.", Forget, False)
    def _forget(args: Forget) -> Any:
        with sessions() as db:
            stored = _note(db, args.id)
            note = note_dict(stored)
            db.delete(stored)
            db.commit()
        show(_memory_card("forgotten", note))
        return {"forgotten": note["id"][:8]}

    return tools


def _memory_card(action: str, note: dict[str, Any]) -> dict[str, Any]:
    return {"kind": "memory", "id": f"{note['id']}-{action}", "action": action, "note": note}


def _only_from_user(kind: str, source: str) -> None:
    if kind == INSTRUCTION and source != "stated":
        raise Problem("An instruction has to come from the user. Use another kind for your guess.")


def _note(db: Any, id: str) -> MemoryNote:
    note = db.scalar(select(MemoryNote).where(MemoryNote.id.startswith(id[:8], autoescape=True)))
    if not note:
        raise Problem("There is no note with this id.")
    return note


def _find(db: Any, args: Search, place_id: str | None) -> Any:
    query = select(Exercise).where(Exercise.archived_at.is_(None))
    place = db.get(Location, place_id) if place_id else None
    if args.place:
        place = next((p for p in db.scalars(select(Location)) if p.name == args.place), None)
        if not place:
            raise Problem(f"Unknown place {args.place!r}")
        has = {"body only", *(q.equipment for q in place.equipment)}
        query = query.where(Exercise.equipment.in_(has))
    if args.equipment:
        query = query.where(Exercise.equipment == args.equipment.lower())
    words = args.text.lower().replace("-", " ").split()
    muscle = (args.muscle or "").lower()
    known = progress(db, place.id if place else None)
    found = [
        e
        for e in db.scalars(query)
        if all(w in e.name.lower().replace("-", " ") for w in words)
        and (not muscle or any(muscle in m for m in e.primary_muscles))
    ]
    found.sort(key=lambda e: (e.id not in known, not e.common, e.name))
    if not found:
        return "Nothing found. Try fewer words, or only a muscle."
    weights = working_weights(db, place)
    return {
        "found": len(found),
        "exercises": [
            {
                "exercise_id": e.id,
                "muscles": e.primary_muscles,
                "equipment": e.equipment,
                "timed": e.log_type in ("time", "distance"),
                **weights.get(e.id, {}),
            }
            for e in found[:SEARCH_LIMIT]
        ],
    }


def _result(data: Any, is_error: bool = False) -> dict[str, Any]:
    text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    result: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        result["is_error"] = True
    return result


def _explain(error: ValidationError) -> str:
    lines = [
        f"{'.'.join(str(x) for x in e['loc']) or 'input'}: {e['msg']}" for e in error.errors()[:5]
    ]
    return "Fix this and call the tool again. " + "; ".join(lines)


def schema(model: type[BaseModel]) -> dict[str, Any]:
    """The model as JSON schema, without references and titles."""
    raw = model.model_json_schema()
    shared = raw.pop("$defs", {})

    def clean(node: Any) -> Any:
        if isinstance(node, list):
            return [clean(x) for x in node]
        if not isinstance(node, dict):
            return node
        if "$ref" in node:
            target = shared[node["$ref"].rsplit("/", 1)[-1]]
            return clean({**target, **{k: v for k, v in node.items() if k != "$ref"}})
        return {
            k: {name: clean(x) for name, x in v.items()} if k == "properties" else clean(v)
            for k, v in node.items()
            if k not in ("title", "discriminator")
        }

    return clean(raw)


def full_name(tool_name: str) -> str:
    return f"mcp__{SERVER_NAME}__{tool_name}"


def short_name(tool_name: str) -> str:
    return tool_name.removeprefix(f"mcp__{SERVER_NAME}__")
