import type { CSSProperties, ReactNode } from "react";

/** Long numbers are written smaller, so they fit inside the ring. */
export const numberSize = (text: string) =>
  ({ "--chars": Math.max(2, text.length) }) as CSSProperties;

/** The ring around the main number of the workout screen. Sits behind its parent's content. */
export function Ring({ children }: { children: ReactNode }) {
  return (
    <svg className="ring" viewBox="0 0 200 200" aria-hidden="true">
      <circle className="face" cx="100" cy="100" r="86" />
      <circle className="ticks" cx="100" cy="100" r="80" pathLength={240} />
      <circle className="ticks big" cx="100" cy="100" r="79" pathLength={240} />
      <g transform="rotate(-90 100 100)">{children}</g>
    </svg>
  );
}

const Arc = (p: { name: string; from?: number; length: number }) => (
  <circle
    className={p.name}
    cx="100"
    cy="100"
    r="95"
    pathLength={100}
    // A full ring without dashes has no seam.
    strokeDasharray={p.length < 100 ? `${p.length} 100` : undefined}
    strokeDashoffset={-(p.from ?? 0)}
  />
);

const GAP = 1.6;

/** One piece per set: done, the one you're on, and still to do. */
export function SetsRing({ done, total }: { done: number; total: number }) {
  const gap = total > 1 ? GAP : 0;
  const size = 100 / total;
  return (
    <Ring>
      {Array.from({ length: total }, (_, i) => (
        <Arc
          key={i}
          name={i < done ? "arc" : i === done ? "arc now" : "arc todo"}
          from={i * size + gap / 2}
          length={size - gap}
        />
      ))}
    </Ring>
  );
}

/** Runs empty while time passes. `left` goes from 1 to 0. */
export function TimeRing({ left }: { left: number }) {
  return (
    <Ring>
      <Arc name="arc todo" length={100} />
      {left > 0 && <Arc name="arc" length={Math.min(1, left) * 100} />}
    </Ring>
  );
}
