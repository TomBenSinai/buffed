"""The exercise library and the places you train."""

import hashlib
import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import Exercise, Location, LocationEquipment, SessionFactory, get_setting, set_setting

DATA = Path(__file__).parent / "data" / "exercises.json"
SOURCE = "free-exercise-db"

# (lightest, step, heaviest) in kg. Starting points: every place can be edited.
EQUIPMENT: dict[str, tuple[float | None, float | None, float | None]] = {
    "barbell": (20, 2.5, None),
    "dumbbell": (2, 2, 50),
    "cable": (2.5, 2.5, None),
    "machine": (5, 5, None),
    "kettlebells": (4, 4, 32),
    "e-z curl bar": (10, 2.5, None),
    "medicine ball": (1, 1, 10),
    "bands": (None, None, None),
    "exercise ball": (None, None, None),
    "foam roll": (None, None, None),
    "other": (None, 2.5, None),
}
"""`body only` isn't listed: it is available everywhere."""

FIXED_WEIGHTS = {"cable", "machine"}
"""40 kg on one machine isn't 40 kg on another, so these are compared per place."""


def seed(sessions: SessionFactory) -> None:
    """Load or refresh the bundled exercises. Custom exercises are never touched."""
    raw = DATA.read_bytes()
    version = hashlib.sha256(raw).hexdigest()[:16]
    with sessions() as db:
        if get_setting(db, "library_version") != version:
            for row in json.loads(raw):
                db.merge(Exercise(**row, source=SOURCE))
            set_setting(db, "library_version", version)
        if not db.scalar(select(Location.id).limit(1)):
            gym = Location(name="Gym", position=0)
            gym.equipment = [_equipment(name) for name in EQUIPMENT]
            db.add_all([gym, Location(name="Home", position=1)])
        db.commit()


def _equipment(name: str) -> LocationEquipment:
    lightest, step, heaviest = EQUIPMENT[name]
    return LocationEquipment(equipment=name, min_kg=lightest, step_kg=step, max_kg=heaviest)


def exercise_dict(e: Exercise) -> dict:
    """The short form for lists. Instructions are only in the detail view."""
    return {
        "id": e.id,
        "name": e.name,
        "log_type": e.log_type,
        "category": e.category,
        "equipment": e.equipment,
        "compound": e.compound,
        "primary_muscles": e.primary_muscles,
        "secondary_muscles": e.secondary_muscles,
        "common": e.common,
        "custom": e.source == "custom",
        "archived": e.archived_at is not None,
    }


def location_dict(location: Location) -> dict:
    return {
        "id": location.id,
        "name": location.name,
        "equipment": [
            {"name": q.equipment, "min_kg": q.min_kg, "step_kg": q.step_kg, "max_kg": q.max_kg}
            for q in location.equipment
        ],
    }


def active_locations(db: Session) -> list[Location]:
    return list(
        db.scalars(
            select(Location).where(Location.archived_at.is_(None)).order_by(Location.position)
        )
    )
