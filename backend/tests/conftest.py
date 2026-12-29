import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from buffed.app import create_app
from buffed.auth import set_password
from buffed.config import Config
from buffed.db import open_database
from buffed.trainer.fake import FakeProvider

PASSWORD = "correct horse battery"


@pytest.fixture
def config(tmp_path: Path) -> Config:
    data = tmp_path / "data"
    data.mkdir()
    return Config(
        data_dir=data,
        claude_dir=tmp_path / "claude",
        workspace_dir=tmp_path / "workspace",
        backup_dir=tmp_path / "backups",
        provider="fake",
        secure_cookies=False,
    )


@pytest.fixture
def sessions(config):
    return open_database(config.database_url)


@pytest.fixture
def provider(sessions):
    return FakeProvider(sessions, delay=0.001)


@pytest.fixture
def anonymous(config, sessions, provider):
    with sessions() as db:
        set_password(db, PASSWORD)
    with TestClient(create_app(config, provider)) as client:
        yield client


@pytest.fixture
def client(anonymous):
    assert anonymous.post("/api/login", json={"password": PASSWORD}).status_code == 200
    return anonymous


@pytest.fixture
def send(client):
    def _send(text: str, chat_id: str | None = None, message_id: str | None = None):
        chat_id = chat_id or str(uuid.uuid4())
        body = {"id": message_id or str(uuid.uuid4()), "text": text}
        return chat_id, client.post(f"/api/chats/{chat_id}/messages", json=body)

    return _send


@pytest.fixture
def finished(client):
    def _finished(chat_id: str, timeout: float = 5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            chat = client.get(f"/api/chats/{chat_id}").json()
            if not chat["run_id"]:
                return chat
            time.sleep(0.01)
        raise AssertionError("The reply never finished")

    return _finished
