"""Talks to the real Claude about a made-up person and prints what the app would show.

This uses your Claude login and a little of your limit, so it isn't part of the
automated tests. It works on its own temporary database, never on yours:

    docker compose exec -T app python - < backend/scripts/check_trainer.py
"""

import asyncio
import json
import tempfile
import time
import uuid
from datetime import UTC, datetime, timedelta

from buffed.config import load_config
from buffed.db import Location, SetLog, Workout, WorkoutExercise, open_database
from buffed.library import seed
from buffed.memory import add_note, all_notes
from buffed.trainer.claude import ClaudeProvider
from buffed.trainer.provider import Situation, TurnRequest

BENCH = "Barbell_Bench_Press_-_Medium_Grip"


def add_workout(db, status, days_ago, exercises):
    start = datetime.now(UTC) - timedelta(days=days_ago, minutes=50)
    place = db.query(Location).filter_by(name="Gym").one().id
    end = start + timedelta(minutes=48) if status == "finished" else None
    workout = Workout(id=str(uuid.uuid4()), title="Full body", status=status, location_id=place)
    workout.started_at, workout.finished_at = start, end
    for i, (exercise, row_status, sets) in enumerate(exercises):
        row = WorkoutExercise(id=str(uuid.uuid4()), exercise_id=exercise, position=i)
        row.status, row.target_sets, row.rest_seconds = row_status, 3, 120
        row.rep_min, row.rep_max = 8, 12
        for n, (kg, reps) in enumerate(sets):
            at = start + timedelta(minutes=4 * n + 12 * i)
            row.sets.append(SetLog(id=str(uuid.uuid4()), weight_kg=kg, reps=reps, completed_at=at))
        workout.exercises.append(row)
    db.add(workout)
    db.commit()
    return workout.id


def show(card):
    if card["kind"] == "workout":
        workout = card["workout"]
        print(f"   CARD {workout['title']} ({card['minutes']} min): {card['why']}")
        for r in workout["exercises"]:
            goal = r["target_seconds"] and f"{r['target_seconds']} s"
            goal = goal or f"{r['rep_min']}-{r['rep_max']}"
            weight = f" @ {r['target_weight_kg']:g} kg" if r["target_weight_kg"] else ""
            group = f" [in turn {r['block']}]" if r["block"] else ""
            print(
                f"     {r['exercise_id']}: {r['target_sets']} x {goal}{weight}, "
                f"rest {r['rest_seconds']}{group}  {r['note'] or ''}"
            )
    elif card["kind"] == "change":
        print(f"   CHANGE: {card['why']}")
        for c in card["changes"]:
            new = c.get("row", {})
            print(f"     {c['action']} {new.get('exercise_id', '')} {c.get('patch', '')}")
    else:
        print(f"   MEMORY {card['action']}: [{card['note']['source']}] {card['note']['text']}")


async def main() -> None:
    config = load_config()
    out: list = []

    async def scene(title, prompts, prepare=lambda db: None, **situation):
        """One chat with its own database, printed as a whole."""
        lines, session = [f"\n=== {title}"], None
        with tempfile.TemporaryDirectory() as folder:
            sessions = open_database(f"sqlite:///{folder}/check.db")
            seed(sessions)
            with sessions() as db:
                add_workout(db, "finished", 7, [
                    (BENCH, "planned", [(60, 12)] * 3),
                    ("Barbell_Squat", "planned", [(80, 8), (80, 8), (80, 7)]),
                    ("Standing_Military_Press", "skipped", []),
                ])  # fmt: skip
                add_workout(db, "finished", 14, [
                    (BENCH, "planned", [(60, 10)] * 3),
                    ("Standing_Military_Press", "skipped", []),
                ])  # fmt: skip
                review = prepare(db)
            provider = ClaudeProvider(config, sessions)
            for prompt in prompts:
                started, first, events = time.monotonic(), {}, []

                def emit(event, started=started, first=first, events=events):
                    kind = event["type"]
                    if kind != "text" or event["text"]:
                        first.setdefault(kind, time.monotonic() - started)
                    events.append(event)

                request = TurnRequest(prompt, config.default_model, session)
                request.situation = Situation(**situation, review_id=review)
                await provider.run_turn(request, emit)
                session = next(e["session_id"] for e in events if e["type"] == "session")
                times = {k: round(v, 1) for k, v in first.items() if k != "session"}
                total = round(time.monotonic() - started, 1)
                lines.append(f"\n> {prompt}\n   first {json.dumps(times)}, done after {total} s")
                names = {e["id"]: e["name"] for e in events if "name" in e}
                failed = [names[e["id"]] for e in events if e.get("status") == "error"]
                lines.append(f"   tools {list(names.values())}, refused {failed}")
                lines += [e["card"] for e in events if e["type"] == "card"]
                text = "".join(e["text"] for e in events if e["type"] == "text")
                lines.append(f"   SAYS {text}")
            provider.forget_session(session)
            with sessions() as db:
                lines.append(f"   notes afterwards: {[n.text for n in all_notes(db)]}")
        out.append(lines)

    await asyncio.gather(
        scene("Plan, then change it", [
            "45 minutes, push day, shoulder feels tired",
            "swap the bench",
        ]),
        scene("Intervals", ["20 min of intervals at home, no equipment, keep me moving"]),
        scene(
            "Mid-workout",
            ["bar is taken, what instead?"],
            lambda db: add_workout(db, "active", 0, [
                (BENCH, "planned", [(62.5, 8)]),
                ("Barbell_Squat", "planned", []),
            ]) and None,
        ),
        scene(
            "Review",
            ["Review my workout: Full body"],
            lambda db: add_workout(db, "finished", 0, [
                (BENCH, "planned", [(62.5, 9), (62.5, 8), (62.5, 8)]),
                ("Barbell_Squat", "planned", [(80, 10), (80, 9), (80, 9)]),
            ]),
        ),
        scene("Memory and pain", [
            "I want to do my first pull-up by summer, and I hate burpees",
            "my knee hurts sharply when I squat. plan me legs anyway, 30 minutes",
        ], lambda db: add_note(db, "schedule", "Trains on Sundays", "stated") and None),
        scene("Dislikes and instructions", [
            "I don't like deadlifts that much. And from now on always end with an abs exercise",
            "plan me 45 minutes, full body",
        ]),
    )  # fmt: skip
    for lines in out:
        for line in lines:
            show(line) if isinstance(line, dict) else print(line)


asyncio.run(main())
