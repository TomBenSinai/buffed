import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { Block, Card, ChangeCard, ClaudeStatus, Message, RunEvent, WorkoutCard } from "./api";
import { visibleBlocks } from "./MessageView";
import { applyChanges, getState } from "./store";
import type { Exercise, ExerciseRow, Workout } from "./training";

class FakeEventSource {
  static CLOSED = 2;
  static last: FakeEventSource;
  readyState = 1;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  close() {}
  emit(event: RunEvent) {
    act(() => this.onmessage?.({ data: JSON.stringify(event) }));
  }
}

const exercise = (id: string, name: string, equipment = "body only"): Exercise => ({
  id,
  name,
  log_type: equipment === "barbell" ? "weight_reps" : "reps",
  equipment,
  category: "strength",
  compound: true,
  primary_muscles: ["chest"],
  secondary_muscles: [],
  common: true,
  custom: false,
  archived: false,
});
const library = [
  exercise("bench", "Bench Press", "barbell"),
  exercise("pushups", "Pushups"),
  exercise("dips", "Dips"),
];

const row = (id: string, exercise_id: string, position: number, w = "w1"): ExerciseRow => ({
  id,
  workout_id: w,
  exercise_id,
  position,
  status: "planned",
  replaced_by: null,
  block: null,
  target_sets: 3,
  rep_min: 8,
  rep_max: 12,
  target_seconds: null,
  target_distance_m: null,
  target_weight_kg: exercise_id === "bench" ? 60 : null,
  rest_seconds: 90,
  rating: null,
  note: null,
  sets: [],
});
const proposal = (id = "w1", title = "Push day"): WorkoutCard => ({
  kind: "workout",
  id: `card-${id}`,
  why: "Easy on the shoulder.",
  minutes: 39,
  workout_status: null,
  workout: {
    id,
    title,
    status: "draft",
    source: "trainer",
    location_id: "gym",
    started_at: null,
    finished_at: null,
    rating: null,
    notes: null,
    exercises: [row(`${id}-a`, "bench", 0, id), row(`${id}-b`, "pushups", 1, id)],
  },
});
const change: ChangeCard = {
  kind: "change",
  id: "change-1",
  workout_id: "w1",
  why: "The bar is taken.",
  state: "open",
  changes: [
    { action: "swap", row_id: "w1-a", exercise_id: "bench", row: row("new-a", "dips", 0) },
    { action: "adjust", row_id: "w1-b", exercise_id: "pushups", patch: { target_sets: 4 } },
  ],
};

type Call = { key: string; body: any };
let calls: Call[];
let claude: ClaudeStatus["state"];
let finished: Workout | null;
let notes: object[];
/** How the server would store the reply that is being written. */
let reply: Message;

beforeEach(() => {
  localStorage.clear();
  calls = [];
  claude = "ready";
  finished = null;
  notes = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace(/^\/api/, "").replace(/\?.*/, "");
    const key = `${init.method} ${path}`;
    const body = init.body ? JSON.parse(init.body as string) : null;
    calls.push({ key, body });
    if (key === "POST /sync") {
      for (const { type, row } of body.changes) {
        if (type === "workout" && row.status === "finished") {
          finished = { ...proposal().workout, ...row, exercises: [] };
        }
      }
    }
    const answers: Record<string, unknown> = {
      "GET /me": { signed_in: true, password_set: true },
      "GET /claude/status": { state: claude, auth_mode: "fake", ignored_env: [] },
      "GET /exercises": library,
      "GET /locations": [{ id: "gym", name: "Gym", equipment: [{ name: "barbell", step_kg: 2.5 }] }],
      "GET /progress": {},
      "GET /workouts": [],
      "GET /workouts/recent": [],
      "GET /workouts/active": null,
      "GET /settings": { model: "m", models: [] },
      "GET /memory": notes,
      "POST /memory": { ...body, id: "new", source: "stated", updated_at: "2026-01-01T10:00:00Z" },
      "POST /sync": { rejected: [] },
    };
    if (key.startsWith("POST /chats/")) {
      const reply_id = `reply-${calls.length}`;
      reply = { id: reply_id, role: "trainer", status: "complete", blocks: [], error: null };
      return new Response(JSON.stringify({ run_id: "run", reply_id }), { status: 202 });
    }
    if (key === "GET /workouts/w1" && finished) {
      const done = { ...row("w1-a", "bench", 0), sets: [set] };
      return new Response(
        JSON.stringify({ ...finished, exercises: [done], volume_kg: 600, records: {} }),
      );
    }
    if (key.startsWith("PUT ") || key.startsWith("DELETE ")) return new Response("{}");
    if (key in answers) return new Response(JSON.stringify(answers[key]));
    return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
  });
});
afterEach(cleanup);

