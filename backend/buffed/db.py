"""Database models and setup."""

import sqlite3
import uuid
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config as AlembicConfig
from sqlalchemy import (
    JSON,
    DateTime,
    Float,
    ForeignKey,
    Index,
    String,
    Text,
    create_engine,
    event,
)
from sqlalchemy.engine import Engine
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    Session,
    mapped_column,
    relationship,
    sessionmaker,
)
from sqlalchemy.types import TypeDecorator

SessionFactory = sessionmaker[Session]


def now() -> datetime:
    return datetime.now(UTC)


def new_id() -> str:
    return str(uuid.uuid4())


class UTCDateTime(TypeDecorator):
    """SQLite drops time zones, so store UTC and put the zone back on reading."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return value.astimezone(UTC).replace(tzinfo=None) if value else None

    def process_result_value(self, value, dialect):
        return value.replace(tzinfo=UTC) if value else None


class Base(DeclarativeBase):
    pass


class Chat(Base):
    __tablename__ = "chat"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    title: Mapped[str] = mapped_column(String(80))
    claude_session_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class ChatMessage(Base):
    __tablename__ = "chat_message"
    __table_args__ = (Index("ix_chat_message_chat_position", "chat_id", "position", unique=True),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    chat_id: Mapped[str] = mapped_column(ForeignKey("chat.id", ondelete="CASCADE"))
    position: Mapped[int]
    role: Mapped[str] = mapped_column(String(10))  # user | trainer
    status: Mapped[str] = mapped_column(String(12))  # streaming | complete | stopped | failed
    blocks: Mapped[list] = mapped_column(JSON, default=list)
    error: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class AppSetting(Base):
    __tablename__ = "app_setting"

    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[str] = mapped_column(Text)


class LoginSession(Base):
    __tablename__ = "login_session"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class Exercise(Base):
    __tablename__ = "exercise"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    log_type: Mapped[str] = mapped_column(String(12))  # weight_reps | reps | time | distance
    category: Mapped[str] = mapped_column(String(30))
    equipment: Mapped[str] = mapped_column(String(30))
    level: Mapped[str | None] = mapped_column(String(20))
    compound: Mapped[bool] = mapped_column(default=False)
    primary_muscles: Mapped[list] = mapped_column(JSON)
    secondary_muscles: Mapped[list] = mapped_column(JSON)
    instructions: Mapped[list] = mapped_column(JSON)
    common: Mapped[bool] = mapped_column(default=False)
    source: Mapped[str] = mapped_column(String(30))  # free-exercise-db | custom
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Location(Base):
    __tablename__ = "location"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(40))
    position: Mapped[int] = mapped_column(default=0)
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    equipment: Mapped[list["LocationEquipment"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="LocationEquipment.equipment"
    )


class LocationEquipment(Base):
    """What a place has, and which weights you can load there."""

    __tablename__ = "location_equipment"

    location_id: Mapped[str] = mapped_column(
        ForeignKey("location.id", ondelete="CASCADE"), primary_key=True
    )
    equipment: Mapped[str] = mapped_column(String(30), primary_key=True)
    min_kg: Mapped[float | None] = mapped_column(Float)
    step_kg: Mapped[float | None] = mapped_column(Float)
    max_kg: Mapped[float | None] = mapped_column(Float)


class Workout(Base):
    """Ids of workouts, their exercises and sets are made on the phone (see sync.py)."""

    __tablename__ = "workout"
    __table_args__ = (Index("ix_workout_status_started", "status", "started_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    title: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(12))  # draft | active | finished | discarded
    location_id: Mapped[str | None] = mapped_column(ForeignKey("location.id"))
    source: Mapped[str] = mapped_column(String(12), default="manual")  # manual | trainer | import
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    rating: Mapped[int | None]  # 1 (bad) to 5 (great)
    notes: Mapped[str | None] = mapped_column(Text)
    external_source: Mapped[str | None] = mapped_column(String(30))
    external_id: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now, onupdate=now)
    exercises: Mapped[list["WorkoutExercise"]] = relationship(
        back_populates="workout", lazy="selectin", order_by="WorkoutExercise.position"
    )


class WorkoutExercise(Base):
    """One exercise in a workout, with its plan.

    Rows with the same `block` are done in turn, one set each: a superset, a
    circuit or intervals. `rest_seconds` is the rest after each set of this row,
    so the last row of a block also sets the rest between rounds.
    """

    __tablename__ = "workout_exercise"
    __table_args__ = (Index("ix_workout_exercise_workout", "workout_id", "position"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workout_id: Mapped[str] = mapped_column(ForeignKey("workout.id", ondelete="CASCADE"))
    exercise_id: Mapped[str] = mapped_column(ForeignKey("exercise.id"), index=True)
    position: Mapped[int]
    status: Mapped[str] = mapped_column(String(10))  # planned | skipped | swapped | removed
    replaced_by: Mapped[str | None] = mapped_column(String(36))
    block: Mapped[int | None]
    target_sets: Mapped[int]
    rep_min: Mapped[int | None]
    rep_max: Mapped[int | None]
    target_seconds: Mapped[int | None]
    target_distance_m: Mapped[int | None]
    target_weight_kg: Mapped[float | None] = mapped_column(Float)
    rest_seconds: Mapped[int]
    rating: Mapped[int | None]  # -1 | 1
    note: Mapped[str | None] = mapped_column(Text)
    workout: Mapped[Workout] = relationship(back_populates="exercises")
    exercise: Mapped[Exercise] = relationship(lazy="joined")
    sets: Mapped[list["SetLog"]] = relationship(lazy="selectin", order_by="SetLog.completed_at")


class SetLog(Base):
    __tablename__ = "set_log"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workout_exercise_id: Mapped[str] = mapped_column(
        ForeignKey("workout_exercise.id", ondelete="CASCADE"), index=True
    )
    warmup: Mapped[bool] = mapped_column(default=False)
    weight_kg: Mapped[float | None] = mapped_column(Float)  # dumbbells: per hand
    reps: Mapped[int | None]
    seconds: Mapped[int | None]
    distance_m: Mapped[int | None]
    reps_left: Mapped[int | None]  # how many more they could have done
    completed_at: Mapped[datetime] = mapped_column(UTCDateTime)
    deleted: Mapped[bool] = mapped_column(default=False)


class MemoryNote(Base):
    """Something the trainer should know in every chat. The user can see and change all of it."""

    __tablename__ = "memory_note"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(12))
    # goal | like | dislike | equipment | schedule | limitation | other | instruction
    text: Mapped[str] = mapped_column(String(300))
    source: Mapped[str] = mapped_column(String(10))  # stated (by the user) | inferred (by Claude)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now, onupdate=now)


def get_setting(db: Session, key: str) -> str | None:
    row = db.get(AppSetting, key)
    return row.value if row else None


def set_setting(db: Session, key: str, value: str) -> None:
    db.merge(AppSetting(key=key, value=value))


def lock_for_writing(db: Session) -> None:
    """Wait for our turn to write before reading anything.

    A transaction that reads first and writes later fails at once when something else
    was saved in between, because SQLite can't move it to the newer state. Needed
    wherever savepoints are used, since those open the transaction before the first write.
    """
    connection = db.connection().connection.driver_connection
    if not connection.in_transaction:
        connection.execute("BEGIN IMMEDIATE")


def make_engine(url: str) -> Engine:
    engine = create_engine(url, connect_args={"timeout": 10})

    @event.listens_for(engine, "connect")
    def _pragmas(connection, _record):
        for pragma in ("journal_mode=WAL", "foreign_keys=ON", "synchronous=NORMAL"):
            connection.execute(f"PRAGMA {pragma}")

    return engine


TRAINER_MAY_WRITE = {"memory_note"}


def trainer_sessions(sessions: SessionFactory) -> SessionFactory:
    """The database as the AI trainer's tools get it.

    SQLite itself refuses to change anything except the memory notes, so no tool
    can delete or rewrite workout history, whatever its code or Claude does.
    """
    engine = make_engine(str(sessions.kw["bind"].url))

    @event.listens_for(engine, "connect")
    def _restrict(connection, _record):
        allowed = {
            sqlite3.SQLITE_SELECT,
            sqlite3.SQLITE_READ,
            sqlite3.SQLITE_FUNCTION,
            sqlite3.SQLITE_TRANSACTION,
            sqlite3.SQLITE_SAVEPOINT,
            sqlite3.SQLITE_RECURSIVE,
        }
        writes = {sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE}

        def check(action, table, *_):
            if action in allowed or (action in writes and table in TRAINER_MAY_WRITE):
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY

        connection.set_authorizer(check)

    return sessionmaker(engine, expire_on_commit=False)


def migrations() -> AlembicConfig:
    cfg = AlembicConfig()
    cfg.set_main_option("script_location", str(Path(__file__).parent / "migrations"))
    return cfg


def open_database(url: str) -> SessionFactory:
    """Bring the schema up to date and return a session factory."""
    engine = make_engine(url)
    cfg = migrations()
    with engine.begin() as connection:
        cfg.attributes["connection"] = connection
        command.upgrade(cfg, "head")
    return sessionmaker(engine, expire_on_commit=False)
