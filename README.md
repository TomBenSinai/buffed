<img src="frontend/public/icon.svg" width="72" height="72" alt="">

# Buffed

A self-hosted workout app with an AI personal trainer. It runs on your own server, you use it from
your phone, and the trainer is Claude, through your own Claude account.

Buffed is an independent project. It isn't made or endorsed by Anthropic.

## Status

Everything planned for the first version works.

| Stage | What it adds | |
|---|---|---|
| 1 | Trainer chat, app login, Claude sign-in and status | Working |
| 2 | Exercise library, workout logging, timers, history | Working |
| 3 | Workout cards, live changes, memory, reviews | Working |
| 4 | Opening the app offline, charts, export, daily backups | Working |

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

After this it keeps running. Docker starts it again after a crash or a server reboot, and Tailscale
remembers the address. It only stays off if you stop it yourself with `docker compose stop`.

## Training with it

- **Places.** Buffed starts with a Gym that has everything and a Home with bodyweight only. Set what
  each has, and which weights, in Settings. You only see exercises you can do there, and weights go
  up in steps you can load.
- **Ask for a workout.** Say how much time you have, what you want and how you feel. The trainer looks
  at your history and answers with a card. Tap Start, tap Edit, or say what to change ("swap the
  bench"). Nothing is saved until you start.
- **Change it while you train.** Tell the trainer "the bar is taken" and it suggests a change to the
  running workout. It waits for your OK. Your logged sets always stay.
- **Get a review.** Finishing a workout asks the trainer for a short review, which stays with the
  workout in History. Reply to talk about it.
- **Memory.** The trainer keeps short notes about your goals, likes, dislikes, equipment, schedule and
  limitations, so a new chat knows you as well as an old one. It also looks at what you skip, swap or
  rate badly. See, change or delete the notes in Settings, where each says whether you said it or
  Claude guessed it.
- **Your instructions.** Tell the trainer how to work, such as "always end with abs" or "never more than
  45 minutes". Say it in a chat or add it in Settings. It counts in every chat, also ones already open.
- **Or plan it yourself.** Pick exercises and set weights, order and rest, or start from an earlier
  workout. After Start you only see what to do now. Exercises can be done in turn, which gives you
  supersets, circuits and intervals.
- **The ring.** One big number to look at: the reps or time to do, with a piece of the ring for every
  set. It becomes the clock while you rest and during timed sets.
- **Timers.** Rest starts when you log a set. Timed sets count down, log themselves and move on to
  the next one after the rest. The screen stays on, and beeps mark the last three seconds.
- **Next weight.** Buffed suggests it with double progression: first more reps, then more weight. It
  starts lighter after a long break. The maths is in [training.py](backend/buffed/training.py).
- **Bad reception.** Every set is saved on the phone first and sent when there is a connection, so
  sets don't get lost or doubled. The app also opens without a connection: you can plan a workout,
  repeat one of your last five, train and finish. The trainer, History and Settings need the server.
- **Progress.** History shows your sets per week, sets per muscle and personal records. Tap an exercise
  for its chart. Machines and cables are compared only within one place, because 40 kg differs from
  gym to gym.

The trainer follows [training rules](docs/training-rules.md) taken from published research.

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

If an update changes the database, Buffed makes a backup first. The Claude Code version is fixed by
`claude-agent-sdk` in `backend/pyproject.toml`, and updates together with it.

Your phone keeps a copy of the app, so it notices an update when you open it and then switches by
itself. If you still see the old version, close the app and open it again.

## Backup and restore

Buffed backs itself up every day and keeps the last 30 days. Settings shows when it last worked. A
backup is one file with your workouts, chats, notes, settings and app password. It doesn't contain
your Claude login, so you sign in again after moving to a new server.

```sh
docker compose exec app buffed backup          # make one now
docker compose exec app buffed backups         # list them
docker compose cp app:/backups ./my-backups    # copy them all to this folder
```

**Keep a copy on another machine.** By default backups are in a Docker volume on the same disk as the
app, which doesn't help if that disk breaks. Copy them away now and then, or set `BUFFED_BACKUPS` in
`.env` to a folder on another disk.

Restoring replaces everything in the app, also while it runs. What was there before is saved as a
backup first, so you can undo it.

```sh
docker compose exec app buffed restore buffed-2026-01-31.db
docker compose exec -T app buffed restore - < my-backups/buffed-2026-01-31.db   # from a file here
```

Don't back up the `claude-auth` volume: it holds your Claude login.

## Export

Settings has two exports: a CSV with one line per set for a spreadsheet, and a JSON file with your
workouts, places, own exercises, notes and chats.

## How the trainer is locked down

Claude Code is normally a coding agent. Here it is only a trainer:

- Every built-in tool is off: shell, files, web, subagents. Only the tools in
  [tools.py](backend/buffed/trainer/tools.py) exist.
- Settings files, plugins, skills, slash commands and your claude.ai connectors aren't loaded.
- A second check refuses any other tool call, and a reply stops if an unexpected tool shows up.
- It is told to only help with training, and answers and messages have a length limit. That keeps it
  on topic in practice, but an instruction to a language model is never a guarantee. To see how it
  does with your model, run [check_scope.py](backend/scripts/check_scope.py). This uses your
  subscription: `docker compose exec -T app python - < backend/scripts/check_scope.py`.
  [check_trainer.py](backend/scripts/check_trainer.py) does the same for plans, changes, reviews and
  memory. Both use made-up data, not yours.
- Its tools can't change a workout. They only show a card, and your tap does the rest. The database
  itself refuses anything from these tools except changes to memory notes, so your history can't be
  deleted by the trainer.
- Proposed workouts are checked in code: unknown exercises, equipment you don't have and plans that
  take too long are refused.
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
licenses. The exercises come from [free-exercise-db](backend/buffed/data/README.md), which is in the
public domain (Unlicense).
