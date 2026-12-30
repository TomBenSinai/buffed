import { expect, test } from "vitest";
import { starters } from "./starters";
import {
  type Exercise,
  type ExerciseRow,
  newRow,
  type Progress,
  type SetRow,
  type Workout,
} from "./training";

const NOW = Date.parse("2026-12-30T18:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const exercise = (id: string, name: string, muscles: string[]): Exercise => ({
  id,
  name,
  log_type: "weight_reps",
  category: "strength",
  equipment: "barbell",
  compound: true,
  primary_muscles: muscles,
  secondary_muscles: [],
  common: true,
  custom: false,
  archived: false,
});
const bench = exercise("bench", "Bench Press", ["chest"]);
const squat = exercise("squat", "Squat", ["quadriceps"]);
const row = exercise("row", "Row", ["lats"]);
const press = exercise("press", "Shoulder Press", ["shoulders"]);

const sets = (...reps: number[]): SetRow[] =>
  reps.map((n, i) => ({
    id: `s${i}`,
    workout_exercise_id: "",
    warmup: false,
    weight_kg: 60,
    reps: n,
    seconds: null,
    distance_m: null,
    reps_left: null,
    completed_at: "2026-12-30T17:00:00Z",
    deleted: false,
  }));

const planned = (e: Exercise, position = 0, reps: number[] = []): ExerciseRow => ({
  ...newRow("w", e, position),
  id: e.id,
  sets: sets(...reps),
});

const workout = (status: Workout["status"], exercises: ExerciseRow[], daysAgo = 0): Workout => ({
  id: "w",
  title: "Push day",
  status,
  source: "manual",
  location_id: "gym",
  started_at: new Date(NOW - daysAgo * DAY).toISOString(),
  finished_at: status === "finished" ? new Date(NOW - daysAgo * DAY).toISOString() : null,
  rating: null,
  notes: null,
  exercises,
});

const known = (patch: Partial<Parameters<typeof starters>[0]> = {}) => ({
  workout: null,
  focus: null,
  recent: [],
  exercises: new Map([bench, squat, row, press].map((e) => [e.id, e])),
  progress: {},
  places: [{ id: "gym", name: "Gym", equipment: [] }],
  placeId: "gym",
  ...patch,
});
const advice = (reason: "more_weight" | "less_weight", weight_kg: number): Progress => ({
  times: 3,
  last: null,
  suggestion: { reason, weight_kg, reps: 8, seconds: null, distance_m: null },
});

test("without history they help with a first workout", () => {
  expect(starters(known(), NOW)).toEqual([
    "Make my first workout, 45 minutes",
    "Quick full-body session at Gym",
    "I only train once a week. What matters most?",
  ]);
  // An empty plan says nothing yet.
  expect(starters(known({ workout: workout("draft", []) }), NOW)[0]).toMatch(/first workout/);
});

test("during a workout they are about the exercise you are on", () => {
  const during = (...rows: ExerciseRow[]) =>
    starters(known({ workout: workout("active", rows) }), NOW);
  const fresh = during(planned(bench), planned(squat, 1));
  expect(fresh[0]).toBe("I can't do Bench Press right now. What else works?");
  expect(fresh[1]).toBe("What should I watch out for on Bench Press?");
  expect(fresh[2]).toMatch(/^I only have \d+ minutes left/);

  // The plan is 3 sets of 8 to 12.
  expect(during(planned(bench, 0, [6]))[1]).toBe(
    "I did 60 kg × 6 on Bench Press. Should I go lighter?",
  );
  expect(during(planned(bench, 0, [12]))[1]).toMatch(/Should I go heavier/);
  expect(during(planned(bench, 0, [10]))[1]).toMatch(/How hard should my next set/);
  expect(during(planned(bench, 0, [10, 10, 10]), planned(squat, 1))[0]).toMatch(/Squat/);
  expect(during(planned(bench, 0, [10, 10, 10]))[0]).toBe("How is this workout going?");
  expect(during()[0]).toMatch(/Fill this workout/);
});

test("the exercise picked by hand counts, not the next one", () => {
  const active = workout("active", [planned(bench), planned(squat, 1)]);
  expect(starters(known({ workout: active, focus: "squat" }), NOW)[0]).toMatch(/Squat/);
});

test("an open plan can be changed", () => {
  const plan = workout("draft", [planned(bench), planned(squat, 1), planned(row, 2)]);
  const found = starters(known({ workout: plan }), NOW);
  expect(found[0]).toMatch(/^Make this plan fit in \d+ minutes$/);
  expect(found[1]).toBe("Swap Row for something else");
});

test("right after a workout they look back", () => {
  const recent = [workout("finished", [planned(bench, 0, [10])])];
  expect(starters(known({ recent }), NOW)[0]).toBe("How did Push day go?");
});

test("between workouts they follow what was trained last", () => {
  const push = workout("finished", [planned(bench, 0, [12]), planned(press, 1, [10])], 7);
  const idle = (last: Workout, progress = {}) => starters(known({ recent: [last], progress }), NOW);
  expect(idle(push)[0]).toBe("I didn't train legs or back last time. Focus on that today");
  expect(idle(push)[1]).toBe("Something like Push day, with a few new exercises");
  expect(idle(push, { bench: advice("more_weight", 62.5) })[1]).toBe(
    "Plan a workout with Bench Press at 62.5 kg",
  );
  const disliked = { ...push, exercises: [{ ...push.exercises[0]!, rating: -1 as const }] };
  expect(idle(disliked, { bench: advice("more_weight", 62.5) })[1]).toMatch(/^Something like/);
  expect(idle(push, { bench: advice("less_weight", 55) })[1]).toMatch(/^I'm stuck on Bench Press/);

  // Planned but not done doesn't count as trained.
  const skipped = workout("finished", [planned(bench, 0, [12]), planned(squat, 1)], 7);
  expect(idle(skipped)[0]).toMatch(/legs/);
  const all = [bench, squat, row, press].map((e, i) => planned(e, i, [10]));
  expect(idle(workout("finished", all, 7))[0]).toBe("45 minutes, full body at Gym");
  expect(idle(workout("finished", all, 22))[0]).toBe("It's been 3 weeks. Ease me back in");
  // An exercise this phone doesn't know could have been for legs.
  const unknown = planned(exercise("x", "X", ["quadriceps"]), 1, [10]);
  expect(idle(workout("finished", [planned(bench, 0, [10]), unknown], 7))[0]).toMatch(/full body/);
});
