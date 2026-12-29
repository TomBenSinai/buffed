"""The real trainer: the unmodified Claude Code binary, driven by the Claude Agent SDK.

This module never opens, reads or logs Claude credentials. Signing in happens in
Claude Code's own `claude auth login`, and the result stays in Claude Code's folder.
"""

import asyncio
import contextlib
import json
import logging
import os
import re
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

import claude_agent_sdk
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ClaudeSDKError,
    HookMatcher,
    RateLimitEvent,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    create_sdk_mcp_server,
)

from ..config import Config
from ..db import SessionFactory, trainer_sessions
from .context import right_now, trainer_context
from .prompt import SYSTEM_PROMPT
from .provider import Event, TrainerError, TrainerStatus, TurnRequest
from .tools import SERVER_NAME, build_tools, full_name, short_name

log = logging.getLogger("buffed.claude")

CLAUDE_BINARY = Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude"
TURN_TIMEOUT = 300
STOP_TIMEOUT = 5
STATUS_CACHE_SECONDS = 60

# `tools=[]` already removes every built-in tool. Naming the risky ones too means
# one changed default can't bring them back.
BLOCKED_TOOLS = [
    "Agent", "Bash", "BashOutput", "Edit", "Glob", "Grep", "KillShell", "Monitor", "NotebookEdit",
    "Read", "Skill", "Task", "ToolSearch", "WebFetch", "WebSearch", "Workflow", "Write",
]  # fmt: skip

LOCKDOWN_ENV = {
    "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    # A trainer's answer is short. This stops anyone from using it to write something long.
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000",
    "CLAUDE_CODE_MAX_RETRIES": "3",
    "ENABLE_CLAUDEAI_MCP_SERVERS": "false",
    "ENABLE_TOOL_SEARCH": "false",
}

ERRORS = {
    "authentication_failed": ("signed_out", "Claude is signed out on the server."),
    "rate_limit": ("usage_limit", "Your Claude usage limit is reached."),
    "billing_error": ("billing", "Claude reported a billing problem with this account."),
    "invalid_request": ("unavailable", "Claude couldn't handle this request."),
}
UNAVAILABLE = "Claude isn't available right now. Try again in a moment."


