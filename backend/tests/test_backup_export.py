import csv
import io
import json
import os
import sqlite3
import time
from datetime import UTC, datetime, timedelta

import pytest

from buffed import backup, cli
from buffed.backup import BackupError, BackupKeeper
from buffed.db import MemoryNote, migrations, open_database, set_setting
from buffed.memory import add_note

from .conftest import PASSWORD
from .test_workouts import (  # noqa: F401
    BENCH,
    exercise_row,
    new,
    places,
    set_row,
    sync,
    train,
    workout_row,
)


def wait_for(check, seconds=5):
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline
        time.sleep(0.01)


def test_the_app_backs_up_every_day_by_itself(client, config, train):  # noqa: F811
    wait_for(lambda: client.get("/api/backups").json()["count"] == 1)
    status = client.get("/api/backups").json()
    assert status["problem"] is None
    assert datetime.now(UTC) - datetime.fromisoformat(status["last"]) < timedelta(minutes=1)
    [file] = backup.all_backups(config)
    assert file.stat().st_mode & 0o777 == 0o600
    backup.daily(config)
    assert backup.all_backups(config) == [file]


def test_old_backups_are_removed_and_other_files_are_left_alone(config, sessions):
    config.backup_dir.mkdir()
    for day in range(40):
        path = (
            config.backup_dir / f"buffed-{datetime(2025, 1, 1) + timedelta(days=day):%Y-%m-%d}.db"
        )
        path.write_text("x")
        os.utime(path, (day, day))
    (config.backup_dir / "mine.db").write_text("x")
    newest = backup.create(config, "by-hand")
    left = backup.all_backups(config)
    assert left[0] == newest and len(left) == backup.KEEP_DAILY + 1
    assert not (config.backup_dir / "buffed-2025-01-10.db").exists()
    assert (config.backup_dir / "mine.db").exists()


def test_a_failing_backup_is_reported_and_the_app_keeps_running(config, sessions):
    config.backup_dir.write_text("not a folder")
    keeper = BackupKeeper(config)
    keeper.attempt()
    assert "backup failed" in keeper.status()["problem"]
    config.backup_dir.unlink()
    keeper.attempt()
    assert keeper.status()["problem"] is None


def test_restore_brings_everything_back(client, config, sessions, train, monkeypatch, capsys):  # noqa: F811
    train(1, [(60, 10)])
    with sessions() as db:
        add_note(db, "goal", "First pull-up", "stated")
    saved = backup.create(config, "by-hand")
    workout = train(0, [(70, 5)])
    with sessions() as db:
        db.query(MemoryNote).delete()
        db.commit()
    monkeypatch.setattr(cli, "load_config", lambda: config)
    monkeypatch.setattr("sys.argv", ["buffed", "restore", saved.name])
    cli.main()
    assert "before-restore" in capsys.readouterr().out
    # The running app sees it at once.
    assert len(client.get("/api/workouts").json()) == 1
    assert [n["text"] for n in client.get("/api/memory").json()] == ["First pull-up"]
    before = next(p for p in backup.all_backups(config) if "before-restore" in p.name)
    backup.restore(config, before)
    assert client.get("/api/workouts").json()[0]["id"] == workout


@pytest.mark.parametrize("content", [b"", b"not a database" * 100])
def test_a_bad_backup_changes_nothing(config, sessions, tmp_path, content):
    with sessions() as db:
        set_setting(db, "model", "claude-mine")
        db.commit()
    bad = tmp_path / "bad.db"
    bad.write_bytes(content)
    with pytest.raises(BackupError):
        backup.restore(config, bad)
    with sqlite3.connect(backup.database_file(config)) as db:
        assert db.execute("select value from app_setting where key='model'").fetchone()
    assert backup.all_backups(config) == []


def test_a_backup_from_a_newer_version_is_refused(config, sessions):
    saved = backup.create(config, "by-hand")
    with sqlite3.connect(saved) as db:
        db.execute("update alembic_version set version_num = '9999'")
    with pytest.raises(BackupError, match="can't use"):
        backup.restore(config, saved)
    assert backup.all_backups(config) == [saved]


