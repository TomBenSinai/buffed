/**
 * The live workout and everything the gym screens need.
 *
 * The phone is in charge while a workout runs: every change is applied here at
 * once, saved on the phone, and sent to the server through the outbox.
 */
import { useSyncExternalStore } from "react";
import { api, type ChangeCard } from "./api";
import { flush, pending, push, watchOutbox } from "./outbox";
import { beep, keepScreenOn } from "./signals";
import {
  defaultPlan,
  type Draft,
  type Exercise,
  type ExerciseRow,
  groups,
  isTimed,
  newRow,
  nextStep,
  type Place,
  prefill,
  type Progress,
  type Result,
  sameGroup,
  type SetRow,
  type Step,
  type Workout,
  workingSets,
} from "./training";

export interface Timer {
  kind: "rest" | "work";
  rowId: string;
  /** In the future while getting ready for a timed set. */
  startsAt: number;
  endsAt: number;
}

export interface State {
  exercises: Map<string, Exercise>;
  places: Place[];
  placeId: string | null;
  progress: Record<string, Progress>;
  /** The last workouts in full, to repeat one without a connection. */
  recent: Workout[];
  workout: Workout | null;
  /** The exercise the user picked, when it isn't simply the next one. */
  focus: string | null;
  drafts: Record<string, Draft>;
  timer: Timer | null;
  waiting: number;
  problem: string | null;
  /** Workouts that ended since the app was opened. */
  ended: Record<string, "finished" | "discarded">;
}

const LIBRARY = "buffed.library";
const LIVE = "buffed.live";
const PLACE = "buffed.place";
const READY_MS = 5000;
/** After this long away, the user decides when the next timed set starts. */
const AUTO_START_MS = 3000;

const empty: State = {
  exercises: new Map(),
  places: [],
  placeId: null,
  progress: {},
  recent: [],
  workout: null,
  focus: null,
  drafts: {},
  timer: null,
  waiting: 0,
  problem: null,
  ended: {},
};

let state = empty;
const listeners = new Set<() => void>();
/** Counts local workout changes, so a slow answer never overwrites a newer change. */
let edits = 0;