const set = {
  id: "s1",
  workout_exercise_id: "w1-a",
  weight_kg: 60,
  reps: 10,
  seconds: null,
  distance_m: null,
  warmup: false,
  reps_left: null,
  completed_at: "2026-01-01T10:00:00Z",
  deleted: false,
};

async function say(text: string) {
  const input = await screen.findByLabelText("Message your trainer");
  await waitFor(() => expect(getState().exercises.size).toBe(3));
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByLabelText("Send"));
  await screen.findByLabelText("The trainer is thinking");
}
const end = () => FakeEventSource.last.emit({ type: "end", message: reply });
const show = (card: Card) => {
  reply.blocks.push({ type: "card", card });
  FakeEventSource.last.emit({ type: "card", card });
};
const card = (name: string) => within(screen.getByRole("article", { name }));
const synced = (type: string, id: string) =>
  calls
    .filter((c) => c.key === "POST /sync")
    .flatMap((c) => c.body.changes)
    .filter((c) => c.type === type && c.row.id === id)
    .at(-1)?.row;

test("a proposed workout starts with one tap and stays the trainer's", async () => {
  render(<App />);
  await say("45 minutes, push day");
  show(proposal());
  const shown = card("Push day");
  shown.getByText("2 exercises, about 39 min, Gym");
  shown.getByText("60 kg");
  expect(getState().workout).toBeNull(); // only a draft until the user accepts it

  fireEvent.click(shown.getByText("Start"));
  expect(getState().workout).toMatchObject({ id: "w1", status: "active" });
  await waitFor(() => expect(synced("workout", "w1")).toMatchObject({ source: "trainer" }));
  expect(synced("exercise", "w1-b")).toMatchObject({ exercise_id: "pushups" });
});

test("editing opens the plan, and the next message tells the trainer about it", async () => {
  render(<App />);
  await say("push day");
  show(proposal());
  end();
  fireEvent.click(card("Push day").getByText("Edit"));
  screen.getByDisplayValue("Push day");
  expect(getState().workout?.status).toBe("draft");

  fireEvent.click(screen.getByText("Trainer"));
  await say("swap the bench");
  const sent = calls.filter((c) => c.key.startsWith("POST /chats/")).at(-1)!.body;
  expect(sent.place_id).toBe("gym");
  expect(sent.plan.exercises.map((r: ExerciseRow) => r.exercise_id)).toEqual(["bench", "pushups"]);
  expect(sent.plan.exercises[0]).not.toHaveProperty("sets");

  // The new version takes its place, and the plan that was open folds only when replaced.
  show(proposal("w2", "Push day without bench"));
  fireEvent.click(card("Push day without bench").getByText("Start"));
  expect(getState().workout).toMatchObject({ id: "w2", status: "active" });
  screen.getByText("Earlier version");
});

test("asks before replacing a plan the user made", async () => {
  render(<App />);
  await say("push day");
  show(proposal());
  fireEvent.click(screen.getByText("Workout"));
  fireEvent.click(screen.getByText("Plan it yourself"));
  fireEvent.click(screen.getByText("Add exercises"));
  fireEvent.click(await screen.findByText("Dips"));
  const mine = getState().workout!.id;

  fireEvent.click(screen.getByText("Trainer"));
  fireEvent.click(card("Push day").getByText("Start"));
  expect(getState().workout!.id).toBe(mine);
  fireEvent.click(card("Push day").getByText("Keep mine"));
  expect(getState().workout!.id).toBe(mine);
  fireEvent.click(card("Push day").getByText("Start"));
  fireEvent.click(card("Push day").getByText("Replace it"));
  expect(getState().workout).toMatchObject({ id: "w1", status: "active" });
});

