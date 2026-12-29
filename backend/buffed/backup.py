"""Copies of the database: one a day by itself, before every update, and by hand.

A backup is one ordinary SQLite file with everything except the Claude login.
"""

import asyncio
import logging
import os
import re
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

from alembic.script import ScriptDirectory

from .config import Config
from .db import migrations, open_database
from .library import seed

log = logging.getLogger("buffed.backup")

KEEP_DAILY = 30
KEEP_OTHER = 10
CHECK_EVERY_SECONDS = 3600
_NAME = re.compile(r"buffed-\d{4}-\d\d-\d\d(-\d{6}-[a-z-]+)?\.db")


class BackupError(Exception):
    pass


def database_file(config: Config) -> Path:
    return config.data_dir / "buffed.db"


def all_backups(config: Config) -> list[Path]:
    """Newest first."""
    if not config.backup_dir.is_dir():
        return []
    found = [p for p in config.backup_dir.iterdir() if _NAME.fullmatch(p.name)]
    return sorted(found, key=lambda p: p.stat().st_mtime, reverse=True)


def create(config: Config, reason: str | None = None) -> Path:
    """Copy the database while the app keeps running. Without a reason it is today's backup."""
    stamp = datetime.now()
    name = f"{stamp:%Y-%m-%d}" if reason is None else f"{stamp:%Y-%m-%d-%H%M%S}-{reason}"
    config.backup_dir.mkdir(parents=True, exist_ok=True)
    target = config.backup_dir / f"buffed-{name}.db"
    partial = target.with_suffix(".part")
    os.close(os.open(partial, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600))
    try:
        _copy(database_file(config), partial)
        _check(partial)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    _prune(config)
    return target


def _copy(source: Path, target: Path) -> None:
    with (
        closing(sqlite3.connect(source, timeout=10)) as old,
        closing(sqlite3.connect(target, timeout=10)) as new,
    ):
        old.backup(new)


def _check(path: Path) -> None:
    try:
        with closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA journal_mode=DELETE")  # so that it stays a single file
            result = db.execute("PRAGMA quick_check").fetchone()[0]
            db.execute("SELECT version_num FROM alembic_version").fetchone()
    except sqlite3.Error as error:
        raise BackupError(f"This isn't a usable Buffed backup: {error}") from None
    if result != "ok":
        raise BackupError(f"The copy is damaged: {result}")


def _prune(config: Config) -> None:
    daily, other = [], []
    for path in all_backups(config):
        (other if _NAME.fullmatch(path.name)[1] else daily).append(path)
    for path in daily[KEEP_DAILY:] + other[KEEP_OTHER:]:
        path.unlink(missing_ok=True)


def daily(config: Config) -> None:
    if not (config.backup_dir / f"buffed-{datetime.now():%Y-%m-%d}.db").exists():
        create(config)


def before_update(config: Config) -> None:
    """Called before the schema changes, so an update can always be undone."""
    file = database_file(config)
    if not file.exists():
        return
    with closing(sqlite3.connect(file)) as db:
        try:
            current = db.execute("SELECT version_num FROM alembic_version").fetchone()
        except sqlite3.OperationalError:
            return  # a new, empty database
    if current and current[0] != ScriptDirectory.from_config(migrations()).get_current_head():
        log.info("Backed up to %s before updating the database", create(config, "before-update"))


def restore(config: Config, source: Path) -> Path:
    """Replace everything in the app with a backup. Works while the app is running.

    The backup is first brought up to date in a temporary copy, so one that can't be
    used is refused before anything changes. Returns the backup of what was there.
    """
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder) / "restore.db"
        try:
            _copy(source, copy)
        except sqlite3.Error as error:
            raise BackupError(f"This isn't a usable Buffed backup: {error}") from None
        _check(copy)
        try:
            sessions = open_database(f"sqlite:///{copy}")
            seed(sessions)  # an old backup can have an older exercise library, or none
            sessions.kw["bind"].dispose()
        except Exception as error:
            raise BackupError(f"This version of Buffed can't use that backup: {error}") from None
        before = create(config, "before-restore")
        _copy(copy, database_file(config))
    return before


class BackupKeeper:
    """Makes the daily backup, and remembers whether that works."""

    def __init__(self, config: Config):
        self.config = config
        self.problem: str | None = None

    async def run(self) -> None:
        while True:
            await asyncio.to_thread(self.attempt)
            await asyncio.sleep(CHECK_EVERY_SECONDS)

    def attempt(self) -> None:
        try:
            daily(self.config)
            self.problem = None
        except Exception as error:
            log.exception("The daily backup failed")
            self.problem = f"The last backup failed: {error}"

    def status(self) -> dict:
        found = all_backups(self.config)
        last = datetime.fromtimestamp(found[0].stat().st_mtime).astimezone() if found else None
        return {
            "last": last.isoformat() if last else None,
            "count": len(found),
            "problem": self.problem,
        }
