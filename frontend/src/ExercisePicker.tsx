import { useMemo, useState } from "react";
import { api, type ApiError } from "./api";
import { CheckIcon } from "./icons";
import { addExercise, useStore } from "./store";
import {
  capital,
  EQUIPMENT_NAMES,
  type Exercise,
  findExercises,
  type LogType,
  resultsText,
} from "./training";
import { Choices, Sheet } from "./ui";

const SHOWN = 60;

const MUSCLES = [
  "abdominals", "abductors", "adductors", "biceps", "calves", "chest", "forearms", "glutes",
  "hamstrings", "lats", "lower back", "middle back", "neck", "quadriceps", "shoulders", "traps",
  "triceps",
]; // prettier-ignore

const LOG_TYPES: { value: LogType; name: string }[] = [
  { value: "weight_reps", name: "Weight" },
  { value: "reps", name: "Reps" },
  { value: "time", name: "Time" },
  { value: "distance", name: "Distance" },
];

export const about = (e: Exercise) =>
  `${capital(e.primary_muscles.join(", "))}, ${(EQUIPMENT_NAMES[e.equipment] ?? e.equipment).toLowerCase()}`;

interface Props {
  title: string;
  /** Suggest replacements for this exercise. */
  like?: Exercise;
  /** Pick several: these are ticked, and picking one again takes it out. */
  chosen?: Set<string>;
  onPick: (exercise: Exercise) => void;
  onClose: () => void;
}

export function ExercisePicker({ title, like, chosen, onPick, onClose }: Props) {
  const { exercises, places, placeId, workout, progress } = useStore();
  const [text, setText] = useState("");
  const [everything, setEverything] = useState(false);
  const [creating, setCreating] = useState(false);
  const place = places.find((p) => p.id === (workout?.location_id ?? placeId));

  const found = useMemo(
    () =>
      findExercises([...exercises.values()], {
        text,
        place: everything ? undefined : place,
        progress,
        like,
      }),
    [exercises, text, everything, place, progress, like],
  );

  if (creating) {
    return (
      <Sheet title="New exercise" onClose={onClose} tall>
        <NewExercise
          name={text.trim()}
          onDone={(e) => {
            onPick(e);
            if (chosen) onClose();
          }}
        />
      </Sheet>
    );
  }
  return (
    <Sheet title={title} onClose={onClose} tall>
      <div className="picker-top">
        <input
          type="search"
          className="field"
          placeholder="Name, muscle or equipment"
          aria-label="Search exercises"
          value={text}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onChange={(e) => setText(e.target.value)}
        />
        {place && (
          <label className="check">
            <input
              type="checkbox"
              checked={!everything}
              onChange={(e) => setEverything(!e.target.checked)}
            />
            Only what {place.name} has
          </label>
        )}
      </div>
      <ul className="list">
        {found.slice(0, SHOWN).map((e) => {
          const last = progress[e.id]?.last;
          return (
            <li key={e.id} className="plan-row">
              <button className="item" aria-pressed={chosen?.has(e.id)} onClick={() => onPick(e)}>
                <strong>{e.name}</strong>
                <span>{about(e)}</span>
                {last && <span>Last time {resultsText(last.sets)}</span>}
              </button>
              {chosen?.has(e.id) && <CheckIcon />}
            </li>
          );
        })}
      </ul>
      {found.length > SHOWN && <p className="aside">Search to see more of the {found.length}.</p>}
      {found.length === 0 && <p className="aside">Nothing found{!everything && " here"}.</p>}
      <button className="small" onClick={() => setCreating(true)}>
        Create your own exercise
      </button>
      {chosen && (
        <button className="primary done-bar" onClick={onClose}>
          Done{chosen.size > 0 && `, ${chosen.size} in your plan`}
        </button>
      )}
    </Sheet>
  );
}

function NewExercise({ name: first, onDone }: { name: string; onDone: (e: Exercise) => void }) {
  const [name, setName] = useState(first);
  const [logType, setLogType] = useState<LogType>("weight_reps");
  const [equipment, setEquipment] = useState("machine");
  const [muscle, setMuscle] = useState("chest");
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    try {
      const exercise = await api<Exercise>("POST", "/exercises", {
        name,
        log_type: logType,
        equipment,
        primary_muscles: [muscle],
      });
      addExercise(exercise);
      onDone(exercise);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        Name
        <input
          className="field"
          value={name}
          maxLength={80}
          required
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div>
        <span>What you log</span>
        <Choices label="What you log" options={LOG_TYPES} value={logType} onChange={setLogType} />
      </div>
      <label>
        Equipment
        <select className="field" value={equipment} onChange={(e) => setEquipment(e.target.value)}>
          {Object.entries(EQUIPMENT_NAMES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Main muscle
        <select className="field" value={muscle} onChange={(e) => setMuscle(e.target.value)}>
          {MUSCLES.map((m) => (
            <option key={m} value={m}>
              {capital(m)}
            </option>
          ))}
        </select>
      </label>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <button className="primary" disabled={!name.trim()}>
        Save and use
      </button>
    </form>
  );
}
