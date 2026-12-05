/**
 * The lock screen: covers Lantern on this device until the writer types the
 * passcode they set here. It isn't a sign-out (Cloudflare Access still holds
 * the session) and it works offline. The passcode only ever lives on this
 * device, as a salted PBKDF2 hash.
 */

const PASSCODE_KEY = "lantern:lock:passcode";
const LOCKED_KEY = "lantern:lock:locked";
const IDLE_KEY = "lantern:lock:idle";
const ACTIVE_KEY = "lantern:lock:active";
const RESET_KEY = "lantern:lock:reset";

const ITERATIONS = 310_000;
export const MIN_PASSCODE = 4;
/** Auto-lock choices in minutes; 0 means never. */
export const IDLE_CHOICES = [0, 5, 15, 30, 60] as const;

interface StoredPasscode {
  salt: string;
  hash: string;
  iterations: number;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(passcode: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return new Uint8Array(bits);
}

function storedPasscode(): StoredPasscode | null {
  const raw = read(PASSCODE_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<StoredPasscode>;
    if (typeof p.salt !== "string" || typeof p.hash !== "string" || typeof p.iterations !== "number") return null;
    return { salt: p.salt, hash: p.hash, iterations: p.iterations };
  } catch {
    return null;
  }
}

/** Whether a passcode is set on this device. */
export function hasPasscode(): boolean {
  return storedPasscode() !== null;
}

/** Sets (or replaces) the passcode. False if this browser won't keep it. */
export async function setPasscode(passcode: string): Promise<boolean> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(passcode, salt, ITERATIONS);
  const ok = write(PASSCODE_KEY, JSON.stringify({ salt: toBase64(salt), hash: toBase64(hash), iterations: ITERATIONS }));
  notify();
  return ok;
}

export async function checkPasscode(passcode: string): Promise<boolean> {
  const stored = storedPasscode();
  if (!stored) return false;
  const hash = await derive(passcode, fromBase64(stored.salt), stored.iterations);
  const expected = fromBase64(stored.hash);
  if (hash.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash[i] ^ expected[i];
  return diff === 0;
}

/** Removes the passcode, which also turns the lock (and auto-lock) off. */
export function clearPasscode(): void {
  write(PASSCODE_KEY, null);
  write(LOCKED_KEY, null);
  write(RESET_KEY, null);
  notify();
}

/** Locked only while a passcode exists, so a lost passcode can't strand the writer by itself. */
export function isLocked(): boolean {
  return read(LOCKED_KEY) === "1" && hasPasscode();
}

/** Locks every Lantern tab on this device. False when there's no passcode to unlock with. */
export function lock(): boolean {
  if (!hasPasscode()) return false;
  write(LOCKED_KEY, "1");
  notify();
  return true;
}

/** Unlocks with the passcode. True when it was right. */
export async function unlock(passcode: string): Promise<boolean> {
  if (!(await checkPasscode(passcode))) return false;
  write(LOCKED_KEY, null);
  write(RESET_KEY, null);
  markActive();
  notify();
  return true;
}

/** Minutes without use before Lantern locks itself; 0 is never. */
export function idleMinutes(): number {
  const n = Number(read(IDLE_KEY));
  return (IDLE_CHOICES as readonly number[]).includes(n) ? n : 0;
}

export function setIdleMinutes(minutes: number): void {
  write(IDLE_KEY, String(minutes));
  notify();
}

/** Records use now; shared across tabs so writing in one keeps the others open. */
export function markActive(now = Date.now()): void {
  write(ACTIVE_KEY, String(now));
}

/** Whether Lantern has gone unused for longer than the auto-lock time. */
export function idleExpired(now = Date.now()): boolean {
  const minutes = idleMinutes();
  if (!minutes || !hasPasscode()) return false;
  const last = Number(read(ACTIVE_KEY));
  if (!Number.isFinite(last) || last <= 0) return false;
  return now - last >= minutes * 60_000;
}

/** Forgotten passcode: remember to clear it once the writer has signed in to Cloudflare Access again. */
export function requestReset(): void {
  write(RESET_KEY, "1");
}

export function resetRequested(): boolean {
  return read(RESET_KEY) === "1";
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
