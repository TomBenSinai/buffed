import { useState } from "react";
import { ExerciseInfo } from "./ExerciseInfo";
import { ExercisePicker } from "./ExercisePicker";
import { DislikeIcon, LikeIcon } from "./icons";
import {
  discardWorkout,
  draftFor,
  editRow,
  editSet,
  endTime,
  finishWorkout,
  linkToPrevious,
  moveRow,
  setStatus,
  swapExercise,
  useStore,
} from "./store";
import {
  clock,
  DEFAULT_WORK_SECONDS,
  type Exercise,
  type ExerciseRow,
  groups,
  minutes,
  number,
  resultsText,
  sameGroup,
  type SetRow,
  type Workout,
  workingSets,
} from "./training";
import { Choices, ConfirmButton, Sheet, Stepper } from "./ui";

export function EditPlan(props: { workout: Workout; row: ExerciseRow; onClose: () => void }) {
  const { workout, row, onClose } = props;
  const [sets, setSets] = useState(row.target_sets);
  const [timed, setTimed] = useState(row.target_seconds !== null);
  const [low, setLow] = useState(row.rep_min ?? row.rep_max ?? 8);
  const [high, setHigh] = useState(row.rep_max ?? row.rep_min ?? 12);
  const [seconds, setSeconds] = useState(row.target_seconds ?? DEFAULT_WORK_SECONDS);
  const [rest, setRest] = useState(row.rest_seconds);

  const planned = groups(workout).flat();
  const index = planned.findIndex((r) => r.id === row.id);
  const previous = planned[index - 1];
  const wasLinked = !!previous && sameGroup(previous, row);
  const [linked, setLinked] = useState(wasLinked);

  const store = useStore();
  const exercise = store.exercises.get(row.exercise_id);
  const place = store.places.find((p) => p.id === workout.location_id);
  const gear = place?.equipment.find((g) => g.name === exercise?.equipment);
  const planning = workout.status === "draft";
  const expected = draftFor(row, store).weight_kg;
  const [weight, setWeight] = useState(expected);
  const [showing, setShowing] = useState<"plan" | "swap" | "info">("plan");
  const last = store.progress[row.exercise_id]?.last;

  const save = () => {
    editRow(row.id, {
      target_sets: sets,
      rep_min: timed ? null : low,
      rep_max: timed ? null : high,
      target_seconds: timed ? seconds : null,
      rest_seconds: rest,
      ...(weight !== expected && { target_weight_kg: weight }),
    });
    if (previous && linked !== wasLinked) {
      linkToPrevious({ ...row, block: row.block }, previous, linked);
    }
    onClose();
  };

  if (showing === "info" && exercise) {
    return <ExerciseInfo exercise={exercise} onClose={() => setShowing("plan")} />;
  }
  if (showing === "swap") {
    return (
      <ExercisePicker
        title={`Instead of ${exercise?.name}`}
        like={exercise}
        onClose={() => setShowing("plan")}
        onPick={(e) => {
          swapExercise(row.id, e);
          onClose();
        }}
      />
    );
  }
  return (
    <Sheet title={exercise?.name ?? "Exercise"} onClose={onClose}>
      <p className="aside">
        Exercise {index + 1} of {planned.length}
      </p>
      {last && <p className="aside">Last time {resultsText(last.sets)}</p>}
      <div className="row-buttons wrap">
        <button className="small" onClick={() => setShowing("info")}>
          How to
        </button>
        <button className="small" onClick={() => setShowing("swap")}>
          Swap
        </button>
        <button
          className="small"
          aria-label="Move up"
          disabled={index === 0}
          onClick={() => moveRow(row.id, -1)}
        >
          Up
        </button>
        <button
          className="small"
          aria-label="Move down"
          disabled={index === planned.length - 1}
          onClick={() => moveRow(row.id, 1)}
        >
          Down
        </button>
      </div>
      <Choices
        label="Count"
        options={[
          { value: "reps", name: "Reps" },
          { value: "time", name: "Time" },
        ]}
        value={timed ? "time" : "reps"}
        onChange={(v) => setTimed(v === "time")}
      />
      {planning && weight !== null && (
        <Stepper
          small
          label={exercise?.equipment === "dumbbell" ? "kg each hand" : "kg"}
          value={weight}
          step={gear?.step_kg ?? 2.5}
          max={gear?.max_kg ?? 1000}
          onChange={setWeight}
        />
      )}
      <Stepper small label="sets" value={sets} step={1} min={1} max={50} whole onChange={setSets} />
      {timed ? (
        <Stepper
          small
          label="work"
          value={seconds}
          step={seconds < 120 ? 5 : 30}
          min={5}
          max={7200}
          show={clock}
          onChange={setSeconds}
        />
      ) : (
        <>
          <Stepper
            small
            label="reps from"
            value={low}
            step={1}
            min={1}
            max={100}
            whole
            onChange={(v) => {
              setLow(v);
              setHigh((h) => Math.max(h, v));
            }}
          />
          <Stepper
            small
            label="reps to"
            value={high}
            step={1}
            min={1}
            max={100}
            whole
            onChange={(v) => {
              setHigh(v);
              setLow((l) => Math.min(l, v));
            }}
          />
        </>
      )}
      <Stepper
        small
        label="rest"
        value={rest}
        step={rest < 60 ? 5 : 15}
        max={900}
        show={clock}
        onChange={setRest}
      />
      {previous && (
        <label className="check">
          <input type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} />
          Do in turn with the exercise before it
        </label>
      )}
      <button className="primary" onClick={save}>
        Save
      </button>
      <ConfirmButton
        label="Remove from workout"
        confirm="Remove"
        onConfirm={() => {
          setStatus(row.id, "removed");
          onClose();
        }}
      />
    </Sheet>
  );
}

