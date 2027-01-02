import { useEffect, useMemo, useState } from "react";
import { api, describeError } from "../api";
import { ANALYTICS_RANGES, type AnalyticsRange, type ChapterMeta, type Dialect, type GuideEntry, type Milestone, type ProjectAnalytics } from "../../shared/types";
import { STATUS_NAMES, countOf } from "../bookStructure";
import type { KeptHabits } from "../bookHabitsKept";
import { BookGrowth } from "./BookGrowth";
import { BookHabits } from "./BookHabits";
import { BookSpellings } from "./BookSpellings";
import { BookStructure } from "./BookStructure";
import { ChapterActivity } from "./ChapterActivity";
import { WritingRecords } from "./WritingRecords";
import { WritingSessions } from "./WritingSessions";

interface Props {
  projectId: string;
  /** In reading order. */
  chapters: ChapterMeta[];
  /** The Story Guide entries links can reach. */
  entries: GuideEntry[];
  onOpenChapter: (chapterId: string) => void;
  onOpenPassage: (chapterId: string, passageIndex: number) => void;
  /** Open a chapter with a passage selected, as Search does. */
  onOpenQuote: (chapterId: string, quote: string, occurrence: number) => void;
  /** The same, at a word with **Lens: Echoes** on. `note` says why the lens won't mark it, if it won't. */
  onOpenEcho: (chapterId: string, quote: string, occurrence: number, note: string | null) => void;
  /** The novel's English. Its spelling comes first in **Spellings**. */
  dialect: Dialect;
  /** What **Habits** and **Spellings** found, kept while the novel is open. */
  habits: KeptHabits;
  onOpenNotes: (chapterId: string) => void;
  /** Open a Story Guide entry, the novel's or its series'. */
  onOpenEntry: (entryId: string) => void;
  milestones: Milestone[];
  milestonesError: string | null;
  onCompareMilestone: (milestone: Milestone) => void;
  /** The novel's target length, when it has one. */
  targetWords: number | null;
  offline: boolean;
}

export type AnalyticsTab = "writing" | "book";
const TAB_KEY = "lantern:analytics-tab";

/** The last tab chosen on this device. */
export function rememberedTab(): AnalyticsTab {
  try {
    return localStorage.getItem(TAB_KEY) === "book" ? "book" : "writing";
  } catch {
    return "writing";
  }
}

function rememberTab(tab: AnalyticsTab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* only a convenience */
  }
}

