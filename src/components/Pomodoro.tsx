import { useEffect, useState } from "react";
import {
  canChangeDurations, displayTime, finishIfDue, INTERVAL_LABELS, isPomodoroShortcut, newTimer, nextTimer, readDurations, readTimer, remainingAt,
  withDurations,
  type Durations, type Interval,
} from "../pomodoro";

export function Pomodoro({ open, beside = false, onOpen, onClose }: {
  open: boolean;
  /** History is open: sit beside it rather than under it. */
  beside?: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const [durations, setDurations] = useState(readDurations);
  const [timer, setTimer] = useState(() => readTimer(durations));
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    try { localStorage.setItem("lantern:pomodoro:durations", JSON.stringify(durations)); } catch { /* This session still works. */ }
  }, [durations]);
  useEffect(() => {
    try { sessionStorage.setItem("lantern:pomodoro:timer", JSON.stringify(timer)); } catch { /* This session still works. */ }
  }, [timer]);
  useEffect(() => {
    if (timer.deadline === null) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      setTimer((current) => finishIfDue(current, time));
    };
    tick();
    const id = window.setInterval(tick, 250);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [timer.deadline]);

  // Ctrl+Alt+O opens or closes the panel from anywhere in the novel, the editor included.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!isPomodoroShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (open) onClose();
      else onOpen();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open, onOpen, onClose]);

  // Escape closes the panel before anything else on the page (such as Focus mode) sees it.
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open, onClose]);

  const changeDuration = (interval: Interval, value: number) => {
    const next: Durations = { ...durations, [interval]: value };
    setDurations(next);
    setTimer((current) => withDurations(current, next));
  };
  const time = displayTime(remainingAt(timer, now));
  const active = timer.started || timer.finished || timer.completed > 0;
  const message = timer.finished ? `${INTERVAL_LABELS[timer.interval]} finished. Start the next interval when you're ready.` : "";

  return (
    <div className={`pomodoro${beside ? " is-beside" : ""}`}>
      <div className="visually-hidden" role="status">{message}</div>
      {!open && active && (
        // Out of sight while an interval is under way: hovering the corner shows it. A finished
        // interval stays in view, so the break isn't missed.
        <button className={`btn pomodoro-badge${timer.finished ? "" : " is-tucked"}`} onClick={onOpen}
          title="Pomodoro timer (Ctrl+Alt+O)">
          {timer.finished ? `${INTERVAL_LABELS[timer.interval]} finished` : `${INTERVAL_LABELS[timer.interval]} ${time}`}
        </button>
      )}
      {open && (
        <section className="pomodoro-panel" aria-label="Pomodoro timer">
          <div className="pomodoro-heading">
            <strong>Pomodoro timer</strong>
            <button className="btn btn-quiet" onClick={onClose}>Close</button>
          </div>
          <p className="pomodoro-time">{INTERVAL_LABELS[timer.interval]} · {time}</p>
          <p>{timer.finished ? message : `${timer.completed} ${timer.completed === 1 ? "focus session" : "focus sessions"} completed`}</p>
          <div className="pomodoro-actions">
            {timer.finished ? (
              <button className="btn btn-lamp" onClick={() => setTimer(nextTimer(timer, durations))}>Next interval</button>
            ) : timer.deadline !== null ? (
              <button className="btn btn-lamp" onClick={() => {
                const time = Date.now();
                setNow(time);
                setTimer((current) => {
                  const finished = finishIfDue(current, time);
                  return finished.finished ? finished : { ...finished, remaining: remainingAt(finished, time), deadline: null };
                });
              }}>Pause</button>
            ) : (
              <button className="btn btn-lamp" onClick={() => {
                const time = Date.now();
                setNow(time);
                setTimer((current) => ({ ...current, started: true, deadline: time + current.remaining }));
              }}>{timer.started ? "Resume" : "Start"}</button>
            )}
            <button className="btn" onClick={() => setTimer(newTimer(durations))}>Reset</button>
          </div>
          <details className="pomodoro-settings">
            <summary>Durations</summary>
            <p>{canChangeDurations(timer)
              ? "New lengths apply from the next interval."
              : "Lengths can change once this interval ends, or after a reset."}</p>
            {(["focus", "shortBreak", "longBreak"] as const).map((interval) => (
              <label key={interval}>
                {INTERVAL_LABELS[interval]}
                <select className="theme-picker" value={durations[interval]} disabled={!canChangeDurations(timer)}
                  onChange={(e) => changeDuration(interval, Number(e.target.value))}>
                  {Array.from({ length: 120 }, (_, i) => i + 1).map((minutes) => (
                    <option key={minutes} value={minutes}>{minutes} min</option>
                  ))}
                </select>
              </label>
            ))}
          </details>
        </section>
      )}
    </div>
  );
}