class ClaudeProvider:
    def __init__(self, config: Config, sessions: SessionFactory):
        self.config = config
        self.sessions = trainer_sessions(sessions)
        self._status: TrainerStatus | None = None
        self._status_at = 0.0
        self._limit_resets_at: int | None = None

    # -- status ---------------------------------------------------------------

    async def status(self, refresh: bool = False) -> TrainerStatus:
        fresh = time.monotonic() - self._status_at < STATUS_CACHE_SECONDS
        if refresh or not fresh or not self._status or self._status.state != "ready":
            self._status = await self._read_status()
            self._status_at = time.monotonic()
        status = self._status
        if self._limit_resets_at and self._limit_resets_at > time.time():
            if status.state == "ready":
                return TrainerStatus(
                    "usage_limit",
                    status.auth_mode,
                    status.login_expires_at,
                    self._limit_resets_at,
                )
        return status

    async def _read_status(self) -> TrainerStatus:
        mode = self.config.auth_mode
        if mode == "api_key":
            return TrainerStatus("ready", mode)
        try:
            process = await asyncio.create_subprocess_exec(
                CLAUDE_BINARY,
                "auth",
                "status",
                env={**os.environ, **self._claude_env()},
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                output, _ = await asyncio.wait_for(process.communicate(), 15)
            except TimeoutError:
                process.kill()
                await process.wait()
                raise
            data = json.loads(output)
        except (OSError, TimeoutError, ValueError):
            log.warning("Could not read the Claude login status")
            return TrainerStatus("unavailable", mode)
        # The output also has the account's email and organisation. Drop them here.
        if not data.get("loggedIn"):
            return TrainerStatus("signed_out", mode)
        if data.get("authMethod") != "claude.ai":
            return TrainerStatus("wrong_login", mode)
        expires = data.get("loginExpiresAt")
        return TrainerStatus("ready", mode, str(expires) if expires else None)

    # -- one turn -------------------------------------------------------------

    async def run_turn(self, request: TurnRequest, emit: Callable[[Event], None]) -> None:
        status = await self.status()
        if status.state == "signed_out":
            raise TrainerError(*ERRORS["authentication_failed"])
        if status.state == "wrong_login":
            raise TrainerError(
                "signed_out", "The server is signed in to Claude, but not with a subscription."
            )
        try:
            async with asyncio.timeout(TURN_TIMEOUT):
                try:
                    await self._run(request, request.session_id, emit)
                except _SessionLost:
                    log.info("The Claude session is gone, starting a new one from the database")
                    await self._run(request, None, emit)
        except TimeoutError:
            raise TrainerError("unavailable", "Claude took too long to answer.") from None
        except TrainerError as error:
            if error.code == "signed_out":
                self._status = None
            if error.code == "usage_limit":
                self._limit_resets_at = error.resets_at
            raise
        if not request.stop.is_set():
            self._limit_resets_at = None

    async def _run(
        self,
        request: TurnRequest,
        session_id: str | None,
        emit: Callable[[Event], None],
    ) -> None:
        stderr: deque[str] = deque(maxlen=20)
        options = self.options(request, session_id, stderr.append, emit)
        turn = _Turn(emit, set(options.allowed_tools), self.config.auth_mode)
        try:
            async with ClaudeSDKClient(options) as client:
                await client.query(self._prompt(request, session_id))
                stopper = asyncio.create_task(_interrupt_on_stop(request.stop, client))
                try:
                    async for message in client.receive_response():
                        turn.handle(message)
                finally:
                    stopper.cancel()
        except (ClaudeSDKError, OSError) as error:
            if session_id and "No conversation found" in f"{error} {' '.join(stderr)}":
                raise _SessionLost from None
            if not request.stop.is_set() and not turn.finished:
                log.warning("Claude Code failed: %s", type(error).__name__)
                raise turn.error or TrainerError("unavailable", UNAVAILABLE) from None
        if turn.error and not request.stop.is_set():
            raise turn.error

    def _prompt(self, request: TurnRequest, session_id: str | None) -> str:
        """The user's message, with what the trainer should know in front of it.

        A new session gets the context here and not through a tool call. That saves
        a round trip, and the API holds back text that directly follows a tool
        result instead of streaming it (anthropics/claude-code#96439).
        """
        if session_id:
            context, text = right_now(self.sessions, request.situation), request.prompt
        else:
            context = trainer_context(self.sessions, request.situation)
            text = _with_history(request)

        # Only the app may write this tag, also not through a note or a workout title.
        def harmless(value: str) -> str:
            return re.sub(r"<(/?)app_context", r"<\1 app_context", value, flags=re.IGNORECASE)

        data = harmless(json.dumps(context, ensure_ascii=False))
        return f"<app_context>{data}</app_context>\n\n{harmless(text)}"

    def options(
        self,
        request: TurnRequest,
        session_id: str | None,
        stderr: Callable[[str], None],
        emit: Callable[[Event], None],
    ) -> ClaudeAgentOptions:
        tools = build_tools(self.sessions, emit, request.situation)
        allowed = [full_name(t.name) for t in tools]
        self.config.workspace_dir.mkdir(parents=True, exist_ok=True)

        async def deny_everything_else(data: Any, _id: str | None, _context: Any) -> Any:
            if data["tool_name"] in allowed:
                return {}
            log.error("Blocked a tool call: %s", data["tool_name"])
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": "This tool is not available.",
                }
            }

        return ClaudeAgentOptions(
            cli_path=CLAUDE_BINARY,
            cwd=self.config.workspace_dir,
            env=self._claude_env(),
            client_app="buffed",
            model=request.model,
            effort="medium",
            max_turns=12,
            resume=session_id,
            system_prompt=SYSTEM_PROMPT,
            include_partial_messages=True,
            stderr=stderr,
            # Lockdown: only our own tools, and nothing loaded from disk or the account.
            tools=[],
            mcp_servers={SERVER_NAME: create_sdk_mcp_server(SERVER_NAME, tools=tools)},
            strict_mcp_config=True,
            allowed_tools=allowed,
            disallowed_tools=BLOCKED_TOOLS,
            permission_mode="dontAsk",
            hooks={"PreToolUse": [HookMatcher(hooks=[deny_everything_else], on_failure="block")]},
            setting_sources=[],
            skills=[],
            plugins=[],
            # Without these two, a chat message like "/heapdump" would run a Claude
            # Code command, and "@/some/file" would read a file.
            verbatim_prompts=True,
            extra_args={"disable-slash-commands": None},
        )

    def _claude_env(self) -> dict[str, str]:
        env = {**LOCKDOWN_ENV, "CLAUDE_CONFIG_DIR": str(self.config.claude_dir)}
        if self.config.auth_mode == "api_key" and self.config.api_key:
            env["ANTHROPIC_API_KEY"] = self.config.api_key
        return {**env, **self.config.extra_claude_env}

    def forget_session(self, session_id: str) -> None:
        for transcript in (self.config.claude_dir / "projects").glob(f"*/{session_id}.jsonl"):
            transcript.unlink(missing_ok=True)


class _SessionLost(Exception):
    pass


