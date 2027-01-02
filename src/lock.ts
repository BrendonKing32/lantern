/**
 * The lock screen's state on this device. The Worker enforces the lock (see
 * worker/handlers/lock.ts); this keeps what the app needs to cover itself at
 * once, in every tab and offline: whether a passcode is set, the auto-lock
 * time, whether the passcode is a number PIN, whether this device is locked, and when it
 * was last used.
 */
import type { LockStatus } from "../shared/types";
import { isIdleChoice } from "../shared/lock";

export { IDLE_CHOICES, isPin, MIN_PASSCODE, MIN_PIN } from "../shared/lock";

const ENABLED_KEY = "lantern:lock:enabled";
const LOCKED_KEY = "lantern:lock:locked";
const IDLE_KEY = "lantern:lock:idle";
const ACTIVE_KEY = "lantern:lock:active";
const PIN_KEY = "lantern:lock:pin";
/** The copy of My words kept for the prose lens offline (lensWords.ts). It goes when this device locks. */
export const LENS_WORDS_KEY = "lantern-lens-words";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The Worker still refuses a locked device; only the cover is missing.
  }
}

function lockDevice(): void {
  write(LOCKED_KEY, "1");
  write(LENS_WORDS_KEY, null);
}

/** Whether a passcode is set, as last heard from the Worker. */
export function lockEnabled(): boolean {
  return read(ENABLED_KEY) === "1";
}

/** Whether this device shows the lock screen. */
export function isLocked(): boolean {
  return read(LOCKED_KEY) === "1" && lockEnabled();
}

/** Whether the passcode is a number PIN, so the lock screen shows a keypad, offline too. */
export function pinLock(): boolean {
  return read(PIN_KEY) === "1" && lockEnabled();
}

/** Minutes without use before Lantern locks itself; 0 is never. */
export function idleMinutes(): number {
  const n = Number(read(IDLE_KEY));
  return isIdleChoice(n) ? n : 0;
}

/**
 * Takes in what the Worker says. A device locked here stays locked even if the
 * Worker still has it unlocked (it was locked offline), until the passcode is typed.
 */
export function applyStatus(s: LockStatus): void {
  write(ENABLED_KEY, s.enabled ? "1" : null);
  write(IDLE_KEY, s.enabled ? String(s.idle_minutes) : null);
  write(PIN_KEY, s.enabled && s.pin ? "1" : null);
  if (!s.enabled) write(LOCKED_KEY, null);
  else if (!s.unlocked) lockDevice();
  notify();
}

/** Covers Lantern in every tab on this device. False when there's no passcode to unlock with. */
export function lockHere(): boolean {
  if (!lockEnabled()) return false;
  lockDevice();
  notify();
  return true;
}

/** The Worker refused a request because this device is locked. */
export function lockedByServer(): void {
  write(ENABLED_KEY, "1");
  lockDevice();
  notify();
}

type EndSession = () => Promise<unknown> | void;

// Ending a session clears its cookie. If that response lands after an unlock, it clears the
// new session's cookie instead and locks the writer out again, so the two never overlap.
let pendingEnd: { timer: ReturnType<typeof setTimeout>; end: EndSession } | null = null;
const endsInFlight = new Set<Promise<void>>();
let unlocking: Promise<void> | null = null;

/**
 * Ends this device's session on the Worker now. While a passcode is being checked, it waits for
 * the answer and is skipped if the passcode unlocked Lantern: the session then is the new one.
 */
export function endSessionNow(end: EndSession): void {
  if (unlocking) {
    void unlocking.then(() => {
      if (isLocked()) endSessionNow(end);
    });
    return;
  }
  const done = (async () => {
    try {
      await end();
    } catch {
      // Offline or refused: the next status check ends it.
    }
  })();
  endsInFlight.add(done);
  void done.then(() => endsInFlight.delete(done));
}

/**
 * Ends this device's session on the Worker after `delayMs`, giving an open chapter time to send
 * its last save. Skipped if the device was unlocked in the meantime: the session then is a new
 * one, which the passcode just opened, and ending it would lock the writer out again.
 */
export function endSessionLater(end: EndSession, delayMs: number): void {
  if (pendingEnd) clearTimeout(pendingEnd.timer);
  const timer = setTimeout(() => {
    pendingEnd = null;
    if (isLocked()) endSessionNow(end);
  }, delayMs);
  pendingEnd = { timer, end };
}

/**
 * Checks a passcode with no session end overlapping it. A session end still waiting out its
 * delay is sent first, every one already sent lands first, and any asked for meanwhile waits.
 * `attempt` must call unlockedHere itself when it succeeds, so those that waited are skipped.
 */
export async function unlockWith<T>(attempt: () => Promise<T>): Promise<T> {
  if (pendingEnd) {
    const { timer, end } = pendingEnd;
    pendingEnd = null;
    clearTimeout(timer);
    if (isLocked()) endSessionNow(end);
  }
  let release!: () => void;
  unlocking = new Promise<void>((resolve) => { release = resolve; });
  try {
    await Promise.all([...endsInFlight]);
    return await attempt();
  } finally {
    unlocking = null;
    release();
  }
}

/** The Worker took the passcode. */
export function unlockedHere(s: LockStatus): void {
  write(LOCKED_KEY, null);
  markActive();
  applyStatus(s);
}

/** Records use now; shared across tabs so writing in one keeps the others open. */
export function markActive(now = Date.now()): void {
  write(ACTIVE_KEY, String(now));
}

/** Whether Lantern has gone unused for longer than the auto-lock time. */
export function idleExpired(now = Date.now()): boolean {
  const minutes = idleMinutes();
  if (!minutes || !lockEnabled()) return false;
  const last = Number(read(ACTIVE_KEY));
  if (!Number.isFinite(last) || last <= 0) return false;
  return now - last >= minutes * 60_000;
}

/** Ctrl+Alt+L (⌘⌥L on a Mac), alongside Lantern's other Ctrl+Alt shortcuts. */
export function isLockShortcut(e: Pick<KeyboardEvent, "code" | "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey">): boolean {
  // On a Mac, Option changes e.key (⌥L types “¬”), so match the physical key too.
  const isL = e.code === "KeyL" || e.key.toLowerCase() === "l";
  return isL && e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey);
}

// Changes in this tab notify directly; other tabs hear about them through the storage event.
const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version++;
  for (const l of listeners) l();
}

export const lockState = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith("lantern:lock:")) {
        version++;
        listener();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  },
  /** Changes whenever the lock's settings or state might have. */
  version: () => version,
};

/** Asks the lock screen to lock now, or to open its settings when no passcode is set. */
export function requestLock(): void {
  window.dispatchEvent(new Event("lantern:lock"));
}

/** Opens **Lock settings**. */
export function openLockSettings(): void {
  window.dispatchEvent(new Event("lantern:lock-settings"));
}