const REPS_LEFT = [0, 1, 2, 3, 4].map((n) => ({ value: n, name: n === 4 ? "4+" : String(n) }));

export function EditSet(props: { set: SetRow; exercise: Exercise; onClose: () => void }) {
  const { exercise, onClose } = props;
  const [set, setSet] = useState(props.set);
  const change = (patch: Partial<SetRow>) => setSet((s) => ({ ...s, ...patch }));
  return (
    <Sheet title="Edit set" onClose={onClose}>
      {set.weight_kg !== null && (
        <Stepper
          small
          label="kg"
          value={set.weight_kg}
          step={2.5}
          max={1000}
          onChange={(weight_kg) => change({ weight_kg })}
        />
      )}
      {set.reps !== null && (
        <>
          <Stepper
            small
            label="reps"
            value={set.reps}
            step={1}
            min={1}
            max={1000}
            whole
            onChange={(reps) => change({ reps })}
          />
          <div>
            <span className="aside">Reps left in you</span>
            <Choices
              label="Reps left in you"
              options={REPS_LEFT}
              value={set.reps_left}
              onChange={(reps_left) => change({ reps_left })}
            />
          </div>
        </>
      )}
      {set.seconds !== null && (
        <Stepper
          small
          label="time"
          value={set.seconds}
          step={set.seconds < 120 ? 5 : 30}
          min={1}
          max={86400}
          show={clock}
          onChange={(seconds) => change({ seconds })}
        />
      )}
      {exercise.log_type === "distance" && (
        <Stepper
          small
          label="km"
          value={(set.distance_m ?? 0) / 1000}
          step={0.1}
          max={1000}
          onChange={(km) => change({ distance_m: Math.round(km * 1000) || null })}
        />
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={set.warmup}
          onChange={(e) => change({ warmup: e.target.checked })}
        />
        Warm-up set
      </label>
      <button
        className="primary"
        onClick={() => {
          editSet(set);
          onClose();
        }}
      >
        Save set
      </button>
      <ConfirmButton
        label="Delete set"
        confirm="Delete"
        onConfirm={() => {
          editSet({ ...props.set, deleted: true });
          onClose();
        }}
      />
    </Sheet>
  );
}

const RATINGS = [1, 2, 3, 4, 5].map((n) => ({ value: n, name: String(n) }));

export function Finish(props: {
  workout: Workout;
  onClose: () => void;
  onFinished: (id: string | null) => void;
}) {
  const { workout, onClose, onFinished } = props;
  const [title, setTitle] = useState(workout.title);
  const [rating, setRating] = useState(workout.rating);
  const [notes, setNotes] = useState(workout.notes ?? "");
  const store = useStore();
  const done = workout.exercises.filter((r) => workingSets(r).length > 0);
  const rate = (row: ExerciseRow, value: 1 | -1) =>
    editRow(row.id, { rating: row.rating === value ? null : value });
  const sets = workout.exercises.flatMap(workingSets);
  const volume = sets.reduce((sum, s) => sum + (s.weight_kg ?? 0) * (s.reps ?? 0), 0);
  const length = (Date.parse(endTime(workout)) - Date.parse(workout.started_at!)) / 1000;

  const finish = async () => {
    onClose();
    await finishWorkout({
      title: title.trim() || workout.title,
      rating,
      notes: notes.trim() || null,
    });
    onFinished(workout.id);
  };

  return (
    <Sheet title="Finish workout" onClose={onClose}>
      {sets.length > 0 ? (
        <>
          <dl className="numbers">
            <div>
              <dt>Time</dt>
              <dd>{minutes(length)}</dd>
            </div>
            <div>
              <dt>Sets</dt>
              <dd>{sets.length}</dd>
            </div>
            {volume > 0 && (
              <div>
                <dt>Volume</dt>
                <dd>{number(Math.round(volume))} kg</dd>
              </div>
            )}
          </dl>
          <ul className="list" aria-label="Exercises you did">
            {done.map((row) => (
              <li key={row.id} className="plan-row">
                <span className="item">{store.exercises.get(row.exercise_id)?.name}</span>
                <button
                  className="bare"
                  aria-label="I like this exercise"
                  aria-pressed={row.rating === 1}
                  onClick={() => rate(row, 1)}
                >
                  <LikeIcon />
                </button>
                <button
                  className="bare"
                  aria-label="I don't like this exercise"
                  aria-pressed={row.rating === -1}
                  onClick={() => rate(row, -1)}
                >
                  <DislikeIcon />
                </button>
              </li>
            ))}
          </ul>
          <div>
            <span className="aside">How was it? 5 is great</span>
            <Choices label="How was it?" options={RATINGS} value={rating} onChange={setRating} />
          </div>
          <label className="form">
            Name
            <input
              className="field"
              value={title}
              maxLength={80}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="form">
            Notes
            <textarea
              className="field"
              rows={2}
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <button className="primary" onClick={() => void finish()}>
            Save workout
          </button>
        </>
      ) : (
        <p className="aside">You haven't logged a set yet, so there's nothing to save.</p>
      )}
      <ConfirmButton
        label="Discard workout"
        confirm="Discard"
        onConfirm={() => {
          onClose();
          void discardWorkout();
        }}
      />
    </Sheet>
  );
}
