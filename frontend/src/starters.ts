/** The sentences offered in an empty chat. They are sent as they are, so each must be true. */
import { currentStep, type State } from "./store";
import {
  type Exercise,
  groups,
  number,
  resultText,
  secondsLeft,
  type Step,
  type Workout,
  workingSets,
} from "./training";

type Known = Pick<
  State,
  "workout" | "focus" | "recent" | "exercises" | "progress" | "places" | "placeId"
>;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const JUST_FINISHED_MS = 6 * HOUR;
const LONG_BREAK_DAYS = 14;
const BODY_PARTS: Record<string, string[]> = {
  legs: ["quadriceps", "hamstrings", "glutes", "calves"],
  back: ["lats", "middle back"],
  chest: ["chest"],
  shoulders: ["shoulders"],
};

export function starters(s: Known, now = Date.now()): string[] {
  const { workout } = s;
  if (workout?.status === "active") return duringWorkout(s, workout);
  if (workout?.status === "draft" && groups(workout).length > 0) return forPlan(s, workout);
  const last = s.recent[0];
  if (!last?.started_at) {
    return [
      "Make my first workout, 45 minutes",
      `Quick full-body session${atPlace(s)}`,
      "I only train once a week. What matters most?",
    ];
  }
  const ended = Date.parse(last.finished_at ?? last.started_at);
  if (now - ended < JUST_FINISHED_MS) {
    return [
      `How did ${last.title} go?`,
      "What should I train next time?",
      "What helps me recover from today?",
    ];
  }
  return betweenWorkouts(s, last, Math.floor((now - ended) / DAY));
}

function duringWorkout(s: Known, workout: Workout): string[] {
  const step = currentStep(s);
  const exercise = step && s.exercises.get(step.row.exercise_id);
  if (!step || !exercise) {
    const trained = workout.exercises.some((r) => workingSets(r).length > 0);
    return trained
      ? ["How is this workout going?", "I have 10 minutes left. What can I add?", "How should I cool down?"]
      : ["Fill this workout for me, 45 minutes", "How should I warm up?"];
  }
  const minutes = Math.floor(secondsLeft(workout) / 2 / 300) * 5;
  return [
    `I can't do ${exercise.name} right now. What else works?`,
    aboutNextSet(step, exercise),
    minutes >= 5
      ? `I only have ${minutes} minutes left. What should I skip?`
      : "I have time for one more exercise. What should I add?",
  ];
}

function aboutNextSet({ row }: Step, exercise: Exercise): string {
  const last = workingSets(row).at(-1);
  if (!last) return `What should I watch out for on ${exercise.name}?`;
  if (last.reps !== null) {
    const did = `I did ${resultText(last)} on ${exercise.name}.`;
    if (row.rep_min !== null && last.reps < row.rep_min) return `${did} Should I go lighter?`;
    if (row.rep_max !== null && last.reps >= row.rep_max) return `${did} Should I go heavier?`;
  }
  return `How hard should my next set of ${exercise.name} feel?`;
}

function forPlan(s: Known, plan: Workout): string[] {
  const rows = groups(plan).flat();
  const name = s.exercises.get(rows.at(-1)!.exercise_id)?.name;
  const total = secondsLeft(plan) / 60;
  const shorter = Math.floor((total * 0.7) / 5) * 5;
  return [
    shorter >= 15 ? `Make this plan fit in ${shorter} minutes` : "Add two exercises to this plan",
    ...(name ? [`Swap ${name} for something else`] : []),
    "Is anything missing from this plan?",
  ];
}

function betweenWorkouts(s: Known, last: Workout, days: number): string[] {
  const missed = missedParts(s, last);
  let first = `45 minutes, full body${atPlace(s)}`;
  if (days >= LONG_BREAK_DAYS) {
    first = `It's been ${Math.floor(days / 7)} weeks. Ease me back in`;
  } else if (missed.length) {
    first = `I didn't train ${missed.join(" or ")} last time. Focus on that today`;
  }
  return [first, aboutProgress(s, last), `Quick 30-minute session${atPlace(s)}`];
}

/** Up to two body parts the last workout left out. Muscles that only helped count as trained. */
function missedParts(s: Known, last: Workout): string[] {
  const done = last.exercises
    .filter((r) => workingSets(r).length > 0)
    .map((r) => s.exercises.get(r.exercise_id));
  // Without knowing every exercise, "I didn't train legs" could be wrong.
  if (!done.length || done.includes(undefined)) return [];
  const trained = new Set(done.flatMap((e) => [...e!.primary_muscles, ...e!.secondary_muscles]));
  return Object.keys(BODY_PARTS)
    .filter((part) => !BODY_PARTS[part]!.some((muscle) => trained.has(muscle)))
    .slice(0, 2);
}

/** The exercise from last time that is ready for a change, if there is one. */
function aboutProgress(s: Known, last: Workout): string {
  for (const row of last.exercises) {
    const name = s.exercises.get(row.exercise_id)?.name;
    const advice = s.progress[row.exercise_id]?.suggestion;
    // Don't offer more of something they said they didn't like.
    if (!name || !advice?.weight_kg || row.rating === -1) continue;
    if (advice.reason === "more_weight") {
      return `Plan a workout with ${name} at ${number(advice.weight_kg)} kg`;
    }
    if (advice.reason === "less_weight") return `I'm stuck on ${name}. What should I change?`;
  }
  return `Something like ${last.title}, with a few new exercises`;
}

function atPlace(s: Known): string {
  const place = s.places.find((p) => p.id === s.placeId);
  return place ? ` at ${place.name}` : "";
}
