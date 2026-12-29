"""Checks what Claude proposes and turns it into cards.

Claude never changes a workout. It can only show a card, and nothing happens
until the user taps it. A card is one of:

{"kind": "workout", "id", "workout": <a workout like the phone keeps them>, "why", "minutes",
    "workout_status"}
{"kind": "change", "id", "workout_id", "why", "changes": [...], "state"}
    state: "open" | "applied" | "dismissed"
{"kind": "memory", "id", "action": "saved"|"changed"|"forgotten", "note": <a memory note>}
"""

import re
from difflib import get_close_matches
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import Exercise, Location, Workout, new_id
from ..history import progress
from ..training import Planned, Weights, plan_seconds
from .context import row_ref

Short = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
TIME_SLACK = 1.15


class Problem(Exception):
    """Told to Claude so it can fix the call. Nothing is shown to the user."""


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Item(Strict):
    """One exercise of a plan."""

    exercise_id: str = Field(
        description="An id from common_exercise_ids, working_weights or search_exercises"
    )
    sets: int = Field(ge=1, le=20)
    reps_min: int | None = Field(None, ge=1, le=100)
    reps_max: int | None = Field(None, ge=1, le=100)
    seconds: int | None = Field(
        None, ge=5, le=7200, description="For timed work instead of reps. The app counts it down."
    )
    rest_seconds: int = Field(ge=0, le=900, description="After each set. The app counts it down.")
    weight_kg: float | None = Field(
        None,
        ge=0,
        le=1000,
        description="Leave it out to use the app's suggestion from working_weights",
    )
    weight_reason: Short | None = Field(
        None, description="Required when weight_kg differs from the app's suggestion"
    )
    note: Short | None = Field(None, description="One short cue shown during the exercise")

    @model_validator(mode="after")
    def _reps_or_seconds(self):
        if self.seconds is None and self.reps_min is None and self.reps_max is None:
            raise ValueError("give reps_min and reps_max, or seconds")
        if self.seconds is not None:
            self.reps_min = self.reps_max = None
        else:
            low = self.reps_min or self.reps_max
            high = self.reps_max or self.reps_min
            self.reps_min, self.reps_max = min(low, high), max(low, high)
        return self


class PlanItem(Item):
    in_turn_with_previous: bool = Field(
        False,
        description="Alternate with the exercise before it, one set each: superset, circuit or "
        "intervals. Rest then comes after each single set.",
    )


class Proposal(Strict):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    place: str | None = Field(None, description="Name of the place. Default: chosen_place")
    minutes_available: int | None = Field(
        None, ge=5, le=240, description="If the user said how long they have"
    )
    why: Short | None = Field(None, description="One sentence shown on the card")
    exercises: list[PlanItem] = Field(min_length=1, max_length=20)


class Swap(Strict):
    action: Literal["swap"]
    row: str = Field(description="The row to replace")
    new: Item = Field(description="The replacement. sets = the sets still to do")


class Add(Strict):
    action: Literal["add"]
    new: Item


class Skip(Strict):
    action: Literal["skip"]
    row: str


class Adjust(Strict):
    action: Literal["adjust"]
    row: str
    sets: int | None = Field(None, ge=1, le=20, description="Total, with the ones already done")
    reps_min: int | None = Field(None, ge=1, le=100)
    reps_max: int | None = Field(None, ge=1, le=100)
    seconds: int | None = Field(None, ge=5, le=7200)
    rest_seconds: int | None = Field(None, ge=0, le=900)
    weight_kg: float | None = Field(None, ge=0, le=1000)


class Update(Strict):
    why: Short = Field(description="One sentence shown on the card")
    changes: list[Annotated[Swap | Add | Skip | Adjust, Field(discriminator="action")]] = Field(
        min_length=1, max_length=20
    )


def workout_card(db: Session, proposal: Proposal, place_id: str | None) -> tuple[dict, list[str]]:
    place = _place(db, proposal.place, place_id)
    workout_id, remarks, rows, block = new_id(), [], [], 0
    advice = progress(db, place.id if place else None)
    for position, item in enumerate(proposal.exercises):
        row = _row(db, item, workout_id, position, place, advice, remarks)
        if item.in_turn_with_previous and rows:
            if rows[-1]["block"] is None:
                block += 1
                rows[-1]["block"] = block
            row["block"] = rows[-1]["block"]
        rows.append(row)
    minutes = estimate(rows)
    limit = proposal.minutes_available
    if limit and minutes > limit * TIME_SLACK:
        raise Problem(
            f"This takes about {minutes} minutes and they have {limit}. "
            "Use fewer exercises or sets, or do some in turn."
        )
    card = {
        "kind": "workout",
        "id": new_id(),
        "why": proposal.why or None,
        "minutes": minutes,
        "workout_status": None,
        "workout": {
            "id": workout_id,
            "title": proposal.title,
            "status": "draft",
            "source": "trainer",
            "location_id": place.id if place else None,
            "started_at": None,
            "finished_at": None,
            "rating": None,
            "notes": None,
            "exercises": rows,
        },
    }
    return card, remarks


