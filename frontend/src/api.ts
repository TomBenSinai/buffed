import type { ExerciseRow, Plan, Workout } from "./training";

export type ToolStatus = "running" | "ok" | "error";

export type Block =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; status: ToolStatus }
  | { type: "card"; card: Card };

export interface WorkoutCard {
  kind: "workout";
  id: string;
  why: string | null;
  minutes: number;
  workout: Workout;
  /** Filled in when the chat is loaded: what became of it, if it was started. */
  workout_status: Workout["status"] | null;
}

/** `exercise_id` is the exercise the row has now. */
type Target = { row_id: string; exercise_id: string };
export type SuggestedChange =
  | ({ action: "swap"; row: ExerciseRow } & Target)
  | { action: "add"; row: ExerciseRow }
  | ({ action: "skip" } & Target)
  | ({ action: "adjust"; patch: Partial<Plan & { target_weight_kg: number }> } & Target);

export interface ChangeCard {
  kind: "change";
  id: string;
  workout_id: string;
  why: string;
  changes: SuggestedChange[];
  state: "open" | "applied" | "dismissed";
}

export type NoteKind =
  | "instruction"
  | "goal"
  | "like"
  | "dislike"
  | "equipment"
  | "schedule"
  | "limitation"
  | "other";

export interface Note {
  id: string;
  kind: NoteKind;
  text: string;
  source: "stated" | "inferred";
  created_at: string;
  updated_at: string;
}

export interface MemoryCard {
  kind: "memory";
  id: string;
  action: "saved" | "changed" | "forgotten";
  note: Note;
}

export type Card = WorkoutCard | ChangeCard | MemoryCard;

export type ErrorCode = "signed_out" | "usage_limit" | "billing" | "unavailable" | "locked_down";

export interface TrainerError {
  code: ErrorCode;
  message: string;
  resets_at: number | null;
}

export interface Message {
  id: string;
  role: "user" | "trainer";
  /** "sending" and "unsent" exist only on the phone. */
  status: "streaming" | "complete" | "stopped" | "failed" | "sending" | "unsent";
  blocks: Block[];
  error: TrainerError | null;
}

export type RunEvent =
  | { type: "text"; text: string; new_block?: boolean }
  | { type: "tool"; id: string; name?: string; status: ToolStatus }
  | { type: "card"; card: Card }
  | { type: "notice"; code: "usage_warning" | "paid_usage"; resets_at: number | null }
  | { type: "end"; message: Message | null };

export interface ChatSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  run_id: string | null;
}

export interface ClaudeStatus {
  state: "ready" | "signed_out" | "wrong_login" | "usage_limit" | "unavailable";
  auth_mode: "subscription" | "api_key" | "fake";
  login_expires_at: string | null;
  resets_at: number | null;
  ignored_env: string[];
}

export interface Settings {
  model: string;
  models: { id: string; name: string }[];
}

/** `status` is 0 when the server couldn't be reached at all. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 30_000;

let onSignedOut = () => {};

export function whenSignedOut(callback: () => void) {
  onSignedOut = callback;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      // With bad reception a request can hang for minutes, and nothing after it would be sent.
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check Tailscale and your connection.");
  }
  if (response.status === 401) onSignedOut();
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof data?.detail === "string" ? data.detail : "Something went wrong.";
    throw new ApiError(response.status, detail);
  }
  return data as T;
}

/** Add one live event to a message. The server's `apply_event` does the same. */
export function applyEvent(blocks: Block[], event: RunEvent): Block[] {
  const last = blocks[blocks.length - 1];
  if (event.type === "text") {
    if (last?.type === "text" && !event.new_block) {
      return [...blocks.slice(0, -1), { ...last, text: last.text + event.text }];
    }
    return [...blocks, { type: "text", text: event.text }];
  }
  if (event.type === "tool") {
    if (blocks.some((b) => b.type === "tool" && b.id === event.id)) {
      return blocks.map((b) =>
        b.type === "tool" && b.id === event.id ? { ...b, status: event.status } : b,
      );
    }
    return [...blocks, { type: "tool", id: event.id, name: event.name ?? "", status: event.status }];
  }
  if (event.type === "card") return [...blocks, { type: "card", card: event.card }];
  return blocks;
}

/** "at 18:40", or "on Friday 1 Jan, 18:40" when it isn't today. */
export function formatReset(seconds: number): string {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return `at ${time}`;
  return `on ${date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })}, ${time}`;
}