/** Analytics: **Writing** (habits) and **Book** (the manuscript's shape). */
export function AnalyticsView({ projectId, chapters, entries, onOpenChapter, onOpenPassage, onOpenQuote, onOpenEcho, dialect, habits, onOpenNotes, onOpenEntry, milestones, milestonesError, onCompareMilestone, targetWords, offline }: Props) {
  const [tab, setTab] = useState<AnalyticsTab>(() => (habits.atSpellings ? "book" : rememberedTab()));
  const choose = (next: AnalyticsTab) => {
    setTab(next);
    rememberTab(next);
  };
  return (
    <div className="analytics-tabs-wrap view-page">
      <h2 className="view-title">Analytics</h2>
      <div className="analytics-tabs" role="tablist" aria-label="Analytics">
        {(["writing", "book"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            id={`analytics-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="analytics-panel"
            className={`btn btn-quiet${tab === t ? " is-on" : ""}`}
            onClick={() => choose(t)}
          >
            {t === "writing" ? "Writing" : "Book"}
          </button>
        ))}
      </div>
      <div id="analytics-panel" role="tabpanel" aria-labelledby={`analytics-tab-${tab}`}>
        {tab === "writing" ? (
          <WritingAnalytics projectId={projectId} offline={offline} onOpenChapter={onOpenChapter} onOpenNotes={onOpenNotes} />
        ) : (
          <section className="analytics" aria-label="Book structure">
            <BookGrowth key={`growth-${projectId}`} projectId={projectId} offline={offline} target={targetWords} />
            <MilestonePicker key={projectId} milestones={milestones} error={milestonesError} offline={offline} onCompare={onCompareMilestone} />
            <BookStructure projectId={projectId} offline={offline} onOpenChapter={onOpenChapter} onOpenPassage={onOpenPassage} onOpenEntry={onOpenEntry} />
            <BookHabits key={`habits-${projectId}`} projectId={projectId} chapters={chapters} entries={entries} offline={offline} onOpenQuote={onOpenQuote}
              onOpenEcho={onOpenEcho} kept={habits} />
            <BookSpellings key={`spellings-${projectId}`} projectId={projectId} chapters={chapters} entries={entries} dialect={dialect} offline={offline}
              onOpenQuote={onOpenQuote} kept={habits} />
          </section>
        )}
      </div>
    </div>
  );
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const RANGE_KEY = "lantern:analytics-range";
const RANGE_NAMES: Record<AnalyticsRange, string> = { 30: "30 days", 90: "90 days", 365: "Year", all: "All time" };

/** The last range chosen on this device; the same for every novel. */
export function rememberedRange(): AnalyticsRange {
  try {
    const saved = localStorage.getItem(RANGE_KEY);
    return ANALYTICS_RANGES.find((range) => String(range) === saved) ?? 30;
  } catch {
    return 30;
  }
}

function rememberRange(range: AnalyticsRange) {
  try {
    localStorage.setItem(RANGE_KEY, String(range));
  } catch {
    /* only a convenience */
  }
}

/** A local `YYYY-MM-DD` day as "Mar 4, 2025". */
function formatDay(day: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }) {
  return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, options);
}

function rangeHeading(analytics: ProjectAnalytics) {
  if (analytics.range === "all") return `Since ${formatDay(analytics.since)}`;
  return analytics.range === 365 ? "Last 12 months" : `Last ${analytics.range} days`;
}

function bucketName(bucket: ProjectAnalytics["bucket"], day: string) {
  if (bucket === "week") return `Week of ${formatDay(day)}`;
  if (bucket === "month") return formatDay(day, { month: "long", year: "numeric" });
  return formatDay(day);
}

function MilestonePicker({ milestones, error, offline, onCompare }: { milestones: Milestone[]; error: string | null; offline: boolean; onCompare: Props["onCompareMilestone"] }) {
  const [id, setId] = useState("");
  const milestone = milestones.find((item) => item.id === id) ?? milestones[0];
  return (
    <section className="book-panel analytics-milestone" aria-labelledby="analytics-milestone">
      <h3 id="analytics-milestone">Milestone comparison</h3>
      {offline ? <p className="book-note">Comparing milestones needs a connection. Reconnect and try again.</p>
        : error ? <p role="alert">{error}</p>
        : !milestone ? <p className="book-note">Save a milestone to compare it with your novel as it is now.</p>
        : <>
          <p className="book-note">See which chapters changed since a saved milestone.</p>
          <label className="book-note">Milestone{" "}
            <select value={milestone.id} onChange={(event) => setId(event.target.value)}>
              {milestones.map((item) => (
                <option key={item.id} value={item.id}>{item.name} ({new Date(item.created_at).toLocaleDateString()})</option>
              ))}
            </select>
          </label>{" "}
          <button className="btn" onClick={() => onCompare(milestone)}>Compare with now</button>
        </>}
    </section>
  );
}

function WritingAnalytics({ projectId, offline, onOpenChapter, onOpenNotes }: Pick<Props, "projectId" | "offline" | "onOpenChapter" | "onOpenNotes">) {
  const [analytics, setAnalytics] = useState<ProjectAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<AnalyticsRange>(rememberedRange);
  const chooseRange = (next: AnalyticsRange) => {
    setRange(next);
    rememberRange(next);
  };

  useEffect(() => {
    if (offline) return;
    let alive = true;
    setError(null);
    api.projectAnalytics(projectId, range).then((value) => {
      if (alive) setAnalytics(value);
    }).catch((err) => {
      if (alive) setError(describeError(err));
    });
    return () => { alive = false; };
  }, [projectId, offline, range]);

  const dayPeak = useMemo(
    () => Math.max(1, ...(analytics?.days.map((day) => Math.max(day.words, day.revised)) ?? [1])),
    [analytics],
  );
  const weekdayPeak = Math.max(1, ...(analytics?.weekday.map((row) => row.words + row.revised) ?? [1]));
  const hourPeak = Math.max(1, ...(analytics?.hours.map((row) => row.words + row.revised) ?? [1]));

  if (offline) return <div className="screen-message">Writing analytics needs a connection. Reconnect and try again.</div>;
  if (error) return <div className="screen-message" role="alert"><p>Analytics didn't load.</p><p className="screen-message-detail">{error}</p></div>;
  if (!analytics) return <div className="screen-message">Loading analytics…</div>;

  const stalled = analytics.chapters.filter((chapter) => chapter.stalled);
  const checklist = analytics.chapters.filter((chapter) => chapter.revision_status !== "done" || chapter.open_notes > 0);
  const pace = analytics.deadline_pace;
  const projected = analytics.projected_date ? formatDay(analytics.projected_date) : null;
  const heading = rangeHeading(analytics);
  const wrote = analytics.days.some((day) => day.words !== 0 || day.revised !== 0);
  const patternsFrom = analytics.patterns_since !== null && analytics.since < analytics.patterns_since
    ? formatDay(analytics.patterns_since)
    : null;

  return (
    <section className="analytics" aria-label="Writing analytics">
      <div className="analytics-range" role="radiogroup" aria-label="Range">
        <span className="analytics-range-label" aria-hidden="true">Range</span>
        {ANALYTICS_RANGES.map((option) => (
          <button
            key={option}
            role="radio"
            aria-checked={range === option}
            className={`btn btn-quiet${range === option ? " is-on" : ""}`}
            onClick={() => chooseRange(option)}
          >
            {RANGE_NAMES[option]}
          </button>
        ))}
        <span className="analytics-when">{heading}</span>
      </div>

      <div className="analytics-cards">
        <div className="analytics-card">
          <strong>{analytics.period_words.toLocaleString()}</strong>
          <span>net words</span>
        </div>
        <div className="analytics-card">
          <strong>{analytics.period_revised.toLocaleString()}</strong>
          <span>words revised</span>
        </div>
        <div className="analytics-card">
          <strong>{analytics.active_days}</strong>
          <span>{analytics.active_days === 1 ? "active day" : "active days"}</span>
        </div>
        <div className="analytics-card">
          <strong>{analytics.average_per_active_day.toLocaleString()}</strong>
          <span>average net words per active day</span>
        </div>
      </div>

      <WritingRecords records={analytics.records} />

      <div className="analytics-panel analytics-wide">
        <h3>Daily activity</h3>
        <div className="analytics-daily" aria-label={`Net words and revised words, ${heading.toLowerCase()}`}>
          {!wrote ? (
            <p className="analytics-empty">No writing saves in this period.</p>
          ) : analytics.days.map((day) => (
            <div className="analytics-day" key={day.day} title={`${bucketName(analytics.bucket, day.day)}: ${day.words.toLocaleString()} net words, ${day.revised.toLocaleString()} revised`}>
              <span className="analytics-bar drafted" style={{ height: `${Math.max(0, day.words) / dayPeak * 100}%` }} />
              <span className="analytics-bar revision" style={{ height: `${day.revised / dayPeak * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="analytics-legend"><span><i className="drafted" /> Net words</span><span><i className="revision" /> Revised</span></div>
      </div>

      <ChapterActivity rows={analytics.chapter_activity} onOpenChapter={onOpenChapter} />

      <div className="analytics-grid">
        <div className="analytics-panel">
          <h3>Writing patterns</h3>
          <p className="analytics-small">By the writer's local time</p>
          {patternsFrom && <p className="analytics-small">Writing times are recorded from {patternsFrom}.</p>}
          <div className="analytics-weekdays" aria-label="Writing activity by weekday">
            {analytics.weekday.map((row) => (
              <div className="analytics-weekday" key={row.period}>
                <span>{WEEKDAYS[row.period]}</span>
                <i style={{ height: `${((row.words + row.revised) / weekdayPeak) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="analytics-hours" aria-label="Writing activity by hour">
            {analytics.hours.map((row) => (
              <span key={row.period} title={`${row.period}:00: ${row.saves} saves`}>
                <i style={{ height: `${((row.words + row.revised) / hourPeak) * 100}%` }} />
              </span>
            ))}
          </div>
          <p className="analytics-hours-label">12am <span>6am</span> <span>12pm</span> <span>6pm</span> 11pm</p>
        </div>
        <WritingSessions sessions={analytics.sessions} recordedFrom={patternsFrom} />
      </div>

      <div className="analytics-grid">
        <div className="analytics-panel">
          <h3>Target</h3>
          {analytics.target_words === null ? (
            <p className="analytics-empty">No target length set.</p>
          ) : (
            <>
              <p><strong>{analytics.project_words.toLocaleString()}</strong> of {analytics.target_words.toLocaleString()} words</p>
              {projected && <p>At this pace: finish around <strong>{projected}</strong>.</p>}
              {analytics.target_date && <p>Deadline: {new Date(`${analytics.target_date}T00:00:00`).toLocaleDateString()}</p>}
              {pace && pace.needed === null && <p>The deadline has passed. Set a new date to get a weekly target.</p>}
              {pace && pace.needed !== null && <p>
                <strong>{countOf(pace.needed, "net word")}</strong>{pace.days > 7 ? " per week to meet the deadline." : " left to write by the deadline."}
              </p>}
              {pace && <p className="analytics-small">
                {pace.recent_weekly === null
                  ? "No writing saves in the last 30 days to compare."
                  : `Recent pace: ${countOf(pace.recent_weekly, "net word")} per week over the last 30 days.`}
              </p>}
              {analytics.project_words >= analytics.target_words && <p><strong>Target reached.</strong></p>}
              <p className="analytics-small">Pace uses the last 30 days.</p>
            </>
          )}
        </div>

        <div className="analytics-panel">
          <h3>Chapter progress</h3>
          {stalled.length > 0 ? (
            <>
              <p>{stalled.length} {stalled.length === 1 ? "chapter has" : "chapters have"} no save in the last 14 days.</p>
              <ul className="analytics-chapters">
                {stalled.map((chapter) => (
                  <li key={chapter.id}>
                    <button className="btn btn-quiet" onClick={() => onOpenChapter(chapter.id)}>
                      {chapter.title}
                    </button>
                    <span>{chapter.word_count.toLocaleString()} words · {chapter.revision_status}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="analytics-empty">No stalled chapters.</p>
          )}
        </div>
      </div>
      <section className="analytics-panel" aria-labelledby="analytics-checklist">
        <h3 id="analytics-checklist">Revision checklist</h3>
        {checklist.length === 0 ? <p className="analytics-empty">No chapters left to revise and no open margin notes.</p> : (
          <ol className="analytics-chapters">
            {checklist.map((chapter) => (
              <li key={chapter.id}>
                <button className="btn btn-quiet" onClick={() => onOpenChapter(chapter.id)}>{chapter.title}</button>
                <span>{STATUS_NAMES[chapter.revision_status]}</span>
                {chapter.open_notes > 0 && (
                  <button className="btn btn-quiet" aria-label={`${chapter.title}: ${countOf(chapter.open_notes, "open margin note")}`}
                    onClick={() => onOpenNotes(chapter.id)}>{countOf(chapter.open_notes, "open margin note")}</button>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
