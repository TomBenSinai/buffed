"""The web server: API, security headers and the built frontend."""

import asyncio
import logging
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from . import auth, backup, export
from .backup import BackupKeeper
from .config import MODELS, Config, load_config
from .db import Chat, ChatMessage, Workout, get_setting, open_database, set_setting
from .deps import Db
from .library import seed
from .memory import router as memory_router
from .runs import Busy, RunManager, message_dict
from .sync import ExerciseRow
from .trainer.provider import Situation, TrainerProvider
from .workout_api import router as workout_router

COOKIE = "buffed_session"

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; "
        "form-action 'self'; frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
}


class LoginBody(BaseModel):
    password: str = Field(max_length=1000)


class PlanBody(BaseModel):
    title: str = Field(max_length=80)
    exercises: list[ExerciseRow] = Field(max_length=40)


class MessageBody(BaseModel):
    id: UUID
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    place_id: UUID | None = None
    plan: PlanBody | None = None
    """The plan that is open on the phone, if any. It isn't on the server until it starts."""


class CardBody(BaseModel):
    state: Literal["applied", "dismissed"]


class SettingsBody(BaseModel):
    model: str = Field(pattern=r"^claude-[a-z0-9.\-]{1,60}$")


SessionCookie = Annotated[str | None, Cookie(alias=COOKIE)]


def require_login(db: Db, token: SessionCookie = None) -> None:
    if not auth.session_is_valid(db, token):
        raise HTTPException(401, "Sign in first.")


def is_cross_site(request: Request) -> bool:
    """Refuse changes that another website asks the browser to make."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return False
    fetch_site = request.headers.get("sec-fetch-site")
    if fetch_site:
        return fetch_site not in ("same-origin", "none")
    origin = request.headers.get("origin")
    return bool(origin) and urlsplit(origin).netloc != request.headers.get("host")


public = APIRouter(prefix="/api")
private = APIRouter(prefix="/api", dependencies=[Depends(require_login)])


@public.get("/health")
def health(db: Db) -> dict:
    get_setting(db, "model")
    return {"ok": True}


@public.get("/me")
def me(db: Db, token: SessionCookie = None) -> dict:
    return {
        "signed_in": auth.session_is_valid(db, token),
        "password_set": auth.password_is_set(db),
    }


@public.post("/login")
def login(body: LoginBody, request: Request, response: Response, db: Db) -> dict:
    state = request.app.state
    if not state.throttle.allow():
        raise HTTPException(429, "Too many attempts. Wait a minute and try again.")
    if not auth.check_password(db, body.password):
        raise HTTPException(403, "Wrong password.")
    state.throttle.reset()
    response.set_cookie(
        COOKIE,
        auth.create_session(db),
        max_age=auth.SESSION_DAYS * 86400,
        httponly=True,
        secure=state.config.secure_cookies,
        samesite="strict",
    )
    return {"ok": True}


@private.post("/logout")
def logout(response: Response, db: Db, token: SessionCookie = None) -> dict:
    auth.end_session(db, token)
    response.delete_cookie(COOKIE)
    return {"ok": True}


@private.get("/chats")
def list_chats(db: Db) -> list[dict]:
    chats = db.scalars(select(Chat).order_by(Chat.updated_at.desc()).limit(200))
    return [{"id": c.id, "title": c.title, "updated_at": c.updated_at.isoformat()} for c in chats]


@private.get("/chats/{chat_id}")
def read_chat(chat_id: UUID, request: Request, db: Db) -> dict:
    chat = db.get(Chat, str(chat_id))
    if not chat:
        raise HTTPException(404, "This chat doesn't exist.")
    # Look for the run first: if it ends in between, the messages are already final.
    run = request.app.state.runs.active_in(chat.id)
    messages = db.scalars(
        select(ChatMessage).where(ChatMessage.chat_id == chat.id).order_by(ChatMessage.position)
    )
    return {
        "id": chat.id,
        "title": chat.title,
        "messages": _with_workout_status(db, [message_dict(m) for m in messages]),
        "run_id": run.id if run else None,
    }


def _with_workout_status(db: Db, messages: list[dict]) -> list[dict]:
    """Say of each proposed workout whether it was started, so it isn't started twice."""
    cards = [
        block["card"]
        for message in messages
        for block in message["blocks"]
        if block["type"] == "card" and block["card"]["kind"] == "workout"
    ]
    query = select(Workout.id, Workout.status).where(
        Workout.id.in_([card["workout"]["id"] for card in cards])
    )
    known = {id: status for id, status in db.execute(query)}
    for card in cards:
        card["workout_status"] = known.get(card["workout"]["id"])
    return messages


@private.put("/chats/{chat_id}/cards/{card_id}")
def settle_card(chat_id: UUID, card_id: UUID, body: CardBody, request: Request) -> dict:
    if not request.app.state.runs.settle_change(str(chat_id), str(card_id), body.state):
        raise HTTPException(404, "This suggestion doesn't exist.")
    return {"ok": True}


@private.delete("/chats/{chat_id}")
async def delete_chat(chat_id: UUID, request: Request, db: Db) -> dict:
    state = request.app.state
    run = state.runs.active_in(str(chat_id))
    if run:
        await state.runs.stop(run)
    chat = db.get(Chat, str(chat_id))
    if chat:
        session_id = chat.claude_session_id
        db.delete(chat)
        db.commit()
        if session_id:
            state.provider.forget_session(session_id)
    return {"ok": True}


