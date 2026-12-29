import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { applyEvent, type Block, type ClaudeStatus, type RunEvent } from "./api";

class FakeEventSource {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  static get last() {
    return FakeEventSource.all[FakeEventSource.all.length - 1]!;
  }
  readyState = 1;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  emit(event: RunEvent) {
    act(() => this.onmessage?.({ data: JSON.stringify(event) }));
  }
}

const ready: ClaudeStatus = {
  state: "ready",
  auth_mode: "subscription",
  login_expires_at: null,
  resets_at: null,
  ignored_env: [],
};

type Handler = (body: { id: string; text: string } | null) => [number, unknown];
let routes: Record<string, Handler>;
let calls: string[];

beforeEach(() => {
  localStorage.clear();
  FakeEventSource.all = [];
  calls = [];
  routes = {
    "GET /api/me": () => [200, { signed_in: true, password_set: true }],
    "GET /api/claude/status": () => [200, ready],
    "POST /api/chats/*/messages": () => [202, { run_id: "run-1", reply_id: "reply-1" }],
  };
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const key = `${init.method} ${url.replace(/\/chats\/[^/]+/, "/chats/*")}`;
    calls.push(key);
    const route = routes[key];
    if (!route) throw new TypeError("offline");
    const [status, data] = route(init.body ? JSON.parse(init.body as string) : null);
    return new Response(JSON.stringify(data), { status });
  });
});
afterEach(cleanup);

async function say(text: string) {
  const input = await screen.findByLabelText("Message your trainer");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByLabelText("Send"));
}

test("applyEvent builds a message from pieces", () => {
  const events: RunEvent[] = [
    { type: "tool", id: "t", name: "get_trainer_context", status: "running" },
    { type: "tool", id: "t", status: "ok" },
    { type: "text", text: "", new_block: true },
    { type: "text", text: "Hello " },
    { type: "text", text: "there" },
    { type: "text", text: "Next", new_block: true },
  ];
  expect(events.reduce<Block[]>(applyEvent, [])).toEqual([
    { type: "tool", id: "t", name: "get_trainer_context", status: "ok" },
    { type: "text", text: "Hello there" },
    { type: "text", text: "Next" },
  ]);
});

test("a reply streams in and then settles", async () => {
  render(<App />);
  await say("push day");
  expect(await screen.findByLabelText("Stop")).toBeTruthy();
  expect(FakeEventSource.last.url).toBe("/api/runs/run-1/events");

  const stream = FakeEventSource.last;
  stream.emit({ type: "tool", id: "t", name: "get_trainer_context", status: "running" });
  expect(screen.getByText("Checking your training profile")).toBeTruthy();
  stream.emit({ type: "tool", id: "t", status: "ok" });
  stream.emit({ type: "text", text: "Let's **go**" });
  expect(screen.getByText("go").tagName).toBe("STRONG");

  const blocks: Block[] = [{ type: "text", text: "All done" }];
  stream.emit({
    type: "end",
    message: { id: "reply-1", role: "trainer", status: "complete", blocks, error: null },
  });
  expect(screen.getByText("All done")).toBeTruthy();
  expect(screen.getByLabelText("Send")).toBeTruthy();
  expect(stream.readyState).toBe(2);
});

test("an unsent message can be sent again with the same id", async () => {
  delete routes["POST /api/chats/*/messages"];
  render(<App />);
  await say("push day");
  const retry = await screen.findByText(/Tap to try again/);
  expect(screen.getByRole("alert").textContent).toMatch(/Can't reach the server/);

  const ids: string[] = [];
  routes["POST /api/chats/*/messages"] = (body) => {
    ids.push(body!.id);
    return [ids.length === 1 ? 500 : 202, { run_id: "run-1", reply_id: "reply-1" }];
  };
  fireEvent.click(retry);
  await waitFor(() => expect(ids).toHaveLength(1));
  fireEvent.click(await screen.findByText(/Tap to try again/));
  await screen.findByLabelText("Stop");
  expect(ids[0]).toBe(ids[1]);
  expect(screen.getAllByText("push day")).toHaveLength(1);
});

test("a reply that ended while the phone was away is loaded from the server", async () => {
  render(<App />);
  await say("push day");
  await screen.findByLabelText("Stop");
  const text = (value: string): Block[] => [{ type: "text", text: value }];
  routes["GET /api/chats/*"] = () => [
    200,
    {
      id: "c",
      title: "push day",
      run_id: null,
      messages: [
        { id: "u", role: "user", status: "complete", blocks: text("push day"), error: null },
        { id: "reply-1", role: "trainer", status: "complete", blocks: text("Saved"), error: null },
      ],
    },
  ];
  FakeEventSource.last.readyState = 2;
  act(() => FakeEventSource.last.onerror?.());
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(screen.getByLabelText("Send")).toBeTruthy();
});

test.each([
  ["signed_out", "Claude is signed out"],
  ["wrong_login", "Claude isn't using your subscription"],
  ["usage_limit", "Usage limit reached"],
  ["unavailable", "Claude isn't available right now"],
] as const)("the %s state is shown clearly", async (state, text) => {
  routes["GET /api/claude/status"] = () => [200, { ...ready, state }];
  routes["GET /api/settings"] = () => [200, { model: "a", models: [{ id: "a", name: "A" }] }];
  render(<App />);
  fireEvent.click(await screen.findByText(text));
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  const command = screen.queryByText(/claude auth login/);
  expect(command !== null).toBe(state === "signed_out" || state === "wrong_login");
});

test("a failed reply explains itself and can be retried", async () => {
  render(<App />);
  await say("push day");
  await screen.findByLabelText("Stop");
  const error = { code: "usage_limit" as const, message: "Limit reached.", resets_at: 4102444800 };
  FakeEventSource.last.emit({
    type: "end",
    message: { id: "reply-1", role: "trainer", status: "failed", blocks: [], error },
  });
  expect(screen.getByRole("alert").textContent).toMatch(/Limit reached\. It resets on .+/);
  fireEvent.click(screen.getByText("Try again"));
  await waitFor(() => expect(calls.filter((c) => c.startsWith("POST"))).toHaveLength(2));
});

test("an expired login goes back to the login page", async () => {
  routes["POST /api/chats/*/messages"] = () => [401, { detail: "Sign in first." }];
  render(<App />);
  await say("hi");
  expect(await screen.findByLabelText("App password")).toBeTruthy();
});

test("without a password the login page explains the setup", async () => {
  routes["GET /api/me"] = () => [200, { signed_in: false, password_set: false }];
  render(<App />);
  expect(await screen.findByText(/buffed set-password/)).toBeTruthy();
});
