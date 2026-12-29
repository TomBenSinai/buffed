import type { ReactNode } from "react";
import { setStatus, useStore } from "./store";
import {
  available,
  type ExerciseRow,
  groups,
  planText,
  resultsText,
  type Workout,
  workingSets,
} from "./training";

interface Props {
  workout: Workout;
  currentId?: string;
  onOpen: (row: ExerciseRow) => void;
  /** What to show at the end of a line. */
  side: (row: ExerciseRow) => ReactNode;
}

/** The exercises of a workout in order, with exercises done in turn kept together. */
export function PlanList({ workout, currentId, onOpen, side }: Props) {
  const { exercises, places } = useStore();
  const place = places.find((p) => p.id === workout.location_id);
  const skipped =
    workout.status === "draft"
      ? []
      : workout.exercises.filter((r) => r.status === "skipped" || r.status === "swapped");
  const nameOf = (row: ExerciseRow) => exercises.get(row.exercise_id)?.name ?? "Exercise";
  return (
    <ul className="list plan">
      {groups(workout).map((group) => (
        <li key={group[0]!.id} className={group.length > 1 ? "in-turn" : ""}>
          {group.length > 1 && <span className="aside">In turn</span>}
          {group.map((row) => {
            const exercise = exercises.get(row.exercise_id);
            return (
              <div key={row.id} className="plan-row">
                <button
                  className="item"
                  aria-current={row.id === currentId}
                  onClick={() => onOpen(row)}
                >
                  <strong>{nameOf(row)}</strong>
                  <span>{planText(row)}</span>
                  {exercise && !available(exercise, place) && (
                    <span className="problem">{place!.name} doesn't have what this needs</span>
                  )}
                </button>
                {side(row)}
              </div>
            );
          })}
        </li>
      ))}
      {skipped.map((row) => (
        <li key={row.id} className="gone plan-row">
          <div className="item">
            <strong>{nameOf(row)}</strong>
            <span>
              {row.status === "skipped" ? "Skipped" : "Swapped"}
              {row.sets.length > 0 && `, ${resultsText(workingSets(row))}`}
            </span>
          </div>
          {row.status === "skipped" && (
            <button className="small" onClick={() => setStatus(row.id, "planned")}>
              Bring back
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
