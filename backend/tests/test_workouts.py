import json
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from buffed.db import Exercise, SetLog, Workout, set_setting
from buffed.library import seed
from buffed.sync import apply_changes
from buffed.trainer.tools import trainer_context

BENCH = "Barbell_Bench_Press_-_Medium_Grip"
LEG_PRESS = "Leg_Press"
NOW = datetime(2026, 6, 15, 18, 0, tzinfo=UTC)


def new():
    return str(uuid.uuid4())


@pytest.fixture
def sync(client):
    def _sync(*changes):
        response = client.post("/api/sync", json={"changes": [_change(c) for c in changes]})
        assert response.status_code == 200, response.text
        return response.json()["rejected"]

    def _change(change):
        return {"type": change[0], "row": change[1]}

    return _sync


@pytest.fixture
def places(client):
    return {p["name"]: p for p in client.get("/api/locations").json()}


def workout_row(**values):
    return {"id": new(), "title": "Push", "status": "active", "started_at": str(NOW)} | values


def exercise_row(workout, exercise_id=BENCH, **values):
    row = {"id": new(), "workout_id": workout["id"], "exercise_id": exercise_id, "position": 0}
    return row | {"target_sets": 3, "rep_min": 8, "rep_max": 12, "rest_seconds": 120} | values


def set_row(exercise, minute=0, **values):
    at = str(NOW + timedelta(minutes=minute))
    row = {"id": new(), "workout_exercise_id": exercise["id"], "completed_at": at}
    return row | {"weight_kg": 60, "reps": 10} | values


@pytest.fixture
def train(sync):
    """Log a finished workout with one exercise."""

    def _train(days_ago, sets, exercise_id=BENCH, location_id=None):
        start = datetime.now(UTC) - timedelta(days=days_ago)
        workout = workout_row(
            status="finished",
            started_at=str(start),
            finished_at=str(start + timedelta(hours=1)),
            location_id=location_id,
        )
        exercise = exercise_row(workout, exercise_id)
        rows = [("set", set_row(exercise, i, weight_kg=w, reps=r)) for i, (w, r) in enumerate(sets)]
        assert sync(("workout", workout), ("exercise", exercise), *rows) == []
        return workout["id"]

    return _train


def test_the_library_is_seeded_once_and_keeps_custom_exercises(client, sessions):
    exercises = client.get("/api/exercises").json()
    assert len(exercises) == 897
    assert {e["log_type"] for e in exercises} == {"weight_reps", "reps", "time", "distance"}
    body = {"name": " Landmine Press ", "log_type": "weight_reps", "equipment": "barbell"}
    body["primary_muscles"] = ["shoulders"]
    mine = client.post("/api/exercises", json=body).json()
    assert mine["name"] == "Landmine Press" and mine["custom"]

    with sessions() as db:
        db.get(Exercise, BENCH).name = "old name"
        set_setting(db, "library_version", "old")
        db.commit()
    seed(sessions)
    after = {e["id"]: e["name"] for e in client.get("/api/exercises").json()}
    assert len(after) == 898 and after[BENCH].startswith("Barbell Bench Press")
    assert after[mine["id"]] == "Landmine Press"

    assert client.delete(f"/api/exercises/{BENCH}").status_code == 400
    client.delete(f"/api/exercises/{mine['id']}")
    assert {e["id"]: e for e in client.get("/api/exercises").json()}[mine["id"]]["archived"]


@pytest.mark.parametrize(
    "bad", [{"name": " "}, {"log_type": "x"}, {"equipment": "x"}, {"primary_muscles": []}]
)
def test_bad_custom_exercises_are_refused(client, bad):
    body = {"name": "A", "log_type": "reps", "equipment": "other", "primary_muscles": ["chest"]}
    assert client.post("/api/exercises", json=body | bad).status_code == 422


