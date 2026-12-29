import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { clock, distance, number } from "./training";

export type TrendKind = "e1rm" | "weight" | "reps" | "seconds" | "distance";

export interface Trend {
  kind: TrendKind;
  points: { date: string; value: number }[];
}

export const TREND_NAMES: Record<TrendKind, string> = {
  e1rm: "Estimated 1RM",
  weight: "Heaviest set",
  reps: "Best set",
  seconds: "Longest set",
  distance: "Farthest",
};

export function trendValue(kind: TrendKind, value: number): string {
  if (kind === "seconds") return clock(value);
  if (kind === "distance") return distance(value);
  return kind === "reps" ? `${value} reps` : `${number(value)} kg`;
}

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
const fullDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

const HEIGHT = 180;
const TOP = 10;
const BOTTOM = HEIGHT - 26;
const LEFT = 46;
const RIGHT = 10;

/** Two to four round numbers that cover the values. */
export function ticks(low: number, high: number): number[] {
  const span = high - low || Math.max(1, high * 0.1);
  const size = 10 ** Math.floor(Math.log10(span / 2));
  const step = [1, 2, 5, 10].map((n) => n * size).find((s) => span / s <= 3) ?? size * 10;
  const first = Math.floor(low / step) * step;
  const found = [];
  for (let n = 0; found.length < 2 || found.at(-1)! < high; n++) {
    found.push(Math.round((first + n * step) * 100) / 100);
  }
  return found;
}

/** One exercise over time. Touch or drag to read a point; the list below it has them all. */
export function TrendChart({ trend }: { trend: Trend }) {
  const { kind, points } = trend;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);
  const [picked, setPicked] = useState(points.length - 1);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth || 340));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const values = points.map((p) => p.value);
  const marks = ticks(Math.min(...values), Math.max(...values));
  const [low, high] = [marks[0]!, marks.at(-1)!];
  const from = Date.parse(points[0]!.date);
  const span = Date.parse(points.at(-1)!.date) - from || 1;
  const x = (date: string) =>
    LEFT + ((Date.parse(date) - from) / span) * (width - LEFT - RIGHT);
  const y = (value: number) => BOTTOM - ((value - low) / (high - low)) * (BOTTOM - TOP);
  const point = points[picked] ?? points.at(-1)!;

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const gaps = points.map((p) => Math.abs(x(p.date) - at));
    setPicked(gaps.indexOf(Math.min(...gaps)));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (by) setPicked((n) => Math.min(points.length - 1, Math.max(0, n + by)));
  };

  return (
    <figure className="chart">
      <figcaption>
        <span className="aside">{TREND_NAMES[kind]}</span>
        <strong>{trendValue(kind, point.value)}</strong>
        <span className="aside">{fullDate(point.date)}</span>
      </figcaption>
      <div ref={box}>
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          tabIndex={0}
          aria-label={`${TREND_NAMES[kind]}, from ${trendValue(kind, values[0]!)} on ${fullDate(points[0]!.date)} to ${trendValue(kind, values.at(-1)!)} on ${fullDate(points.at(-1)!.date)}`}
          onPointerDown={pick}
          onPointerMove={pick}
          onKeyDown={onKeyDown}
        >
          {marks.map((mark) => (
            <g key={mark}>
              <line className="grid" x1={LEFT} x2={width - RIGHT} y1={y(mark)} y2={y(mark)} />
              <text x={LEFT - 8} y={y(mark) + 5} textAnchor="end">
                {kind === "seconds" ? clock(mark) : number(mark)}
              </text>
            </g>
          ))}
          <text x={LEFT} y={HEIGHT - 4}>
            {shortDate(points[0]!.date)}
          </text>
          <text x={width - RIGHT} y={HEIGHT - 4} textAnchor="end">
            {shortDate(points.at(-1)!.date)}
          </text>
          <line className="cursor" x1={x(point.date)} x2={x(point.date)} y1={TOP} y2={BOTTOM} />
          <polyline points={points.map((p) => `${x(p.date)},${y(p.value)}`).join(" ")} />
          {points.length <= 15 &&
            points.map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r="4" />)}
          <circle className="picked" cx={x(point.date)} cy={y(point.value)} r="7" />
        </svg>
      </div>
    </figure>
  );
}

/** The shape of the last sessions, next to the numbers. */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const at = values.map((v, i) => [
    4 + (i / (values.length - 1)) * 64,
    high === low ? 14 : 24 - ((v - low) / (high - low)) * 20,
  ]);
  const [endX, endY] = at.at(-1)!;
  return (
    <svg className="sparkline" width="72" height="28" aria-hidden="true">
      <polyline points={at.map((p) => p.join(",")).join(" ")} />
      <circle cx={endX} cy={endY} r="3.5" />
    </svg>
  );
}

export interface Week {
  start: string;
  workouts: number;
  sets: number;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function WeekChart({ weeks }: { weeks: Week[] }) {
  const [picked, setPicked] = useState(weeks.length - 1);
  const most = Math.max(1, ...weeks.map((w) => w.sets));
  const week = weeks[picked]!;
  const name = (i: number) =>
    i === weeks.length - 1 ? "This week" : `Week of ${shortDate(`${weeks[i]!.start}T12:00`)}`;
  return (
    <figure className="chart">
      <figcaption>
        <span className="aside">{name(picked)}</span>
        <strong>{count(week.sets, "set")}</strong>
        <span className="aside">{count(week.workouts, "workout")}</span>
      </figcaption>
      <div className="weeks">
        {weeks.map((w, i) => (
          <button
            key={w.start}
            aria-pressed={i === picked}
            aria-label={`${name(i)}: ${count(w.sets, "set")}, ${count(w.workouts, "workout")}`}
            onClick={() => setPicked(i)}
          >
            <i style={{ height: `${(w.sets / most) * 100}%` }} />
          </button>
        ))}
      </div>
      <div className="week-names" aria-hidden="true">
        <span>{shortDate(`${weeks[0]!.start}T12:00`)}</span>
        <span>This week</span>
      </div>
    </figure>
  );
}

export function MuscleChart({ muscles }: { muscles: [name: string, sets: number][] }) {
  const most = Math.max(...muscles.map(([, sets]) => sets));
  return (
    <ul className="muscles">
      {muscles.map(([name, sets]) => (
        <li key={name}>
          <span>{name}</span>
          <span className="track">
            <i style={{ width: `${(sets / most) * 100}%` }} />
          </span>
          <b>{number(sets)}</b>
        </li>
      ))}
    </ul>
  );
}
