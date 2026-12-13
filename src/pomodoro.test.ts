import { afterEach, describe, expect, it, vi } from "vitest";
import { canChangeDurations, DEFAULT_DURATIONS, displayTime, finishIfDue, isPomodoroShortcut, newTimer, nextTimer, readDurations, readTimer, remainingAt, withDurations } from "./pomodoro";

describe("pomodoro timer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("opens with Ctrl+Alt+O, or ⌘⌥O on a Mac where Option changes the key", () => {
    const key = (over: Partial<KeyboardEvent>) =>
      ({ code: "KeyO", key: "o", altKey: true, shiftKey: false, metaKey: false, ctrlKey: true, ...over }) as KeyboardEvent;
    expect(isPomodoroShortcut(key({}))).toBe(true);
    expect(isPomodoroShortcut(key({ ctrlKey: false, metaKey: true, key: "ø" }))).toBe(true);
    expect(isPomodoroShortcut(key({ altKey: false }))).toBe(false);
    expect(isPomodoroShortcut(key({ shiftKey: true }))).toBe(false);
    expect(isPomodoroShortcut(key({ ctrlKey: false }))).toBe(false);
    expect(isPomodoroShortcut(key({ code: "KeyP", key: "p" }))).toBe(false);
  });

  it("uses a deadline so delayed ticks finish once, not one tick at a time", () => {
    const timer = { ...newTimer(DEFAULT_DURATIONS), deadline: 100_000 };
    expect(remainingAt(timer, 40_001)).toBe(59_999);
    expect(displayTime(remainingAt(timer, 40_001))).toBe("1:00");
    const finished = finishIfDue(timer, 120_000);
    expect(finished).toMatchObject({ remaining: 0, deadline: null, finished: true, completed: 1 });
    expect(finishIfDue(finished, 130_000)).toEqual(finished);
  });

  it("waits for the next interval and offers a long break after every fourth focus session", () => {
    let timer = newTimer(DEFAULT_DURATIONS);
    for (let count = 1; count <= 8; count++) {
      timer = finishIfDue({ ...timer, deadline: 1 }, 1);
      expect(timer.completed).toBe(count);
      timer = nextTimer(timer, DEFAULT_DURATIONS);
      expect(timer).toMatchObject({
        interval: count % 4 === 0 ? "longBreak" : "shortBreak",
        remaining: (count % 4 === 0 ? 15 : 5) * 60_000,
        deadline: null,
        finished: false,
      });
      timer = finishIfDue({ ...timer, deadline: 1 }, 1);
      expect(timer.completed).toBe(count);
      timer = nextTimer(timer, DEFAULT_DURATIONS);
      expect(timer).toMatchObject({ interval: "focus", remaining: 25 * 60_000, deadline: null });
    }
  });

  it("applies new durations from the next interval and keeps the sessions completed", () => {
    let timer = finishIfDue({ ...newTimer(DEFAULT_DURATIONS), started: true, deadline: 1 }, 1);
    expect(canChangeDurations(timer)).toBe(true);
    const longer = { ...DEFAULT_DURATIONS, shortBreak: 10 };
    timer = withDurations(timer, longer);
    expect(timer).toMatchObject({ finished: true, completed: 1 });
    timer = nextTimer(timer, longer);
    expect(timer).toMatchObject({ interval: "shortBreak", remaining: 10 * 60_000, completed: 1 });

    // Not started yet: the new length applies to this interval straight away.
    timer = withDurations(timer, { ...longer, shortBreak: 7 });
    expect(timer).toMatchObject({ interval: "shortBreak", remaining: 7 * 60_000, completed: 1 });

    // Running or paused: locked until the interval ends.
    const running = { ...timer, started: true, deadline: 5_000 };
    expect(canChangeDurations(running)).toBe(false);
    expect(withDurations(running, DEFAULT_DURATIONS)).toBe(running);
    const paused = { ...running, deadline: null, remaining: 3_000 };
    expect(canChangeDurations(paused)).toBe(false);
    expect(withDurations(paused, DEFAULT_DURATIONS)).toBe(paused);
  });

  it("restores a running timer after reload and handles unavailable or invalid storage", () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify({ ...newTimer(DEFAULT_DURATIONS), deadline: 10_000 }) });
    expect(readTimer(DEFAULT_DURATIONS)).toMatchObject({ finished: true, completed: 1 });
    vi.stubGlobal("localStorage", { getItem: () => '{"focus":0,"shortBreak":5,"longBreak":15}' });
    expect(readDurations()).toEqual(DEFAULT_DURATIONS);
    vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("unavailable"); } });
    expect(readTimer(DEFAULT_DURATIONS)).toEqual(newTimer(DEFAULT_DURATIONS));
  });
});