def test_places(client, places):
    assert set(places) == {"Gym", "Home"} and places["Home"]["equipment"] == []
    url = f"/api/locations/{places['Home']['id']}"
    gear = [{"name": "dumbbell", "min_kg": 5, "step_kg": 2.5, "max_kg": 25}]
    assert client.put(url, json={"name": "Flat", "equipment": gear}).json()["equipment"] == gear
    gear[0]["max_kg"] = 30
    assert client.put(url, json={"name": "Flat", "equipment": gear}).json()["equipment"] == gear
    gear[0]["max_kg"] = 1
    assert client.put(url, json={"name": "Flat", "equipment": gear}).status_code == 422
    assert client.delete(url).status_code == 200
    assert client.delete(f"/api/locations/{places['Gym']['id']}").status_code == 400


def test_logging_a_workout(client, sync):
    workout = workout_row()
    bench = exercise_row(workout)
    first, second = set_row(bench, 1), set_row(bench, 4, reps=9)
    assert sync(("workout", workout), ("exercise", bench), ("set", first), ("set", second)) == []
    active = client.get("/api/workouts/active").json()
    assert [s["reps"] for s in active["exercises"][0]["sets"]] == [10, 9]

    done = workout | {"status": "finished", "finished_at": str(NOW + timedelta(hours=1))}
    assert sync(("workout", done | {"rating": 4})) == []
    assert client.get("/api/workouts/active").json() is None
    [summary] = client.get("/api/workouts").json()
    assert summary["sets"] == 2 and summary["volume_kg"] == 1140 and summary["rating"] == 4


def test_what_the_server_returns_can_be_sent_back(client, sync):
    workout = workout_row()
    bench = exercise_row(workout, block=1, target_seconds=40, note="slow", rating=1)
    sync(("workout", workout), ("exercise", bench), ("set", set_row(bench, reps_left=2)))
    before = client.get("/api/workouts/active").json()
    exercises = before.pop("exercises")
    sets = exercises[0].pop("sets")
    assert sync(("workout", before), ("exercise", exercises[0]), ("set", sets[0])) == []
    after = client.get("/api/workouts/active").json()
    assert after == before | {"exercises": [exercises[0] | {"sets": sets}]}


def test_sending_everything_again_changes_nothing(client, sync, sessions):
    workout = workout_row()
    bench = exercise_row(workout)
    batch = [("workout", workout), ("exercise", bench)]
    batch += [("set", set_row(bench, i)) for i in range(3)]
    sync(*batch)
    before = client.get("/api/workouts/active").json()
    sync(*batch)
    sync(*batch[2:])
    assert client.get("/api/workouts/active").json() == before
    with sessions() as db:
        assert db.query(SetLog).count() == 3


def test_a_deleted_set_stays_deleted_but_is_never_erased(client, sync, sessions):
    workout = workout_row()
    bench = exercise_row(workout)
    entry = set_row(bench)
    sync(("workout", workout), ("exercise", bench), ("set", entry))
    sync(("set", entry | {"deleted": True}))
    sync(("set", entry))  # an old copy arrives late
    assert client.get("/api/workouts/active").json()["exercises"][0]["sets"] == []
    with sessions() as db:
        assert db.get(SetLog, entry["id"]).deleted

    sync(("workout", workout | {"status": "discarded"}))
    assert client.get("/api/workouts/active").json() is None
    with sessions() as db:
        assert db.get(Workout, workout["id"]) is not None


def test_one_bad_change_does_not_block_the_rest(client, sync):
    workout, other = workout_row(), workout_row(status="finished")
    bench = exercise_row(workout)
    entry = set_row(bench)
    rejected = sync(
        ("workout", workout),
        ("workout", other),
        ("exercise", exercise_row(workout, "Made_Up_Press")),
        ("exercise", bench),
        ("exercise", bench | {"workout_id": other["id"]}),
        ("set", set_row({"id": new()})),
        ("set", set_row(bench, reps=-5)),
        ("set", set_row(bench) | {"surprise": 1}),
        ("nonsense", {}),
        ("set", entry),
    )
    assert [r["index"] for r in rejected] == [2, 4, 5, 6, 7, 8]
    assert rejected[0]["reason"] == "Unknown exercise"
    sets = client.get("/api/workouts/active").json()["exercises"][0]["sets"]
    assert [s["id"] for s in sets] == [entry["id"]]