async def _interrupt_on_stop(stop: asyncio.Event, client: ClaudeSDKClient) -> None:
    await stop.wait()
    with contextlib.suppress(ClaudeSDKError):
        await client.interrupt()


def _with_history(request: TurnRequest) -> str:
    if not request.history:
        return request.prompt
    lines = [
        f"{'User' if role == 'user' else 'You'}: {text[:1000]}"
        for role, text in request.history[-20:]
    ]
    return (
        "Earlier messages in this chat, for context only:\n"
        + "\n".join(lines)
        + f"\n\nThe user's new message:\n{request.prompt}"
    )


class _Turn:
    """Turns the SDK's messages into the app's events."""

    def __init__(self, emit: Callable[[Event], None], allowed: set[str], auth_mode: str):
        self.emit = emit
        self.allowed = allowed
        self.auth_mode = auth_mode
        self.error: TrainerError | None = None
        self.finished = False
        self._announced: set[str] = set()
        self._streamed: set[str] = set()
        self._current: str | None = None
        self._resets_at: int | None = None

    def handle(self, message: Any) -> None:
        match message:
            case SystemMessage(subtype="init", data=data):
                self._check_lockdown(data)
                self.emit({"type": "session", "session_id": data["session_id"]})
            case SystemMessage(subtype="api_retry", data=data):
                log.info("Claude is retrying after error %s", data.get("error_status"))
            case StreamEvent(event=event, parent_tool_use_id=None):
                self._stream(event)
            case AssistantMessage(error=error) if error:
                # The text of these is a technical message, not a trainer reply.
                code, text = ERRORS.get(error, ("unavailable", UNAVAILABLE))
                resets_at = self._resets_at if code == "usage_limit" else None
                self.error = TrainerError(code, text, resets_at)
            case AssistantMessage(content=content):
                self._assistant(message.message_id, content)
            case UserMessage(content=list() as content):
                for block in content:
                    if isinstance(block, ToolResultBlock):
                        status = "error" if block.is_error else "ok"
                        self.emit({"type": "tool", "id": block.tool_use_id, "status": status})
            case RateLimitEvent(rate_limit_info=info):
                self._rate_limit(info)
            case ResultMessage():
                if message.is_error and not self.error:
                    log.warning("Claude ended with %s", message.terminal_reason or message.subtype)
                    self.error = TrainerError("unavailable", UNAVAILABLE)
                self.finished = not message.is_error

    def _check_lockdown(self, data: dict[str, Any]) -> None:
        extra = set(data.get("tools") or []) - self.allowed
        servers = {s.get("name") for s in data.get("mcp_servers") or []} - {SERVER_NAME}
        if extra or servers:
            log.error("Unexpected tools %s or servers %s", sorted(extra), sorted(servers))
            raise TrainerError("locked_down", "Stopped: Claude had access to unexpected tools.")
        key_source = data.get("apiKeySource")
        if self.auth_mode == "subscription" and key_source in ("ANTHROPIC_API_KEY", "apiKeyHelper"):
            raise TrainerError("locked_down", "Stopped: Claude was about to use an API key.")

    def _stream(self, event: dict[str, Any]) -> None:
        if event["type"] == "message_start":
            self._current = event["message"].get("id")
        elif event["type"] == "content_block_start":
            block = event["content_block"]
            if block["type"] == "text" and self._current:
                # Separate this paragraph from text that came before a tool call.
                self.emit({"type": "text", "text": "", "new_block": True})
            elif block["type"] == "tool_use":
                self._announce(block["id"], block["name"])
        elif event["type"] == "content_block_delta":
            delta = event["delta"]
            if delta["type"] == "text_delta":
                if self._current:
                    self._streamed.add(self._current)
                self.emit({"type": "text", "text": delta["text"]})

    def _assistant(self, message_id: str | None, content: list[Any]) -> None:
        for block in content:
            if isinstance(block, ToolUseBlock):
                self._announce(block.id, block.name)
            elif isinstance(block, TextBlock) and message_id not in self._streamed:
                self.emit({"type": "text", "text": block.text, "new_block": True})

    def _announce(self, id: str, name: str) -> None:
        """Say what is happening as soon as Claude starts writing the call: a plan takes a while."""
        if id not in self._announced:
            self._announced.add(id)
            event = {"type": "tool", "id": id, "name": short_name(name), "status": "running"}
            self.emit(event)

    def _rate_limit(self, info: Any) -> None:
        if info.status == "rejected":
            self._resets_at = info.resets_at
            if info.overage_status in ("allowed", "allowed_warning"):
                self.emit({"type": "notice", "code": "paid_usage", "resets_at": info.resets_at})
        elif info.status == "allowed_warning":
            self.emit({"type": "notice", "code": "usage_warning", "resets_at": info.resets_at})
