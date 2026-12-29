"""A tiny stand-in for the Anthropic Messages API.

The lockdown tests run the *real* Claude Code binary against this server, so
they show what the binary would really do, without a login and without using
anyone's subscription.
"""

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def text(value: str) -> dict:
    return {"type": "text", "text": value}


def tool_use(name: str, tool_input: dict, id: str = "toolu_stub1") -> dict:
    return {"type": "tool_use", "id": id, "name": name, "input": tool_input}


class StubAPI:
    """Replies with the scripted steps in order; the last step repeats.

    A step is either a list of content blocks, or `(status, body, headers)`.
    """

    def __init__(self, steps, event_delay: float = 0):
        self.steps = list(steps)
        self.event_delay = event_delay
        self.cut_off = False
        self.requests: list[dict] = []
        self.paths: list[str] = []
        self._lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _send(self, status, body: bytes, content_type, headers=None):
                self.send_response(status)
                self.send_header("content-type", content_type)
                self.send_header("content-length", str(len(body)))
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                if not (stub.event_delay and content_type == "text/event-stream"):
                    return self.wfile.write(body)
                try:
                    for event in body.split(b"\n\n")[:-1]:
                        self.wfile.write(event + b"\n\n")
                        self.wfile.flush()
                        time.sleep(stub.event_delay)
                except OSError:
                    stub.cut_off = True

            def do_GET(self):
                stub.paths.append(self.path)
                self._send(404, b"{}", "application/json")

            do_HEAD = do_GET

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length") or 0))
                stub.paths.append(self.path)
                if not self.path.startswith("/v1/messages") or "count_tokens" in self.path:
                    return self._send(404, b"{}", "application/json")
                body = json.loads(raw)
                with stub._lock:
                    step = stub.steps[min(len(stub.requests), len(stub.steps) - 1)]
                    stub.requests.append(body)
                if isinstance(step, tuple):
                    status, payload, headers = step
                    return self._send(
                        status, json.dumps(payload).encode(), "application/json", headers
                    )
                if body.get("stream"):
                    return self._send(200, sse(step, body["model"]), "text/event-stream")
                self._send(
                    200, json.dumps(message(step, body["model"])).encode(), "application/json"
                )

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()

    @property
    def tool_names(self) -> set[str]:
        """Every tool offered to the model, over all requests."""
        return {t["name"] for r in self.requests for t in r.get("tools") or []}

    @property
    def tool_results(self) -> list[dict]:
        found = []
        for request in self.requests:
            for msg in request["messages"]:
                if isinstance(msg["content"], list):
                    found += [b for b in msg["content"] if b.get("type") == "tool_result"]
        return found


def message(blocks, model):
    return {
        "id": "msg_stub",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": blocks,
        "stop_reason": "tool_use" if any(b["type"] == "tool_use" for b in blocks) else "end_turn",
        "stop_sequence": None,
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


def sse(blocks, model) -> bytes:
    full = message(blocks, model)
    events = [{"type": "message_start", "message": {**full, "content": [], "stop_reason": None}}]
    for i, block in enumerate(blocks):
        if block["type"] == "text":
            start, deltas = (
                {"type": "text", "text": ""},
                [
                    {"type": "text_delta", "text": word}
                    for word in block["text"].replace(" ", " \0").split("\0")
                ],
            )
        else:
            start, deltas = (
                {**block, "input": {}},
                [{"type": "input_json_delta", "partial_json": json.dumps(block["input"])}],
            )
        events.append({"type": "content_block_start", "index": i, "content_block": start})
        events += [{"type": "content_block_delta", "index": i, "delta": d} for d in deltas]
        events.append({"type": "content_block_stop", "index": i})
    events.append(
        {
            "type": "message_delta",
            "delta": {"stop_reason": full["stop_reason"], "stop_sequence": None},
            "usage": {"output_tokens": 1},
        }
    )
    events.append({"type": "message_stop"})
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode()
