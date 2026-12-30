"""What the trainer's tools do, and above all what they refuse."""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, text, update
from sqlalchemy.exc import DatabaseError

from buffed.db import (
    Exercise,
    Location,
    LocationEquipment,
    MemoryNote,
    SetLog,
    Workout,
    WorkoutExercise,
    trainer_sessions,
)
from buffed.library import seed
from buffed.trainer.context import right_now, trainer_context
from buffed.trainer.provider import Situation
from buffed.trainer.tools import build_tools
from buffed.training import Planned, plan_seconds

BENCH = "Barbell_Bench_Press_-_Medium_Grip"


@pytest.fixture
def library(sessions):
    seed(sessions)
    return sessions


@pytest.fixture
def place(library):
    with library() as db:
        return {p.name: p.id for p in db.query(Location)}


@pytest.fixture
def call(library):
    """call(tool, args) -> (is_error, answer for Claude, cards shown)"""

    def _call(name, args=None, **situation):
        events = []
        tools = build_tools(trainer_sessions(library), events.append, Situation(**situation))
        found = next(t for t in tools if t.name == name)
        result = asyncio.run(found.handler(args or {}))
        answer = result["content"][0]["text"]
        cards = [e["card"] for e in events]
        return result.get("is_error", False), answer, cards

    return _call


@pytest.fixture
def log(library):
    """Store a workout: log("finished", [(exercise, status, [(kg, reps), ...])], days_ago=3)"""

    def _log(status, exercises, days_ago=0, place_id=None, **extra):
        start = datetime.now(UTC) - timedelta(days=days_ago, hours=1)
        workout = Workout(
            id=str(uuid.uuid4()),
            title="Push",
            status=status,
            location_id=place_id,
            started_at=start,
            finished_at=start + timedelta(minutes=50) if status == "finished" else None,
        )
        rows = []
        for i, (exercise, row_status, sets) in enumerate(exercises):
            row = WorkoutExercise(
                id=str(uuid.uuid4()),
                exercise_id=exercise,
                position=i,
                status=row_status,
                target_sets=3,
                rep_min=8,
                rep_max=12,
                rest_seconds=120,
                **extra,
            )
            row.sets = [
                SetLog(
                    id=str(uuid.uuid4()),
                    weight_kg=kg,
                    reps=reps,
                    completed_at=start + timedelta(minutes=n),
                )
                for n, (kg, reps) in enumerate(sets)
            ]
            rows.append(row)
        workout.exercises = rows
        with library() as db:
            db.add(workout)
            db.commit()
        return workout.id, [r.id for r in rows]

    return _log


def item(exercise_id=BENCH, **values):
    return {
        "exercise_id": exercise_id,
        "sets": 3,
        "reps_min": 8,
        "reps_max": 12,
        "rest_seconds": 120,
    } | values


def plank(**values):
    return {"exercise_id": "Plank", "sets": 3, "seconds": 40, "rest_seconds": 20} | values


# -- proposing ----------------------------------------------------------------


def test_a_proposal_is_a_draft_and_saves_nothing(call, library, place):
    failed, answer, [card] = call(
        "propose_workout",
        {
            "title": "Push",
            "why": "Easy on the shoulder",
            "exercises": [item(), plank(in_turn_with_previous=True), item("Pushups")],
        },
        place_id=place["Gym"],
    )
    assert not failed and "estimated_minutes" in answer
    workout = card["workout"]
    assert (workout["status"], workout["source"]) == ("draft", "trainer")
    bench, core, pushups = workout["exercises"]
    assert bench["block"] == core["block"] == 1 and pushups["block"] is None
    assert (core["target_seconds"], core["rep_min"], core["rest_seconds"]) == (40, None, 20)
    with library() as db:
        assert db.query(Workout).count() == 0


