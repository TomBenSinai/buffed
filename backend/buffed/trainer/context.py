"""What the trainer knows at the start of a chat, and what is going on right now."""

from collections import defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import Exercise, Location, SessionFactory, Workout, now
from ..history import (
    active_workout,
    behavior,
    finished_workouts,
    progress,
    summary_dict,
    weekly_sets,
    working_sets,
    workout_records,
)
from ..library import active_locations
from ..memory import INSTRUCTION, all_notes
from ..training import SetResult
from .provider import Situation

RECENT_WORKOUTS = 6
WORKING_WEIGHTS = 30


def local_time() -> str:
    return now().astimezone().strftime("%A %Y-%m-%d %H:%M")


def short_set(s: SetResult) -> str:
    parts = [
        f"{s.weight_kg:g} kg" if s.weight_kg else "",
        f"x{s.reps}" if s.reps else "",
        f"{s.distance_m} m" if s.distance_m else "",
        f"{s.seconds} s" if s.seconds else "",
    ]
    return " ".join(p for p in parts if p)


def row_ref(row_id: str) -> str:
    """Short enough for Claude to copy without mistakes."""
    return row_id[:8]


def trainer_context(sessions: SessionFactory, situation: Situation | None = None) -> dict[str, Any]:
    situation = situation or Situation()
    with sessions() as db:
        locations = active_locations(db)
        place = next((x for x in locations if x.id == situation.place_id), None) or (
            locations[0] if locations else None
        )
        return {
            "units": "kg",
            "memory": [
                {
                    "id": n.id[:8],
                    "kind": n.kind,
                    "note": n.text,
                    "from": "user" if n.source == "stated" else "your guess",
                    "date": n.updated_at.astimezone().strftime("%Y-%m-%d"),
                }
                for n in all_notes(db)
                if n.kind != INSTRUCTION
            ],
            "places": {x.name: _gear(x) for x in locations},
            "last_7_days_sets_per_muscle": weekly_sets(db),
            "recent_workouts": [
                recent_workout(w) for w in finished_workouts(db, limit=RECENT_WORKOUTS)
            ],
            "working_weights": working_weights(db, place),
            "behavior": behavior(db),
            "common_exercise_ids": common_exercises(db),
            **_now(db, situation, place),
        }


def right_now(sessions: SessionFactory, situation: Situation) -> dict[str, Any]:
    """The part that changes during a chat, sent with every message."""
    with sessions() as db:
        place = db.get(Location, situation.place_id) if situation.place_id else None
        return _now(db, situation, place)


def _now(db: Session, situation: Situation, place: Location | None) -> dict[str, Any]:
    found: dict[str, Any] = {
        "local_time": local_time(),
        "chosen_place": place.name if place else None,
        # With every message, so a change in Settings also counts in a chat that is already open.
        "user_instructions": [
            {"id": n.id[:8], "instruction": n.text} for n in all_notes(db) if n.kind == INSTRUCTION
        ],
    }
    if active := active_workout(db):
        found["active_workout"] = active_dict(active)
    elif situation.plan:
        found["open_plan"] = plan_dict(db, situation.plan)
    if situation.review_id:
        workout = db.get(Workout, situation.review_id)
        if workout and workout.status == "finished":
            found["workout_to_review"] = review_dict(db, workout)
    return found


def _gear(location: Location) -> dict[str, str] | str:
    if not location.equipment:
        return "bodyweight only"
    found = {}
    for q in location.equipment:
        weights = f"from {q.min_kg:g} kg" if q.min_kg is not None else ""
        if q.step_kg:
            weights += f" in steps of {q.step_kg:g}"
        if q.max_kg is not None:
            weights += f" up to {q.max_kg:g}"
        found[q.equipment] = weights.strip() or "yes"
    return found


def common_exercises(db: Session) -> dict[str, list[str]]:
    """The usual choices, so most plans don't need a search first."""
    found: dict[str, list[str]] = defaultdict(list)
    query = (
        select(Exercise)
        .where(Exercise.archived_at.is_(None), Exercise.common | (Exercise.source == "custom"))
        .order_by(Exercise.id)
    )
    for e in db.scalars(query):
        name = f" = {e.name}" if e.source == "custom" else ""
        timed = ", timed" if e.log_type in ("time", "distance") else ""
        found[e.primary_muscles[0]].append(f"{e.id}{name} ({e.equipment}{timed})")
    return dict(found)


