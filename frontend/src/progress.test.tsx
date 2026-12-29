import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ticks, TrendChart, WeekChart } from "./Charts";
import { ProgressView } from "./Progress";

afterEach(cleanup);

test("the scale has a few round numbers around the values", () => {
  expect(ticks(61.3, 88.7)).toEqual([60, 70, 80, 90]);
  expect(ticks(80, 80)).toEqual([80, 85]);
  expect(ticks(5, 6)).toEqual([5, 5.5, 6]);
  for (const [low, high] of [[1, 2], [0.5, 97], [100, 103.4], [600, 5400], [12, 12]] as const) {
    const found = ticks(low, high);
    expect(found[0]).toBeLessThanOrEqual(low);
    expect(found.at(-1)).toBeGreaterThanOrEqual(high);
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(found.length).toBeLessThanOrEqual(5);
  }
});

test("a point can be read from the chart", () => {
  const points = [
    { date: "2026-01-05T10:00:00Z", value: 80 },
    { date: "2026-01-12T10:00:00Z", value: 82.5 },
  ];
  render(<TrendChart trend={{ kind: "e1rm", points }} />);
  screen.getByText("82.5 kg");
  const chart = screen.getByRole("img", { name: /from 80 kg on .* to 82.5 kg/ });
  fireEvent.pointerDown(chart, { clientX: 50 });
  screen.getByText("80 kg");
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  screen.getByText("82.5 kg");
});

test("a week can be picked", () => {
  const weeks = [
    { start: "2026-01-05", workouts: 1, sets: 12 },
    { start: "2026-01-12", workouts: 0, sets: 0 },
  ];
  render(<WeekChart weeks={weeks} />);
  screen.getByText("0 sets");
  fireEvent.click(screen.getByRole("button", { name: /12 sets, 1 workout$/ }));
  screen.getByText("12 sets");
});

test("a new user sees what to do instead of empty charts", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ weeks: [], muscles: {}, exercises: [] })),
  );
  render(<ProgressView />);
  await screen.findByText(/Finish a workout/);
});
