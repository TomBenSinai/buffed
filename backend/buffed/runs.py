"""Runs a trainer turn in the background, independent of the phone's connection.

A run keeps its events in memory. A browser that reconnects says which event it
saw last and gets the rest. The finished message is stored in the database.
"""

import asyncio
import copy
import json
import logging
import time
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy import select, update

from .db import Chat, ChatMessage, SessionFactory, new_id, now
from .trainer.provider import Event, Situation, TrainerError, TrainerProvider, TurnRequest

log = logging.getLogger("buffed.runs")

MAX_ACTIVE = 2
KEEP_FINISHED_SECONDS = 600
KEEPALIVE_SECONDS = 15
STOP_GRACE_SECONDS = 8


class Busy(Exception):
    pass


class Run:
    def __init__(self, chat_id: str, message_id: str, request: TurnRequest):
        self.id = new_id()
        self.chat_id = chat_id
        self.message_id = message_id
        self.request = request
        self.blocks: list[dict[str, Any]] = []
        self.events: list[Event] = []
        self.session_id: str | None = None
        self.finished_at: float | None = None
        self.task: asyncio.Task | None = None
        self._changed = asyncio.Event()

    def emit(self, event: Event) -> None:
        if event["type"] == "session":
            self.session_id = event["session_id"]
            return
        apply_event(self.blocks, event)
        self.publish(event)

    def publish(self, event: Event) -> None:
        self.events.append(event)
        self._changed.set()
        self._changed = asyncio.Event()

    async def stream(self, after: int = 0) -> AsyncIterator[str]:
        """Server-sent events, starting after event number `after`."""
        while True:
            while after < len(self.events):
                after += 1
                yield f"id: {after}\ndata: {json.dumps(self.events[after - 1])}\n\n"
            if self.finished_at:
                return
            try:
                await asyncio.wait_for(self._changed.wait(), KEEPALIVE_SECONDS)
            except TimeoutError:
                yield ": still here\n\n"


def apply_event(blocks: list[dict[str, Any]], event: Event) -> None:
    """Add one event to a message. The frontend's `applyEvent` does the same."""
    if event["type"] == "text":
        if blocks and blocks[-1]["type"] == "text" and not event.get("new_block"):
            blocks[-1]["text"] += event["text"]
        else:
            blocks.append({"type": "text", "text": event["text"]})
    elif event["type"] == "tool":
        known = next((b for b in blocks if b["type"] == "tool" and b["id"] == event["id"]), None)
        if known:
            known["status"] = event["status"]
        else:
            blocks.append({k: event.get(k) for k in ("type", "id", "name", "status")})
    elif event["type"] == "card":
        blocks.append({"type": "card", "card": event["card"]})


def _settle(blocks: list[dict[str, Any]], card_id: str, state: str) -> bool:
    for block in blocks:
        card = block.get("card") or {}
        if card.get("id") == card_id and card.get("kind") == "change":
            card["state"] = state
            return True
    return False


def message_dict(message: ChatMessage) -> dict[str, Any]:
    return {
        "id": message.id,
        "role": message.role,
        "status": message.status,
        "blocks": message.blocks,
        "error": message.error,
        "created_at": message.created_at.isoformat(),
    }


def message_text(message: ChatMessage) -> str:
    """A message in words, for when Claude's own copy of the chat is gone."""
    parts = []
    for block in message.blocks:
        if block["type"] == "text":
            parts.append(block["text"])
        elif block["type"] == "card" and block["card"]["kind"] == "workout":
            workout = block["card"]["workout"]
            ids = ", ".join(row["exercise_id"] for row in workout["exercises"])
            parts.append(f"[Showed the workout {workout['title']!r}: {ids}]")
    return "\n".join(parts).strip()


