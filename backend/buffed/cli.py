"""Commands to run inside the container."""

import argparse
import getpass
import sys

from .auth import set_password
from .config import load_config
from .db import open_database


def main() -> None:
    parser = argparse.ArgumentParser(prog="buffed")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("set-password", help="set the app password and sign out all devices")
    parser.parse_args()

    if sys.stdin.isatty():
        password = getpass.getpass("New app password: ")
        if password != getpass.getpass("Repeat it: "):
            sys.exit("The passwords don't match. Nothing was changed.")
    else:
        password = sys.stdin.readline().rstrip("\n")
    with open_database(load_config().database_url)() as db:
        try:
            set_password(db, password)
        except ValueError as error:
            sys.exit(str(error))
    print("Password saved. All devices were signed out.")
