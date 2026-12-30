import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { flush, pending, push } from "./outbox";
import { type Exercise, newRow, type Workout } from "./training";

const base = {
  category: "strength",
  compound: true,
  secondary_muscles: [],
  common: true,
  custom: false,
  archived: false,
};
const library: Exercise[] = [
  {
    ...base,
    id: "bench",
    name: "Bench Press",
    log_type: "weight_reps",
    equipment: "barbell",
    primary_muscles: ["chest"],
  },
  {
    ...base,
    id: "pushups",
    name: "Pushups",
    log_type: "reps",
    equipment: "body only",
    primary_muscles: ["chest"],
  },
  {
    ...base,
    id: "plank",
    name: "Plank",
    log_type: "time",
    equipment: "body only",
    primary_muscles: ["abdominals"],
  },
];

type Sent = { type: string; row: Record<string, unknown> };
let online: boolean;
let signedIn: boolean;
let recent: Workout[];
let sent: Sent[];
let requests: number;
let rejected: { index: number; reason: string }[];

/** The last version of every row, as the server would have it. */
const saved = (type: string) => {
  const rows = new Map(sent.filter((c) => c.type === type).map((c) => [c.row.id, c.row]));
  return [...rows.values()];
};

beforeEach(() => {
  localStorage.clear();
  online = true;
  signedIn = true;
  recent = [];
  sent = [];
  rejected = [];
  requests = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!online) throw new TypeError("offline");
    const path = url.replace(/^\/api/, "").replace(/\?.*/, "");
    const answers: Record<string, unknown> = {
      "/me": { signed_in: signedIn, password_set: true },
      "/claude/status": {
        state: "ready",
        auth_mode: "fake",
        login_expires_at: null,
        resets_at: null,
        ignored_env: [],
      },
      "/exercises": library,
      "/locations": [
        {
          id: "gym",
          name: "Gym",
          equipment: [{ name: "barbell", min_kg: 20, step_kg: 2.5, max_kg: null }],
        },
        { id: "home", name: "Home", equipment: [] },
      ],
      "/progress": {},
      "/workouts": [],
      "/workouts/recent": recent,
    };
    if (path === "/sync") {
      requests++;
      sent.push(...JSON.parse(init.body as string).changes);
      return new Response(JSON.stringify({ rejected }));
    }
    if (path === "/workouts/active") return new Response(JSON.stringify(active()));
    if (!(path in answers)) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(answers[path]));
  });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function active() {
  const workout = saved("workout").find((w) => w.status === "active");
  if (!workout) return null;
  const sets = saved("set");
  const exercises = saved("exercise")
    .filter((r) => r.status !== "removed")
    .map((r) => ({
      ...r,
      sets: sets.filter((s) => s.workout_exercise_id === r.id && !s.deleted),
    }));
  return { ...workout, exercises };
}

async function plan(...names: string[]) {
  const view = render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Workout" }));
  fireEvent.click(screen.getByText("Plan it yourself"));
  await screen.findByRole("radio", { name: "Gym", checked: true });
  fireEvent.click(screen.getByText("Add exercises"));
  for (const name of names) {
    fireEvent.click(screen.getByText(name, { selector: ".sheet strong" }));
  }
  fireEvent.click(screen.getByText(/^Done/));
  return view;
}

async function begin(...names: string[]) {
  const view = await plan(...names);
  fireEvent.click(screen.getByText("Start workout"));
  return view;
}

const planned = () =>
  [...document.querySelectorAll(".plan strong")].map((name) => name.textContent);

test("a plan stays on the phone until you start it", async () => {
  const view = await plan("Bench Press", "Plank");
  expect(planned()).toEqual(["Bench Press", "Plank"]);
  expect(screen.getByText(/2 exercises, about \d+ min/)).toBeTruthy();
  expect(screen.queryByText("Log set")).toBeNull();
  await act(() => flush());
  expect(sent).toEqual([]);

  view.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Workout" }));
  await waitFor(() => expect(planned()).toEqual(["Bench Press", "Plank"]));
  fireEvent.click(screen.getByText("Start workout"));
  expect(screen.getByText("Log set")).toBeTruthy();
  expect(screen.queryByText("Add exercises")).toBeNull();
  await waitFor(() => expect(saved("exercise")).toHaveLength(2));
  expect(saved("workout")[0]).toMatchObject({ status: "active" });
});