class RunManager:
    def __init__(self, sessions: SessionFactory, provider: TrainerProvider):
        self.sessions = sessions
        self.provider = provider
        self._runs: dict[str, Run] = {}

    def recover(self) -> None:
        """After a restart, no reply can still be running."""
        with self.sessions() as db:
            error = TrainerError("unavailable", "The server restarted during this reply.")
            db.execute(
                update(ChatMessage)
                .where(ChatMessage.status == "streaming")
                .values(status="failed", error=error.as_dict())
            )
            db.commit()

    def get(self, run_id: str) -> Run | None:
        return self._runs.get(run_id)

    def for_message(self, message_id: str) -> Run | None:
        return next((r for r in self._runs.values() if r.message_id == message_id), None)

    def active_in(self, chat_id: str) -> Run | None:
        return next(
            (r for r in self._runs.values() if r.chat_id == chat_id and not r.finished_at), None
        )

    def start(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        model: str,
        situation: Situation | None = None,
    ) -> tuple[Run | None, str]:
        """Store the user's message and start the reply.

        `message_id` comes from the phone, so sending the same message again
        returns the first reply and doesn't start a second one.
        """
        self._forget_old()
        with self.sessions() as db:
            sent = db.get(ChatMessage, message_id)
            if sent:
                reply = db.scalar(
                    select(ChatMessage).where(
                        ChatMessage.chat_id == sent.chat_id,
                        ChatMessage.position == sent.position + 1,
                    )
                )
                return self.for_message(reply.id), reply.id
            active = [r for r in self._runs.values() if not r.finished_at]
            if any(r.chat_id == chat_id for r in active):
                raise Busy("The trainer is still answering in this chat.")
            if len(active) >= MAX_ACTIVE:
                raise Busy("The trainer is still answering in other chats.")

            chat = db.get(Chat, chat_id)
            if not chat:
                chat = Chat(id=chat_id, title=make_title(text))
                db.add(chat)
                db.flush()
            chat.updated_at = now()
            earlier = db.scalars(
                select(ChatMessage)
                .where(ChatMessage.chat_id == chat_id)
                .order_by(ChatMessage.position)
            ).all()
            position = earlier[-1].position + 1 if earlier else 1
            db.add(
                ChatMessage(
                    id=message_id,
                    chat_id=chat_id,
                    position=position,
                    role="user",
                    status="complete",
                    blocks=[{"type": "text", "text": text}],
                )
            )
            reply = ChatMessage(
                id=new_id(),
                chat_id=chat_id,
                position=position + 1,
                role="trainer",
                status="streaming",
                blocks=[],
            )
            db.add(reply)
            db.commit()
            request = TurnRequest(
                prompt=text,
                model=model,
                session_id=chat.claude_session_id,
                situation=situation or Situation(),
                history=[(m.role, message_text(m)) for m in earlier if message_text(m)],
            )
        run = Run(chat_id, reply.id, request)
        self._runs[run.id] = run
        run.task = asyncio.create_task(self._execute(run))
        return run, reply.id

    def settle_change(self, chat_id: str, card_id: str, state: str) -> bool:
        """Remember what the user did with a suggested change."""
        run = self.active_in(chat_id)
        if run and _settle(run.blocks, card_id, state):
            return True  # saved together with the reply
        with self.sessions() as db:
            for message in db.scalars(select(ChatMessage).where(ChatMessage.chat_id == chat_id)):
                blocks = copy.deepcopy(message.blocks)
                if _settle(blocks, card_id, state):
                    message.blocks = blocks
                    db.commit()
                    return True
        return False

    async def stop(self, run: Run) -> None:
        run.request.stop.set()
        if run.task:
            done, _ = await asyncio.wait([run.task], timeout=STOP_GRACE_SECONDS)
            if not done:
                run.task.cancel()
                await asyncio.wait([run.task], timeout=STOP_GRACE_SECONDS)

    async def shutdown(self) -> None:
        await asyncio.gather(*(self.stop(r) for r in self._runs.values() if not r.finished_at))

    async def _execute(self, run: Run) -> None:
        status, error = "complete", None
        try:
            await self.provider.run_turn(run.request, run.emit)
        except TrainerError as failure:
            status, error = "failed", failure.as_dict()
        except asyncio.CancelledError:
            pass
        except Exception:
            log.exception("The trainer turn crashed")
            status = "failed"
            error = TrainerError("unavailable", "Something went wrong on the server.").as_dict()
        if run.request.stop.is_set():
            status, error = "stopped", None
        for block in run.blocks:
            if block["type"] == "tool" and block["status"] == "running":
                block["status"] = "error"
        run.blocks = [b for b in run.blocks if b["type"] != "text" or b["text"].strip()]
        message = self._save(run, status, error)
        run.finished_at = time.monotonic()
        run.publish({"type": "end", "message": message})

    def _save(self, run: Run, status: str, error: dict | None) -> dict[str, Any] | None:
        with self.sessions() as db:
            reply = db.get(ChatMessage, run.message_id)
            if not reply:  # the chat was deleted meanwhile
                return None
            reply.status, reply.error, reply.blocks = status, error, run.blocks
            chat = db.get(Chat, run.chat_id)
            chat.updated_at = now()
            if run.session_id:
                chat.claude_session_id = run.session_id
            db.commit()
            return message_dict(reply)

    def _forget_old(self) -> None:
        cutoff = time.monotonic() - KEEP_FINISHED_SECONDS
        self._runs = {
            k: r for k, r in self._runs.items() if not r.finished_at or r.finished_at > cutoff
        }


def make_title(text: str) -> str:
    line = " ".join(text.split())
    return line if len(line) <= 60 else line[:59].rstrip() + "…"
