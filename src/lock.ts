/**
 * The lock screen's state on this device. The Worker enforces the lock (see
 * worker/handlers/lock.ts); this keeps what the app needs to cover itself at
 * once, in every tab and offline: whether a passcode is set, the auto-lock
 * time, whether this device is locked, and when it was last used.
 */
import type { LockStatus } from "../shared/types";
import { isIdleChoice } from "../shared/lock";

export { IDLE_CHOICES, MIN_PASSCODE } from "../shared/lock";

const ENABLED_KEY = "lantern:lock:enabled";
const LOCKED_KEY = "lantern:lock:locked";
const IDLE_KEY = "lantern:lock:idle";
const ACTIVE_KEY = "lantern:lock:active";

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

/** Whether a passcode is set, as last heard from the Worker. */
export function lockEnabled(): boolean {
  return read(ENABLED_KEY) === "1";
}

/** Whether this device shows the lock screen. */
export function isLocked(): boolean {
  return read(LOCKED_KEY) === "1" && lockEnabled();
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
  if (!s.enabled) write(LOCKED_KEY, null);
  else if (!s.unlocked) write(LOCKED_KEY, "1");
  notify();
}

/** Covers Lantern in every tab on this device. False when there's no passcode to unlock with. */
export function lockHere(): boolean {
  if (!lockEnabled()) return false;
  write(LOCKED_KEY, "1");
  notify();
  return true;
}

/** The Worker refused a request because this device is locked. */
export function lockedByServer(): void {
  write(ENABLED_KEY, "1");
  write(LOCKED_KEY, "1");
  notify();
}

/**
 * Ends this device's session on the Worker after `delayMs`, giving an open chapter time to send
 * its last save. Skipped if the device was unlocked in the meantime: the session then is a new
 * one, which the passcode just opened, and ending it would lock the writer out again.
 */
export function endSessionLater(end: () => void, delayMs: number): void {
  setTimeout(() => {
    if (isLocked()) end();
  }, delayMs);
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