test("a change waits for OK and can't happen twice", async () => {
  render(<App />);
  await say("push day");
  show(proposal());
  end();
  fireEvent.click(card("Push day").getByText("Start"));
  fireEvent.click(screen.getByText("Trainer"));
  await say("bar is taken");
  show(change);
  const shown = card("Suggested change");
  shown.getByText("Bench Press");
  shown.getByText("Dips");
  expect(getState().workout!.exercises).toHaveLength(2);

  fireEvent.click(shown.getByText("OK"));
  shown.getByText("Changed");
  const after = getState().workout!.exercises;
  expect(after.map((r) => [r.id, r.status, r.target_sets])).toEqual([
    ["w1-a", "swapped", 3],
    ["new-a", "planned", 3],
    ["w1-b", "planned", 4],
  ]);
  act(() => applyChanges(change));
  expect(getState().workout!.exercises).toEqual(after);
  await waitFor(() =>
    expect(calls.find((c) => c.key.endsWith("/cards/change-1"))?.body).toEqual({ state: "applied" }),
  );
});

test("saying no changes nothing, and a change for another workout can't be used", async () => {
  render(<App />);
  await say("push day");
  show(change);
  card("Suggested change").getByText("That workout isn't running now.");
  show(proposal());
  fireEvent.click(card("Push day").getByText("Start"));
  fireEvent.click(screen.getByText("Trainer"));
  fireEvent.click(card("Suggested change").getByText("No"));
  card("Suggested change").getByText(/Nothing changed/);
  expect(getState().workout!.exercises.map((r) => r.status)).toEqual(["planned", "planned"]);
});

async function finish() {
  render(<App />);
  await say("push day");
  show(proposal());
  end();
  fireEvent.click(card("Push day").getByText("Start"));
  fireEvent.click(await screen.findByText(/^Log set/));
  fireEvent.click(screen.getByText("Finish"));
  fireEvent.click(await screen.findByText("Save workout"));
  await screen.findByText("Trainer's review");
}

test("a finished workout gets a review by itself, once", async () => {
  await finish();
  await waitFor(() => expect(calls.some((c) => c.key === "POST /chats/w1/messages")).toBe(true));
  await screen.findByLabelText("The trainer is thinking");
  FakeEventSource.last.emit({ type: "text", text: "Strong bench today." });
  screen.getByText("Strong bench today.");
  expect(calls.filter((c) => c.key === "POST /chats/w1/messages")).toHaveLength(1);
});

test("steps that say nothing new are left out", () => {
  const tool = (id: string, name: string, status: "running" | "ok" | "error"): Block => ({
    type: "tool",
    id,
    name,
    status,
  });
  const ids = (blocks: Block[], streaming: boolean) =>
    visibleBlocks(blocks, streaming).map((b) => (b.type === "tool" ? b.id : b.type));
  const retried = [
    tool("a", "search_exercises", "ok"),
    tool("b", "propose_workout", "error"),
    tool("c", "propose_workout", "ok"),
    { type: "card", card: proposal() } as Block,
  ];
  expect(ids(retried, false)).toEqual(["a", "card"]);
  expect(ids(retried.slice(0, 2), true)).toEqual(["a"]); // Claude is about to correct it
  expect(ids(retried.slice(0, 2), false)).toEqual(["a", "b"]);
});

test("notes can be seen, changed and deleted", async () => {
  notes = [
    {
      id: "n1",
      kind: "dislike",
      text: "Hates burpees",
      source: "inferred",
      created_at: "2026-01-01T10:00:00Z",
      updated_at: "2026-01-01T10:00:00Z",
    },
  ];
  render(<App />);
  fireEvent.click(await screen.findByText("Settings"));
  fireEvent.click(await screen.findByText("Hates burpees"));
  screen.getByText(/Claude's guess/);
  fireEvent.click(screen.getByText("Delete note"));
  fireEvent.click(screen.getByText("Delete"));
  await waitFor(() => expect(screen.queryByText("Hates burpees")).toBeNull());
  expect(calls.some((c) => c.key === "DELETE /memory/n1")).toBe(true);
});

test("instructions are added in Settings, apart from the notes", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Settings"));
  fireEvent.click(await screen.findByText("Add an instruction"));
  expect(screen.queryByText("Kind")).toBeNull();
  fireEvent.change(screen.getByLabelText("What should your trainer do?"), {
    target: { value: "Always end with abs" },
  });
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(await screen.findByText("Always end with abs", { selector: "strong" }));
  screen.getByText("Delete instruction");
  expect(calls.find((c) => c.key === "POST /memory")!.body).toEqual({
    kind: "instruction",
    text: "Always end with abs",
  });
  screen.getByText(/^Nothing yet/);
});
