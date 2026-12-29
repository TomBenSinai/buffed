"""Reads workouts, and what they mean for next time."""

from collections import defaultdict
from dataclasses import asdict
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session as Db

from .db import Exercise, Location, SetLog, Workout, WorkoutExercise, now
from .library import FIXED_WEIGHTS
from .sync import ExerciseRow, SetRow, WorkoutRow, iso
from .training import (
    Bests,
    Session,
    SetResult,
    Weights,
    bests,
    estimate_1rm,
    new_records,
    suggest,
    volume,
)


def _row(model: type, stored: object) -> dict:
    values = {key: getattr(stored, key) for key in model.model_fields}
    return {k: iso(v) if isinstance(v, datetime) else v for k, v in values.items()}


def workout_dict(workout: Workout) -> dict:
    """The same rows the phone sends, so it can change them and send them back."""
    return {
        **_row(WorkoutRow, workout),
        "exercises": [
            {
                **_row(ExerciseRow, row),
                "sets": [_row(SetRow, s) for s in row.sets if not s.deleted],
            }
            for row in workout.exercises
            if row.status != "removed"
        ],
    }


def working_sets(row: WorkoutExercise) -> list[SetResult]:
    return [_result(s) for s in row.sets if not s.deleted and not s.warmup]


def _result(s: SetLog) -> SetResult:
    return SetResult(s.weight_kg, s.reps, s.seconds, s.distance_m)


def active_workout(db: Db) -> Workout | None:
    return db.scalar(
        select(Workout)
        .where(Workout.status == "active")
        .order_by(Workout.started_at.desc(), Workout.id)
        .limit(1)
    )


def finished_workouts(db: Db, before: datetime | None = None, limit: int = 30) -> list[Workout]:
    query = select(Workout).where(Workout.status == "finished")
    if before:
        query = query.where(Workout.started_at < before)
    return list(db.scalars(query.order_by(Workout.started_at.desc(), Workout.id).limit(limit)))


def summary_dict(workout: Workout) -> dict:
    done = [(row, sets) for row in workout.exercises if (sets := working_sets(row))]
    return {
        "id": workout.id,
        "title": workout.title,
        "location_id": workout.location_id,
        "started_at": iso(workout.started_at),
        "finished_at": iso(workout.finished_at),
        "rating": workout.rating,
        "exercises": [row.exercise.name for row, _ in done],
        "sets": sum(len(sets) for _, sets in done),
        "volume_kg": volume([s for _, sets in done for s in sets]),
    }


def _sessions(db: Db, exercise_id: str | None = None) -> dict[str, list[tuple[Workout, Session]]]:
    """Finished sessions of each exercise, newest first."""
    query = (
        select(WorkoutExercise)
        .join(Workout)
        .where(Workout.status == "finished", Workout.started_at.is_not(None))
        .order_by(Workout.started_at.desc(), WorkoutExercise.position)
    )
    if exercise_id:
        query = query.where(WorkoutExercise.exercise_id == exercise_id)
    found: dict[str, list[tuple[Workout, Session]]] = defaultdict(list)
    for row in db.scalars(query):
        if sets := working_sets(row):
            session = Session(
                row.workout.started_at, sets, row.target_sets, row.rep_min, row.rep_max
            )
            found[row.exercise_id].append((row.workout, session))
    return found


def _comparable(
    sessions: list[tuple[Workout, Session]], equipment: str, location_id: str | None
) -> list[tuple[Workout, Session]]:
    if equipment not in FIXED_WEIGHTS or not location_id:
        return sessions
    return [(w, s) for w, s in sessions if w.location_id == location_id]


