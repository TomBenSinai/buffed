import { useEffect, useRef, useState } from "react";
import { api, type ApiError } from "./api";
import { ExerciseInfo } from "./ExerciseInfo";
import { ExercisePicker } from "./ExercisePicker";
import type { Summary } from "./History";
import { Planner } from "./Planner";
import { PlanList } from "./PlanList";
import { EditPlan, EditSet, Finish } from "./WorkoutSheets";
import { unlockSound } from "./signals";
import {
  addRest,
  addToWorkout,
  clearProblem,
  currentStep,
  draftFor,
  editSet,
  finishWork,
  logSet,
  pick,
  planWorkout,
  setDraft,
  setStatus,
  skipRest,
  startsByItself,
  startWork,
  stopTimer,
  swapExercise,
  type Timer,
  useStore,
} from "./store";
import {
  clock,
  type Draft,
  type Exercise,
  type ExerciseRow,
  goalText,
  groups,
  isTimed,
  minutes,
  reasonText,
  resultsText,
  resultText,
  sameGroup,
  secondsLeft,
  type SetRow,
  type Step,
  type Workout,
  workingSets,
} from "./training";
import { Choices, Sheet, Stepper, useNow } from "./ui";

type Open =
  | { sheet: "add" | "list" }
  | { sheet: "finish" }
  | { sheet: "swap" | "plan"; row: ExerciseRow }
  | { sheet: "info"; exercise: Exercise }
  | { sheet: "set"; set: SetRow; exercise: Exercise };

interface Props {
  onFinished: (id: string | null) => void;
  onAskTrainer: () => void;
}

export function WorkoutPage({ onFinished, onAskTrainer }: Props) {
  const { workout, waiting, problem } = useStore();
  return (
    <>
      {problem && (
        <button className="banner" onClick={clearProblem} role="alert">
          <span>{problem}</span>
          <span className="banner-more">OK</span>
        </button>
      )}
      {!workout && <Idle onAskTrainer={onAskTrainer} />}
      {workout?.status === "draft" && <Planner workout={workout} />}
      {workout && workout.status !== "draft" && (
        <Live workout={workout} onFinished={onFinished} />
      )}
      {waiting > 0 && <Waiting count={waiting} />}
    </>
  );
}

/** Only shown when saving takes a while, so it doesn't flash after every set. */
function Waiting({ count }: { count: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <p className="notice" role="status">
      Offline. {count} {count === 1 ? "change is" : "changes are"} safe on this phone and will sync.
    </p>
  );
}

// -- before a workout ---------------------------------------------------------

