/** Workout types and the pure rules that turn a plan into steps and timers. */

export type LogType = "weight_reps" | "reps" | "time" | "distance";

export interface Exercise {
  id: string;
  name: string;
  log_type: LogType;
  category: string;
  equipment: string;
  compound: boolean;
  primary_muscles: string[];
  secondary_muscles: string[];
  common: boolean;
  custom: boolean;
  archived: boolean;
}

export interface Gear {
  name: string;
  min_kg: number | null;
  step_kg: number | null;
  max_kg: number | null;
}

export interface Place {
  id: string;
  name: string;
  equipment: Gear[];
}

export interface Result {
  weight_kg: number | null;
  reps: number | null;
  seconds: number | null;
  distance_m: number | null;
}

export interface SetRow extends Result {
  id: string;
  workout_exercise_id: string;
  warmup: boolean;
  reps_left: number | null;
  completed_at: string;
  deleted: boolean;
}

/** One exercise in a workout with its plan. Rows with the same `block` are done in turn. */
export interface ExerciseRow {
  id: string;
  workout_id: string;
  exercise_id: string;
  position: number;
  status: "planned" | "skipped" | "swapped" | "removed";
  replaced_by: string | null;
  block: number | null;
  target_sets: number;
  rep_min: number | null;
  rep_max: number | null;
  target_seconds: number | null;
  target_distance_m: number | null;
  target_weight_kg: number | null;
  rest_seconds: number;
  rating: -1 | 1 | null;
  note: string | null;
  sets: SetRow[];
}

export interface Workout {
  id: string;
  title: string;
  status: "draft" | "active" | "finished" | "discarded";
  source: "manual" | "trainer" | "import";
  location_id: string | null;
  started_at: string | null;
  finished_at: string | null;
  rating: number | null;
  notes: string | null;
  exercises: ExerciseRow[];
}

export interface Suggestion extends Result {
  reason: "repeat" | "more_weight" | "more_reps" | "less_weight" | "after_break" | "long_break";
}

export interface Progress {
  times: number;
  last: { date: string; sets: Result[] } | null;
  suggestion: Suggestion | null;
}

export type Plan = Pick<
  ExerciseRow,
  "target_sets" | "rep_min" | "rep_max" | "target_seconds" | "rest_seconds"
>;

export const DEFAULT_WORK_SECONDS = 40;

/** Where to start when an exercise is added by hand. */
export function defaultPlan(exercise: Exercise): Plan {
  const reps = (sets: number, low: number, high: number, rest: number): Plan => ({
    target_sets: sets,
    rep_min: low,
    rep_max: high,
    target_seconds: null,
    rest_seconds: rest,
  });
  const time = (sets: number, seconds: number, rest: number): Plan => ({
    target_sets: sets,
    rep_min: null,
    rep_max: null,
    target_seconds: seconds,
    rest_seconds: rest,
  });
  if (exercise.log_type === "distance") return time(1, 600, 60);
  if (exercise.log_type === "time") return time(3, DEFAULT_WORK_SECONDS, 45);
  if (exercise.log_type === "reps") return reps(3, 8, 15, 90);
  return exercise.compound ? reps(3, 8, 12, 120) : reps(3, 10, 15, 75);
}

export function newRow(
  workoutId: string,
  exercise: Exercise,
  position: number,
  plan: Plan = defaultPlan(exercise),
  block: number | null = null,
): ExerciseRow {
  return {
    id: crypto.randomUUID(),
    workout_id: workoutId,
    exercise_id: exercise.id,
    position,
    status: "planned",
    replaced_by: null,
    block,
    target_sets: plan.target_sets,
    rep_min: plan.rep_min,
    rep_max: plan.rep_max,
    target_seconds: plan.target_seconds,
    target_distance_m: null,
    target_weight_kg: null,
    rest_seconds: plan.rest_seconds,
    rating: null,
    note: null,
    sets: [],
  };
}

export const workingSets = (row: ExerciseRow) => row.sets.filter((s) => !s.warmup && !s.deleted);

