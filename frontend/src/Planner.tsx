import { useState } from "react";
import { ExercisePicker } from "./ExercisePicker";
import { PlanList } from "./PlanList";
import { unlockSound } from "./signals";
import {
  addToWorkout,
  beginWorkout,
  choosePlace,
  discardWorkout,
  draftFor,
  renameWorkout,
  setStatus,
  useStore,
} from "./store";
import { groups, minutes, number, secondsLeft, type Workout } from "./training";
import { Choices, ConfirmButton } from "./ui";
import { EditPlan } from "./WorkoutSheets";

/** Everything is decided here, so the workout itself is only doing and logging. */
export function Planner({ workout }: { workout: Workout }) {
  const store = useStore();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const planned = groups(workout).flat();
  const row = planned.find((r) => r.id === editing);
  const count = planned.length;

  return (
    <>
      <header className="bar">
        <h1>Plan</h1>
        <ConfirmButton
          label="Discard"
          confirm="Discard plan"
          onConfirm={() => void discardWorkout()}
        />
      </header>
      <main className="page">
        <input
          className="field title-field"
          aria-label="Workout name"
          value={workout.title}
          maxLength={80}
          onChange={(e) => renameWorkout(e.target.value)}
        />
        <Choices
          label="Where are you training?"
          options={store.places.map((p) => ({ value: p.id, name: p.name }))}
          value={workout.location_id}
          onChange={choosePlace}
        />
        {count > 0 ? (
          <PlanList
            workout={workout}
            onOpen={(r) => setEditing(r.id)}
            side={(r) => {
              const { weight_kg } = draftFor(r, store);
              return weight_kg ? <b>{number(weight_kg)} kg</b> : null;
            }}
          />
        ) : (
          <p className="aside">Add your exercises. You can change sets, weight and rest after.</p>
        )}
        <button
          className={count ? "small wide" : "primary"}
          onClick={() => setAdding(true)}
        >
          Add exercises
        </button>
      </main>
      {count > 0 && (
        <div className="dock">
          <p className="aside">
            {count} {count === 1 ? "exercise" : "exercises"}, about {minutes(secondsLeft(workout))}
          </p>
          <button
            className="primary"
            onClick={() => {
              unlockSound();
              beginWorkout();
            }}
          >
            Start workout
          </button>
        </div>
      )}
      {adding && (
        <ExercisePicker
          title="Add exercises"
          chosen={new Set(planned.map((r) => r.exercise_id))}
          onClose={() => setAdding(false)}
          onPick={(e) => {
            const known = planned.find((r) => r.exercise_id === e.id);
            if (known) setStatus(known.id, "removed");
            else addToWorkout(e);
          }}
        />
      )}
      {row && <EditPlan workout={workout} row={row} onClose={() => setEditing(null)} />}
    </>
  );
}
