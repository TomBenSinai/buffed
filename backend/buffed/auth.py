"""The app's own login: one password, one cookie. Unrelated to the Claude login."""

import hashlib
import hmac
import secrets
import threading
import time
from datetime import timedelta

from sqlalchemy import delete
from sqlalchemy.orm import Session

from .db import LoginSession, get_setting, now, set_setting

SESSION_DAYS = 90
MIN_PASSWORD_LENGTH = 10
_SCRYPT = {"n": 2**15, "r": 8, "p": 1, "maxmem": 64 * 1024 * 1024}


def _hash(password: str, salt: bytes) -> str:
    return hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT).hex()


def set_password(db: Session, password: str) -> None:
    """Store a new password and sign out every device."""
    if len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"Use at least {MIN_PASSWORD_LENGTH} characters.")
    salt = secrets.token_bytes(16)
    set_setting(db, "password_hash", f"{salt.hex()}:{_hash(password, salt)}")
    db.execute(delete(LoginSession))
    db.commit()


def password_is_set(db: Session) -> bool:
    return get_setting(db, "password_hash") is not None


def check_password(db: Session, password: str) -> bool:
    stored = get_setting(db, "password_hash")
    if not stored:
        return False
    salt, expected = stored.split(":")
    return hmac.compare_digest(_hash(password, bytes.fromhex(salt)), expected)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(db: Session) -> str:
    token = secrets.token_urlsafe(32)
    db.execute(delete(LoginSession).where(LoginSession.expires_at < now()))
    db.add(
        LoginSession(token_hash=_token_hash(token), expires_at=now() + timedelta(days=SESSION_DAYS))
    )
    db.commit()
    return token


def session_is_valid(db: Session, token: str | None) -> bool:
    row = db.get(LoginSession, _token_hash(token)) if token else None
    return row is not None and row.expires_at > now()


def end_session(db: Session, token: str | None) -> None:
    if token:
        db.execute(delete(LoginSession).where(LoginSession.token_hash == _token_hash(token)))
        db.commit()


class LoginThrottle:
    """Allows a few wrong passwords per minute.

    It counts for everyone together: behind Tailscale Serve every request comes
    from the same address, and there is only one user.
    """

    def __init__(self, limit: int = 5, window: float = 60):
        self.limit, self.window = limit, window
        self._attempts: list[float] = []
        self._lock = threading.Lock()

    def allow(self) -> bool:
        """Count one attempt; False when there were too many."""
        with self._lock:
            cutoff = time.monotonic() - self.window
            self._attempts = [t for t in self._attempts if t > cutoff]
            if len(self._attempts) >= self.limit:
                return False
            self._attempts.append(time.monotonic())
            return True

    def reset(self) -> None:
        with self._lock:
            self._attempts.clear()
