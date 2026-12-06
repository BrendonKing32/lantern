import { useEffect, useState } from "react";
import {
  displayTime, finishIfDue, INTERVAL_LABELS, newTimer, nextTimer, readDurations, readTimer, remainingAt,
  type Durations, type Interval,
} from "../pomodoro";

export function Pomodoro({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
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

  const changeDuration = (interval: Interval, value: number) => {
    const next: Durations = { ...durations, [interval]: value };
    setDurations(next);
    setTimer(newTimer(next));
  };
  const time = displayTime(remainingAt(timer, now));
  const active = timer.started || timer.finished || timer.completed > 0;
  const message = timer.finished ? `${INTERVAL_LABELS[timer.interval]} finished. Start the next interval when you're ready.` : "";

  return (
    <div className="pomodoro">
      <div className="visually-hidden" role="status">{message}</div>
      {!open && active && (
        <button className="btn pomodoro-badge" onClick={onOpen}>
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
            <p>Change lengths after resetting the timer.</p>
            {(["focus", "shortBreak", "longBreak"] as const).map((interval) => (
              <label key={interval}>
                {INTERVAL_LABELS[interval]}
                <select className="theme-picker" value={durations[interval]} disabled={active}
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
