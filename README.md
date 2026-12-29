<img src="frontend/public/icon.svg" width="72" height="72" alt="">

# Buffed

A self-hosted workout app with an AI personal trainer. It runs on your own server, you use it from
your phone, and the trainer is Claude, through your own Claude account.

Buffed is an independent project. It isn't made or endorsed by Anthropic.

## Status

Buffed is being built in stages.

| Stage | What it adds | |
|---|---|---|
| 1 | Trainer chat, app login, Claude sign-in and status | Working |
| 2 | Exercise library, workout logging, rest timer | Next |
| 3 | Workout cards, live changes, memory, reviews | Planned |
| 4 | Offline logging, charts, export, scheduled backups | Planned |

## What you need

- A Linux server with Docker Compose, about 1 GB of free memory and 2 GB of disk space
- [Tailscale](https://tailscale.com) on the server and on your phone
- A Claude subscription, or an Anthropic API key

## Setup

1. **Get the code and choose your settings.** Set your time zone in `.env`.

   ```sh
   git clone <this repository> buffed && cd buffed
   cp .env.example .env
   ```

2. **Build and start it.**

   ```sh
   docker compose up -d --build
   ```

3. **Choose an app password.** It has at least 10 characters and is separate from your Claude
   account. Running this again changes the password and signs out every device.

   ```sh
   docker compose exec app buffed set-password
   ```

4. **Sign in to Claude.** See the next section.

5. **Turn on HTTPS inside your tailnet.** If certificates are off, Tailscale shows a link to turn
   them on. That puts your server's Tailscale name in public certificate logs, but the app itself
   stays private.

   ```sh
   sudo tailscale serve --bg --https=8443 http://127.0.0.1:8420
   tailscale serve status
   ```

   Use `serve`, never `funnel`: Funnel would put the app on the public internet.

6. **Install it on your iPhone.** Open the address from step 5 in Safari, tap Share, then
   *Add to Home Screen*. The installed app asks for the app password once more, because iOS keeps
   its data separate from Safari.

## Claude sign-in

```sh
docker compose exec app claude auth login --claudeai
```

This runs Claude Code's own login. Open the link it prints, approve it, and paste the code back into
the terminal. Buffed never asks for, reads, shows or logs your Claude credentials: Claude Code keeps
them in the private `claude-auth` volume, where they survive restarts and updates.

- **Check it:** open Settings in the app, or run `docker compose exec app claude auth status --text`.
- **Sign out:** `docker compose exec app claude auth logout`.

Each person who runs Buffed signs in with their own account. Chat messages go to Anthropic under
that account, and replies count towards its usage limits.

### Using an API key instead

An API key bills you for each use, so Buffed only uses one if you ask for it in `.env`:

```sh
BUFFED_CLAUDE_AUTH=api_key
BUFFED_ANTHROPIC_API_KEY=your-key
```

In the default mode, any `ANTHROPIC_*` or `CLAUDE_*` variable that reaches the app is removed at
startup, and Settings lists the names of the ones it ignored.

## Updates

```sh
git pull
docker compose up -d --build
```

Database changes are applied at startup, so make a backup first. The Claude Code version is fixed by
`claude-agent-sdk` in `backend/pyproject.toml`, and updates together with it.

## Backup and restore

A backup is one file with your chats and settings. It doesn't contain your Claude login, so you sign
in again after moving to a new server.

```sh
mkdir -p backups
docker compose exec -T app python -c "
import sqlite3, sys
copy = sqlite3.connect('/tmp/backup.db')
sqlite3.connect('/data/buffed.db').backup(copy)
copy.close()
sys.stdout.buffer.write(open('/tmp/backup.db', 'rb').read())
" > backups/buffed-$(date +%F).db
```

Restoring replaces everything in the app with the backup:

```sh
docker compose stop app
docker compose run --rm -T app sh -c \
  'rm -f /data/buffed.db-wal /data/buffed.db-shm && cat > /data/buffed.db' < backups/buffed-2026-01-31.db
docker compose up -d
```

Don't back up the `claude-auth` volume: it holds your Claude login.

## How the trainer is locked down

Claude Code is normally a coding agent. Here it is only a trainer:

- Every built-in tool is off: shell, files, web, subagents. Only the tools in
  [tools.py](backend/buffed/trainer/tools.py) exist.
- Settings files, plugins, skills, slash commands and your claude.ai connectors aren't loaded.
- A second check refuses any other tool call, and a reply stops if an unexpected tool shows up.
- The container isn't root, has no extra privileges and has a read-only system.

[test_real_binary.py](backend/tests/test_real_binary.py) proves this with the real Claude Code
program and a local stand-in for the Claude API.

One limit to know about: Claude Code runs inside the app's container as the same user. Buffed's code
doesn't open the login files, but the operating system wouldn't stop it.

## Development

The tests never contact Claude and don't use your subscription.

```sh
docker build --target test -t buffed:test . && docker run --rm buffed:test
docker build --target frontend-test -t buffed:frontend-test . && docker run --rm buffed:frontend-test
```

To work on the interface without Claude, set `BUFFED_PROVIDER=fake` in `.env`. A practice trainer
then gives canned answers. Send `fail: usage limit`, `fail: signed out` or `fail: unavailable` to
see those states.

Please don't publish built images. They contain the Claude Code program, which isn't covered by this
project's license.

## License

[MIT](LICENSE). Claude Code and the font Barlow Condensed (SIL Open Font License) have their own
licenses.
