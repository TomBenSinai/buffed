import { type ReactNode, useState } from "react";
import type { Card, ChangeCard, MemoryCard, SuggestedChange, WorkoutCard } from "./api";
import { CheckIcon } from "./icons";
import { unlockSound } from "./signals";
import {
  applyChanges,
  beginWorkout,
  hasOwnPlan,
  openProposal,
  plannedFor,
  planWorkout,
  useStore,
} from "./store";
import {
  clock,
  type ExerciseRow,
  goalText,
  groups,
  minutes,
  number,
  planText,
  secondsLeft,
  type Workout,
} from "./training";

export interface CardActions {
  /** Go to the Workout tab. */
  onTrain: () => void;
  onSettle: (cardId: string, answer: "applied" | "dismissed") => void;
}

interface Props extends CardActions {
  card: Card;
  /** Older workouts in the same chat are folded. */
  newest: boolean;
}

export function CardView({ card, newest, ...actions }: Props) {
  switch (card.kind) {
    case "workout":
      return <WorkoutProposal card={card} newest={newest} onTrain={actions.onTrain} />;
    case "change":
      return <ChangeProposal card={card} {...actions} />;
    case "memory":
      return <MemoryLine card={card} />;
  }
}

/** What became of a proposed workout. */
type Fate = "new" | "plan" | "active" | "finished" | "discarded";

function WorkoutProposal(props: { card: WorkoutCard; newest: boolean; onTrain: () => void }) {
  const { card, onTrain } = props;
  const store = useStore();
  const [unfolded, setUnfolded] = useState(false);
  const [replacing, setReplacing] = useState<(() => void) | null>(null);

  const mine = store.workout?.id === card.workout.id ? store.workout : null;
  const workout = mine ?? card.workout;
  const fate: Fate = mine
    ? mine.status === "draft"
      ? "plan"
      : "active"
    : (store.ended[workout.id] ?? fateOf(card.workout_status));
  const count = groups(workout).flat().length;
  const place = store.places.find((p) => p.id === workout.location_id);
  const time = mine?.status === "draft" ? minutes(secondsLeft(mine)) : `${card.minutes} min`;
  const facts = [`${count} ${count === 1 ? "exercise" : "exercises"}`, `about ${time}`, place?.name];

  if (!props.newest && !unfolded && fate !== "plan" && fate !== "active") {
    return (
      <button className="card folded" aria-expanded="false" onClick={() => setUnfolded(true)}>
        <strong>{workout.title}</strong>
        <span>{fate === "finished" ? "Done" : "Earlier version"}</span>
      </button>
    );
  }

  /** Open it, but ask first when that would throw away a plan the user made by hand. */
  const open = (then: () => void) => {
    const go = () => {
      if (fate === "finished") planWorkout(workout);
      else openProposal(card.workout, fate === "discarded");
      then();
      onTrain();
    };
    if (hasOwnPlan()) setReplacing(() => go);
    else go();
  };
  const start = () => {
    unlockSound();
    open(beginWorkout);
  };
  const busy = !mine && !!store.workout && store.workout.status !== "draft";

  return (
    <article className="card" aria-label={workout.title}>
      <header>
        <h2>{workout.title}</h2>
        <p className="aside">{facts.filter(Boolean).join(", ")}</p>
        {card.why && <p>{card.why}</p>}
      </header>
      <ProposedPlan workout={workout} />
      <footer>
        {replacing ? (
          <>
            <p>This replaces the plan you made yourself.</p>
            <div className="two">
              <button className="small" onClick={() => setReplacing(null)}>
                Keep mine
              </button>
              <button className="primary" onClick={replacing}>
                Replace it
              </button>
            </div>
          </>
        ) : busy ? (
          <p className="aside">
            {fate === "finished" ? "Done." : "Finish your current workout to start this one."}
          </p>
        ) : fate === "plan" ? (
          <div className="two">
            <button className="small" onClick={onTrain}>
              Edit
            </button>
            <button
              className="primary"
              onClick={() => {
                unlockSound();
                beginWorkout();
                onTrain();
              }}
            >
              Start
            </button>
          </div>
        ) : fate === "active" ? (
          <button className="primary" onClick={onTrain}>
            Back to the workout
          </button>
        ) : fate === "finished" ? (
          <button className="small" onClick={() => open(() => {})}>
            Do it again
          </button>
        ) : (
          <div className="two">
            <button className="small" onClick={() => open(() => {})}>
              Edit
            </button>
            <button className="primary" onClick={start}>
              Start
            </button>
          </div>
        )}
      </footer>
    </article>
  );
}

const fateOf = (status: Workout["status"] | null): Fate =>
  status === null || status === "draft" ? "new" : status;

