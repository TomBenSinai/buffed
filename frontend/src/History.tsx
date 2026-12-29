import { useCallback, useEffect, useState } from "react";
import { api, type ApiError, type ClaudeStatus } from "./api";
import { ExerciseInfo } from "./ExerciseInfo";
import { BackIcon } from "./icons";
import { flush } from "./outbox";
import { ProgressView } from "./Progress";
import { Review } from "./Review";
import { planWorkout, reopenWorkout, sendWorkout, useStore } from "./store";
import {
  clock,
  distance,
  type Exercise,
  minutes,
  number,
  resultText,
  type Workout,
  workingSets,
} from "./training";
import { Choices, ConfirmButton } from "./ui";

export interface Summary {
  id: string;
  title: string;
  location_id: string | null;
  started_at: string;
  finished_at: string | null;
  rating: number | null;
  exercises: string[];
  sets: number;
  volume_kg: number;
}

interface BestSet {
  kind: "weight" | "e1rm" | "reps" | "seconds" | "distance";
  value: number;
  previous: number;
}

type Detail = Workout & { volume_kg: number; records: Record<string, BestSet[]> };

const PAGE = 30;

const date = (iso: string) =>
  new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

const lengthOf = (w: { started_at: string | null; finished_at: string | null }) =>
  w.started_at && w.finished_at
    ? minutes((Date.parse(w.finished_at) - Date.parse(w.started_at)) / 1000)
    : null;

function facts(w: Summary) {
  const volume = w.volume_kg > 0 && `${number(Math.round(w.volume_kg))} kg`;
  return [lengthOf(w), `${w.sets} ${w.sets === 1 ? "set" : "sets"}`, volume]
    .filter(Boolean)
    .join(", ");
}

interface Props {
  openId: string | null;
  onOpen: (id: string | null) => void;
  onTrain: () => void;
  status: ClaudeStatus | null;
  onOpenChat: (id: string) => void;
}

export function HistoryPage({ openId, onOpen, ...props }: Props) {
  if (openId) return <WorkoutDetail id={openId} onBack={() => onOpen(null)} {...props} />;
  return <Overview onOpen={onOpen} />;
}

/** Remembered while the app is open, so coming back from a workout doesn't switch. */
let lastView: "workouts" | "progress" = "workouts";

function Overview({ onOpen }: { onOpen: (id: string) => void }) {
  const [view, setView] = useState(lastView);
  return (
    <>
      <header className="bar">
        <h1>History</h1>
      </header>
      <main className="page">
        <Choices
          label="Show"
          options={[
            { value: "workouts", name: "Workouts" },
            { value: "progress", name: "Progress" },
          ]}
          value={view}
          onChange={(next) => {
            lastView = next;
            setView(next);
          }}
        />
        {view === "workouts" ? <WorkoutList onOpen={onOpen} /> : <ProgressView />}
      </main>
    </>
  );
}

function WorkoutList({ onOpen }: { onOpen: (id: string) => void }) {
  const [workouts, setWorkouts] = useState<Summary[] | null>(null);
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    try {
      const query = before ? `&before=${encodeURIComponent(before)}` : "";
      const page = await api<Summary[]>("GET", `/workouts?limit=${PAGE}${query}`);
      setWorkouts((all) => (before ? [...(all ?? []), ...page] : page));
      setMore(page.length === PAGE);
      setProblem(null);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  }, []);

  useEffect(() => void load(), [load]);

  return (
    <>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        {workouts?.length === 0 && (
          <p className="aside">Your finished workouts will show up here.</p>
        )}
        <ul className="list">
          {workouts?.map((w) => (
            <li key={w.id}>
              <button className="item" onClick={() => onOpen(w.id)}>
                <strong>{w.title}</strong>
                <span>
                  {date(w.started_at)}. {facts(w)}
                </span>
                <span>{w.exercises.join(", ")}</span>
              </button>
            </li>
          ))}
        </ul>
        {more && (
          <button className="small" onClick={() => void load(workouts!.at(-1)!.started_at)}>
            Show older
          </button>
        )}
    </>
  );
}