/** Rows still in the plan, with rows of the same block kept together. */
export function groups(workout: Workout): ExerciseRow[][] {
  const result: ExerciseRow[][] = [];
  const blocks = new Map<number, ExerciseRow[]>();
  const rows = workout.exercises
    .filter((r) => r.status === "planned")
    .sort((a, b) => a.position - b.position);
  for (const row of rows) {
    const known = row.block === null ? undefined : blocks.get(row.block);
    if (known) {
      known.push(row);
      continue;
    }
    const group = [row];
    if (row.block !== null) blocks.set(row.block, group);
    result.push(group);
  }
  return result;
}

export interface Step {
  row: ExerciseRow;
  /** Starts at 0. */
  set: number;
}

/** One set of each row in turn, until every row has all its sets. */
export function steps(group: ExerciseRow[]): Step[] {
  const rounds = Math.max(0, ...group.map((r) => r.target_sets));
  const result: Step[] = [];
  for (let set = 0; set < rounds; set++) {
    for (const row of group) if (set < row.target_sets) result.push({ row, set });
  }
  return result;
}

const remaining = (group: ExerciseRow[]) =>
  steps(group).filter((s) => s.set >= workingSets(s.row).length);

/** What to do next. Stays with the group of `afterRowId` until that is finished. */
export function nextStep(workout: Workout, afterRowId?: string): Step | null {
  const all = groups(workout);
  const here = all.find((g) => g.some((r) => r.id === afterRowId));
  return (here && remaining(here)[0]) ?? all.flatMap(remaining)[0] ?? null;
}

export function sameGroup(a: ExerciseRow, b: ExerciseRow): boolean {
  return a.id === b.id || (a.block !== null && a.block === b.block);
}

export const isTimed = (row: ExerciseRow) => row.target_seconds !== null;

const SECONDS_PER_REP = 4;
const SETUP_SECONDS = 60;
const SETUP_IN_TURN_SECONDS = 15;

/** A rough guess of the time left: work, rests and walking to the next exercise. */
export function secondsLeft(workout: Workout): number {
  let total = 0;
  for (const group of groups(workout)) {
    const todo = remaining(group);
    for (const { row } of todo) {
      const reps = ((row.rep_min ?? 10) + (row.rep_max ?? row.rep_min ?? 10)) / 2;
      total += (row.target_seconds ?? reps * SECONDS_PER_REP) + row.rest_seconds;
    }
    // Exercises done in turn are set up together.
    const count = new Set(todo.map((s) => s.row.id)).size;
    if (count) total += SETUP_SECONDS + (count - 1) * SETUP_IN_TURN_SECONDS;
  }
  return total;
}

export type Draft = Result;

/** The values to show before a set: this workout first, then the plan, then last time. */
export function prefill(
  row: ExerciseRow,
  exercise: Exercise,
  progress: Progress | undefined,
  gear: Gear | undefined,
): Draft {
  const done = workingSets(row);
  const today = done[done.length - 1];
  const advice = progress?.suggestion;
  const usesWeight = exercise.log_type === "weight_reps";
  const planned = row.target_weight_kg;
  const weight =
    today?.weight_kg ??
    planned ??
    advice?.weight_kg ??
    (usesWeight ? (gear?.min_kg ?? 0) : null);
  const timed = isTimed(row);
  // Reps advice belongs to the advised weight, so it doesn't count for another one.
  const advisedReps = planned === null || planned === advice?.weight_kg ? advice?.reps : null;
  return {
    weight_kg: weight,
    reps: timed ? null : (today?.reps ?? advisedReps ?? row.rep_min ?? row.rep_max ?? 10),
    seconds: row.target_seconds,
    distance_m: exercise.log_type === "distance" ? (today?.distance_m ?? null) : null,
  };
}

export function reasonText(s: Suggestion): string {
  const kg = s.weight_kg ? `${number(s.weight_kg)} kg` : null;
  switch (s.reason) {
    case "more_weight":
      return `You got every rep last time. Go up to ${kg}.`;
    case "more_reps":
      return `Try for ${s.reps} reps.`;
    case "less_weight":
      return `Two hard sessions in a row. Drop to ${kg} and build up again.`;
    case "after_break":
      return kg ? `It's been a few weeks. Start with ${kg} again.` : "It's been a few weeks. Ease in.";
    case "long_break":
      return kg ? `Long break. Start lighter, at ${kg}.` : "Long break. Do a bit less than last time.";
    case "repeat":
      return kg && s.reps ? `Stay at ${kg} and try for ${s.reps} reps.` : "Match last time.";
  }
}

