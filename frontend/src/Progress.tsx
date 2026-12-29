import { useEffect, useState } from "react";
import { api, type ApiError } from "./api";
import {
  MuscleChart,
  Sparkline,
  TREND_NAMES,
  type TrendKind,
  trendValue,
  type Week,
  WeekChart,
} from "./Charts";
import { ExerciseInfo } from "./ExerciseInfo";
import { useStore } from "./store";
import { capital, type Exercise } from "./training";

interface Stats {
  weeks: Week[];
  /** Working sets in the last four weeks. */
  muscles: Record<string, number>;
  /** Most recently trained first. */
  exercises: {
    exercise_id: string;
    times: number;
    last: string;
    kind: TrendKind;
    best: { date: string; value: number };
    values: number[];
  }[];
}

const date = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

export function ProgressView() {
  const { exercises, waiting } = useStore();
  const synced = waiting === 0;
  const [stats, setStats] = useState<Stats | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<Exercise | null>(null);

  useEffect(() => {
    api<Stats>("GET", "/stats")
      .then((found) => {
        setStats(found);
        setProblem(null);
      })
      .catch((error: ApiError) => setProblem(error.message));
  }, [synced]);

  if (problem && !stats) {
    return (
      <p className="problem" role="alert">
        {problem}
      </p>
    );
  }
  if (!stats) return <span className="spinner center" aria-label="Loading" />;
  if (stats.exercises.length === 0) {
    return <p className="aside">Finish a workout to see your progress here.</p>;
  }
  const muscles = Object.entries(stats.muscles).map(
    ([name, sets]) => [capital(name), sets] as [string, number],
  );
  return (
    <>
      <section>
        <h2>Sets per week</h2>
        <WeekChart weeks={stats.weeks} />
      </section>
      {muscles.length > 0 && (
        <section>
          <h2>Muscles</h2>
          <p className="aside">Sets in the last 4 weeks. A muscle that only helps counts for half.</p>
          <MuscleChart muscles={muscles} />
        </section>
      )}
      <section>
        <h2>Personal records</h2>
        <ul className="list">
          {stats.exercises.map((e) => {
            const exercise = exercises.get(e.exercise_id);
            return (
              <li key={e.exercise_id}>
                <button className="item with-line" onClick={() => exercise && setOpen(exercise)}>
                  <strong>{exercise?.name ?? "Exercise"}</strong>
                  <span>
                    {TREND_NAMES[e.kind]} {trendValue(e.kind, e.best.value)}, {date(e.best.date)}
                  </span>
                  <Sparkline values={e.values} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      {open && <ExerciseInfo exercise={open} onClose={() => setOpen(null)} />}
    </>
  );
}