def test_last_result_and_next_weight(client, train, places):
    gym = places["Gym"]["id"]
    train(14, [(57.5, 12)] * 3)
    train(7, [(60, 12)] * 3)
    entry = client.get("/api/progress", params={"location_id": gym}).json()[BENCH]
    assert entry["times"] == 2 and entry["last"]["sets"][0]["weight_kg"] == 60
    assert entry["suggestion"]["reason"] == "more_weight"
    assert entry["suggestion"]["weight_kg"] == 62.5


def test_machines_are_compared_per_place_but_barbells_are_shared(client, train, places):
    gym, home = places["Gym"]["id"], places["Home"]["id"]
    train(7, [(100, 10)] * 3, LEG_PRESS, gym)
    train(7, [(60, 10)] * 3, BENCH, gym)
    at_home = client.get("/api/progress", params={"location_id": home}).json()
    assert at_home[LEG_PRESS]["last"] is None and at_home[LEG_PRESS]["times"] == 1
    assert at_home[BENCH]["last"]["sets"][0]["weight_kg"] == 60


def test_an_active_workout_is_not_history_yet(client, sync):
    workout = workout_row()
    bench = exercise_row(workout)
    sync(("workout", workout), ("exercise", bench), ("set", set_row(bench)))
    assert client.get("/api/progress").json() == {}


def test_records_and_exercise_history(client, train):
    first = train(14, [(60, 10)])
    second = train(7, [(62.5, 10), (60, 8)])
    assert client.get(f"/api/workouts/{first}").json()["records"] == {}
    records = client.get(f"/api/workouts/{second}").json()["records"][BENCH]
    assert {r["kind"]: r["value"] for r in records} == {"weight": 62.5, "e1rm": 83.3}

    detail = client.get(f"/api/exercises/{BENCH}").json()
    assert detail["instructions"] and detail["history"]["bests"]["weight"] == 62.5
    assert [s["e1rm"] for s in detail["history"]["sessions"]] == [83.3, 80]


def test_history_pages(client, train):
    for days in (21, 14, 7):
        train(days, [(60, 10)])
    page = client.get("/api/workouts", params={"limit": 2}).json()
    rest = client.get("/api/workouts", params={"before": page[-1]["started_at"]}).json()
    assert len(page) == 2 and len(rest) == 1


def test_the_trainer_sees_recent_workouts(sessions, train):
    train(7, [(60, 10), (60, 9)])
    context = trainer_context(sessions)
    [workout] = context["recent_workouts"]
    assert workout["exercises"] == {"Barbell Bench Press - Medium Grip": "60 kg x10, 60 kg x9"}
    assert set(context["places"]) == {"Gym", "Home"}
    json.dumps(context)


def test_saving_waits_for_another_save_instead_of_failing(sessions, places):
    """Answering a card and syncing the swap it makes happen at the same moment."""
    workout = {"type": "workout", "row": workout_row()}
    with sessions() as first, sessions() as second:
        assert apply_changes(first, [workout]) == []
        set_setting(first, "model", "claude-a")
        first.flush()  # now holds the write lock
        threading.Timer(0.3, first.commit).start()
        change = workout | {"row": workout["row"] | {"title": "Push again"}}
        assert apply_changes(second, [change]) == []
        assert second.get(Workout, workout["row"]["id"]).title == "Push again"


def test_the_chat_about_a_workout_gets_that_workout(client, train, provider):
    workout_id = train(0, [(60, 10)])
    body = {"id": new(), "text": "Review my workout: Push"}
    assert client.post(f"/api/chats/{workout_id}/messages", json=body).status_code == 202
    for _ in range(100):
        messages = client.get(f"/api/chats/{workout_id}").json()["messages"]
        if messages[-1]["status"] == "complete":
            break
        time.sleep(0.02)
    assert "1 sets done" in messages[-1]["blocks"][0]["text"]