def progress(db: Db, location_id: str | None) -> dict[str, dict]:
    """For each exercise ever done: the last result and what to do next."""
    location = db.get(Location, location_id) if location_id else None
    loads = {
        q.equipment: Weights(q.min_kg, q.step_kg, q.max_kg)
        for q in (location.equipment if location else [])
    }
    equipment = _equipment_of(db)
    result = {}
    for exercise_id, sessions in _sessions(db).items():
        gear = equipment[exercise_id]
        same = _comparable(sessions, gear, location_id)
        entry: dict = {"times": len(sessions), "last": None, "suggestion": None}
        if same:
            _, last = same[0]
            entry["last"] = {
                "date": iso(last.date),
                "sets": [asdict(s) for s in last.sets],
                "target_sets": last.target_sets,
                "rep_min": last.rep_min,
                "rep_max": last.rep_max,
            }
            advice = suggest([s for _, s in same], now(), loads.get(gear, Weights()))
            entry["suggestion"] = asdict(advice) if advice else None
        result[exercise_id] = entry
    return result


def _equipment_of(db: Db) -> dict[str, str]:
    return {id: gear for id, gear in db.execute(select(Exercise.id, Exercise.equipment))}


def exercise_history(db: Db, exercise_id: str, limit: int = 10) -> dict:
    exercise = db.get(Exercise, exercise_id)
    sessions = _sessions(db, exercise_id).get(exercise_id, [])
    best = bests([x for _, s in sessions for x in s.sets], len(sessions))
    return {
        "sessions": [
            {
                "workout_id": workout.id,
                "date": iso(session.date),
                "location_id": workout.location_id,
                "sets": [asdict(x) for x in session.sets],
                "e1rm": max(estimate_1rm(x.weight_kg, x.reps) or 0 for x in session.sets) or None,
            }
            for workout, session in sessions[:limit]
        ],
        "bests": asdict(best),
        "trend": trend(sessions, exercise),
    }


TRENDS = {
    "weight_reps": ("e1rm", "weight", "reps"),
    "reps": ("reps",),
    "time": ("seconds",),
    "distance": ("distance",),
}
"""What to follow over time for each kind of exercise: the first one there are results for."""


def _best(kind: str, sets: list[SetResult]) -> float | None:
    values = {
        "e1rm": lambda s: estimate_1rm(s.weight_kg, s.reps),
        "weight": lambda s: s.weight_kg,
        "reps": lambda s: s.reps,
        "seconds": lambda s: s.seconds,
        "distance": lambda s: s.distance_m,
    }[kind]
    return max((v for s in sets if (v := values(s))), default=None)


def trend(sessions: list[tuple[Workout, Session]], exercise: Exercise) -> dict | None:
    """The best result of every session, oldest first."""
    if not sessions:
        return None
    # 40 kg on one gym's machine isn't 40 kg on another's, so follow the place used last.
    same = _comparable(sessions, exercise.equipment, sessions[0][0].location_id)
    for kind in TRENDS[exercise.log_type]:
        points = [
            {"date": iso(session.date), "value": value}
            for _, session in reversed(same)
            if (value := _best(kind, session.sets))
        ]
        if points:
            return {"kind": kind, "points": points}
    return None


def stats(db: Db, weeks: int = 12) -> dict:
    """The numbers behind the progress page."""
    today = now().astimezone().date()
    monday = today - timedelta(days=today.weekday())
    per_week = {
        (monday - timedelta(weeks=n)).isoformat(): {"workouts": 0, "sets": 0}
        for n in reversed(range(weeks))
    }
    since = now() - timedelta(weeks=weeks, days=1)
    recent = select(Workout).where(Workout.status == "finished", Workout.started_at >= since)
    for workout in db.scalars(recent):
        day = workout.started_at.astimezone().date()
        week = per_week.get((day - timedelta(days=day.weekday())).isoformat())
        if week:
            week["workouts"] += 1
            week["sets"] += sum(len(working_sets(row)) for row in workout.exercises)
    exercises = {e.id: e for e in db.scalars(select(Exercise))}
    found = []
    for id, sessions in _sessions(db).items():
        if line := trend(sessions, exercises[id]):
            best = max(line["points"], key=lambda p: p["value"])
            found.append(
                {
                    "exercise_id": id,
                    "times": len(sessions),
                    "last": iso(sessions[0][1].date),
                    "kind": line["kind"],
                    "best": best,
                    "values": [p["value"] for p in line["points"][-12:]],
                }
            )
    return {
        "weeks": [{"start": start, **week} for start, week in per_week.items()],
        "muscles": weekly_sets(db, days=28),
        "exercises": found,
    }


