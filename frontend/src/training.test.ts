import { expect, test } from "vitest";
import {
  clock,
  defaultPlan,
  type Exercise,
  type ExerciseRow,
  findExercises,
  newRow,
  nextStep,
  type Place,
  prefill,
  resultsText,
  secondsLeft,
  type SetRow,
  steps,
  type Workout,
} from "./training";

export const exercise = (id: string, patch: Partial<Exercise> = {}): Exercise => ({
  id,
  name: id,
  log_type: "weight_reps",
  category: "strength",
  equipment: "barbell",
  compound: true,
  primary_muscles: ["chest"],
  secondary_muscles: [],
  common: false,
  custom: false,
  archived: false,
  ...patch,
});

const set = (patch: Partial<SetRow> = {}): SetRow => ({
  id: crypto.randomUUID(),
  workout_exercise_id: "",
  warmup: false,
  weight_kg: 60,
  reps: 10,
  seconds: null,
  distance_m: null,
  reps_left: null,
  completed_at: "2026-12-30T10:00:00Z",
  deleted: false,
  ...patch,
});

const row = (id: string, position: number, patch: Partial<ExerciseRow> = {}): ExerciseRow => ({
  ...newRow("w", exercise(id), position),
  id,
  ...patch,
});

const workout = (...exercises: ExerciseRow[]): Workout => ({
  id: "w",
  title: "Push",
  status: "active",
  source: "manual",
  location_id: null,
  started_at: "2026-12-30T10:00:00Z",
  finished_at: null,
  rating: null,
  notes: null,
  exercises,
});

test("exercises of one block are done in turn", () => {
  const group = [
    row("a", 0, { block: 1, target_sets: 3 }),
    row("b", 1, { block: 1, target_sets: 2 }),
  ];
  expect(steps(group).map((s) => `${s.row.id}${s.set}`)).toEqual(["a0", "b0", "a1", "b1", "a2"]);
});

test("the next step follows what is logged and skips what is skipped", () => {
  const a = row("a", 0, { target_sets: 2, sets: [set({ warmup: true }), set()] });
  const b = row("b", 1, { status: "skipped" });
  const c = row("c", 2, { target_sets: 1 });
  expect(nextStep(workout(a, b, c))).toMatchObject({ row: { id: "a" }, set: 1 });
  a.sets.push(set());
  expect(nextStep(workout(a, b, c))).toMatchObject({ row: { id: "c" }, set: 0 });
  c.sets.push(set());
  expect(nextStep(workout(a, b, c))).toBeNull();
});

test("an exercise you picked early is finished before going back", () => {
  const plan = workout(row("a", 0), row("b", 1, { sets: [set()] }));
  expect(nextStep(plan)?.row.id).toBe("a");
  expect(nextStep(plan, "b")?.row.id).toBe("b");
});

test("the time left counts work, rest and setup", () => {
  const timed = row("a", 0, { target_sets: 3, target_seconds: 40, rest_seconds: 20 });
  expect(secondsLeft(workout(timed))).toBe(3 * 60 + 60);
  const inTurn = { block: 1, target_sets: 4, target_seconds: 30, rest_seconds: 15 };
  const circuit = workout(row("a", 0, inTurn), row("b", 1, inTurn), row("c", 2, inTurn));
  expect(secondsLeft(circuit)).toBe(3 * 4 * 45 + 60 + 15 + 15);
});

test("weights are filled in from today, then the plan, then the suggestion", () => {
  const bench = exercise("bench");
  const progress = {
    times: 1,
    last: null,
    suggestion: {
      reason: "more_weight" as const,
      weight_kg: 62.5,
      reps: 8,
      seconds: null,
      distance_m: null,
    },
  };
  const gear = { name: "barbell", min_kg: 20, step_kg: 2.5, max_kg: null };
  const values = (r: ExerciseRow, p?: typeof progress) => {
    const { weight_kg, reps } = prefill(r, bench, p, gear);
    return [weight_kg, reps];
  };
  expect(values(row("a", 0))).toEqual([20, 8]);
  expect(values(row("a", 0), progress)).toEqual([62.5, 8]);
  expect(values(row("a", 0, { target_weight_kg: 50, rep_min: 10 }), progress)).toEqual([50, 10]);
  expect(values(row("a", 0, { sets: [set({ weight_kg: 55, reps: 9 })] }), progress)).toEqual([
    55, 9,
  ]);
});

test("exercises are found by any word, muscle or equipment, and by place", () => {
  const all = [
    exercise("Barbell Bench Press", { common: true }),
    exercise("Dumbbell Fly", { equipment: "dumbbell", compound: false }),
    exercise("Dumbbell Press", { equipment: "dumbbell" }),
    exercise("Pushups", { equipment: "body only", log_type: "reps" }),
    exercise("Old one", { archived: true }),
  ];
  const home: Place = { id: "h", name: "Home", equipment: [] };
  const names = (patch: object) =>
    findExercises(all, { text: "", progress: {}, ...patch }).map((e) => e.name);
  expect(names({ text: "press chest dumb" })).toEqual(["Dumbbell Press"]);
  expect(names({ place: home })).toEqual(["Pushups"]);
  expect(names({ like: all[0] })).toEqual(["Dumbbell Press", "Pushups", "Dumbbell Fly"]);
});

test("texts", () => {
  expect(clock(90)).toBe("1:30");
  expect(clock(3661)).toBe("1:01:01");
  expect(resultsText([set(), set({ reps: 9 })])).toBe("60 kg × 10, 9");
  expect(resultsText([set(), set({ weight_kg: 62.5 })])).toBe("60 kg × 10 · 62.5 kg × 10");
  expect(defaultPlan(exercise("Plank", { log_type: "time" })).target_seconds).toBe(40);
});