// -- text ---------------------------------------------------------------------

export const number = (value: number) => String(Math.round(value * 100) / 100);

export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
}

export const distance = (m: number) => (m >= 1000 ? `${number(m / 1000)} km` : `${m} m`);

export function resultText(r: Result): string {
  const parts = [];
  if (r.reps !== null) {
    parts.push(r.weight_kg ? `${number(r.weight_kg)} kg × ${r.reps}` : `${r.reps} reps`);
  } else if (r.weight_kg) parts.push(`${number(r.weight_kg)} kg`);
  if (r.distance_m !== null) parts.push(distance(r.distance_m));
  if (r.seconds !== null) parts.push(clock(r.seconds));
  return parts.join(", ");
}

/** "60 kg × 10, 10, 9" when the weight stays the same, otherwise every set in full. */
export function resultsText(sets: Result[]): string {
  const first = sets[0];
  if (!first) return "";
  if (first.reps && sets.every((s) => s.reps && !s.seconds && s.weight_kg === first.weight_kg)) {
    const reps = sets.map((s) => s.reps).join(", ");
    return first.weight_kg ? `${number(first.weight_kg)} kg × ${reps}` : `${reps} reps`;
  }
  return sets.map(resultText).join(" · ");
}

export function goalText(row: Plan): string {
  if (row.target_seconds !== null) return clock(row.target_seconds);
  if (row.rep_min && row.rep_max && row.rep_min !== row.rep_max) {
    return `${row.rep_min}–${row.rep_max} reps`;
  }
  return `${row.rep_max ?? row.rep_min ?? "Any"} reps`;
}

export const planText = (row: Plan) =>
  `${row.target_sets} × ${goalText(row)}${row.rest_seconds ? `, rest ${clock(row.rest_seconds)}` : ""}`;

export const minutes = (seconds: number) => `${Math.max(1, Math.round(seconds / 60))} min`;

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// -- finding exercises --------------------------------------------------------

export const EQUIPMENT_NAMES: Record<string, string> = {
  "body only": "Bodyweight",
  barbell: "Barbell",
  dumbbell: "Dumbbells",
  cable: "Cable",
  machine: "Machine",
  kettlebells: "Kettlebells",
  "e-z curl bar": "EZ curl bar",
  "medicine ball": "Medicine ball",
  bands: "Bands",
  "exercise ball": "Exercise ball",
  "foam roll": "Foam roller",
  other: "Other",
};

export const available = (exercise: Exercise, place: Place | undefined) =>
  !place ||
  exercise.equipment === "body only" ||
  place.equipment.some((g) => g.name === exercise.equipment);

interface Search {
  text: string;
  place?: Place;
  progress: Record<string, Progress>;
  /** Only exercises for the same main muscle, the most similar first. */
  like?: Exercise;
}

export function findExercises(all: Exercise[], { text, place, progress, like }: Search) {
  const words = text.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const score = (e: Exercise) =>
    (progress[e.id] ? 4 : 0) +
    (e.common ? 2 : 0) +
    (like && e.compound === like.compound ? 3 : 0) +
    (words[0] && e.name.toLowerCase().startsWith(words[0]) ? 1 : 0);
  return all
    .filter((e) => {
      if (e.archived || e.id === like?.id || !available(e, place)) return false;
      if (like && !words.length) {
        return e.primary_muscles.some((m) => like.primary_muscles.includes(m));
      }
      const gear = EQUIPMENT_NAMES[e.equipment] ?? e.equipment;
      const haystack = `${e.name} ${e.primary_muscles.join(" ")} ${gear}`.toLowerCase();
      return words.every((w) => haystack.includes(w));
    })
    .map((e) => ({ e, s: score(e) }))
    .sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name))
    .map(({ e }) => e);
}
