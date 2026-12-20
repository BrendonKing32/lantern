import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LockStatus } from "../shared/types";
import { applyStatus, endSessionLater, endSessionNow, idleExpired, idleMinutes, isLocked, isLockShortcut, lockedByServer, lockEnabled, lockHere, markActive, pinLock, unlockedHere, unlockWith } from "./lock";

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
  enabled: true, unlocked: true, idle_minutes: 15, pin: false, retry_after: null, ...over,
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

  it("sends a session end still waiting out its delay before an unlock, and waits for it", async () => {
    vi.useFakeTimers();
    try {
      applyStatus(status());
      const order: string[] = [];
      let finish!: () => void;
      const end = vi.fn(() => new Promise<void>((resolve) => {
        order.push("end sent");
        finish = () => { order.push("end landed"); resolve(); };
      }));

      lockHere();
      endSessionLater(end, 500);
      const unlocked = unlockWith(async () => {
        order.push("unlock sent");
        unlockedHere(status());
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toEqual(["end sent"]);
      finish();
      await unlocked;
      expect(order).toEqual(["end sent", "end landed", "unlock sent"]);

      // The delay passing later doesn't end the session a second time.
      await vi.advanceTimersByTimeAsync(500);
      expect(end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a session end already sent before an unlock, even one that fails", async () => {
    applyStatus(status());
    lockHere();
    let fail!: () => void;
    endSessionNow(() => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error("offline")); }));
    const attempt = vi.fn(async () => unlockedHere(status()));
    const unlocked = unlockWith(attempt);
    await Promise.resolve();
    expect(attempt).not.toHaveBeenCalled();
    fail();
    await unlocked;
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("holds a session end asked for during an unlock, and skips it once the passcode is taken", async () => {
    applyStatus(status());
    lockHere();
    const end = vi.fn();
    let answer!: (ok: boolean) => void;
    const unlocked = unlockWith(async () => {
      if (await new Promise<boolean>((resolve) => { answer = resolve; })) unlockedHere(status());
    });
    await Promise.resolve();
    // A status check that answered while the passcode was being checked.
    endSessionNow(end);
    expect(end).not.toHaveBeenCalled();
    answer(true);
    await unlocked;
    await Promise.resolve();
    expect(end).not.toHaveBeenCalled();
    expect(isLocked()).toBe(false);
  });

  it("sends a held session end once a wrong passcode leaves Lantern locked", async () => {
    applyStatus(status());
    lockHere();
    const end = vi.fn();
    let answer!: (ok: boolean) => void;
    const unlocked = unlockWith(async () => {
      if (await new Promise<boolean>((resolve) => { answer = resolve; })) unlockedHere(status());
    });
    await Promise.resolve();
    endSessionNow(end);
    answer(false);
    await unlocked;
    await Promise.resolve();
    expect(end).toHaveBeenCalledTimes(1);
    expect(isLocked()).toBe(true);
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

  it("remembers a number PIN, so the keypad shows offline too, and forgets it with the passcode", () => {
    applyStatus(status({ pin: true }));
    expect(pinLock()).toBe(true);
    lockHere();
    expect(pinLock()).toBe(true);
    applyStatus(status({ pin: false }));
    expect(pinLock()).toBe(false);
    applyStatus(status({ pin: true }));
    applyStatus(status({ enabled: false, unlocked: true, idle_minutes: 0, pin: false }));
    expect(pinLock()).toBe(false);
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
