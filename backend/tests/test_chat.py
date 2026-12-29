import asyncio
import json
import threading
import uuid

import pytest

from buffed.db import Chat, ChatMessage, open_database
from buffed.runs import RunManager, apply_event
from buffed.trainer.provider import TrainerStatus


def read_events(client, run_id, last_event_id=None):
    headers = {"last-event-id": str(last_event_id)} if last_event_id else {}
    response = client.get(f"/api/runs/{run_id}/events", headers=headers)
    assert response.status_code == 200
    events = []
    for chunk in response.text.strip().split("\n\n"):
        if chunk.startswith("id:"):
            number, data = chunk.split("\n", 1)
            events.append((int(number[4:]), json.loads(data[6:])))
    return events


def text_of(message):
    return "".join(b["text"] for b in message["blocks"] if b["type"] == "text")


def test_a_reply_streams_and_is_saved(client, send, finished):
    chat_id, response = send("45 minutes, push day")
    assert response.status_code == 202
    events = read_events(client, response.json()["run_id"])

    assert [n for n, _ in events] == list(range(1, len(events) + 1))
    types = [e["type"] for _, e in events]
    assert types[:3] == ["tool", "card", "tool"] and types.count("text") > 3
    assert types[-1] == "end"

    blocks = []
    for _, event in events[:-1]:
        apply_event(blocks, event)
    final = events[-1][1]["message"]
    assert blocks == final["blocks"]

    chat = finished(chat_id)
    assert chat["title"] == "45 minutes, push day"
    assert [m["role"] for m in chat["messages"]] == ["user", "trainer"]
    assert chat["messages"][1] == final and final["status"] == "complete"
    assert "shoulder" in text_of(final)


def test_a_phone_that_reconnects_gets_only_what_it_missed(client, send):
    _, response = send("hello")
    run_id = response.json()["run_id"]
    everything = read_events(client, run_id)
    assert read_events(client, run_id, last_event_id=4) == everything[4:]


def test_sending_the_same_message_twice_gives_one_reply(client, send, provider, finished):
    message_id = str(uuid.uuid4())
    chat_id, first = send("hello", message_id=message_id)
    _, second = send("hello", chat_id, message_id)
    finished(chat_id)
    _, third = send("hello", chat_id, message_id)
    assert first.json() == second.json() == third.json()
    assert len(provider.requests) == 1
    assert len(finished(chat_id)["messages"]) == 2


def test_the_session_and_history_carry_on(send, provider, finished):
    chat_id, _ = send("one")
    finished(chat_id)
    send("two", chat_id)
    finished(chat_id)
    first, second = provider.requests
    assert first.session_id is None and first.history == []
    assert second.session_id is not None
    assert [role for role, _ in second.history] == ["user", "trainer"]
    assert second.history[0][1] == "one"


def test_only_one_reply_per_chat_and_two_in_total(send, provider, client):
    provider.delay = 0.2
    chat_id, _ = send("one")
    assert send("again", chat_id)[1].status_code == 409
    assert send("two")[1].status_code == 202
    assert send("three")[1].status_code == 409


def test_stop_keeps_the_partial_reply(client, send, provider, finished):
    provider.delay = 0.05
    chat_id, response = send("tell me everything")
    run_id = response.json()["run_id"]
    timer = threading.Timer(0.4, lambda: client.post(f"/api/runs/{run_id}/stop"))
    timer.start()
    events = read_events(client, run_id)
    timer.join()
    message = events[-1][1]["message"]
    assert message["status"] == "stopped" and message["error"] is None
    assert text_of(message) and "save a note" not in text_of(message)
    assert send("carry on", chat_id)[1].status_code == 202


@pytest.mark.parametrize(
    ("prompt", "code"),
    [
        ("fail: signed out", "signed_out"),
        ("fail: usage limit", "usage_limit"),
        ("fail: unavailable", "unavailable"),
    ],
)
def test_failures_are_saved_with_a_clear_code(send, finished, prompt, code):
    chat_id, _ = send(prompt)
    message = finished(chat_id)["messages"][1]
    assert message["status"] == "failed" and message["error"]["code"] == code
    assert (message["error"]["resets_at"] is not None) == (code == "usage_limit")