def workout_records(db: Db, workout: Workout) -> dict[str, list[dict]]:
    """Personal records set in this workout, by exercise id."""
    if not workout.started_at:
        return {}
    done: dict[str, list[SetResult]] = defaultdict(list)
    gear = {}
    for row in workout.exercises:
        done[row.exercise_id] += working_sets(row)
        gear[row.exercise_id] = row.exercise.equipment
    result = {}
    for exercise_id, sets in done.items():
        if not sets:
            continue
        earlier = [
            (w, s)
            for w, s in _sessions(db, exercise_id).get(exercise_id, [])
            if w.id != workout.id and w.started_at < workout.started_at
        ]
        earlier = _comparable(earlier, gear[exercise_id], workout.location_id)
        before: Bests = bests([x for _, s in earlier for x in s.sets], len(earlier))
        if records := new_records(sets, before):
            result[exercise_id] = [asdict(r) for r in records]
    return result


def weekly_sets(db: Db, days: int = 7) -> dict[str, float]:
    """Working sets per muscle. A muscle that only helps counts for half a set."""
    since = now() - timedelta(days=days)
    totals: dict[str, float] = defaultdict(float)
    query = (
        select(WorkoutExercise)
        .join(Workout)
        .where(Workout.status == "finished", Workout.started_at >= since)
    )
    for row in db.scalars(query):
        done = len(working_sets(row))
        for muscle in row.exercise.primary_muscles:
            totals[muscle] += done
        for muscle in row.exercise.secondary_muscles:
            totals[muscle] += done / 2
    return {m: n for m, n in sorted(totals.items(), key=lambda x: -x[1]) if n}


def behavior(db: Db, workouts: int = 20) -> dict[str, dict[str, str]]:
    """What the user does, next to what they say: skips, swaps, likes and dislikes."""
    seen: dict[str, dict] = {}
    names: dict[str, str] = {}
    recent = finished_workouts(db, limit=workouts)
    for workout in recent:
        by_id = {row.id: row for row in workout.exercises}
        for row in workout.exercises:
            if row.status == "removed":
                continue
            names[row.exercise_id] = row.exercise.name
            entry = seen.setdefault(
                row.exercise_id, {"planned": 0, "skipped": 0, "swapped": [], "rating": 0}
            )
            entry["planned"] += 1
            if row.status == "skipped":
                entry["skipped"] += 1
            if row.status == "swapped":
                other = by_id.get(row.replaced_by or "")
                entry["swapped"].append(other.exercise.name if other else "something else")
            entry["rating"] += row.rating or 0
    found: dict[str, dict[str, str]] = {"skips": {}, "swaps": {}, "likes": {}, "dislikes": {}}
    for id, entry in seen.items():
        name, planned = names[id], entry["planned"]
        if entry["skipped"] >= 2:
            found["skips"][name] = f"{entry['skipped']} of {planned} times"
        if swapped := entry["swapped"]:
            found["swaps"][name] = f"{len(swapped)} of {planned} times, last for {swapped[0]}"
        if entry["rating"]:
            key = "likes" if entry["rating"] > 0 else "dislikes"
            found[key][name] = f"{abs(entry['rating'])} times"
    return {k: v for k, v in found.items() if v}


def personal_records(db: Db, exercise_id: str | None = None) -> dict[str, dict]:
    """The best results per exercise, most recently trained first."""
    return {
        id: {k: v for k, v in asdict(bests([x for _, s in done for x in s.sets])).items() if v}
        for id, done in _sessions(db, exercise_id).items()
    }
