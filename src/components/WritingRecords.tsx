import type { AnalyticsRecords } from "../../shared/types";

/** A local `YYYY-MM-DD` day as "Mar 4", with the year when it isn't this year. */
export function recordDay(day: string) {
  const date = new Date(`${day}T00:00:00`);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, thisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/**
 * **Records**: best day, best week and longest run of writing days in the chosen range. Each card
 * is left out when it has no data, and the row when none has.
 */
export function WritingRecords({ records }: { records: AnalyticsRecords }) {
  const { best_day: day, best_week: week, longest_run: run } = records;
  if (!day && !week && !run) return null;
  return (
    <section className="analytics-records" aria-label="Records">
      {day && <div className="analytics-card">
        <span className="analytics-record-name">Best day</span>
        <strong>{day.words.toLocaleString()}</strong>
        <span>net words on {recordDay(day.day)}</span>
      </div>}
      {week && <div className="analytics-card">
        <span className="analytics-record-name">Best week</span>
        <strong>{week.words.toLocaleString()}</strong>
        <span>net words in the week of {recordDay(week.start)}</span>
      </div>}
      {run && <div className="analytics-card">
        <span className="analytics-record-name">Longest run</span>
        <strong>{run.days.toLocaleString()}</strong>
        <span>
          {run.days === 1 ? "day" : "days in a row"} writing this novel,{" "}
          {run.days === 1 ? recordDay(run.start) : `${recordDay(run.start)} – ${recordDay(run.end)}`}
        </span>
      </div>}
    </section>
  );
}
