import { useEffect, useState } from "react";
import { api, type ApiError } from "./api";
import { type Trend, TrendChart } from "./Charts";
import { about } from "./ExercisePicker";
import { clock, distance, type Exercise, number, type Result, resultsText } from "./training";
import { Sheet } from "./ui";

interface Detail {
  instructions: string[];
  history: {
    sessions: { workout_id: string; date: string; sets: Result[] }[];
    trend: Trend | null;
    bests: { weight: number; e1rm: number; reps: number; seconds: number; distance: number };
  };
}

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

export function ExerciseInfo({ exercise, onClose }: { exercise: Exercise; onClose: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<Detail>("GET", `/exercises/${encodeURIComponent(exercise.id)}`)
      .then(setDetail)
      .catch((error: ApiError) => setProblem(error.message));
  }, [exercise.id]);

  const best = detail?.history.bests;
  const bests: [string, string][] = best
    ? [
        ["Heaviest", best.weight ? `${number(best.weight)} kg` : ""],
        ["Estimated 1RM", best.e1rm ? `${number(best.e1rm)} kg` : ""],
        ["Most reps", best.reps ? String(best.reps) : ""],
        ["Longest", best.seconds ? clock(best.seconds) : ""],
        ["Farthest", best.distance ? distance(best.distance) : ""],
      ]
    : [];
  const known = bests.filter(([, value]) => value);

  return (
    <Sheet title={exercise.name} onClose={onClose} tall>
      <p className="aside">{about(exercise)}</p>
      {problem && <p className="problem">{problem}</p>}
      {!detail && !problem && <span className="spinner" aria-label="Loading" />}
      {known.length > 0 && (
        <dl className="numbers">
          {known.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {detail?.history.trend && detail.history.trend.points.length > 1 && (
        <TrendChart trend={detail.history.trend} />
      )}
      {detail && detail.history.sessions.length > 0 && (
        <section>
          <h3>Last sessions</h3>
          <ul className="list">
            {detail.history.sessions.map((s) => (
              <li key={s.workout_id} className="item">
                <strong>{resultsText(s.sets)}</strong>
                <span>{day(s.date)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {detail && detail.instructions.length > 0 && (
        <section>
          <h3>How to do it</h3>
          <ol className="how">
            {detail.instructions.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
      )}
    </Sheet>
  );
}
