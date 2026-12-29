/** Beeps and keeping the screen on. Both are extras: nothing depends on them working. */

let audio: AudioContext | null = null;

/** iPhones only allow sound that starts from a tap, so call this from tap handlers. */
export function unlockSound() {
  try {
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "transient"; // play over music instead of stopping it
    audio ??= new AudioContext();
    if (audio.state !== "running") void audio.resume();
  } catch {
    // No sound on this device.
  }
}

export function beep(kind: "tick" | "go" | "done") {
  navigator.vibrate?.(kind === "tick" ? 40 : 250);
  if (audio?.state !== "running") return;
  const [pitch, length] = { tick: [660, 0.12], go: [990, 0.45], done: [495, 0.45] }[kind];
  const at = audio.currentTime;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  tone.frequency.value = pitch!;
  volume.gain.setValueAtTime(0.5, at);
  volume.gain.exponentialRampToValueAtTime(0.001, at + length!);
  tone.connect(volume).connect(audio.destination);
  tone.start(at);
  tone.stop(at + length!);
}

let lock: WakeLockSentinel | null = null;
let wanted = false;

export async function keepScreenOn(on: boolean) {
  wanted = on;
  try {
    if (!on) {
      await lock?.release();
      lock = null;
    } else if ((!lock || lock.released) && document.visibilityState === "visible") {
      lock = (await navigator.wakeLock?.request("screen")) ?? null;
      if (!wanted) await lock?.release();
    }
  } catch {
    // Low battery mode or an old browser: the screen just dims as usual.
  }
}
