export type Interval = "focus" | "shortBreak" | "longBreak";
export type Durations = Record<Interval, number>;
export type Timer = {
  interval: Interval;
  completed: number;
  remaining: number;
  deadline: number | null;
  finished: boolean;
  started: boolean;
};

export const DEFAULT_DURATIONS: Durations = { focus: 25, shortBreak: 5, longBreak: 15 };
export const INTERVAL_LABELS: Record<Interval, string> = {
  focus: "Focus",
  shortBreak: "Short break",
  longBreak: "Long break",
};

export function newTimer(durations: Durations): Timer {
  return { interval: "focus", completed: 0, remaining: durations.focus * 60_000, deadline: null, finished: false, started: false };
}

export function remainingAt(timer: Timer, now: number): number {
  return timer.deadline === null ? timer.remaining : Math.max(0, timer.deadline - now);
}

export function finishIfDue(timer: Timer, now: number): Timer {
  if (timer.deadline === null || timer.deadline > now) return timer;
  return {
    ...timer,
    remaining: 0,
    deadline: null,
    finished: true,
    completed: timer.completed + (timer.interval === "focus" ? 1 : 0),
  };
}

export function nextTimer(timer: Timer, durations: Durations): Timer {
  const interval: Interval = timer.interval === "focus"
    ? (timer.completed % 4 === 0 ? "longBreak" : "shortBreak")
    : "focus";
  return { interval, completed: timer.completed, remaining: durations[interval] * 60_000, deadline: null, finished: false, started: false };
}

/** Durations can change between intervals, but not while one is running or paused. */
export function canChangeDurations(timer: Timer): boolean {
  return !timer.started || timer.finished;
}

/**
 * New durations apply from the next interval. An interval that hasn't started yet takes its new
 * length now; the focus sessions completed so far are kept.
 */
export function withDurations(timer: Timer, durations: Durations): Timer {
  if (timer.started || timer.finished) return timer;
  return { ...timer, remaining: durations[timer.interval] * 60_000, deadline: null };
}

/** Ctrl+Alt+O (⌘⌥O on a Mac) opens or closes the timer, alongside Lantern's other Ctrl+Alt shortcuts. */
export function isPomodoroShortcut(e: Pick<KeyboardEvent, "code" | "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey">): boolean {
  // On a Mac, Option changes e.key (⌥O types “ø”), so match the physical key too.
  const isO = e.code === "KeyO" || e.key.toLowerCase() === "o";
  return isO && e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey);
}

export function displayTime(milliseconds: number): string {
  const seconds = Math.ceil(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function readDurations(): Durations {
  try {
    const saved = JSON.parse(localStorage.getItem("lantern:pomodoro:durations") ?? "null");
    const valid = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 120;
    if (saved && valid(saved.focus) && valid(saved.shortBreak) && valid(saved.longBreak)) return saved;
  } catch { /* Use the defaults if storage is unavailable or invalid. */ }
  return DEFAULT_DURATIONS;
}

export function readTimer(durations: Durations): Timer {
  try {
    const timer = JSON.parse(sessionStorage.getItem("lantern:pomodoro:timer") ?? "null");
    if (timer && ["focus", "shortBreak", "longBreak"].includes(timer.interval) &&
      Number.isSafeInteger(timer.completed) && timer.completed >= 0 &&
      typeof timer.remaining === "number" && Number.isFinite(timer.remaining) && timer.remaining >= 0 &&
      (timer.deadline === null || (typeof timer.deadline === "number" && Number.isFinite(timer.deadline))) &&
      typeof timer.finished === "boolean" && typeof timer.started === "boolean") return finishIfDue(timer, Date.now());
  } catch { /* Start fresh if storage is unavailable or invalid. */ }
  return newTimer(durations);
}
