"""Commands to run inside the container."""

import argparse
import getpass
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

from . import backup
from .auth import set_password
from .backup import BackupError
from .config import Config, load_config
from .db import open_database


def main() -> None:
    parser = argparse.ArgumentParser(prog="buffed")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("set-password", help="set the app password and sign out all devices")
    commands.add_parser("backup", help="make a backup now")
    commands.add_parser("backups", help="list the backups")
    restoring = commands.add_parser("restore", help="replace everything with a backup")
    restoring.add_argument("name", help="a name from `buffed backups`, or - to read a file")
    args = parser.parse_args()
    config = load_config()
    try:
        match args.command:
            case "set-password":
                _set_password(config)
            case "backup":
                print(f"Saved {backup.create(config, 'by-hand').name}")
            case "backups":
                for path in backup.all_backups(config):
                    print(f"{path.name}  {path.stat().st_size / 1e6:.1f} MB")
            case "restore":
                _restore(config, args.name)
    except (BackupError, OSError, sqlite3.Error, ValueError) as error:
        sys.exit(str(error))


def _set_password(config: Config) -> None:
    if sys.stdin.isatty():
        password = getpass.getpass("New app password: ")
        if password != getpass.getpass("Repeat it: "):
            sys.exit("The passwords don't match. Nothing was changed.")
    else:
        password = sys.stdin.readline().rstrip("\n")
    with open_database(config.database_url)() as db:
        set_password(db, password)
    print("Password saved. All devices were signed out.")


def _restore(config: Config, name: str) -> None:
    with tempfile.NamedTemporaryFile(suffix=".db") as uploaded:
        if name == "-":
            shutil.copyfileobj(sys.stdin.buffer, uploaded)
            uploaded.flush()
            source = Path(uploaded.name)
        else:
            source = next((p for p in backup.all_backups(config) if p.name == name), None)
            if not source:
                raise BackupError(f"There is no backup called {name}. See `buffed backups`.")
        before = backup.restore(config, source)
    print(f"Restored. What was there before is saved as {before.name}.")