function Idle({ onAskTrainer }: { onAskTrainer: () => void }) {
  const [recent, setRecent] = useState<Summary[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    api<Summary[]>("GET", "/workouts?limit=5")
      .then(setRecent)
      .catch(() => {});
  }, []);

  const repeat = async (id: string) => {
    try {
      planWorkout(await api<Workout>("GET", `/workouts/${id}`));
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  return (
    <main className="page">
      <h1 className="hero">Ready to train?</h1>
      <button className="primary" onClick={onAskTrainer}>
        Ask your trainer
      </button>
      <button className="small wide" onClick={() => planWorkout()}>
        Plan it yourself
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {recent.length > 0 && (
        <section>
          <h2>Do one again</h2>
          <ul className="list">
            {recent.map((w) => (
              <li key={w.id}>
                <button className="item" onClick={() => void repeat(w.id)}>
                  <strong>{w.title}</strong>
                  <span>{w.exercises.join(", ")}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

// -- during a workout ---------------------------------------------------------

function Live({
  workout,
  onFinished,
}: {
  workout: Workout;
  onFinished: (id: string | null) => void;
}) {
  const store = useStore();
  const { exercises, timer } = store;
  const [open, setOpen] = useState<Open | null>(null);
  const [warmup, setWarmup] = useState(false);
  const step = currentStep(store);
  const exercise = step && exercises.get(step.row.exercise_id);
  const close = () => setOpen(null);
  const left = secondsLeft(workout);
  const planned = groups(workout).flat();
  const place = planned.findIndex((r) => r.id === step?.row.id) + 1;
  const next = planned.find(
    (r) => step && !sameGroup(r, step.row) && workingSets(r).length < r.target_sets,
  );

  // The warm-up switch belongs to one exercise.
  const rowId = step?.row.id;
  useEffect(() => setWarmup(false), [rowId]);

  // Whatever is next is at the top, so bring it into view.
  const page = useRef<HTMLElement>(null);
  const logged = workout.exercises.reduce((sum, r) => sum + r.sets.length, 0);
  useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
  }, [rowId, logged, timer?.kind]);

  return (
    <>
      <header className="bar">
        <h1>{place > 0 ? `${place} of ${planned.length}` : workout.title}</h1>
        {left > 0 && <span className="aside">{minutes(left)} left</span>}
        <button className="small" onClick={() => setOpen({ sheet: "list" })}>
          Plan
        </button>
        <button className="small" onClick={() => setOpen({ sheet: "finish" })}>
          Finish
        </button>
      </header>
      <main className="page live" ref={page}>
        {step && exercise ? (
          <Current
            key={step.row.id}
            workout={workout}
            step={step}
            exercise={exercise}
            warmup={warmup}
            onWarmup={setWarmup}
            onOpen={setOpen}
          />
        ) : (
          <div className="done">
            <h2>{planned.length ? "That's everything" : "Nothing left to do"}</h2>
            <p className="aside">Finish the workout, or add another exercise.</p>
            <button className="primary" onClick={() => setOpen({ sheet: "finish" })}>
              Finish workout
            </button>
            <button className="small wide" onClick={() => setOpen({ sheet: "add" })}>
              Add exercise
            </button>
          </div>
        )}
        {step && next && (
          <button className="next" onClick={() => setOpen({ sheet: "list" })}>
            <span className="aside">Next</span> {exercises.get(next.exercise_id)?.name}
          </button>
        )}
      </main>
      {step && exercise && (
        <Dock workout={workout} step={step} timer={timer} warmup={warmup} onWarmup={setWarmup} />
      )}

      {open?.sheet === "add" && (
        <ExercisePicker
          title="Add exercise"
          onClose={close}
          onPick={(e) => {
            addToWorkout(e);
            close();
          }}
        />
      )}
      {open?.sheet === "swap" && (
        <ExercisePicker
          title={`Instead of ${exercises.get(open.row.exercise_id)?.name}`}
          like={exercises.get(open.row.exercise_id)}
          onClose={close}
          onPick={(e) => {
            swapExercise(open.row.id, e);
            close();
          }}
        />
      )}
      {open?.sheet === "list" && (
        <Sheet title={workout.title} onClose={close}>
          <PlanList
            workout={workout}
            currentId={step?.row.id}
            onOpen={(row) => {
              pick(row.id);
              close();
            }}
            side={(row) => {
              const done = workingSets(row).length;
              return (
                <>
                  <b className={done >= row.target_sets ? "complete" : ""}>
                    {done}/{row.target_sets}
                  </b>
                  <button
                    className="small"
                    aria-label={`Edit ${exercises.get(row.exercise_id)?.name}`}
                    onClick={() => setOpen({ sheet: "plan", row })}
                  >
                    Edit
                  </button>
                </>
              );
            }}
          />
          <button className="small" onClick={() => setOpen({ sheet: "add" })}>
            Add exercise
          </button>
        </Sheet>
      )}
      {open?.sheet === "plan" && (
        <EditPlan
          workout={workout}
          row={planned.find((r) => r.id === open.row.id) ?? open.row}
          onClose={() => setOpen({ sheet: "list" })}
        />
      )}
      {open?.sheet === "info" && <ExerciseInfo exercise={open.exercise} onClose={close} />}
      {open?.sheet === "set" && (
        <EditSet set={open.set} exercise={open.exercise} onClose={close} />
      )}
      {open?.sheet === "finish" && (
        <Finish workout={workout} onClose={close} onFinished={onFinished} />
      )}
    </>
  );
}

function Current(props: {
  workout: Workout;
  step: Step;
  exercise: Exercise;
  warmup: boolean;
  onWarmup: (on: boolean) => void;
  onOpen: (open: Open) => void;
}) {
  const { workout, step, exercise, onOpen } = props;
  const { row } = step;
  const store = useStore();
  const progress = store.progress[exercise.id];
  const partners = workout.exercises
    .filter((r) => r.id !== row.id && r.status === "planned" && sameGroup(r, row))
    .map((r) => store.exercises.get(r.exercise_id)?.name);
  const working = store.timer?.kind === "work" && store.timer.rowId === row.id;
  const untouched = workingSets(row).length === 0;

  return (
    <section className="current" aria-label="Current exercise">
      <button className="name" onClick={() => onOpen({ sheet: "info", exercise })}>
        <h2>{exercise.name}</h2>
      </button>
      <p className="goal">
        {step.set < row.target_sets ? `Set ${step.set + 1} of ${row.target_sets}` : "Extra set"},{" "}
        {goalText(row)}
        {partners.length > 0 && `, in turn with ${partners.join(" and ")}`}
      </p>
      {row.note && <p>{row.note}</p>}
      {working ? (
        <Countdown timer={store.timer!} />
      ) : (
        <>
          <div className="aside hints">
            {progress?.last && <p>Last time {resultsText(progress.last.sets)}</p>}
            {untouched && progress?.suggestion && row.target_weight_kg === null && (
              <p>{reasonText(progress.suggestion)}</p>
            )}
          </div>
          <Fields row={row} exercise={exercise} />
        </>
      )}
      {row.sets.length > 0 && (
        <ul className="sets" aria-label="Logged sets">
          {row.sets.map((s) => (
            <li key={s.id}>
              <button onClick={() => onOpen({ sheet: "set", set: s, exercise })}>
                {s.warmup && "Warm-up "}
                {resultText(s)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!working && (
        <div className="row-buttons">
          <button className="small" onClick={() => onOpen({ sheet: "swap", row })}>
            Swap
          </button>
          <button className="small" onClick={() => setStatus(row.id, "skipped")}>
            Skip
          </button>
          <span className="spring" />
          {!isTimed(row) && (
            <label className="check">
              Warm-up
              <input
                type="checkbox"
                checked={props.warmup}
                onChange={(e) => props.onWarmup(e.target.checked)}
              />
            </label>
          )}
        </div>
      )}
    </section>
  );
}

const timeStep = (seconds: number) => (seconds < 120 ? 5 : seconds < 600 ? 30 : 60);

function Fields({ row, exercise }: { row: ExerciseRow; exercise: Exercise }) {
  const store = useStore();
  const draft = draftFor(row, store);
  const place = store.places.find((p) => p.id === store.workout?.location_id);
  const gear = place?.equipment.find((g) => g.name === exercise.equipment);
  const change = (patch: Partial<Draft>) => setDraft(row.id, { ...draft, ...patch });

  return (
    <div className="fields">
      {draft.weight_kg !== null ? (
        <Stepper
          label={exercise.equipment === "dumbbell" ? "kg each hand" : "kg"}
          value={draft.weight_kg}
          step={gear?.step_kg ?? 2.5}
          max={gear?.max_kg ?? 1000}
          onChange={(weight_kg) =>
            change({ weight_kg: weight_kg || exercise.log_type === "weight_reps" ? weight_kg : null })
          }
        />
      ) : (
        exercise.log_type !== "distance" && (
          <button className="small" onClick={() => change({ weight_kg: gear?.min_kg ?? 2.5 })}>
            Add weight
          </button>
        )
      )}
      {draft.reps !== null && (
        <Stepper
          label="reps"
          value={draft.reps}
          step={1}
          min={1}
          max={1000}
          whole
          onChange={(reps) => change({ reps })}
        />
      )}
      {draft.seconds !== null && (
        <Stepper
          label="time"
          value={draft.seconds}
          step={timeStep(draft.seconds)}
          min={5}
          max={86400}
          whole
          show={clock}
          onChange={(seconds) => change({ seconds })}
        />
      )}
      {exercise.log_type === "distance" && (
        <Stepper
          label="km"
          value={(draft.distance_m ?? 0) / 1000}
          step={0.1}
          max={1000}
          onChange={(km) => change({ distance_m: Math.round(km * 1000) || null })}
        />
      )}
    </div>
  );
}

function Countdown({ timer }: { timer: Timer }) {
  const now = useNow(100);
  const ready = now < timer.startsAt;
  const left = Math.ceil(((ready ? timer.startsAt : timer.endsAt) - now) / 1000);
  const part = ready ? 0 : (now - timer.startsAt) / (timer.endsAt - timer.startsAt);
  return (
    <div className={ready ? "countdown ready" : "countdown"} role="timer">
      <span>{ready ? "Get ready" : "Go"}</span>
      <strong>{ready ? Math.max(left, 1) : clock(left)}</strong>
      <i style={{ transform: `scaleX(${Math.min(1, part)})` }} />
    </div>
  );
}

function Dock(props: {
  workout: Workout;
  step: Step;
  timer: Timer | null;
  warmup: boolean;
  onWarmup: (on: boolean) => void;
}) {
  const { workout, step, timer, warmup } = props;
  const { row } = step;
  const draft = draftFor(row, useStore());
  const now = useNow(timer?.kind === "work" ? 250 : null);

  if (timer?.kind === "work") {
    return (
      <div className="dock two">
        <button className="small tall-button" onClick={stopTimer}>
          Cancel
        </button>
        <button className="primary" disabled={now < timer.startsAt} onClick={finishWork}>
          Done early
        </button>
      </div>
    );
  }

  const log = () => {
    unlockSound();
    logSet(row.id, draft, { warmup });
    props.onWarmup(false);
  };
  const from = workout.exercises.find((r) => r.id === timer?.rowId);
  return (
    <div className="dock">
      {timer && <Rest timer={timer} from={from} automatic={startsByItself(from, step)} />}
      {isTimed(row) ? (
        <div className="two">
          <button className="small tall-button" onClick={log}>
            Log it
          </button>
          <button
            className="primary"
            onClick={() => {
              unlockSound();
              startWork(row, draft.seconds!);
            }}
          >
            Start {clock(draft.seconds!)}
          </button>
        </div>
      ) : (
        <button className="primary" onClick={log}>
          {warmup ? "Log warm-up" : "Log set"}
        </button>
      )}
    </div>
  );
}

const REPS_LEFT = [0, 1, 2, 3, 4].map((n) => ({ value: n, name: n === 4 ? "4+" : String(n) }));

function Rest(props: { timer: Timer; from: ExerciseRow | undefined; automatic: boolean }) {
  const { timer, from, automatic } = props;
  const now = useNow(250);
  const last = from?.sets.filter((s) => !s.warmup).at(-1);
  const part = (now - timer.startsAt) / (timer.endsAt - timer.startsAt);
  return (
    <div className="rest">
      <div className="rest-row">
        <div role="timer" aria-label="Rest">
          <strong>{clock(Math.ceil((timer.endsAt - now) / 1000))}</strong>
          <span className="aside">{automatic ? "rest, then it starts by itself" : "rest"}</span>
        </div>
        <button className="small" onClick={() => addRest(-15)} aria-label="15 seconds less rest">
          −15
        </button>
        <button className="small" onClick={() => addRest(15)} aria-label="15 seconds more rest">
          +15
        </button>
        <button className="small" onClick={skipRest}>
          Skip
        </button>
      </div>
      <i style={{ transform: `scaleX(${Math.min(1, Math.max(0, part))})` }} />
      {last?.reps && !automatic && (
        <div className="reps-left">
          <span className="aside">Reps left in you?</span>
          <Choices
            label="Reps left in you"
            options={REPS_LEFT}
            value={last.reps_left}
            onChange={(reps_left) => editSet({ ...last, reps_left })}
          />
        </div>
      )}
    </div>
  );
}