def test_an_update_starts_with_a_backup(config, sessions):
    from alembic import command

    backup.before_update(config)
    assert backup.all_backups(config) == []  # nothing to update
    with sessions.kw["bind"].begin() as connection:
        cfg = migrations()
        cfg.attributes["connection"] = connection
        command.downgrade(cfg, "0002")
    backup.before_update(config)
    [saved] = backup.all_backups(config)
    assert "before-update" in saved.name
    open_database(config.database_url)
    backup.restore(config, saved)  # an older one is brought up to date
    with sqlite3.connect(backup.database_file(config)) as db:
        assert db.execute("select count(*) from memory_note").fetchone() == (0,)
        assert db.execute("select count(*) from exercise").fetchone() == (897,)


def test_exports(client, sync, places, send, finished):  # noqa: F811
    workout = workout_row(
        title='=HYPERLINK("x")',
        status="finished",
        location_id=places["Gym"]["id"],
        source="trainer",
        rating=4,
        notes="Good, really",
    )
    row = exercise_row(workout, note="Slow")
    warmup = set_row(row, 0, warmup=True, weight_kg=20)
    sets = [set_row(row, 3, reps_left=2), set_row(row, 6), set_row(row, 9, deleted=True)]
    gone = workout_row(status="discarded", title="Gone")
    rows = [("set", s) for s in (warmup, *sets)]
    assert not sync(("workout", workout), ("exercise", row), *rows, ("workout", gone))
    client.post("/api/memory", json={"kind": "goal", "text": "Get strong"})
    chat_id, _ = send("hello")
    finished(chat_id)

    response = client.get("/api/export.csv")
    assert 'filename="buffed-' in response.headers["content-disposition"]
    lines = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
    assert [(x["set"], x["warmup"], x["weight_kg"], x["reps_left"]) for x in lines] == [
        ("1", "yes", "20.0", ""),
        ("2", "no", "60.0", "2"),
        ("3", "no", "60.0", ""),
    ]
    assert lines[0]["workout"].startswith("'=") and lines[0]["place"] == "Gym"
    assert lines[0]["workout_notes"] == "Good, really"

    response = client.get("/api/export.json")
    data = response.json()
    [kept] = data["workouts"]
    assert kept["exercises"][0]["name"].startswith("Barbell Bench") and kept["source"] == "trainer"
    assert len(kept["exercises"][0]["sets"]) == 3
    assert data["memory"][0]["text"] == "Get strong"
    assert data["chats"][0]["messages"][0]["blocks"][0]["text"] == "hello"
    assert PASSWORD not in response.text
    for secret in ("password_hash", "token_hash", "claude_session_id"):
        assert secret not in json.dumps(data)


def test_stats(client, train, places):  # noqa: F811
    train(35, [(60, 10)] * 3)
    train(0, [(70, 8), (70, 6)])
    train(0, [(None, 12)], exercise_id="Pushups")
    stats = client.get("/api/stats").json()
    assert len(stats["weeks"]) == 12
    assert stats["weeks"][-1]["workouts"] == 2 and stats["weeks"][-1]["sets"] == 3
    assert sum(w["sets"] for w in stats["weeks"]) == 6
    assert stats["muscles"]["chest"] == 3  # the last four weeks only
    bench = next(e for e in stats["exercises"] if e["exercise_id"] == BENCH)
    assert bench["kind"] == "e1rm" and bench["values"] == [80, 88.7] and bench["times"] == 2
    assert bench["best"]["value"] == 88.7
    pushups = next(e for e in stats["exercises"] if e["exercise_id"] == "Pushups")
    assert pushups["kind"] == "reps" and pushups["values"] == [12]

    trend = client.get(f"/api/exercises/{BENCH}").json()["history"]["trend"]
    assert [p["value"] for p in trend["points"]] == [80, 88.7]
    assert client.get("/api/exercises/Plank").json()["history"]["trend"] is None


def test_machines_are_followed_at_the_place_used_last(client, train, places):  # noqa: F811
    gym, home = places["Gym"]["id"], places["Home"]["id"]
    train(20, [(200, 10)], "Leg_Press", home)
    train(10, [(100, 10)], "Leg_Press", gym)
    train(1, [(110, 10)], "Leg_Press", gym)
    [press] = client.get("/api/stats").json()["exercises"]
    assert press["values"] == [133.3, 146.7]


def test_the_last_workouts_come_in_full(client, train):  # noqa: F811
    ids = [train(days, [(60, 10)]) for days in range(7)]
    recent = client.get("/api/workouts/recent").json()
    assert [w["id"] for w in recent] == ids[:5]
    assert recent[0]["exercises"][0]["sets"][0]["weight_kg"] == 60
