/**
 * Changes waiting to be saved on the server.
 *
 * Every change is a whole row with an id made on the phone, stored before it is
 * sent and removed only after the server confirms it. Sending one twice is
 * harmless, so a lost connection can't lose or double a set.
 */
import { api, ApiError } from "./api";

const PREFIX = "buffed.outbox.";
const BATCH = 200;
const MAX_WAIT_MS = 60_000;

export interface Change {
  type: "workout" | "exercise" | "set";
  row: object;
}

let sending: Promise<void> | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let wait = 2000;
let lastKey = 0;
let onChange = () => {};
let onRejected: (reasons: string[]) => void = () => {};

export function watchOutbox(changed: () => void, rejected: (reasons: string[]) => void) {
  onChange = changed;
  onRejected = rejected;
}

function keys(): string[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(PREFIX))
    .sort();
}

export const pending = () => keys().length;

/** Throws when the phone's storage is full. */
export function push(change: Change) {
  // Keys sort by time, and two changes in the same millisecond keep their order.
  lastKey = Math.max(Date.now() * 1000, lastKey + 1);
  localStorage.setItem(`${PREFIX}${String(lastKey).padStart(17, "0")}`, JSON.stringify(change));
  onChange();
  void flush();
}

/** Send everything that is waiting. Resolves when done or when it has to try later. */
export function flush(): Promise<void> {
  clearTimeout(retry);
  sending ??= send().then((sent) => {
    sending = null;
    onChange();
    if (sent && pending()) void flush(); // something was added at the last moment
  });
  return sending;
}

async function send(): Promise<boolean> {
  await Promise.resolve(); // changes made together go out together
  try {
    for (let batch = keys().slice(0, BATCH); batch.length; batch = keys().slice(0, BATCH)) {
      const changes = batch.map((key) => JSON.parse(localStorage.getItem(key)!));
      const { rejected } = await api<{ rejected: { reason: string }[] }>("POST", "/sync", {
        changes,
      });
      for (const key of batch) localStorage.removeItem(key);
      wait = 2000;
      onChange();
      if (rejected.length) onRejected(rejected.map((r) => r.reason));
    }
    return true;
  } catch (error) {
    // Signed out: everything stays here and goes out after the next login.
    if (error instanceof ApiError && error.status === 401) return false;
    retry = setTimeout(() => void flush(), wait);
    wait = Math.min(wait * 2, MAX_WAIT_MS);
    return false;
  }
}