export function useStore(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

export const getState = () => state;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** Set what is live now, and keep it on the phone in case the app gets closed. */
function setLive(patch: Partial<Pick<State, "workout" | "focus" | "drafts" | "timer">>) {
  set(patch);
  const { workout, focus, drafts, timer } = state;
  if (workout) write(LIVE, { workout, focus, drafts, timer });
  else localStorage.removeItem(LIVE);
  runClock();
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only the outbox must never fail; the rest can be loaded again.
  }
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

// -- loading ------------------------------------------------------------------

type Library = Pick<State, "places" | "progress" | "recent"> & { exercises: Exercise[] };

const byId = (list: Exercise[]) => new Map(list.map((e) => [e.id, e]));

function saveLibrary() {
  const { exercises, places, progress, recent } = state;
  write(LIBRARY, { exercises: [...exercises.values()], places, progress, recent });
}

/** Show what the phone has, then bring it up to date. Returns the cleanup. */
export function start(): () => void {
  const library = read<Library>(LIBRARY);
  const live = read<Pick<State, "workout" | "focus" | "drafts" | "timer">>(LIVE);
  set({
    ...empty,
    ...(library && { ...library, exercises: byId(library.exercises) }),
    ...live,
    placeId: localStorage.getItem(PLACE),
    waiting: pending(),
  });
  watchOutbox(
    () => set({ waiting: pending() }),
    (reasons) =>
      set({ problem: `The server couldn't save ${reasons.length} of your changes: ${reasons[0]}.` }),
  );
  const wake = () => {
    if (document.visibilityState !== "visible") return;
    tick();
    void keepScreenOn(state.workout?.status === "active");
    void refresh();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  runClock();
  void refresh();
  return () => {
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
    clearInterval(clockTimer);
    clockTimer = undefined;
    void keepScreenOn(false);
  };
}

export async function refresh() {
  await flush();
  await Promise.all([loadLibrary(), loadLive()]);
}

async function loadLibrary() {
  try {
    const [exercises, places] = await Promise.all([
      api<Exercise[]>("GET", "/exercises"),
      api<Place[]>("GET", "/locations"),
    ]);
    set({ exercises: byId(exercises), places });
    if (!places.some((p) => p.id === state.placeId)) set({ placeId: places[0]?.id ?? null });
    if (isPlan(state.workout) && !state.workout?.location_id) {
      editWorkout({ location_id: state.placeId });
    }
    await loadProgress();
  } catch {
    // The saved copy still works.
  }
}

async function loadProgress() {
  const placeId = state.workout?.location_id ?? state.placeId;
  try {
    const query = placeId ? `?location_id=${placeId}` : "";
    const [progress, recent] = await Promise.all([
      api<State["progress"]>("GET", `/progress${query}`),
      api<Workout[]>("GET", "/workouts/recent"),
    ]);
    set({ progress, recent });
    saveLibrary();
  } catch {
    // Same here.
  }
}

/** The server's copy counts once everything from this phone is on it. */
async function loadLive() {
  const before = edits;
  if (pending()) return;
  try {
    const workout = await api<Workout | null>("GET", "/workouts/active");
    if (before !== edits || pending()) return;
    if (workout) setLive({ workout });
    else if (state.workout && !isPlan(state.workout)) setLive({ workout: null, focus: null, drafts: {}, timer: null });
  } catch {
    // Keep going with the copy on the phone.
  }
}

export const clearProblem = () => set({ problem: null });

export function choosePlace(id: string) {
  localStorage.setItem(PLACE, id);
  set({ placeId: id });
  if (state.workout) editWorkout({ location_id: id });
  void loadProgress();
}

export async function placesChanged() {
  await loadLibrary();
}

export function addExercise(exercise: Exercise) {
  set({ exercises: new Map(state.exercises).set(exercise.id, exercise) });
  saveLibrary();
}

// -- saving -------------------------------------------------------------------

function send(type: "workout" | "exercise" | "set", row: object) {
  edits++;
  try {
    push({ type, row });
  } catch {
    // Make room: this copy can be downloaded again.
    localStorage.removeItem(LIBRARY);
    try {
      push({ type, row });
    } catch {
      set({ problem: "Your phone's storage is full, so the last change wasn't saved." });
    }
  }
}

export function sendWorkout(w: Workout) {
  const { id, title, status, source, location_id, started_at, finished_at, rating, notes } = w;
  send("workout", {
    id,
    title,
    status,
    source,
    location_id,
    started_at,
    finished_at,
    rating,
    notes,
  });
}

/** A plan stays on the phone until it is started. */
const isPlan = (workout: Workout | null) => workout?.status === "draft";

function sendRow({ sets: _, ...row }: ExerciseRow) {
  if (!isPlan(state.workout)) send("exercise", row);
}

function editWorkout(patch: Partial<Omit<Workout, "id" | "exercises">>) {
  if (!state.workout) return;
  const workout = { ...state.workout, ...patch };
  if (!isPlan(workout)) sendWorkout(workout);
  setLive({ workout });
}

export function editRow(id: string, patch: Partial<Omit<ExerciseRow, "id" | "sets">>) {
  const { workout } = state;
  const row = workout?.exercises.find((r) => r.id === id);
  if (!workout || !row) return;
  const next = { ...row, ...patch };
  sendRow(next);
  const drafts = { ...state.drafts };
  delete drafts[id];
  setLive({ workout: replaceRow(workout, next), drafts });
}

const replaceRow = (workout: Workout, row: ExerciseRow): Workout => ({
  ...workout,
  exercises: workout.exercises.map((r) => (r.id === row.id ? row : r)),
});

// -- the workout --------------------------------------------------------------

type Source = Pick<Workout, "title" | "exercises">;

const DAY_TITLE = /^[A-Z][a-z]+day workout$/;

/** Make a plan: empty, or a copy of an earlier workout. */
export function planWorkout(source?: Source) {
  const weekday = new Date().toLocaleDateString("en", { weekday: "long" });
  const workout: Workout = {
    id: crypto.randomUUID(),
    title: source && !DAY_TITLE.test(source.title) ? source.title : `${weekday} workout`,
    status: "draft",
    source: "manual",
    location_id: state.placeId,
    started_at: null,
    finished_at: null,
    rating: null,
    notes: null,
    exercises: [],
  };
  workout.exercises = (source?.exercises ?? [])
    .filter((r) => r.status !== "swapped" && r.status !== "removed")
    .flatMap((r) => {
      const exercise = state.exercises.get(r.exercise_id);
      return exercise ? [newRow(workout.id, exercise, r.position, r, r.block)] : [];
    });
  setLive({ workout, focus: null, drafts: {}, timer: null });
  void loadProgress();
}

/** Open a workout from the trainer as the plan. A plan that was open is replaced. */
export function openProposal(proposal: Workout, asNew = false) {
  if (state.workout?.id === proposal.id) return;
  const workout: Workout = { ...proposal, location_id: proposal.location_id ?? state.placeId };
  if (asNew) {
    // The first one was started and thrown away, and its rows stay with it.
    workout.id = crypto.randomUUID();
    workout.exercises = workout.exercises.map((r) => ({
      ...r,
      id: crypto.randomUUID(),
      workout_id: workout.id,
    }));
  }
  setLive({ workout, focus: null, drafts: {}, timer: null });
  if (workout.location_id && workout.location_id !== state.placeId) choosePlace(workout.location_id);
}

/** True when opening something else would throw away a plan the user made or changed. */
export function hasOwnPlan(): boolean {
  const { workout } = state;
  return isPlan(workout) && workout!.source === "manual" && groups(workout!).length > 0;
}

export function beginWorkout() {
  const plan = state.workout;
  if (!plan || !isPlan(plan)) return;
  const workout: Workout = {
    ...plan,
    title: plan.title.trim() || "Workout",
    status: "active",
    started_at: new Date().toISOString(),
    exercises: plan.exercises.filter((r) => r.status === "planned"),
  };
  setLive({ workout, focus: null, drafts: {}, timer: null });
  sendWorkout(workout);
  workout.exercises.forEach(sendRow);
  void keepScreenOn(true);
}

export const renameWorkout = (title: string) => editWorkout({ title });

/** Move an exercise, or all exercises done in turn with it, one place up or down. */
export function moveRow(rowId: string, by: -1 | 1) {
  if (!state.workout) return;
  const order = groups(state.workout);
  const from = order.findIndex((g) => g.some((r) => r.id === rowId));
  const other = order[from + by];
  if (from < 0 || !other) return;
  order[from + by] = order[from]!;
  order[from] = other;
  order.flat().forEach((row, position) => {
    if (row.position !== position) editRow(row.id, { position });
  });
}

/** Open a finished workout again to add or fix something. */
export function reopenWorkout(workout: Workout) {
  setLive({ workout, focus: null, drafts: {}, timer: null });
  editWorkout({ status: "active", finished_at: null });
}

const FORGOTTEN_MS = 60 * 60 * 1000;

/** The end time, also when "Finish" was tapped hours after the last set. */
export function endTime(workout: Workout, now = Date.now()): string {
  const times = workout.exercises.flatMap((r) => r.sets.map((s) => Date.parse(s.completed_at)));
  const last = Math.max(0, ...times);
  return new Date(last && now - last > FORGOTTEN_MS ? last : now).toISOString();
}

export async function finishWorkout(patch: Pick<Workout, "title" | "rating" | "notes">) {
  if (!state.workout) return;
  editWorkout({ ...patch, status: "finished", finished_at: endTime(state.workout) });
  await closeWorkout();
}

export async function discardWorkout() {
  if (!isPlan(state.workout)) editWorkout({ status: "discarded" });
  await closeWorkout();
}

async function closeWorkout() {
  const { workout, ended } = state;
  if (workout && !isPlan(workout)) {
    const how = workout.status === "finished" ? "finished" : "discarded";
    set({ ended: { ...ended, [workout.id]: how } });
  }
  setLive({ workout: null, focus: null, drafts: {}, timer: null });
  void keepScreenOn(false);
  const saved = flush().then(loadProgress);
  // Without a connection it goes out later, so don't keep anyone waiting.
  await Promise.race([saved, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

export function currentStep(s: Pick<State, "workout" | "focus"> = state): Step | null {
  if (!s.workout) return null;
  const picked = s.workout.exercises.find((r) => r.id === s.focus && r.status === "planned");
  if (picked) return { row: picked, set: workingSets(picked).length };
  return nextStep(s.workout);
}

export function addToWorkout(exercise: Exercise) {
  const { workout } = state;
  if (!workout) return;
  const row = newRow(workout.id, exercise, nextPosition(workout));
  sendRow(row);
  setLive({ workout: { ...workout, exercises: [...workout.exercises, row] } });
}

/** Do what the trainer suggested. Doing it twice changes nothing the second time. */
export function applyChanges(card: ChangeCard) {
  for (const change of card.changes) {
    const { workout } = state;
    if (workout?.id !== card.workout_id || workout.status !== "active") return;
    if (change.action !== "add") {
      // The user may have skipped or swapped it by hand in the meantime.
      const old = workout.exercises.find((r) => r.id === change.row_id);
      if (old?.status !== "planned") continue;
    }
    if (change.action === "skip") setStatus(change.row_id, "skipped");
    else if (change.action === "adjust") editRow(change.row_id, change.patch);
    else if (change.action === "swap") {
      const exercise = state.exercises.get(change.row.exercise_id);
      if (exercise) swapExercise(change.row_id, exercise, change.row);
    } else if (!workout.exercises.some((r) => r.id === change.row.id)) {
      const row = { ...change.row, position: nextPosition(workout) };
      sendRow(row);
      setLive({ workout: { ...workout, exercises: [...workout.exercises, row] } });
    }
  }
}

const nextPosition = (workout: Workout) =>
  Math.max(-1, ...workout.exercises.map((r) => r.position)) + 1;

/** What the trainer should know about this phone when it gets a message. */
export async function chatSituation() {
  // Sets that are still waiting would make the trainer talk about an old state.
  if (pending()) await Promise.race([flush(), new Promise((done) => setTimeout(done, 2000))]);
  const { workout, placeId } = state;
  const plan = isPlan(workout) && {
    title: workout!.title,
    exercises: groups(workout!)
      .flat()
      .map(({ sets: _, ...row }) => row),
  };
  return {
    place_id: workout?.location_id ?? placeId,
    ...(plan && plan.exercises.length > 0 && { plan }),
  };
}

/** Replace an exercise. What was already logged stays, the rest moves to the new one. */
export function swapExercise(rowId: string, exercise: Exercise, given?: ExerciseRow) {
  const { workout } = state;
  const old = workout?.exercises.find((r) => r.id === rowId);
  if (!workout || !old) return;
  const before = state.exercises.get(old.exercise_id);
  const plan = before?.log_type === exercise.log_type ? old : defaultPlan(exercise);
  const row = given
    ? { ...given, position: old.position, block: old.block }
    : newRow(workout.id, exercise, old.position, plan, old.block);
  if (!given) row.target_sets = Math.max(1, old.target_sets - workingSets(old).length);
  sendRow(row);
  const swapped: ExerciseRow = { ...old, status: "swapped", replaced_by: row.id };
  sendRow(swapped);
  const exercises = workout.exercises.flatMap((r) => (r.id === rowId ? [swapped, row] : [r]));
  setLive({
    workout: { ...workout, exercises },
    focus: row.id,
    timer: state.timer?.kind === "work" ? null : state.timer,
  });
}

export function setStatus(rowId: string, status: "planned" | "skipped" | "removed") {
  editRow(rowId, { status });
  const focus = status === "planned" ? rowId : state.focus === rowId ? null : state.focus;
  const stopTimer = status !== "planned" && state.timer?.rowId === rowId;
  setLive({ focus, timer: stopTimer ? null : state.timer });
}

export function pick(rowId: string) {
  setLive({ focus: rowId });
}

/** Do this exercise in turn with the one before it, or on its own again. */
export function linkToPrevious(row: ExerciseRow, previous: ExerciseRow, linked: boolean) {
  if (!linked) return editRow(row.id, { block: null });
  const used = state.workout?.exercises.map((r) => r.block ?? 0) ?? [];
  const block = previous.block ?? Math.max(0, ...used) + 1;
  if (previous.block === null) editRow(previous.id, { block });
  editRow(row.id, { block });
}

/** What the screen shows for the next set, and what a timer logs when it ends. */
export function draftFor(row: ExerciseRow, s: State = state): Draft {
  return s.drafts[row.id] ?? plannedFor(row, s.workout?.location_id ?? null, s);
}

/** The values a set starts with, also for a workout that isn't open yet. */
export function plannedFor(row: ExerciseRow, placeId: string | null, s: State = state): Draft {
  const exercise = s.exercises.get(row.exercise_id);
  if (!exercise) return { ...NOTHING, seconds: row.target_seconds };
  const place = s.places.find((p) => p.id === placeId);
  const gear = place?.equipment.find((g) => g.name === exercise.equipment);
  return prefill(row, exercise, s.progress[exercise.id], gear);
}

const NOTHING: Draft = { weight_kg: null, reps: null, seconds: null, distance_m: null };

export function setDraft(rowId: string, draft: Draft) {
  setLive({ drafts: { ...state.drafts, [rowId]: draft } });
}

// -- sets ---------------------------------------------------------------------

export function logSet(rowId: string, result: Result, options: { warmup?: boolean; at?: number }) {
  const { workout } = state;
  const row = workout?.exercises.find((r) => r.id === rowId);
  if (!workout || !row) return;
  const at = options.at ?? Date.now();
  const logged: SetRow = {
    ...result,
    id: crypto.randomUUID(),
    workout_exercise_id: rowId,
    warmup: options.warmup ?? false,
    reps_left: null,
    completed_at: new Date(at).toISOString(),
    deleted: false,
  };
  send("set", logged);
  const next = replaceRow(workout, { ...row, sets: [...row.sets, logged] });
  const drafts = { ...state.drafts };
  if (logged.warmup) {
    setLive({ workout: next, timer: null });
    return;
  }
  delete drafts[rowId];
  const step = nextStep(next, rowId);
  const rest = step ? row.rest_seconds * 1000 : 0;
  setLive({
    workout: next,
    drafts,
    focus: step?.row.id ?? null,
    timer: rest ? { kind: "rest", rowId, startsAt: at, endsAt: at + rest } : null,
  });
  if (step && !rest) continueWith(row, at);
}

export function editSet(row: SetRow) {
  const { workout } = state;
  const parent = workout?.exercises.find((r) => r.id === row.workout_exercise_id);
  if (!workout || !parent) return;
  send("set", row);
  const sets = parent.sets.map((s) => (s.id === row.id ? row : s)).filter((s) => !s.deleted);
  setLive({ workout: replaceRow(workout, { ...parent, sets }) });
}

// -- timers -------------------------------------------------------------------

export function startWork(row: ExerciseRow, seconds: number, startsAt = Date.now() + READY_MS) {
  setLive({
    focus: row.id,
    timer: { kind: "work", rowId: row.id, startsAt, endsAt: startsAt + seconds * 1000 },
  });
}

export function stopTimer() {
  setLive({ timer: null });
}

export function addRest(seconds: number) {
  const { timer } = state;
  if (timer?.kind !== "rest") return;
  const endsAt = timer.endsAt + seconds * 1000;
  if (endsAt <= Date.now()) skipRest();
  else setLive({ timer: { ...timer, endsAt } });
}

export function skipRest() {
  const from = state.workout?.exercises.find((r) => r.id === state.timer?.rowId);
  setLive({ timer: null });
  const step = currentStep();
  if (step && startsByItself(from, step)) startWork(step.row, draftFor(step.row).seconds!);
}

/** End a timed set early and log the time that was done. */
export function finishWork() {
  const { timer } = state;
  if (timer?.kind !== "work") return;
  const seconds = Math.round((Date.now() - timer.startsAt) / 1000);
  if (seconds < 1) stopTimer();
  else logTimed(timer.rowId, seconds, Date.now());
}

function logTimed(rowId: string, seconds: number, at: number) {
  const row = state.workout?.exercises.find((r) => r.id === rowId);
  setLive({ timer: null });
  if (row) logSet(rowId, { ...draftFor(row), reps: null, seconds }, { at });
}

/** Timed sets of the same exercise or circuit follow each other without a tap. */
export function startsByItself(from: ExerciseRow | undefined, step: Step | null): boolean {
  return !!from && !!step && isTimed(step.row) && sameGroup(from, step.row);
}

function continueWith(from: ExerciseRow | undefined, at: number) {
  const step = currentStep();
  if (step && startsByItself(from, step) && Date.now() - at < AUTO_START_MS) {
    startWork(step.row, draftFor(step.row).seconds!, at);
  }
}

let clockTimer: ReturnType<typeof setInterval> | undefined;
let lastTick = 0;

function runClock() {
  if (state.timer && !clockTimer) clockTimer = setInterval(tick, 100);
  if (!state.timer && clockTimer) {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
}

/** Uses the time of day, so a locked phone or a reload doesn't stop the clock. */
export function tick() {
  const { timer } = state;
  if (!timer) return;
  const now = Date.now();
  const target = now < timer.startsAt ? timer.startsAt : timer.endsAt;
  const left = Math.ceil((target - now) / 1000);
  if (left !== lastTick && left >= 1 && left <= 3) beep("tick");
  if (timer.kind === "work" && target === timer.endsAt && now - timer.startsAt < 150) {
    if (lastTick !== -1) beep("go");
    lastTick = -1;
    return;
  }
  lastTick = left;
  if (now < timer.endsAt) return;

  const row = state.workout?.exercises.find((r) => r.id === timer.rowId);
  if (timer.kind === "work") {
    beep("done");
    logTimed(timer.rowId, Math.round((timer.endsAt - timer.startsAt) / 1000), timer.endsAt);
  } else {
    setLive({ timer: null });
    continueWith(row, timer.endsAt);
    if (!state.timer) beep("go");
  }
}