def test_a_card_can_be_started_through_the_normal_sync(client, call, place):
    _, _, [card] = call("propose_workout", {"title": "Push", "exercises": [item()]})
    exercises = card["workout"].pop("exercises")
    changes = [{"type": "workout", "row": {**card["workout"], "status": "active"}}]
    changes += [
        {"type": "exercise", "row": {k: v for k, v in e.items() if k != "sets"}} for e in exercises
    ]
    assert client.post("/api/sync", json={"changes": changes}).json() == {"rejected": []}
    active = client.get("/api/workouts/active").json()
    assert active["source"] == "trainer" and len(active["exercises"]) == 1


@pytest.mark.parametrize(
    ("exercises", "says"),
    [
        ([item("Bench_Pres")], "Unknown exercise_id"),
        ([item("Barbell_Bench_Press")], BENCH),  # suggests the right id
        ([item(reps_min=None, reps_max=None)], "reps_min"),
        ([item("Plank")], "timed"),
        ([item(sets=0)], "sets"),
        ([item(rest_seconds=-1)], "rest_seconds"),
        ([], "exercises"),
        ([item(shell="rm -rf /")], "shell"),
    ],
)
def test_bad_proposals_are_explained_and_not_shown(call, place, exercises, says):
    failed, answer, cards = call(
        "propose_workout", {"title": "x", "exercises": exercises}, place_id=place["Gym"]
    )
    assert failed and says in answer and cards == []


def test_archived_exercises_cannot_be_proposed(call, library):
    with library() as db:
        db.get(Exercise, BENCH).archived_at = datetime.now(UTC)
        db.commit()
    assert call("propose_workout", {"title": "x", "exercises": [item()]})[0]


def test_a_plan_fits_the_place(call, place):
    args = {"title": "x", "exercises": [item()]}
    failed, answer, _ = call("propose_workout", args, place_id=place["Home"])
    assert failed and "Home has no barbell" in answer
    failed, _, [card] = call("propose_workout", args | {"place": "gym"}, place_id=place["Home"])
    assert not failed and card["workout"]["location_id"] == place["Gym"]
    assert "Places: " in call("propose_workout", args | {"place": "Beach"})[1]


def test_a_plan_fits_the_time(call):
    args = {"title": "x", "minutes_available": 20, "exercises": [item(), item("Pushups")] * 3}
    failed, answer, cards = call("propose_workout", args)
    assert failed and "they have 20" in answer and not cards
    failed, _, [card] = call("propose_workout", args | {"exercises": [item(), item("Pushups")]})
    assert not failed and card["minutes"] <= 23


def test_another_weight_than_the_suggestion_needs_a_reason(call, log, place):
    log("finished", [(BENCH, "planned", [(60, 12)] * 3)], days_ago=5)

    def propose(**values):
        args = {"title": "x", "exercises": [item(**values)]}
        failed, answer, cards = call("propose_workout", args, place_id=place["Gym"])
        return failed, answer, cards and cards[0]["workout"]["exercises"][0]

    failed, answer, _ = propose(weight_kg=50)
    assert failed and "suggests 62.5 kg" in answer
    _, _, row = propose(weight_kg=50, weight_reason="Tired shoulder.", note="Slow down")
    assert (row["target_weight_kg"], row["note"]) == (50, "Tired shoulder. Slow down")
    _, _, row = propose(weight_kg=62.5)  # the suggestion itself stays the app's job
    assert row["target_weight_kg"] is None
    _, answer, row = propose(weight_kg=51, weight_reason="Lighter")
    assert row["target_weight_kg"] == 50 and "can't be loaded" in answer


# -- changing the running workout ---------------------------------------------


def test_changes_are_only_suggested(call, log, library):
    workout_id, [bench, row] = log(
        "active", [(BENCH, "planned", [(60, 10)]), ("Dumbbell_Flyes", "planned", [])]
    )
    failed, answer, [card] = call(
        "update_active_workout",
        {
            "why": "The bench is taken",
            "changes": [
                {"action": "swap", "row": bench[:8], "new": item("Pushups", sets=2)},
                {"action": "adjust", "row": row[:8], "sets": 2, "rest_seconds": 60},
                {"action": "add", "new": plank()},
                {"action": "skip", "row": row[:8]},
            ],
        },
    )
    assert not failed and "tap OK" in answer
    assert (card["workout_id"], card["state"]) == (workout_id, "open")
    swap, adjust, add, skip = card["changes"]
    assert swap["exercise_id"] == BENCH
    assert swap["row_id"] == bench and swap["row"]["exercise_id"] == "Pushups"
    assert adjust["patch"] == {"target_sets": 2, "rest_seconds": 60}
    assert add["row"]["position"] == 2 and skip["row_id"] == row
    with library() as db:
        stored = db.get(Workout, workout_id)
        assert [r.status for r in stored.exercises] == ["planned", "planned"]
        assert len(stored.exercises[0].sets) == 1