def working_weights(db: Session, place: Location | None) -> dict[str, dict[str, str]]:
    result = {}
    for id, entry in list(progress(db, place.id if place else None).items())[:WORKING_WEIGHTS]:
        if not entry["last"]:
            continue
        sets = ", ".join(short_set(SetResult(**s)) for s in entry["last"]["sets"])
        line = {"last": f"{entry['last']['date'][:10]}: {sets}"}
        if advice := entry["suggestion"]:
            values = {k: v for k, v in advice.items() if k != "reason"}
            line["next"] = f"{short_set(SetResult(**values))} ({advice['reason']})"
        result[id] = line
    return result


def recent_workout(workout: Workout) -> dict[str, Any]:
    exercises = {}
    for row in workout.exercises:
        sets = [short_set(s) for s in working_sets(row)]
        if sets or row.status in ("skipped", "swapped"):
            exercises[row.exercise.name] = ", ".join(sets) or row.status
    return {
        "date": workout.started_at.astimezone().strftime("%a %Y-%m-%d"),
        "title": workout.title,
        "exercises": exercises,
        "rating_of_5": workout.rating,
        "notes": workout.notes,
    }


def _goal(row: Any) -> str:
    if row.target_seconds:
        goal = f"{row.target_sets} x {row.target_seconds} s"
    else:
        goal = f"{row.target_sets} x {row.rep_min or '?'}-{row.rep_max or '?'}"
    if row.target_weight_kg:
        goal += f" at {row.target_weight_kg:g} kg"
    return f"{goal}, rest {row.rest_seconds} s"


def active_dict(workout: Workout) -> dict[str, Any]:
    rows = []
    for row in workout.exercises:
        if row.status == "removed":
            continue
        rows.append(
            {
                "row": row_ref(row.id),
                "exercise_id": row.exercise_id,
                "plan": _goal(row),
                "done": [short_set(s) for s in working_sets(row)],
                **({"status": row.status} if row.status != "planned" else {}),
                **({"in_turn_group": row.block} if row.block else {}),
            }
        )
    started = workout.started_at
    minutes = round((now() - started).total_seconds() / 60) if started else 0
    return {"title": workout.title, "minutes_so_far": minutes, "exercises": rows}


def plan_dict(db: Session, plan: dict[str, Any]) -> dict[str, Any]:
    """The plan as the user left it, with their own edits. `plan` is already validated."""
    return {
        "title": plan["title"],
        "exercises": [
            {
                "exercise_id": row.exercise_id,
                "plan": _goal(row),
                **({"in_turn_group": row.block} if row.block else {}),
            }
            for row in plan["exercises"]
            if db.get(Exercise, row.exercise_id)
        ],
    }


def review_dict(db: Session, workout: Workout) -> dict[str, Any]:
    summary = summary_dict(workout)
    minutes = None
    if workout.started_at and workout.finished_at:
        minutes = round((workout.finished_at - workout.started_at).total_seconds() / 60)
    rows = []
    for row in workout.exercises:
        if row.status == "removed":
            continue
        reps_left = [s.reps_left for s in row.sets if not s.deleted and s.reps_left is not None]
        rows.append(
            {
                "exercise_id": row.exercise_id,
                "plan": _goal(row),
                "done": [short_set(s) for s in working_sets(row)],
                **({"status": row.status} if row.status != "planned" else {}),
                **({"reps_left": reps_left} if reps_left else {}),
                **({"rating": "liked" if row.rating > 0 else "disliked"} if row.rating else {}),
            }
        )
    return {
        "title": workout.title,
        "minutes": minutes,
        "sets": summary["sets"],
        "volume_kg": summary["volume_kg"],
        "rating_of_5": workout.rating,
        "notes": workout.notes,
        "exercises": rows,
        "records": workout_records(db, workout),
    }