def change_card(db: Session, update: Update, workout: Workout) -> tuple[dict, list[str]]:
    place = db.get(Location, workout.location_id) if workout.location_id else None
    advice = progress(db, workout.location_id)
    remarks: list[str] = []
    rows = {row_ref(r.id): r for r in workout.exercises if r.status == "planned"}
    position = max((r.position for r in workout.exercises), default=-1) + 1
    changes = []
    for change in update.changes:
        old = None
        if change.action != "add":
            old = rows.get(change.row[:8])
            if not old:
                raise Problem(f"Unknown row {change.row!r}. Open rows: {', '.join(rows) or 'none'}")
        # The exercise is for showing the change after the workout is gone from the phone.
        target = {"row_id": old.id, "exercise_id": old.exercise_id} if old else {}
        match change:
            case Swap():
                row = _row(db, change.new, workout.id, old.position, place, advice, remarks)
                changes.append({"action": "swap", **target, "row": row})
            case Add():
                row = _row(db, change.new, workout.id, position, place, advice, remarks)
                position += 1
                changes.append({"action": "add", "row": row})
            case Skip():
                changes.append({"action": "skip", **target})
            case Adjust():
                patch = _patch(change, old, place, remarks)
                if not patch:
                    raise Problem(f"Say what to adjust in row {change.row}")
                changes.append({"action": "adjust", **target, "patch": patch})
    card = {
        "kind": "change",
        "id": new_id(),
        "workout_id": workout.id,
        "why": update.why,
        "changes": changes,
        "state": "open",
    }
    return card, remarks


def estimate(rows: list[dict]) -> int:
    plan = [
        Planned(
            sets=r["target_sets"],
            rest_seconds=r["rest_seconds"],
            rep_min=r["rep_min"],
            rep_max=r["rep_max"],
            seconds=r["target_seconds"],
            block=r["block"],
        )
        for r in rows
    ]
    return max(1, round(plan_seconds(plan) / 60))


def _patch(change: Adjust, old: Any, place: Location | None, remarks: list[str]) -> dict:
    patch: dict[str, Any] = {}
    if change.sets is not None:
        patch["target_sets"] = change.sets
    if change.seconds is not None:
        patch |= {"target_seconds": change.seconds, "rep_min": None, "rep_max": None}
    elif change.reps_min or change.reps_max:
        low, high = change.reps_min or change.reps_max, change.reps_max or change.reps_min
        patch |= {"rep_min": min(low, high), "rep_max": max(low, high), "target_seconds": None}
    if change.rest_seconds is not None:
        patch["rest_seconds"] = change.rest_seconds
    if change.weight_kg is not None:
        patch["target_weight_kg"] = _loadable(old.exercise, change.weight_kg, place, remarks)
    return patch


def _place(db: Session, name: str | None, place_id: str | None) -> Location | None:
    places = list(db.scalars(select(Location).where(Location.archived_at.is_(None))))
    if name:
        found = next((p for p in places if p.name.lower() == name.strip().lower()), None)
        if not found:
            raise Problem(f"Unknown place {name!r}. Places: {', '.join(p.name for p in places)}")
        return found
    return next((p for p in places if p.id == place_id), None) or min(
        places, key=lambda p: p.position, default=None
    )


def find_exercise(db: Session, id: str) -> Exercise:
    exercise = db.get(Exercise, id)
    if exercise and not exercise.archived_at:
        return exercise
    usable = list(db.scalars(select(Exercise).where(Exercise.archived_at.is_(None))))
    words = re.split(r"[^a-z0-9]+", id.lower().strip("_ "))
    close = [e.id for e in usable if e.common and all(w in e.id.lower() for w in words)]
    close += get_close_matches(id, [e.id for e in usable if e.id not in close], 5, 0.5)
    close = close[:6]
    hint = f" Close matches: {', '.join(close)}." if close else ""
    raise Problem(f"Unknown exercise_id {id!r}.{hint} Use search_exercises to find ids.")


def _weights(exercise: Exercise, place: Location | None) -> Weights:
    gear = (
        next((q for q in place.equipment if q.equipment == exercise.equipment), None)
        if place
        else None
    )
    return Weights(gear.min_kg, gear.step_kg, gear.max_kg) if gear else Weights()


def _loadable(
    exercise: Exercise, wanted: float, place: Location | None, remarks: list[str]
) -> float:
    weight = _weights(exercise, place).at_most(wanted)
    if weight != wanted:
        remarks.append(f"{exercise.id}: {wanted:g} kg can't be loaded there, used {weight:g} kg")
    return weight


def _row(
    db: Session,
    item: Item,
    workout_id: str,
    position: int,
    place: Location | None,
    advice: dict[str, dict],
    remarks: list[str],
) -> dict[str, Any]:
    exercise = find_exercise(db, item.exercise_id)
    if place and exercise.equipment != "body only":
        if exercise.equipment not in {q.equipment for q in place.equipment}:
            raise Problem(
                f"{place.name} has no {exercise.equipment}, which {exercise.id} needs. "
                "Choose another exercise."
            )
    if exercise.log_type in ("time", "distance") and item.seconds is None:
        raise Problem(f"{exercise.id} is timed: give seconds instead of reps")
    weight = None
    if item.weight_kg:
        weight = _loadable(exercise, item.weight_kg, place, remarks)
        suggestion = (advice.get(exercise.id) or {}).get("suggestion") or {}
        suggested = suggestion.get("weight_kg")
        if suggested == weight:
            weight = None  # the app fills in its own suggestion, with the reps that go with it
        elif suggested and not item.weight_reason:
            raise Problem(
                f"{exercise.id}: the app suggests {suggested:g} kg. Leave weight_kg out, "
                "or explain the different weight in weight_reason."
            )
    note = " ".join(x for x in (item.weight_reason if weight else None, item.note) if x)
    return {
        "id": new_id(),
        "workout_id": workout_id,
        "exercise_id": exercise.id,
        "position": position,
        "status": "planned",
        "replaced_by": None,
        "block": None,
        "target_sets": item.sets,
        "rep_min": item.reps_min,
        "rep_max": item.reps_max,
        "target_seconds": item.seconds,
        "target_distance_m": None,
        "target_weight_kg": weight,
        "rest_seconds": item.rest_seconds,
        "rating": None,
        "note": note or None,
        "sets": [],
    }