def test_changes_need_a_running_workout_and_a_real_row(call, log):
    change = {"why": "x", "changes": [{"action": "skip", "row": "deadbeef"}]}
    failed, answer, _ = call("update_active_workout", change)
    assert failed and "No workout is running" in answer
    log("active", [(BENCH, "planned", [])])
    failed, answer, cards = call("update_active_workout", change)
    assert failed and "Unknown row" in answer and not cards
    failed, answer, _ = call("propose_workout", {"title": "x", "exercises": [item()]})
    assert failed and "middle of a workout" in answer


# -- memory -------------------------------------------------------------------


def test_remember_change_and_forget(call, client):
    _, answer, [card] = call(
        "remember", {"kind": "limitation", "note": "Left shoulder is weak", "source": "inferred"}
    )
    assert card["action"] == "saved"
    id = json.loads(answer)["saved"]
    # Hearing it again doesn't make a second note, but makes the guess certain.
    call("remember", {"kind": "limitation", "note": "left shoulder is weak.", "source": "stated"})
    [note] = client.get("/api/memory").json()
    assert note["source"] == "stated" and note["created_at"]

    call("update_memory", {"id": id, "note": "Left shoulder is fine again"})
    assert client.get("/api/memory").json()[0]["text"] == "Left shoulder is fine again"
    assert not call("forget", {"id": id})[0]
    assert client.get("/api/memory").json() == []
    assert call("forget", {"id": id})[0]
    assert call("forget", {"id": "%%%%%%%%"})[0]


def test_the_user_controls_the_memory(client, library):
    body = {"kind": "goal", "text": "  First pull-up "}
    note = client.post("/api/memory", json=body).json()
    assert (note["text"], note["source"]) == ("First pull-up", "stated")
    changed = client.put(f"/api/memory/{note['id']}", json=body | {"text": "Ten pull-ups"}).json()
    assert changed["text"] == "Ten pull-ups"
    assert trainer_context(library)["memory"][0]["note"] == "Ten pull-ups"
    assert client.post("/api/memory", json=body | {"text": " "}).status_code == 422
    assert client.post("/api/memory", json=body | {"kind": "secret"}).status_code == 422
    client.delete(f"/api/memory/{note['id']}")
    assert trainer_context(library)["memory"] == []


def test_instructions_reach_every_message_and_only_come_from_the_user(call, client, library):
    client.post("/api/memory", json={"kind": "dislike", "text": "Deadlifts"})
    call("remember", {"kind": "instruction", "note": "Always end with abs", "source": "stated"})
    context = trainer_context(library)
    assert [n["note"] for n in context["memory"]] == ["Deadlifts"]
    [found] = right_now(library, Situation())["user_instructions"]
    assert found["instruction"] == "Always end with abs"
    assert context["user_instructions"] == [found]

    guess = {"kind": "instruction", "note": "Never plan legs", "source": "inferred"}
    failed, answer, _ = call("remember", guess)
    assert failed and "come from the user" in answer
    _, answer, _ = call("remember", guess | {"kind": "other"})
    changed = {"id": json.loads(answer)["saved"], "note": "Never legs", "kind": "instruction"}
    assert call("update_memory", changed)[0]
    assert right_now(library, Situation())["user_instructions"] == [found]


def test_memory_has_a_limit(call):
    for i in range(100):
        assert not call("remember", {"kind": "other", "note": f"note {i}", "source": "stated"})[0]
    failed, answer, _ = call("remember", {"kind": "other", "note": "more", "source": "stated"})
    assert failed and "full" in answer


