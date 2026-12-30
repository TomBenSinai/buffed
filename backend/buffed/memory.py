"""Memory notes: what the trainer keeps knowing about the user."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import MemoryNote
from .deps import Db

router = APIRouter()

MAX_NOTES = 100
Kind = Literal[
    "goal", "like", "dislike", "equipment", "schedule", "limitation", "other", "instruction"
]
INSTRUCTION = "instruction"
"""The trainer does what these say, so they only ever come from the user."""
Text = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"\S")
]


class Full(Exception):
    pass


class NoteBody(BaseModel):
    kind: Kind
    text: Text


def all_notes(db: Session) -> list[MemoryNote]:
    return list(db.scalars(select(MemoryNote).order_by(MemoryNote.created_at, MemoryNote.id)))


def note_dict(note: MemoryNote) -> dict:
    return {
        "id": note.id,
        "kind": note.kind,
        "text": note.text,
        "source": note.source,
        "created_at": _iso(note.created_at),
        "updated_at": _iso(note.updated_at),
    }


def _iso(value: datetime) -> str:
    return value.isoformat()


def add_note(db: Session, kind: str, text: str, source: str) -> MemoryNote:
    notes = all_notes(db)
    same = next((n for n in notes if _plain(n.text) == _plain(text)), None)
    if same:
        # Hearing it from the user makes a guess certain.
        if source == "stated":
            same.source = "stated"
        same.kind = kind
        db.commit()
        return same
    if len(notes) >= MAX_NOTES:
        raise Full
    note = MemoryNote(kind=kind, text=text, source=source)
    db.add(note)
    db.commit()
    return note


def _plain(text: str) -> str:
    return " ".join(text.lower().split()).rstrip(".!")


@router.get("/memory")
def list_memory(db: Db) -> list[dict]:
    return [note_dict(n) for n in all_notes(db)]


@router.post("/memory", status_code=201)
def create_note(body: NoteBody, db: Db) -> dict:
    try:
        return note_dict(add_note(db, body.kind, body.text, "stated"))
    except Full:
        raise HTTPException(
            400, f"There is room for {MAX_NOTES} notes. Delete one first."
        ) from None


@router.put("/memory/{note_id}")
def update_note(note_id: UUID, body: NoteBody, db: Db) -> dict:
    note = db.get(MemoryNote, str(note_id))
    if not note:
        raise HTTPException(404, "This note doesn't exist.")
    note.kind, note.text, note.source = body.kind, body.text, "stated"
    db.commit()
    return note_dict(note)


@router.delete("/memory/{note_id}")
def delete_note(note_id: UUID, db: Db) -> dict:
    note = db.get(MemoryNote, str(note_id))
    if note:
        db.delete(note)
        db.commit()
    return {"ok": True}
