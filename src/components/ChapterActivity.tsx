import { useState } from "react";
import type { AnalyticsChapterActivity } from "../../shared/types";

/** Rows shown before **Show all *N* chapters**. */
const FIRST_ROWS = 10;

/** "+1,240 net", "−600 net" or "0 net". */
export function netWords(words: number) {
  const sign = words > 0 ? "+" : words < 0 ? "\u2212" : "";
  return `${sign}${Math.abs(words).toLocaleString()} net`;
}

/** A timestamp as "Mar 12", with the year when it isn't this year. */
export function shortDate(at: string) {
  const date = new Date(at);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, thisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

export function activityLine(row: AnalyticsChapterActivity) {
  return `${netWords(row.words)} · ${row.revised.toLocaleString()} revised · last ${shortDate(row.last_at)}`;
}

/** **Where your words went**: autosaved writing in the range, by chapter. */
export function ChapterActivity({ rows, onOpenChapter }: { rows: AnalyticsChapterActivity[]; onOpenChapter: (chapterId: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const live = rows.filter((row) => row.chapter_id !== null);
  const deleted = rows.find((row) => row.chapter_id === null);
  const shown = showAll ? live : live.slice(0, FIRST_ROWS);
  const peak = Math.max(1, ...rows.map((row) => Math.max(0, row.words) + row.revised));

  return (
    <section className="analytics-panel analytics-went" aria-labelledby="analytics-went">
      <h3 id="analytics-went">Where your words went</h3>
      {rows.length === 0 ? (
        <p className="analytics-empty">No autosaved writing in this range.</p>
      ) : (
        <ol className="analytics-chapters">
          {[...shown, ...(deleted ? [deleted] : [])].map((row) => (
            <li key={row.chapter_id ?? "deleted"}>
              {row.chapter_id === null
                ? <span className="analytics-went-title">Deleted chapters</span>
                : <button className="btn btn-quiet" onClick={() => onOpenChapter(row.chapter_id!)}>{row.title}</button>}
              <span className="analytics-went-bar" aria-hidden="true">
                {row.words > 0 && <i className="drafted" style={{ width: `${row.words / peak * 100}%` }} />}
                {row.revised > 0 && <i className="revision" style={{ width: `${row.revised / peak * 100}%` }} />}
              </span>
              <span>{activityLine(row)}</span>
            </li>
          ))}
        </ol>
      )}
      {!showAll && live.length > FIRST_ROWS && (
        <button className="btn btn-quiet analytics-went-more" onClick={() => setShowAll(true)}>Show all {live.length} chapters</button>
      )}
      {rows.length > 0 && <div className="analytics-legend"><span><i className="drafted" /> Net words</span><span><i className="revision" /> Revised</span></div>}
      <p className="analytics-small">Counts autosaved writing. Restores, replacements and accepted AI drafts aren't included.</p>
    </section>
  );
}