function ProposedPlan({ workout }: { workout: Workout }) {
  const store = useStore();
  return (
    <ul className="list plan">
      {groups(workout).map((group) => (
        <li key={group[0]!.id} className={group.length > 1 ? "in-turn" : ""}>
          {group.length > 1 && <span className="aside">In turn</span>}
          {group.map((row) => {
            const { weight_kg } = plannedFor(row, workout.location_id, store);
            return (
              <div key={row.id} className="plan-row">
                <div className="item">
                  <strong>{store.exercises.get(row.exercise_id)?.name ?? "Exercise"}</strong>
                  <span>{planText(row)}</span>
                  {row.note && <span>{row.note}</span>}
                </div>
                {weight_kg ? <b>{number(weight_kg)} kg</b> : null}
              </div>
            );
          })}
        </li>
      ))}
    </ul>
  );
}

function ChangeProposal({ card, onTrain, onSettle }: { card: ChangeCard } & CardActions) {
  const { workout } = useStore();
  const live = workout?.id === card.workout_id && workout.status === "active";
  const answer = (state: "applied" | "dismissed") => {
    if (state === "applied") applyChanges(card);
    onSettle(card.id, state);
  };
  return (
    <article className="card" aria-label="Suggested change">
      <header>
        <h2>Change your workout?</h2>
        <p>{card.why}</p>
      </header>
      <ul className="list plan">
        {card.changes.map((change, i) => (
          <li key={i}>
            <ChangeLine change={change} />
          </li>
        ))}
      </ul>
      <footer>
        {card.state === "open" && live && (
          <div className="two">
            <button className="small" onClick={() => answer("dismissed")}>
              No
            </button>
            <button className="primary" onClick={() => answer("applied")}>
              OK
            </button>
          </div>
        )}
        {card.state === "open" && !live && <p className="aside">That workout isn't running now.</p>}
        {card.state === "dismissed" && <p className="aside">You said no. Nothing changed.</p>}
        {card.state === "applied" && (
          <>
            <p className="tool ok">
              <CheckIcon /> Changed
            </p>
            {live && (
              <button className="primary" onClick={onTrain}>
                Back to the workout
              </button>
            )}
          </>
        )}
      </footer>
    </article>
  );
}

function ChangeLine({ change }: { change: SuggestedChange }) {
  const store = useStore();
  const name = (id: string) => store.exercises.get(id)?.name ?? "Exercise";
  const line = (label: ReactNode, detail: string | null, kg?: number | null) => (
    <div className="plan-row">
      <div className="item">
        {label}
        {detail && <span>{detail}</span>}
      </div>
      {kg ? <b>{number(kg)} kg</b> : null}
    </div>
  );
  const weight = (row: ExerciseRow) =>
    plannedFor(row, store.workout?.location_id ?? null, store).weight_kg;
  switch (change.action) {
    case "swap":
      return line(
        <>
          <s>{name(change.exercise_id)}</s>
          <strong>{name(change.row.exercise_id)}</strong>
        </>,
        planText(change.row),
        weight(change.row),
      );
    case "add":
      return line(
        <strong>Add {name(change.row.exercise_id)}</strong>,
        planText(change.row),
        weight(change.row),
      );
    case "skip":
      return line(<strong>Skip {name(change.exercise_id)}</strong>, null);
    case "adjust":
      return line(
        <strong>{name(change.exercise_id)}</strong>,
        patchText(change.patch),
        change.patch.target_weight_kg,
      );
  }
}

function patchText(patch: Extract<SuggestedChange, { action: "adjust" }>["patch"]): string {
  const parts = [];
  if (patch.target_sets) parts.push(`${patch.target_sets} ${patch.target_sets === 1 ? "set" : "sets"}`);
  if (patch.rep_min || patch.target_seconds) {
    parts.push(
      goalText({
        target_sets: 1,
        rest_seconds: 0,
        rep_min: patch.rep_min ?? null,
        rep_max: patch.rep_max ?? null,
        target_seconds: patch.target_seconds ?? null,
      }),
    );
  }
  if (patch.rest_seconds !== undefined) {
    parts.push(patch.rest_seconds ? `rest ${clock(patch.rest_seconds)}` : "no rest");
  }
  return parts.join(", ") || "New weight";
}

const MEMORY = { saved: "Remembered", changed: "Now remembers", forgotten: "Forgot" };

function MemoryLine({ card }: { card: MemoryCard }) {
  return (
    <p className="tool ok memory">
      <CheckIcon />
      <span>
        {MEMORY[card.action]}: {card.note.text}
      </span>
    </p>
  );
}