def test_a_crash_does_not_leave_a_reply_hanging(send, finished, provider, monkeypatch):
    async def crash(request, emit):
        emit({"type": "tool", "id": "t", "name": "x", "status": "running"})
        raise RuntimeError("internal detail")

    monkeypatch.setattr(provider, "run_turn", crash)
    chat_id, _ = send("hello")
    message = finished(chat_id)["messages"][1]
    assert message["status"] == "failed" and message["blocks"][0]["status"] == "error"
    assert "internal detail" not in json.dumps(message)


def test_a_restart_settles_interrupted_replies(config, sessions, provider):
    with sessions() as db:
        db.add(Chat(id="c", title="t"))
        db.flush()
        db.add(ChatMessage(id="m", chat_id="c", position=1, role="trainer", status="streaming"))
        db.commit()
    RunManager(open_database(config.database_url), provider).recover()
    with sessions() as db:
        assert db.get(ChatMessage, "m").status == "failed"


def test_deleting_a_chat_also_deletes_claudes_copy(client, send, finished, provider, sessions):
    chat_id, _ = send("hello")
    finished(chat_id)
    with sessions() as db:
        session_id = db.get(Chat, chat_id).claude_session_id
    assert client.delete(f"/api/chats/{chat_id}").status_code == 200
    assert client.get(f"/api/chats/{chat_id}").status_code == 404
    assert client.get("/api/chats").json() == []
    assert provider.forgotten == [session_id]


def test_deleting_a_chat_during_a_reply(client, send, provider):
    provider.delay = 0.05
    chat_id, _ = send("hello")
    assert client.delete(f"/api/chats/{chat_id}").status_code == 200
    assert client.get("/api/chats").json() == []


@pytest.mark.parametrize("text", ["", "   \n", "x" * 2001])
def test_bad_messages_are_refused(send, text):
    assert send(text)[1].status_code == 422


def test_settings_and_status(client, send, provider, finished):
    assert client.get("/api/settings").json()["model"] == "claude-opus-5-6"
    assert client.put("/api/settings", json={"model": "gpt-4"}).status_code == 422
    client.put("/api/settings", json={"model": "claude-future-9"})
    settings = client.get("/api/settings").json()
    assert settings["model"] == "claude-future-9"
    assert "claude-future-9" in [m["id"] for m in settings["models"]]
    chat_id, _ = send("hello")
    finished(chat_id)
    assert provider.requests[0].model == "claude-future-9"

    provider.state = TrainerStatus("signed_out", "subscription")
    status = client.get("/api/claude/status").json()
    assert status["state"] == "signed_out" and status["ignored_env"] == []


def test_the_frontend_is_served_without_leaking_other_files(config, sessions, provider, tmp_path):
    from dataclasses import replace

    from fastapi.testclient import TestClient

    from buffed.app import create_app

    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<h1>app</h1>")
    (static / "assets" / "a.js").write_text("js")
    (tmp_path / "secret.txt").write_text("secret")
    with TestClient(create_app(replace(config, static_dir=static), provider)) as client:
        page = client.get("/any/page")
        assert "app" in page.text and "frame-ancestors 'none'" in str(page.headers)
        assert "immutable" in client.get("/assets/a.js").headers["cache-control"]
        assert client.get("/assets/old.js").status_code == 404
        assert "secret" not in client.get("/%2e%2e/secret.txt").text
        assert client.get("/api/nope").status_code == 404


def test_keepalive_while_waiting(sessions, provider, monkeypatch):
    from buffed import runs
    from buffed.trainer.provider import TurnRequest

    monkeypatch.setattr(runs, "KEEPALIVE_SECONDS", 0.01)

    async def first_chunk():
        run = runs.Run("c", "m", TurnRequest("x", "y"))
        return await anext(run.stream())

    assert asyncio.run(first_chunk()).startswith(":")


def test_the_migrations_match_the_models(sessions):
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    from buffed.db import Base

    with sessions() as db:
        assert compare_metadata(MigrationContext.configure(db.connection()), Base.metadata) == []