@private.post("/chats/{chat_id}/messages", status_code=202)
async def send_message(chat_id: UUID, body: MessageBody, request: Request, db: Db) -> dict:
    state = request.app.state
    model = get_setting(db, "model") or state.config.default_model
    situation = Situation(
        place_id=str(body.place_id) if body.place_id else None,
        plan=dict(body.plan) if body.plan else None,
        review_id=str(chat_id),  # the chat about a workout has the id of that workout
    )
    try:
        run, reply_id = state.runs.start(str(chat_id), str(body.id), body.text, model, situation)
    except Busy as busy:
        raise HTTPException(409, str(busy)) from None
    return {"run_id": run.id if run else None, "reply_id": reply_id}


@private.get("/runs/{run_id}/events")
async def run_events(
    run_id: UUID, request: Request, last_event_id: Annotated[str | None, Header()] = None
) -> StreamingResponse:
    run = request.app.state.runs.get(str(run_id))
    if not run:
        raise HTTPException(404, "This reply is no longer live.")
    after = int(last_event_id) if last_event_id and last_event_id.isdigit() else 0
    return StreamingResponse(
        run.stream(after),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@private.post("/runs/{run_id}/stop")
async def stop_run(run_id: UUID, request: Request) -> dict:
    run = request.app.state.runs.get(str(run_id))
    if run and not run.finished_at:
        await request.app.state.runs.stop(run)
    return {"ok": True}


@private.get("/claude/status")
async def claude_status(request: Request, refresh: bool = False) -> dict:
    state = request.app.state
    return {
        **asdict(await state.provider.status(refresh)),
        "ignored_env": state.config.ignored_env,
    }


@private.get("/settings")
def read_settings(request: Request, db: Db) -> dict:
    model = get_setting(db, "model") or request.app.state.config.default_model
    models = MODELS if model in MODELS else {**MODELS, model: model}
    return {"model": model, "models": [{"id": k, "name": v} for k, v in models.items()]}


@private.put("/settings")
def write_settings(body: SettingsBody, request: Request, db: Db) -> dict:
    set_setting(db, "model", body.model)
    db.commit()
    return read_settings(request, db)


@private.get("/backups")
def backup_status(request: Request) -> dict:
    return request.app.state.backups.status()


@private.get("/export.json")
def export_json(db: Db) -> JSONResponse:
    return JSONResponse(export.as_json(db), headers=_download("json"))


@private.get("/export.csv")
def export_csv(db: Db) -> Response:
    # The mark at the start makes Excel read accents and other alphabets correctly.
    content = export.as_csv(db).encode("utf-8-sig")
    return Response(content, media_type="text/csv; charset=utf-8", headers=_download("csv"))


def _download(kind: str) -> dict[str, str]:
    name = f"buffed-{datetime.now():%Y-%m-%d}.{kind}"
    return {"Content-Disposition": f'attachment; filename="{name}"'}


private.include_router(workout_router)
private.include_router(memory_router)


def create_app(config: Config | None = None, provider: TrainerProvider | None = None) -> FastAPI:
    config = config or load_config()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        config.data_dir.mkdir(parents=True, exist_ok=True)
        keeper = BackupKeeper(config)
        try:
            backup.before_update(config)
        except Exception as error:  # the app is still more use running than not
            logging.getLogger("buffed").exception("No backup before the update")
            keeper.problem = f"The last backup failed: {error}"
        sessions = open_database(config.database_url)
        seed(sessions)
        app.state.config = config
        app.state.sessions = sessions
        app.state.provider = provider or make_provider(config, sessions)
        app.state.runs = RunManager(sessions, app.state.provider)
        app.state.runs.recover()
        app.state.throttle = auth.LoginThrottle()
        app.state.backups = keeper
        backups = asyncio.create_task(keeper.run())
        yield
        backups.cancel()
        await app.state.runs.shutdown()

    app = FastAPI(
        title="Buffed", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
    )

    @app.middleware("http")
    async def security(request: Request, call_next):
        if is_cross_site(request):
            return JSONResponse({"detail": "Cross-site request refused."}, 403)
        response = await call_next(request)
        response.headers.update(SECURITY_HEADERS)
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    app.include_router(public)
    app.include_router(private)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
    def unknown_api(path: str):
        raise HTTPException(404, "Not found.")

    if config.static_dir:
        root = config.static_dir.resolve()

        @app.get("/{path:path}")
        def frontend(path: str) -> FileResponse:
            file = (root / path).resolve()
            if path and file.is_file() and file.is_relative_to(root):
                hashed = path.startswith("assets/")
                cache = "public, max-age=31536000, immutable" if hashed else "no-cache"
                return FileResponse(file, headers={"Cache-Control": cache})
            if path.startswith("assets/"):
                # From an older version. The page itself must never be saved in its place.
                raise HTTPException(404, "Not found.")
            return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})

    return app


def make_provider(config: Config, sessions) -> TrainerProvider:
    if config.provider == "fake":
        from .trainer.fake import FakeProvider

        logging.getLogger("buffed").warning("Using the practice trainer, not Claude")
        return FakeProvider(sessions)
    from .trainer.claude import ClaudeProvider

    return ClaudeProvider(config, sessions)
