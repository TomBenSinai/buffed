"""Saves what the phone did.

The phone makes the ids and keeps every change in an outbox until the server
confirms it. Each change is a whole row, so sending it twice, or again after a
lost answer, gives the same result: no lost sets and no duplicates. Nothing is
ever deleted here. Removed rows are only marked.
"""

import logging
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from .db import (
    Exercise,
    Location,
    SetLog,
    Workout,
    WorkoutExercise,
    lock_for_writing,
    now,
)

log = logging.getLogger("buffed.sync")

Seconds = Annotated[int, Field(ge=1, le=86400)]
Reps = Annotated[int, Field(ge=1, le=1000)]
Kilos = Annotated[float, Field(ge=0, le=1000)]
Metres = Annotated[int, Field(ge=1, le=1_000_000)]
Note = Annotated[str, Field(max_length=2000)]


class Row(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID


class WorkoutRow(Row):
    title: str = Field(min_length=1, max_length=80)
    status: Literal["draft", "active", "finished", "discarded"]
    source: Literal["manual", "trainer", "import"] = "manual"
    location_id: UUID | None = None
    started_at: AwareDatetime | None = None
    finished_at: AwareDatetime | None = None
    rating: Annotated[int, Field(ge=1, le=5)] | None = None
    notes: Note | None = None


class ExerciseRow(Row):
    workout_id: UUID
    exercise_id: str = Field(max_length=80)
    position: int = Field(ge=0, le=10_000)
    status: Literal["planned", "skipped", "swapped", "removed"] = "planned"
    replaced_by: UUID | None = None
    block: Annotated[int, Field(ge=1, le=1000)] | None = None
    target_sets: int = Field(ge=1, le=50)
    rep_min: Reps | None = None
    rep_max: Reps | None = None
    target_seconds: Seconds | None = None
    target_distance_m: Metres | None = None
    target_weight_kg: Kilos | None = None
    rest_seconds: int = Field(ge=0, le=3600)
    rating: Literal[-1, 1] | None = None
    note: Note | None = None


class SetRow(Row):
    workout_exercise_id: UUID
    warmup: bool = False
    weight_kg: Kilos | None = None
    reps: Reps | None = None
    seconds: Seconds | None = None
    distance_m: Metres | None = None
    reps_left: Annotated[int, Field(ge=0, le=10)] | None = None
    completed_at: AwareDatetime
    deleted: bool = False


class WorkoutChange(BaseModel):
    type: Literal["workout"]
    row: WorkoutRow


class ExerciseChange(BaseModel):
    type: Literal["exercise"]
    row: ExerciseRow


class SetChange(BaseModel):
    type: Literal["set"]
    row: SetRow


Change = TypeAdapter(
    Annotated[WorkoutChange | ExerciseChange | SetChange, Field(discriminator="type")]
)


class Rejected(Exception):
    pass


def apply_changes(db: Session, changes: list[Any]) -> list[dict[str, Any]]:
    """Apply changes in order. Returns the ones that can never be saved.

    One bad change must not block the ones after it, so the phone drops what is
    listed here and tells the user.
    """
    rejected = []
    lock_for_writing(db)
    for index, raw in enumerate(changes):
        try:
            with db.begin_nested():
                _apply(db, Change.validate_python(raw))
                db.flush()
        except ValidationError as error:
            where = ".".join(str(part) for part in error.errors()[0]["loc"])
            rejected.append({"index": index, "reason": f"Invalid value: {where}"})
        except Rejected as error:
            rejected.append({"index": index, "reason": str(error)})
    db.commit()
    if rejected:
        log.warning("Rejected %d of %d changes", len(rejected), len(changes))
    return rejected


def _apply(db: Session, change: WorkoutChange | ExerciseChange | SetChange) -> None:
    values = {
        key: str(value) if isinstance(value, UUID) else value
        for key, value in change.row.model_dump().items()
    }
    match change:
        case WorkoutChange():
            _known(db, Location, values["location_id"], "place")
            _upsert(db, Workout, values)
        case ExerciseChange():
            workout = _known(db, Workout, values["workout_id"], "workout")
            _known(db, Exercise, values["exercise_id"], "exercise")
            _same_parent(db, WorkoutExercise, values, "workout_id")
            _upsert(db, WorkoutExercise, values)
            workout.updated_at = now()
        case SetChange():
            row = _known(db, WorkoutExercise, values["workout_exercise_id"], "workout exercise")
            stored = _same_parent(db, SetLog, values, "workout_exercise_id")
            if stored and stored.deleted:
                values["deleted"] = True  # an old copy must not bring a deleted set back
            _upsert(db, SetLog, values)
            row.workout.updated_at = now()


def _known(db: Session, model: type, id: str | None, name: str) -> Any:
    found = db.get(model, id) if id else None
    if id and not found:
        raise Rejected(f"Unknown {name}")
    return found


def _same_parent(db: Session, model: type, values: dict[str, Any], parent: str) -> Any:
    stored = db.get(model, values["id"])
    if stored and getattr(stored, parent) != values[parent]:
        raise Rejected("This id is already used somewhere else")
    return stored


def _upsert(db: Session, model: type, values: dict[str, Any]) -> None:
    stored = db.get(model, values["id"])
    if not stored:
        db.add(model(**values))
        return
    for key, value in values.items():
        setattr(stored, key, value)


def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None