test("a plan can be reordered, weighted and trimmed before starting", async () => {
  await plan("Bench Press", "Plank", "Pushups");
  fireEvent.click(screen.getByText("Pushups", { selector: ".plan strong" }));
  fireEvent.click(screen.getByLabelText("Move up"));
  fireEvent.click(screen.getByLabelText("Move up"));
  expect(planned()).toEqual(["Pushups", "Bench Press", "Plank"]);
  fireEvent.click(screen.getByText("Remove from workout"));
  fireEvent.click(screen.getByText("Remove"));
  fireEvent.click(screen.getByText("Bench Press", { selector: ".plan strong" }));
  fireEvent.click(screen.getByLabelText("More kg"));
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByText("22.5 kg")).toBeTruthy();
  // Tapping a ticked exercise takes it out again.
  fireEvent.click(screen.getByText("Add exercises"));
  fireEvent.click(screen.getByText("Plank", { selector: ".sheet strong" }));
  fireEvent.click(screen.getByText("Done, 1 in your plan"));
  fireEvent.click(screen.getByText("Start workout"));
  await waitFor(() => expect(saved("exercise")).toHaveLength(1));
  expect(saved("exercise")[0]).toMatchObject({ exercise_id: "bench", target_weight_kg: 22.5 });
});

test("discarding a plan leaves nothing behind", async () => {
  await plan("Bench Press");
  fireEvent.click(screen.getByText("Discard"));
  fireEvent.click(screen.getByText("Discard plan"));
  expect(await screen.findByText("Ready to train?")).toBeTruthy();
  expect(sent).toEqual([]);
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("a set is logged with one tap, and the rest timer starts", async () => {
  await begin("Bench Press");
  fireEvent.click(screen.getByLabelText("More kg"));
  fireEvent.change(screen.getByRole("textbox", { name: "reps" }), { target: { value: "9" } });
  fireEvent.click(screen.getByText("Log set"));
  expect(screen.getByRole("timer", { name: "Rest" }).textContent).toMatch(/2:00|1:59/);
  expect(screen.getByText(/^Rest (2:00|1:59)$/)).toBeTruthy(); // the tab says the same
  expect(screen.getByText("Set 2 of 3, 8–12 reps")).toBeTruthy();
  await waitFor(() => expect(saved("set")).toHaveLength(1));
  expect(saved("set")[0]).toMatchObject({ weight_kg: 22.5, reps: 9, warmup: false });
  // Whole rows, without the lists that only the phone uses.
  expect(saved("workout")[0]).not.toHaveProperty("exercises");
  expect(saved("exercise")[0]).not.toHaveProperty("sets");
});

test("the ring shows the set you're on, then the rest, and skipping brings the reps back", async () => {
  await begin("Bench Press");
  const pieces = () => [...document.querySelectorAll(".ring .arc")].map((arc) => arc.classList[1]);
  expect(pieces()).toEqual(["now", "todo", "todo"]);
  fireEvent.click(screen.getByText("Log set"));
  // The next set can be changed while you rest.
  fireEvent.click(screen.getByLabelText("More kg"));
  expect(screen.getByRole("textbox", { name: "reps" })).toBeTruthy();
  fireEvent.click(screen.getByText("Skip rest"));
  expect(screen.queryByRole("timer")).toBeNull();
  expect(pieces()).toEqual([undefined, "now", "todo"]);
  fireEvent.click(screen.getByText("Log set"));
  await waitFor(() => expect(saved("set").map((s) => s.weight_kg)).toEqual([20, 22.5]));
});

test("a comma works as a decimal point", async () => {
  await begin("Bench Press");
  fireEvent.change(screen.getByRole("textbox", { name: "kg" }), { target: { value: "42,5" } });
  fireEvent.click(screen.getByText("Log set"));
  await waitFor(() => expect(saved("set")[0]).toMatchObject({ weight_kg: 42.5 }));
});

test("sets logged offline survive closing the app and are sent once back online", async () => {
  const view = await begin("Bench Press");
  await waitFor(() => expect(pending()).toBe(0));
  online = false;
  fireEvent.click(screen.getByText("Log set"));
  fireEvent.click(screen.getByText("Log set"));
  await act(() => flush());
  expect(pending()).toBe(2);
  view.unmount();

  online = true;
  render(<App />);
  expect(await screen.findByText("Set 3 of 3, 8–12 reps")).toBeTruthy();
  await waitFor(() => expect(saved("set")).toHaveLength(2));
  expect(pending()).toBe(0);
});

test("a change made while another is being sent isn't lost", async () => {
  push({ type: "workout", row: { id: "1" } });
  await Promise.resolve();
  push({ type: "workout", row: { id: "2" } });
  await waitFor(() => expect(pending()).toBe(0));
  expect(sent.map((c) => c.row.id)).toEqual(["1", "2"]);
});

test("a change the server can't use is reported and doesn't block the next one", async () => {
  await begin("Bench Press");
  await waitFor(() => expect(pending()).toBe(0));
  rejected = [{ index: 0, reason: "Unknown exercise" }];
  fireEvent.click(screen.getByText("Log set"));
  expect(await screen.findByText(/couldn't save 1 .* Unknown exercise/)).toBeTruthy();
  expect(pending()).toBe(0);
});

test("timed sets run by themselves: get ready, work, rest, work", async () => {
  await begin("Plank");
  vi.useFakeTimers();
  fireEvent.click(screen.getByText("Start 0:40"));
  expect(screen.getByText("Get ready")).toBeTruthy();
  await advance(5100);
  expect(screen.getByText("Go")).toBeTruthy();
  await advance(40_000);
  expect(screen.getByText(/starts by itself/)).toBeTruthy();
  expect(screen.getByText("Set 2 of 3, 0:40")).toBeTruthy();
  await advance(45_000);
  expect(screen.getByText("Go")).toBeTruthy();
  await advance(40_000 + 45_000 + 40_000);
  expect(screen.getByText("That's everything")).toBeTruthy();
  expect(screen.queryByRole("timer")).toBeNull();
  vi.useRealTimers();
  await waitFor(() => expect(saved("set").map((s) => s.seconds)).toEqual([40, 40, 40]));
});

test("a phone that slept logs the set that was running, but doesn't invent more", async () => {
  await begin("Plank");
  vi.useFakeTimers();
  fireEvent.click(screen.getByText("Start 0:40"));
  await advance(10_000);
  vi.setSystemTime(Date.now() + 30 * 60_000);
  await advance(1000);
  expect(screen.getByText("Set 2 of 3, 0:40")).toBeTruthy();
  expect(screen.getByText("Start 0:40")).toBeTruthy();
});

test("stopping early logs the time that was done", async () => {
  await begin("Plank");
  vi.useFakeTimers();
  fireEvent.click(screen.getByText("Start 0:40"));
  await advance(5000 + 25_000);
  fireEvent.click(screen.getByText("Done early"));
  expect(screen.getByRole("button", { name: "0:25" })).toBeTruthy();
});

test("exercises linked in the plan are done in turn", async () => {
  await plan("Bench Press", "Pushups");
  fireEvent.click(screen.getByText("Pushups", { selector: ".plan strong" }));
  fireEvent.click(screen.getByLabelText("Do in turn with the exercise before it"));
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(screen.getByText("Start workout"));
  const title = () => screen.getByLabelText("Current exercise").querySelector("h2")!.textContent;
  const order = [];
  for (let i = 0; i < 4; i++) {
    order.push(title());
    fireEvent.click(screen.getByText("Log set"));
  }
  expect(order).toEqual(["Bench Press", "Pushups", "Bench Press", "Pushups"]);
});

test("swapping keeps what was logged and moves the rest to the new exercise", async () => {
  await begin("Bench Press");
  fireEvent.click(screen.getByText("Log set"));
  fireEvent.click(screen.getByText("Swap"));
  fireEvent.click(screen.getByText("Pushups", { selector: ".sheet strong" }));
  expect(screen.getByText("Set 1 of 2, 8–15 reps")).toBeTruthy();
  fireEvent.click(screen.getByText("Plan"));
  expect(screen.getByText("Swapped, 20 kg × 8")).toBeTruthy();
  await waitFor(() => expect(saved("exercise")).toHaveLength(2));
  const [old, next] = saved("exercise");
  expect(old).toMatchObject({ status: "swapped", replaced_by: next!.id });
});

test("skip and bring back, edit and delete a set", async () => {
  await begin("Bench Press");
  fireEvent.click(screen.getByText("Skip"));
  fireEvent.click(screen.getByText("Plan"));
  fireEvent.click(screen.getByText("Bring back"));
  fireEvent.click(screen.getByLabelText("Close"));
  fireEvent.click(screen.getByText("Log set"));
  fireEvent.click(screen.getByRole("button", { name: "20 kg × 8" }));
  fireEvent.click(screen.getByLabelText("More reps", { selector: ".sheet button" }));
  fireEvent.click(screen.getByText("Save set"));
  fireEvent.click(screen.getByRole("button", { name: "20 kg × 9" }));
  fireEvent.click(screen.getByText("Delete set"));
  fireEvent.click(screen.getByText("Delete"));
  expect(screen.queryByRole("button", { name: "20 kg × 9" })).toBeNull();
  await waitFor(() => expect(saved("set")[0]).toMatchObject({ reps: 9, deleted: true }));
});

test("a warm-up set doesn't count or start a rest", async () => {
  await begin("Bench Press");
  fireEvent.click(screen.getByLabelText("Warm-up"));
  fireEvent.click(screen.getByText("Log warm-up"));
  expect(screen.getByText("Set 1 of 3, 8–12 reps")).toBeTruthy();
  expect(screen.queryByRole("timer")).toBeNull();
  expect(screen.getByText("Log set")).toBeTruthy();
});

test("finishing saves the workout and opens it", async () => {
  await begin("Bench Press");
  fireEvent.click(screen.getByText("Log set"));
  fireEvent.click(screen.getByText("Finish"));
  fireEvent.click(screen.getByLabelText("I like this exercise"));
  fireEvent.click(screen.getByText("5", { selector: ".sheet button" }));
  fireEvent.click(screen.getByText("Save workout"));
  expect(await screen.findByLabelText("Back to history")).toBeTruthy();
  expect(saved("workout")[0]).toMatchObject({ status: "finished", rating: 5 });
  expect(saved("exercise")[0]).toMatchObject({ rating: 1 });
  expect(localStorage.getItem("buffed.live")).toBeNull();
});

test("a draft in the chat survives a look at the workout", async () => {
  render(<App />);
  const input = await screen.findByLabelText("Message your trainer");
  fireEvent.change(input, { target: { value: "bar is taken" } });
  fireEvent.click(screen.getByRole("button", { name: "Workout" }));
  fireEvent.click(screen.getByRole("button", { name: "Trainer" }));
  expect((screen.getByLabelText("Message your trainer") as HTMLTextAreaElement).value).toBe(
    "bar is taken",
  );
});

test("the suggestions in an empty chat follow the running workout", async () => {
  render(<App />);
  await screen.findByText("Make my first workout, 45 minutes");
  cleanup();
  await begin("Bench Press");
  fireEvent.click(screen.getByRole("button", { name: "Trainer" }));
  screen.getByText("What should I watch out for on Bench Press?");
  fireEvent.click(screen.getByRole("button", { name: "Workout" }));
  fireEvent.click(await screen.findByText("Log set"));
  expect(screen.queryByText("What should I watch out for on Bench Press?")).toBeNull();
});

test("the app opens without a connection, and an earlier workout can be repeated", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  recent = [
    {
      id,
      title: "Chest and core",
      status: "finished",
      source: "manual",
      location_id: "gym",
      started_at: "2026-01-01T10:00:00Z",
      finished_at: "2026-01-01T11:00:00Z",
      rating: null,
      notes: null,
      exercises: [
        { ...newRow(id, library[0]!, 0), sets: [] },
        { ...newRow(id, library[2]!, 1), sets: [] },
      ],
    },
  ];
  const first = render(<App />);
  await waitFor(() => expect(localStorage.getItem("buffed.library")).toContain("Chest and core"));
  first.unmount();

  online = false;
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Workout" })); // there at once, no waiting
  screen.getByText("Bench Press, Plank");
  fireEvent.click(screen.getByText("Chest and core"));
  fireEvent.click(screen.getByText("Start workout"));
  fireEvent.click(await screen.findByText("Log set"));
  expect(sent).toEqual([]);
  expect(pending()).toBe(4); // the workout, two exercises and a set

  online = true;
  await act(() => flush());
  expect(saved("set")).toHaveLength(1);
  expect(saved("workout")[0]!.id).not.toBe(id);
});

test("a phone that was signed out meanwhile asks for the password", async () => {
  localStorage.setItem("buffed.signedIn", "1");
  signedIn = false;
  render(<App />);
  await screen.findByLabelText("App password");
  expect(localStorage.getItem("buffed.signedIn")).toBeNull();
});