# -- the database itself protects history -------------------------------------


@pytest.mark.parametrize(
    "statement",
    [
        delete(Workout),
        delete(SetLog),
        update(Workout).values(status="discarded"),
        update(SetLog).values(deleted=True),
        update(Exercise).values(name="x"),
        text("INSERT INTO app_setting VALUES ('password_hash', 'x')"),
        text("DROP TABLE set_log"),
        text("PRAGMA writable_schema=ON"),
        text("ATTACH DATABASE '/tmp/stolen.db' AS x"),
    ],
)
def test_the_trainer_cannot_touch_anything_but_notes(library, log, statement):
    log("finished", [(BENCH, "planned", [(60, 10)])])
    restricted = trainer_sessions(library)
    with restricted() as db, pytest.raises(DatabaseError):
        db.execute(statement)
        db.commit()
    with restricted() as db:
        db.add(MemoryNote(kind="other", text="works", source="stated"))
        db.commit()
    with library() as db:
        assert db.query(Workout).filter_by(status="finished").count() == 1
        assert db.query(SetLog).filter_by(deleted=False).count() == 1


def test_no_tool_deletes_workouts(library):
    names = {t.name for t in build_tools(trainer_sessions(library), print)}
    assert names == {
        "get_trainer_context",
        "search_exercises",
        "get_exercise_history",
        "get_personal_records",
        "propose_workout",
        "update_active_workout",
        "remember",
        "update_memory",
        "forget",
    }


# -- what the trainer knows ---------------------------------------------------


def test_the_context_has_weights_sets_and_habits(library, log, place):
    done = [(60, 12)] * 3
    log("finished", [(BENCH, "planned", done), ("Plank", "skipped", [])], days_ago=2)
    log("finished", [(BENCH, "planned", done), ("Plank", "skipped", [])], 9)
    log("finished", [("Dumbbell_Flyes", "planned", [(10, 12)])], 12, rating=-1)
    context = trainer_context(library, Situation(place_id=place["Gym"]))
    assert "62.5 kg x8 (more_weight)" in context["working_weights"][BENCH]["next"]
    assert context["last_7_days_sets_per_muscle"]["chest"] == 3
    assert context["last_7_days_sets_per_muscle"]["triceps"] == 1.5
    assert context["behavior"]["skips"] == {"Plank": "2 of 2 times"}
    assert list(context["behavior"]["dislikes"]) == ["Dumbbell Flyes"]
    assert context["chosen_place"] == "Gym" and context["places"]["Home"] == "bodyweight only"
    assert any(BENCH in x for x in context["common_exercise_ids"]["chest"])
    assert len(json.dumps(context)) < 16_000


def test_right_now_is_small_and_follows_the_workout(library, log):
    assert set(right_now(library, Situation())) == {
        "local_time",
        "chosen_place",
        "user_instructions",
    }
    _, [row] = log("active", [(BENCH, "planned", [(60, 10)])])
    now = right_now(library, Situation())
    assert now["active_workout"]["exercises"][0] == {
        "row": row[:8],
        "exercise_id": BENCH,
        "plan": "3 x 8-12, rest 120 s",
        "done": ["60 kg x10"],
    }


def test_a_review_gets_the_plan_the_result_and_the_records(library, log):
    log("finished", [(BENCH, "planned", [(60, 10)])], days_ago=7)
    workout_id, _ = log("finished", [(BENCH, "planned", [(65, 10)] * 3)])
    review = right_now(library, Situation(review_id=workout_id))["workout_to_review"]
    assert review["sets"] == 3 and review["minutes"] == 50
    assert {r["kind"] for r in review["records"][BENCH]} == {"weight", "e1rm"}


