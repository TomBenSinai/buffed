import io

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from buffed import cli
from buffed.app import create_app
from buffed.auth import LoginThrottle, check_password
from buffed.db import AppSetting, LoginSession

from .conftest import PASSWORD


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/chats"),
        ("GET", "/api/chats/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("DELETE", "/api/chats/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("POST", "/api/chats/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11/messages"),
        ("GET", "/api/runs/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11/events"),
        ("POST", "/api/runs/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11/stop"),
        ("GET", "/api/claude/status"),
        ("GET", "/api/settings"),
        ("PUT", "/api/settings"),
        ("POST", "/api/logout"),
        ("GET", "/api/exercises"),
        ("GET", "/api/exercises/Plank"),
        ("POST", "/api/exercises"),
        ("DELETE", "/api/exercises/Plank"),
        ("GET", "/api/locations"),
        ("POST", "/api/locations"),
        ("PUT", "/api/locations/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("DELETE", "/api/locations/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("PUT", "/api/chats/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11/cards/x"),
        ("GET", "/api/memory"),
        ("POST", "/api/memory"),
        ("PUT", "/api/memory/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("DELETE", "/api/memory/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
        ("GET", "/api/progress"),
        ("POST", "/api/sync"),
        ("GET", "/api/workouts"),
        ("GET", "/api/workouts/active"),
        ("GET", "/api/workouts/recent"),
        ("GET", "/api/stats"),
        ("GET", "/api/backups"),
        ("GET", "/api/export.json"),
        ("GET", "/api/export.csv"),
        ("GET", "/api/workouts/6f1cbf6e-8f0b-4a8b-9b53-6c8a0c1e8a11"),
    ],
)
def test_everything_private_needs_a_login(anonymous, method, path):
    assert anonymous.request(method, path).status_code == 401


def test_the_list_of_public_routes_is_exact(anonymous):
    """Every other route sits behind `require_login`, new ones included."""

    def routes(router):
        for route in router.routes:
            inner = getattr(route, "original_router", None)
            yield from routes(inner) if inner is not None else [route]

    from buffed.app import private, public

    assert {r.path for r in routes(public)} == {"/api/health", "/api/me", "/api/login"}
    guarded = {(m, r.path) for r in routes(private) for m in r.methods}
    assert len(guarded) == 33, "Add the new route to the list above, then change this number"


def test_login_and_logout(anonymous, sessions):
    assert anonymous.get("/api/me").json() == {"signed_in": False, "password_set": True}
    assert anonymous.post("/api/login", json={"password": "nope"}).status_code == 403

    response = anonymous.post("/api/login", json={"password": PASSWORD})
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    token = anonymous.cookies["buffed_session"]
    with sessions() as db:
        stored = db.scalars(select(LoginSession.token_hash)).all()
    assert len(stored) == 1 and token not in stored
    assert anonymous.get("/api/me").json()["signed_in"]

    anonymous.post("/api/logout")
    anonymous.cookies.set("buffed_session", token)
    assert anonymous.get("/api/chats").status_code == 401


def test_the_cookie_is_secure_by_default(config, sessions, provider, anonymous):
    from dataclasses import replace

    with TestClient(create_app(replace(config, secure_cookies=True), provider)) as client:
        response = client.post("/api/login", json={"password": PASSWORD})
    assert "secure" in response.headers["set-cookie"].lower()


def test_guessing_is_slowed_down(anonymous):
    codes = [anonymous.post("/api/login", json={"password": "x"}).status_code for _ in range(6)]
    assert codes == [403] * 5 + [429]
    assert anonymous.post("/api/login", json={"password": PASSWORD}).status_code == 429


def test_throttle_recovers():
    throttle = LoginThrottle(limit=1, window=0)
    assert throttle.allow() and throttle.allow()


@pytest.mark.parametrize(
    ("headers", "status"),
    [
        ({"sec-fetch-site": "cross-site"}, 403),
        ({"sec-fetch-site": "same-site"}, 403),
        ({"origin": "https://evil.example"}, 403),
        ({"sec-fetch-site": "same-origin"}, 200),
        ({"origin": "http://testserver"}, 200),
    ],
)
def test_other_websites_cannot_make_changes(client, headers, status):
    body = {"model": "claude-sonnet-5-6"}
    assert client.put("/api/settings", json=body, headers=headers).status_code == status


def test_set_password_command(config, sessions, client, monkeypatch, capsys):
    monkeypatch.setattr(cli, "load_config", lambda: config)
    monkeypatch.setattr("sys.argv", ["buffed", "set-password"])

    monkeypatch.setattr("sys.stdin", io.StringIO("short\n"))
    with pytest.raises(SystemExit):
        cli.main()
    assert client.get("/api/chats").status_code == 200

    monkeypatch.setattr("sys.stdin", io.StringIO("a much better one\n"))
    cli.main()
    assert client.get("/api/chats").status_code == 401  # every device is signed out
    with sessions() as db:
        assert check_password(db, "a much better one")
        assert not check_password(db, PASSWORD)
        assert "better" not in db.get(AppSetting, "password_hash").value
    assert "better" not in capsys.readouterr().out
