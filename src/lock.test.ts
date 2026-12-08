import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LockStatus } from "../shared/types";
import { applyStatus, endSessionLater, idleExpired, idleMinutes, isLocked, isLockShortcut, lockedByServer, lockEnabled, lockHere, markActive, unlockedHere } from "./lock";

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

const status = (over: Partial<LockStatus> = {}): LockStatus => ({
  enabled: true, unlocked: true, idle_minutes: 15, retry_after: null, ...over,
});

const key = (over: Partial<KeyboardEvent>) =>
  ({ code: "KeyL", key: "l", altKey: true, shiftKey: false, metaKey: false, ctrlKey: true, ...over }) as KeyboardEvent;

beforeEach(() => vi.stubGlobal("localStorage", storage()));
afterEach(() => vi.unstubAllGlobals());

describe("lock state", () => {
  it("ends the session after the delay, unless the passcode was typed in the meantime", () => {
    vi.useFakeTimers();
    try {
      applyStatus(status());
      const end = vi.fn();

      lockHere();
      endSessionLater(end, 500);
      vi.advanceTimersByTime(499);
      expect(end).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(end).toHaveBeenCalledTimes(1);

      // Unlocked within the delay: the session is the new one, so it stays.
      lockHere();
      endSessionLater(end, 500);
      unlockedHere(status());
      vi.advanceTimersByTime(500);
      expect(end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("won't lock without a passcode to unlock with", () => {
    expect(lockHere()).toBe(false);
    expect(isLocked()).toBe(false);
  });

  it("locks when the Worker says this device isn't unlocked", () => {
    applyStatus(status({ unlocked: false }));
    expect(isLocked()).toBe(true);
    expect(idleMinutes()).toBe(15);
  });

  it("stays locked when locked offline, even if the Worker still has it unlocked", () => {
    applyStatus(status());
    expect(lockHere()).toBe(true);
    applyStatus(status());
    expect(isLocked()).toBe(true);
    unlockedHere(status());
    expect(isLocked()).toBe(false);
  });

  it("opens when the passcode has been cleared from the Cloudflare account", () => {
    applyStatus(status());
    lockHere();
    applyStatus(status({ enabled: false, unlocked: true, idle_minutes: 0 }));
    expect(isLocked()).toBe(false);
    expect(lockEnabled()).toBe(false);
  });

  it("locks when the Worker refuses a request", () => {
    lockedByServer();
    expect(isLocked()).toBe(true);
  });
});

describe("auto-lock", () => {
  it("expires only after the chosen time without use", () => {
    applyStatus(status({ idle_minutes: 5 }));
    markActive(1_000_000);
    expect(idleExpired(1_000_000 + 4 * 60_000)).toBe(false);
    expect(idleExpired(1_000_000 + 5 * 60_000)).toBe(true);
  });

  it("never expires when set to lock by hand", () => {
    applyStatus(status({ idle_minutes: 0 }));
    markActive(1);
    expect(idleExpired(1 + 10 * 3_600_000)).toBe(false);
  });
});

describe("lock shortcut", () => {
  it("is Ctrl+Alt+L, or ⌘⌥L where Option changes the key", () => {
    expect(isLockShortcut(key({}))).toBe(true);
    expect(isLockShortcut(key({ ctrlKey: false, metaKey: true, key: "¬" }))).toBe(true);
    expect(isLockShortcut(key({ shiftKey: true }))).toBe(false);
    expect(isLockShortcut(key({ altKey: false }))).toBe(false);
  });
});
