import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DURATIONS, displayTime, finishIfDue, newTimer, nextTimer, readDurations, readTimer, remainingAt } from "./pomodoro";

describe("pomodoro timer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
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
