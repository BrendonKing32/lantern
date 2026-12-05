import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkPasscode, clearPasscode, hasPasscode, idleExpired, isLocked, isLockShortcut, lock, markActive, requestReset,
  resetRequested, setIdleMinutes, setPasscode, unlock,
} from "./lock";

function storage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() { return data.size; },
  };
}

const key = (over: Partial<KeyboardEvent>) =>
  ({ code: "KeyL", key: "l", altKey: true, shiftKey: false, metaKey: false, ctrlKey: true, ...over }) as KeyboardEvent;

beforeEach(() => vi.stubGlobal("localStorage", storage()));
afterEach(() => vi.unstubAllGlobals());

describe("lock passcode", () => {
  it("keeps only a salted hash and checks against it", async () => {
    expect(await setPasscode("lamp oil")).toBe(true);
    expect(localStorage.getItem("lantern:lock:passcode")).not.toContain("lamp oil");
    expect(await checkPasscode("lamp oil")).toBe(true);
    expect(await checkPasscode("lamp")).toBe(false);
  });

  it("won't lock without a passcode to unlock with", () => {
    expect(lock()).toBe(false);
    expect(isLocked()).toBe(false);
  });

  it("stays locked on a wrong passcode and opens on the right one", async () => {
    await setPasscode("1234");
    expect(lock()).toBe(true);
    expect(isLocked()).toBe(true);
    expect(await unlock("4321")).toBe(false);
    expect(isLocked()).toBe(true);
    expect(await unlock("1234")).toBe(true);
    expect(isLocked()).toBe(false);
  });

  it("drops a pending reset once the writer unlocks with the passcode", async () => {
    await setPasscode("1234");
    lock();
    requestReset();
    await unlock("1234");
    expect(resetRequested()).toBe(false);
  });

  it("unlocks when the passcode is cleared, as after signing in again", async () => {
    await setPasscode("1234");
    lock();
    clearPasscode();
    expect(hasPasscode()).toBe(false);
    expect(isLocked()).toBe(false);
  });

  it("says so when the browser won't keep the passcode", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} });
    expect(await setPasscode("1234")).toBe(false);
    expect(lock()).toBe(false);
  });
});

describe("auto-lock", () => {
  it("expires after the chosen minutes without use", async () => {
    await setPasscode("1234");
    setIdleMinutes(5);
    markActive(1_000);
    expect(idleExpired(1_000 + 4 * 60_000)).toBe(false);
    expect(idleExpired(1_000 + 5 * 60_000)).toBe(true);
  });

  it("never expires when turned off or with no passcode", async () => {
    markActive(1_000);
    setIdleMinutes(5);
    expect(idleExpired(1_000 + 60 * 60_000)).toBe(false);
    await setPasscode("1234");
    setIdleMinutes(0);
    expect(idleExpired(1_000 + 60 * 60_000)).toBe(false);
  });
});

describe("lock shortcut", () => {
  it("is Ctrl+Alt+L, or ⌘⌥L where Option changes the typed letter", () => {
    expect(isLockShortcut(key({}))).toBe(true);
    expect(isLockShortcut(key({ ctrlKey: false, metaKey: true, key: "¬" }))).toBe(true);
  });

  it("leaves Ctrl+L (address bar) and Ctrl+Shift+Alt+L alone", () => {
    expect(isLockShortcut(key({ altKey: false }))).toBe(false);
    expect(isLockShortcut(key({ shiftKey: true }))).toBe(false);
  });
});
