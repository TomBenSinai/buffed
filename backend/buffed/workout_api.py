"""API for exercises, places and workouts."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import select

from .db import Exercise, Location, LocationEquipment, Workout, new_id, now
from .deps import Db
from .history import (
    active_workout,
    exercise_history,
    finished_workouts,
    progress,
    stats,
    summary_dict,
    workout_dict,
    workout_records,
)
from .library import EQUIPMENT, active_locations, exercise_dict, location_dict
from .sync import apply_changes

router = APIRouter()

Muscle = Literal[
    "abdominals", "abductors", "adductors", "biceps", "calves", "chest", "forearms", "glutes",
    "hamstrings", "lats", "lower back", "middle back", "neck", "quadriceps", "shoulders",
    "traps", "triceps",
]  # fmt: skip
EquipmentName = Literal[
    "body only", "barbell", "dumbbell", "cable", "machine", "kettlebells", "e-z curl bar",
    "medicine ball", "bands", "exercise ball", "foam roll", "other",
]  # fmt: skip
Kilos = Annotated[float, Field(ge=0, le=1000)]


def _name(limit: int) -> Any:
    return Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=limit)]


class CustomExercise(BaseModel):
    name: _name(80)
    log_type: Literal["weight_reps", "reps", "time", "distance"]
    equipment: EquipmentName
    primary_muscles: list[Muscle] = Field(min_length=1, max_length=5)


class EquipmentBody(BaseModel):
    name: Literal[tuple(EQUIPMENT)]
    min_kg: Kilos | None = None
    step_kg: Annotated[float, Field(ge=0.25, le=100)] | None = None
    max_kg: Kilos | None = None

    @model_validator(mode="after")
    def _ordered(self):
        if self.min_kg is not None and self.max_kg is not None and self.max_kg < self.min_kg:
            raise ValueError("The heaviest weight is below the lightest")
        return self


class LocationBody(BaseModel):
    name: _name(40)
    equipment: list[EquipmentBody] = Field(max_length=len(EQUIPMENT))


class SyncBody(BaseModel):
    changes: list[Any] = Field(max_length=500)


# -- exercises ----------------------------------------------------------------


@router.get("/exercises")
def list_exercises(db: Db) -> list[dict]:
    return [exercise_dict(e) for e in db.scalars(select(Exercise).order_by(Exercise.name))]


@router.get("/exercises/{exercise_id}")
def read_exercise(exercise_id: str, db: Db) -> dict:
    exercise = _get(db, Exercise, exercise_id, "exercise")
    return {
        **exercise_dict(exercise),
        "level": exercise.level,
        "instructions": exercise.instructions,
        "history": exercise_history(db, exercise_id),
    }


@router.post("/exercises", status_code=201)
def create_exercise(body: CustomExercise, db: Db) -> dict:
    exercise = Exercise(
        id=new_id(),
        **body.model_dump(),
        category="strength",
        compound=False,
        secondary_muscles=[],
        instructions=[],
        common=False,
        source="custom",
    )
    db.add(exercise)
    db.commit()
    return exercise_dict(exercise)


@router.delete("/exercises/{exercise_id}")
def archive_exercise(exercise_id: str, db: Db) -> dict:
    """Hide a custom exercise. Workouts that used it keep it."""
    exercise = _get(db, Exercise, exercise_id, "exercise")
    if exercise.source != "custom":
        raise HTTPException(400, "Only your own exercises can be removed.")
    exercise.archived_at = now()
    db.commit()
    return {"ok": True}


# -- places -------------------------------------------------------------------


@router.get("/locations")
def list_locations(db: Db) -> list[dict]:
    return [location_dict(x) for x in active_locations(db)]


@router.post("/locations", status_code=201)
def create_location(body: LocationBody, db: Db) -> dict:
    location = Location(id=new_id(), position=len(active_locations(db)))
    db.add(location)
    return _save_location(db, location, body)


@router.put("/locations/{location_id}")
def update_location(location_id: UUID, body: LocationBody, db: Db) -> dict:
    return _save_location(db, _get(db, Location, str(location_id), "place"), body)


@router.delete("/locations/{location_id}")
def archive_location(location_id: UUID, db: Db) -> dict:
    location = _get(db, Location, str(location_id), "place")
    if len(active_locations(db)) == 1:
        raise HTTPException(400, "Keep at least one place.")
    location.archived_at = now()
    db.commit()
    return {"ok": True}


def _save_location(db: Db, location: Location, body: LocationBody) -> dict:
    location.name = body.name
    wanted = {item.name: item for item in body.equipment}
    location.equipment = [q for q in location.equipment if q.equipment in wanted]
    known = {q.equipment: q for q in location.equipment}
    for name, item in wanted.items():
        row = known.get(name)
        if not row:
            row = LocationEquipment(equipment=name)
            location.equipment.append(row)
        row.min_kg, row.step_kg, row.max_kg = item.min_kg, item.step_kg, item.max_kg
    db.commit()
    return location_dict(location)


# -- workouts -----------------------------------------------------------------


@router.get("/progress")
def read_progress(db: Db, location_id: UUID | None = None) -> dict:
    return progress(db, str(location_id) if location_id else None)


@router.post("/sync")
def sync(body: SyncBody, db: Db) -> dict:
    return {"rejected": apply_changes(db, body.changes)}


@router.get("/workouts/active")
def read_active(db: Db) -> dict | None:
    workout = active_workout(db)
    return workout_dict(workout) if workout else None


@router.get("/workouts")
def list_workouts(
    db: Db,
    before: AwareDatetime | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> list[dict]:
    return [summary_dict(w) for w in finished_workouts(db, before, limit)]


@router.get("/workouts/recent")
def read_recent(db: Db) -> list[dict]:
    """The last workouts in full. The phone keeps them, to repeat one without a connection."""
    return [workout_dict(w) for w in finished_workouts(db, limit=5)]


@router.get("/stats")
def read_stats(db: Db) -> dict:
    return stats(db)


@router.get("/workouts/{workout_id}")
def read_workout(workout_id: UUID, db: Db) -> dict:
    workout = _get(db, Workout, str(workout_id), "workout")
    return {
        **workout_dict(workout),
        "volume_kg": summary_dict(workout)["volume_kg"],
        "records": workout_records(db, workout),
    }


def _get(db: Db, model: type, id: str, name: str) -> Any:
    found = db.get(model, id)
    if not found:
        raise HTTPException(404, f"This {name} doesn't exist.")
    return found
