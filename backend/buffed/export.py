"""Everything the user made, in formats other programs can read."""

import csv
import io
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session as Db

from .db import Chat, ChatMessage, Exercise, Location, SetLog, Workout, WorkoutExercise, now
from .history import workout_dict
from .library import exercise_dict, location_dict
from .memory import all_notes, note_dict
from .sync import iso

COLUMNS = [
    "date", "workout", "place", "exercise", "equipment", "set", "warmup", "weight_kg", "reps",
    "seconds", "distance_m", "reps_left", "workout_rating", "workout_notes",
]  # fmt: skip


def as_json(db: Db) -> dict:
    names = {id: name for id, name in db.execute(select(Exercise.id, Exercise.name))}
    workouts = db.scalars(
        select(Workout).where(Workout.status != "discarded").order_by(Workout.started_at)
    )
    custom = db.scalars(select(Exercise).where(Exercise.source == "custom"))
    chats = db.scalars(select(Chat).order_by(Chat.created_at))
    return {
        "format": "buffed-export",
        "version": 1,
        "exported_at": iso(now()),
        "places": [location_dict(p) for p in db.scalars(select(Location))],
        "custom_exercises": [exercise_dict(e) for e in custom],
        "workouts": [
            workout | {"exercises": [r | {"name": names[r["exercise_id"]]} for r in rows]}
            for workout in map(workout_dict, workouts)
            for rows in [workout["exercises"]]
        ],
        "memory": [note_dict(n) for n in all_notes(db)],
        "chats": [
            {
                "id": chat.id,
                "title": chat.title,
                "created_at": iso(chat.created_at),
                "messages": [
                    {"role": m.role, "created_at": iso(m.created_at), "blocks": m.blocks}
                    for m in db.scalars(
                        select(ChatMessage)
                        .where(ChatMessage.chat_id == chat.id)
                        .order_by(ChatMessage.position)
                    )
                ],
            }
            for chat in chats
        ],
    }


def as_csv(db: Db) -> str:
    """One line for each set of the finished workouts, oldest first."""
    places = {id: name for id, name in db.execute(select(Location.id, Location.name))}
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(COLUMNS)
    query = (
        select(SetLog, WorkoutExercise, Workout)
        .join(WorkoutExercise, SetLog.workout_exercise_id == WorkoutExercise.id)
        .join(Workout, WorkoutExercise.workout_id == Workout.id)
        .where(Workout.status == "finished", SetLog.deleted.is_(False))
        .order_by(Workout.started_at, WorkoutExercise.position, SetLog.completed_at)
    )
    row_id, number = None, 0
    for logged, row, workout in db.execute(query):
        number = number + 1 if row.id == row_id else 1
        row_id = row.id
        writer.writerow(
            [
                _local(logged.completed_at),
                _text(workout.title),
                _text(places.get(workout.location_id)),
                _text(row.exercise.name),
                row.exercise.equipment,
                number,
                "yes" if logged.warmup else "no",
                logged.weight_kg,
                logged.reps,
                logged.seconds,
                logged.distance_m,
                logged.reps_left,
                workout.rating,
                _text(workout.notes),
            ]
        )
    return out.getvalue()


def _local(value: datetime) -> str:
    return f"{value.astimezone():%Y-%m-%d %H:%M}"


def _text(value: str | None) -> str:
    """Spreadsheets run text that starts like a formula, so mark it as text."""
    value = value or ""
    return f"'{value}" if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value