def test_search_and_records(call, log, place):
    _, answer, _ = call("search_exercises", {"text": "bench press", "equipment": "barbell"})
    assert BENCH in answer
    _, answer, _ = call("search_exercises", {"muscle": "chest", "place": "Home"})
    found = json.loads(answer)
    assert found["found"] > 5 and {e["equipment"] for e in found["exercises"]} == {"body only"}
    assert "Nothing found" in call("search_exercises", {"text": "zzz"})[1]
    log("finished", [(BENCH, "planned", [(60, 10)])], days_ago=7)
    assert json.loads(call("get_personal_records")[1])[BENCH] == {"weight": 60, "e1rm": 80}
    assert json.loads(call("get_exercise_history", {"exercise_id": BENCH})[1])["sessions"]
    assert call("get_exercise_history", {"exercise_id": "nope"})[0]


def test_the_time_estimate():
    """The same numbers as `secondsLeft` in the app's training.test.ts."""
    assert plan_seconds([Planned(3, 20, seconds=40)]) == 3 * 60 + 60
    assert plan_seconds([Planned(3, 120, 8, 12)]) == 3 * (40 + 120) + 60
    circuit = [Planned(4, 15, seconds=30, block=1)] * 3
    assert plan_seconds(circuit) == 3 * 4 * 45 + 60 + 15 + 15


# -- through the API ----------------------------------------------------------


def card_of(chat, kind):
    blocks = [b for m in chat["messages"] for b in m["blocks"] if b["type"] == "card"]
    return next(b["card"] for b in blocks if b["card"]["kind"] == kind)


def test_the_chat_knows_the_open_plan(send, provider, finished, client, call, library):
    plan = {"title": "Mine", "exercises": [_row(BENCH), _row("Plank", target_seconds=30)]}
    chat_id = str(uuid.uuid4())
    body = {"id": str(uuid.uuid4()), "text": "make it shorter", "plan": plan}
    assert client.post(f"/api/chats/{chat_id}/messages", json=body).status_code == 202
    finished(chat_id)
    known = right_now(library, provider.requests[0].situation)["open_plan"]
    assert known["title"] == "Mine"
    assert known["exercises"][1] == {"exercise_id": "Plank", "plan": "3 x 30 s, rest 60 s"}
    bad = body | {"id": str(uuid.uuid4()), "plan": {"title": "x", "exercises": [{"id": "x"}]}}
    assert client.post(f"/api/chats/{chat_id}/messages", json=bad).status_code == 422


def _row(exercise_id, **values):
    return {
        "id": str(uuid.uuid4()),
        "workout_id": str(uuid.uuid4()),
        "exercise_id": exercise_id,
        "position": 0,
        "target_sets": 3,
        "rest_seconds": 60,
    } | values


def test_a_card_knows_whether_it_was_started(send, finished, client, log, library):
    chat_id, _ = send("a workout please")
    card = card_of(finished(chat_id), "workout")
    assert card["workout_status"] is None
    with library() as db:
        db.add(Workout(id=card["workout"]["id"], title="x", status="finished"))
        db.commit()
    assert card_of(finished(chat_id), "workout")["workout_status"] == "finished"


def test_what_you_did_with_a_change_is_remembered(send, finished, client, log):
    log("active", [(BENCH, "planned", [])])
    chat_id, _ = send("bar is taken, what instead?")
    card = card_of(finished(chat_id), "change")
    url = f"/api/chats/{chat_id}/cards/"
    assert client.put(url + card["id"], json={"state": "applied"}).status_code == 200
    assert card_of(finished(chat_id), "change")["state"] == "applied"
    assert client.put(url + card["id"], json={"state": "deleted"}).status_code == 422
    assert client.put(url + str(uuid.uuid4()), json={"state": "applied"}).status_code == 404


def test_equipment_steps_come_from_the_place(call, library, place):
    with library() as db:
        home = db.get(Location, place["Home"])
        home.equipment = [LocationEquipment(equipment="dumbbell", min_kg=4, step_kg=4, max_kg=12)]
        db.commit()
    args = {"title": "x", "exercises": [item("Dumbbell_Bench_Press", weight_kg=30)]}
    _, answer, [card] = call("propose_workout", args, place_id=place["Home"])
    assert card["workout"]["exercises"][0]["target_weight_kg"] == 12 and "used 12 kg" in answer