function recordText({ kind, value, previous }: BestSet): string {
  switch (kind) {
    case "weight":
      return `Heaviest yet: ${number(value)} kg, was ${number(previous)}`;
    case "e1rm":
      return `Best estimated 1RM: ${number(value)} kg, was ${number(previous)}`;
    case "reps":
      return `Most reps yet: ${value}, was ${previous}`;
    case "seconds":
      return `Longest yet: ${clock(value)}, was ${clock(previous)}`;
    case "distance":
      return `Farthest yet: ${distance(value)}, was ${distance(previous)}`;
  }
}

interface DetailProps extends Omit<Props, "openId" | "onOpen"> {
  id: string;
  onBack: () => void;
}

function WorkoutDetail({ id, onBack, onTrain, status, onOpenChat }: DetailProps) {
  const { exercises, workout: live, places, waiting, ended } = useStore();
  const synced = waiting === 0;
  const [workout, setWorkout] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [info, setInfo] = useState<Exercise | null>(null);

  useEffect(() => {
    api<Detail>("GET", `/workouts/${id}`)
      .then((found) => {
        setWorkout(found);
        setProblem(null);
      })
      .catch((error: ApiError) =>
        setProblem(
          error.status === 0 || error.status === 404
            ? "This workout is saved on your phone. It shows up here once it has synced."
            : error.message,
        ),
      );
  }, [id, synced]);

  const done = workout?.exercises.filter((r) => workingSets(r).length > 0) ?? [];
  const place = places.find((p) => p.id === workout?.location_id);
  return (
    <>
      <header className="bar">
        <button className="bare" onClick={onBack} aria-label="Back to history">
          <BackIcon />
        </button>
        <h1>{workout?.title ?? "Workout"}</h1>
      </header>
      <main className="page">
        {problem && <p className="aside">{problem}</p>}
        {workout && (
          <>
            <p className="aside">
              {[date(workout.started_at!), place?.name, lengthOf(workout)]
                .filter(Boolean)
                .join(", ")}
              {workout.rating && `. You gave it ${workout.rating} out of 5`}
            </p>
            {workout.notes && <p>{workout.notes}</p>}
            {workout.status === "finished" && done.length > 0 && (
              <Review
                workout={workout}
                auto={ended[id] === "finished"}
                status={status}
                onReply={() => onOpenChat(id)}
                onTrain={onTrain}
              />
            )}
            {done.map((row) => {
              const exercise = exercises.get(row.exercise_id);
              return (
                <section key={row.id}>
                  <button className="name" onClick={() => exercise && setInfo(exercise)}>
                    <h2>{exercise?.name ?? "Exercise"}</h2>
                  </button>
                  {workout.records[row.exercise_id]?.map((r) => (
                    <p key={r.kind} className="record">
                      {recordText(r)}
                    </p>
                  ))}
                  <ol className="results">
                    {row.sets.map((s) => (
                      <li key={s.id} className={s.warmup ? "warmup" : ""}>
                        {resultText(s)}
                        {s.warmup && " warm-up"}
                        {s.reps_left !== null && (
                          <span className="aside"> {s.reps_left} left in you</span>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              );
            })}
            {live ? (
              <p className="aside">Finish or discard your current workout to repeat or change this one.</p>
            ) : (
              <div className="row-buttons">
                <button
                  className="small"
                  onClick={() => {
                    planWorkout(workout);
                    onTrain();
                  }}
                >
                  Do it again
                </button>
                <button
                  className="small"
                  onClick={() => {
                    reopenWorkout(workout);
                    onTrain();
                  }}
                >
                  Reopen to edit
                </button>
              </div>
            )}
            <ConfirmButton
              label="Delete workout"
              confirm="Delete"
              onConfirm={() => {
                sendWorkout({ ...workout, status: "discarded" });
                void flush().then(onBack);
              }}
            />
          </>
        )}
        {info && <ExerciseInfo exercise={info} onClose={() => setInfo(null)} />}
      </main>
    </>
  );
}
