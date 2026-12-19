import type { AnalyticsSessions } from "../../shared/types";
import { shortDate } from "./ChapterActivity";

/** "40 min" under an hour, "2 h 10 min" or "1 h" above. */
export function duration(minutes: number) {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const rest = m % 60;
  return rest === 0 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 60)} h ${rest} min`;
}

const LENGTHS: { key: keyof AnalyticsSessions["lengths"]; label: string }[] = [
  { key: "under_15", label: "Under 15 min" },
  { key: "to_45", label: "15–45 min" },
  { key: "to_90", label: "45–90 min" },
  { key: "over_90", label: "90 min or more" },
];

/** **Sessions**: saves grouped into sittings, in the chosen range. */
export function WritingSessions({ sessions, recordedFrom }: { sessions: AnalyticsSessions; recordedFrom: string | null }) {
  const peak = Math.max(1, ...LENGTHS.map(({ key }) => sessions.lengths[key]));
  const longest = sessions.longest;
  return (
    <section className="analytics-panel analytics-sessions" aria-labelledby="analytics-sessions">
      <h3 id="analytics-sessions">Sessions</h3>
      {recordedFrom && <p className="analytics-small">Writing times are recorded from {recordedFrom}.</p>}
      {sessions.count === 0 ? <p className="analytics-empty">No sessions in this range.</p> : <>
        <p>
          <strong>{sessions.count.toLocaleString()}</strong> {sessions.count === 1 ? "session" : "sessions"}
          {sessions.median_minutes !== null && <> · usually <strong>{duration(sessions.median_minutes)}</strong></>}
          {sessions.words_per_hour !== null && <> · <strong>{sessions.words_per_hour.toLocaleString()} words/hour</strong></>}
        </p>
        {sessions.mostly_revision && <p className="analytics-small">Mostly revision in this range</p>}
        <div className="analytics-session-lengths" aria-label="Sessions by length">
          {LENGTHS.map(({ key, label }) => (
            <div className="analytics-weekday" key={key} title={`${label}: ${sessions.lengths[key]}`}>
              <i style={{ height: `${sessions.lengths[key] / peak * 100}%` }} />
              <span>{label}</span>
            </div>
          ))}
        </div>
        {longest && <p className="analytics-small">
          Longest: {duration(longest.minutes)} on {shortDate(longest.started_at)},{" "}
          {longest.words < 0 ? "\u2212" : ""}{Math.abs(longest.words).toLocaleString()} net words
        </p>}
      </>}
    </section>
  );
}
