# Writing analytics, part 2: implementation spec

> **Status: Shipped** — [PR #317](https://github.com/BrendonKing32/lantern/pull/317),
> [PR #320](https://github.com/BrendonKing32/lantern/pull/320),
> [PR #326](https://github.com/BrendonKing32/lantern/pull/326) and
> [PR #327](https://github.com/BrendonKing32/lantern/pull/327) implement the four steps.

**Analytics → Writing** (`src/components/AnalyticsView.tsx`, served by `getProjectAnalytics` in
`worker/handlers/stats.ts`) always looks back exactly 30 days. It shows totals, a daily bar chart,
weekday and hour patterns, target pace, stalled chapters and the revision checklist. Lantern
already stores enough data to answer more of a writer's questions:

- *How am I doing over the season, not just this month?* `daily_words` goes back to the novel's
  first day.
- *Where did my words go?* Every autosave in `writing_activity` names its chapter.
- *How do I actually write?* The `writing_activity` timestamps show when each sitting started and
  ended.

This spec adds those three things and a short list of records. It adds no new tracking, no
migration, and nothing to daily words. The **Book** tab doesn't change.

Implement one numbered step per pull request, in order: each later step uses the range that
step 1 adds. Each step must leave `main` working, with `npm test`, `npm run typecheck` and
`npx vite build` passing, plus the browser tests the step names under `npm run test:e2e`. Update
the README's **Using it** section as each step says. If the code no longer matches this spec,
describe the difference in the pull request rather than redesigning around it. Conventions are
in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

None of these steps reads chapter text from R2. None of them touches `ChapterEditor.tsx` or the
save path, so they can land before, during or after the
[chapter editor split](split-chapter-editor.md).

| Step | Files it changes |
|---|---|
| 1 | `worker/handlers/stats.ts`, `shared/types.ts`, `src/schemas.ts`, `src/api.ts`, `src/components/AnalyticsView.tsx`, `src/styles/views/analytics.css` |
| 2 | the same files, plus a `src/components/` panel if `AnalyticsView.tsx` passes ~400 lines |
| 3 | the same as step 2 |
| 4 | the same as step 2 |

## What the data means today

These facts limit what the new panels can honestly claim. Each step depends on them.

- **`daily_words`** has one row per local day per novel: `words` (net words, which can be
  negative) and `revised`. Restores, scene moves, **Replace across the book**, imports and
  accepted AI drafts add 0. It has data from the novel's first day.
- **`writing_activity`** (migration 0023) has one row for each `reason = 'auto'` chapter save
  (`saveChapter` in `worker/handlers/chapters.ts`). Each row has `chapter_id`, `occurred_at` (the
  draft's `savedAt` on the device, so writing done offline keeps the time it was written), the
  local `day`, `local_hour`, `local_weekday`, and the save's net `words` and `revised`. Restores,
  conflict copies and replacements write no row. Novels written before migration 0023 have no
  rows for that earlier time.
- The editor saves 1.2 seconds after typing pauses (`SAVE_DELAY`), so an hour of writing online
  makes many rows. Offline, `sync.ts` sends only each chapter's latest draft, so an offline
  stretch becomes **one** row at its last `savedAt`.
- Chapters are soft-deleted (`deleted_at`) and never move between novels, so every
  `writing_activity.chapter_id` belongs to this novel, either live or deleted.
- `GET /api/projects/:id/analytics?today=YYYY-MM-DD` is called only by `api.projectAnalytics`.
  The MCP connector doesn't call it.

## 1. Choose the time range

### Decisions

1. **The control.** Above the cards, a segmented control labelled **Range** has **30 days**,
   **90 days**, **Year** and **All time**. It uses the same `btn btn-quiet` / `is-on` pattern as
   the **Writing**/**Book** tabs and has `role="radiogroup"`. The choice is remembered on this
   device under `lantern:analytics-range`, as the tab is. It is the same for every novel.
2. **The API.** Add `range=30|90|365|all` to `GET /api/projects/:id/analytics`. When `range` is
   missing or invalid, use `30`, so an old client keeps working. `since` is `today − (range − 1)`
   for a number of days. For `all`, `since` is the earliest `daily_words.day` for the novel, or
   `today` if there is none.
3. **What follows the range.** The four cards, the activity chart, and the weekday and hour
   patterns all use `since…today`. The header changes from "Based on the last 30 days of saves"
   to "Last 30 days", "Last 90 days", "Last 12 months" or "Since *Mar 4, 2025*".
4. **What doesn't follow the range.** The **Target** panel's projection and "Recent pace" stay
   on the last 30 days, because a finish date from last year's pace would mislead. The panel adds
   one line: "Pace uses the last 30 days." **Chapter progress** keeps its 14-day stall rule. The
   **Revision checklist** isn't about time, so it doesn't change. The server keeps computing
   these from a separate 30-day window, whatever `range` is.
5. **Bars per range.** Draw one bar per day for 30 and 90 days, one bar per week for **Year**,
   and for **All time** one bar per week up to 104 weeks, then one bar per month after that.
   Weeks start on Monday. Days, weeks and months are the writer's local `day` strings, so no
   time zone conversion is needed. The response gives `bucket: "day" | "week" | "month"`, and
   `days` holds one entry per bucket, keyed by the bucket's first day, with empty buckets
   included so gaps show. The title on each bar names the bucket ("Week of Mar 3: …").
6. **Patterns before migration 0023.** If `since` is earlier than the novel's first
   `writing_activity` row, the **Writing patterns** panel says: "Writing times are recorded from
   *date*." The other panels use `daily_words` and aren't affected.
7. **Cost.** All of this is grouped SQL over `daily_words` and `writing_activity`, using the
   existing `(project_id, day)` indexes. Bucketing into weeks and months happens in the Worker
   over at most a few thousand day rows.

### Response

`ProjectAnalytics` gains `range: 30 | 90 | 365 | "all"`, `since: string` and
`bucket: "day" | "week" | "month"`. Add `patterns_since: string | null` for the first
`writing_activity` day. Add the matching fields to `src/schemas.ts`.

### Tests

- `worker/stats.test.ts`:
  - with no `range`, the response is the same as today's, plus the new fields;
  - `range=90` counts a day that is 60 days old, and `range=30` doesn't;
  - `range=all` starts at the first `daily_words` day, and returns `since = today` when the novel
    has none;
  - `range=365` gives Monday-start weeks with empty weeks filled in;
  - **All time** over three years gives months;
  - the target projection and `recent_weekly` are the same for every range;
  - an invalid `range` gives the 30-day result.
- Browser, in `e2e/writing.spec.ts`, extending the Analytics test: choose **90 days**, the header
  says "Last 90 days", and the choice is still selected after a reload.

### README (**Using it**)

In **Analytics**, replace "**Writing** shows the last 30 days of…" with: **Writing** shows net
writing and revision, active days and writing-time patterns for the range you choose (30 days,
90 days, a year or all time). Target pace always uses the last 30 days.

## 2. Where your words went

### Decisions

1. **The panel.** Add **Where your words went** after **Daily activity**. It has one row per
   chapter worked on in the range. Each row shows the chapter title as a button that opens the
   chapter, a two-part bar (net words and revised, using the `drafted` and `revision` colours
   from the existing legend), and the text "+1,240 net · 380 revised · last Mar 12".
2. **Order.** Sort by `abs(words) + revised`, largest first. Ties go to the chapter's position
   in the book. Show the first 10 rows, then a **Show all *N* chapters** button. Chapters with no
   activity aren't listed; **Chapter progress** already covers chapters that have gone quiet.
3. **Net words can be negative.** A chapter that was mostly cut shows "−600 net" and draws only
   its revised bar. The panel doesn't present cutting as falling behind.
4. **Deleted chapters.** Activity in chapters deleted since then is grouped into one last row,
   **Deleted chapters**, with no button. Their titles aren't shown.
5. **Source and limits.** This panel counts autosaves only (`writing_activity`). Its totals can
   differ slightly from the cards, which use `daily_words`. Before migration 0023 there are no
   rows, so the step 1 note applies here too. Add a small line under the panel: "Counts
   autosaved writing. Restores, replacements and accepted AI drafts aren't included."

### Response

```ts
chapter_activity: {
  chapter_id: string | null;   // null for the Deleted chapters row
  title: string;               // "" for deleted
  words: number;
  revised: number;
  saves: number;
  last_at: string;             // latest occurred_at
}[];
```

There is one `GROUP BY chapter_id` query over `writing_activity` in `since…today`, joined to live
chapters. The Worker sums the rows that have no live chapter into the deleted row.

### Tests

- `worker/stats.test.ts`:
  - two chapters with activity are sorted by `abs(words) + revised`;
  - a chapter with −600 net and 0 revised ranks above one with +100;
  - a deleted chapter's activity goes into the `null` row;
  - activity before `since` isn't counted;
  - chapters with no activity are left out;
  - restores and replacements write no row, so they don't appear (save through `PUT` with
    `snapshot: "restore"`).
- `src/components/AnalyticsView.test.tsx` (new, with `api` mocked): **Show all** shows the rest of
  the rows, the deleted row has no button, and a title button calls `onOpenChapter`.

### README (**Using it**)

Add: **Where your words went** lists the chapters you worked on in the range, with net and revised
words for each. Select a title to open it.

## 3. Writing sessions

### Decisions

1. **What a session is.** A session is a run of saves in this novel where no two saves in a row
   are more than **30 minutes** apart (`SESSION_GAP_MINUTES = 30` in `stats.ts`). Its length runs
   from the first save to the last, with a minimum of **5 minutes**. That minimum covers the
   writing that happened before the first save, and stops a one-save session from counting as
   0 minutes. A session belongs to the day of its first save, and is in the range only if that
   first save is.
2. **Computed in SQL.** **All time** can mean tens of thousands of rows, so don't load them into
   the Worker. Use window functions, which D1 supports:
   `LAG(occurred_at) OVER (ORDER BY occurred_at)` marks a new session when the gap is more than
   30 minutes (`(julianday(a) − julianday(b)) * 1440`). A running
   `SUM(new_session) OVER (ORDER BY occurred_at)` numbers the sessions, and an outer
   `GROUP BY session` returns one row per session: start, end, words, revised, saves. Only those
   rows reach the Worker.
3. **The panel.** Add **Sessions** next to **Writing patterns**:
   - "**14** sessions · usually **40 min** · **2,100 words/hour**"
   - a four-bar chart of session lengths: under 15 min, 15–45 min, 45–90 min, 90 min or more;
   - "Longest: 2 h 10 min on Mar 9, 1,880 net words".
   "Usually" is the median length. Durations use "min" under an hour and "h min" above.
4. **Words per hour must be honest.** Calculate it as the total net words divided by the total
   hours, counting only sessions of 15 minutes or more with positive net words, so a single
   pasted paragraph doesn't swing it. Hide it when those sessions add up to less than 2 hours,
   and when the range is mostly revision (revised words more than net words). In that case show
   "Mostly revision in this range" instead.
5. **Offline writing.** An offline stretch arrives as one save. It makes a 5-minute session that
   carries all the words, so it would inflate words per hour. Exclude such a session from words
   per hour: one save with more than 500 net words. It still counts as a session. The panel
   doesn't explain this rule; the README does.
6. **Empty and early.** With no saves in the range: "No sessions in this range." The step 1 note
   about migration 0023 applies here too.

### Response

```ts
sessions: {
  count: number;
  median_minutes: number | null;
  words_per_hour: number | null;
  mostly_revision: boolean;
  lengths: { under_15: number; to_45: number; to_90: number; over_90: number };
  longest: { started_at: string; minutes: number; words: number } | null;
};
```

### Tests

- `worker/stats.test.ts`, inserting `writing_activity` rows directly with chosen `occurred_at`
  values:
  - saves 10 minutes apart form one session, and a 31-minute gap starts a new one;
  - a single save is a 5-minute session;
  - a session crossing local midnight belongs to its first day;
  - a session whose first save is before `since` isn't counted;
  - the length buckets;
  - words per hour ignores sessions under 15 minutes, a 900-word single-save session, and
    negative sessions;
  - it is `null` under 2 qualifying hours;
  - `mostly_revision` is true when revised words outnumber net words;
  - the result matches the SQL for 10,000 rows, which also checks that the query finishes in
    the test double without loading every row.
- `src/components/AnalyticsView.test.tsx`: the duration formatting, and the empty state.

### README (**Using it**)

Add: **Sessions** groups your saves into sittings. A pause of more than 30 minutes starts a new
one. It shows how many sessions you had, how long they usually last, and your words per hour in
longer sessions. Writing done offline is counted when it syncs, but isn't used for words per
hour.

## 4. Records

### Decisions

1. **The panel.** Add a row of small cards under the four main cards, for the selected range:
   **Best day** (net words and the date), **Best week** (net words, Monday-start, with the date
   it began) and **Longest run** (the most days in a row with positive net words in this novel,
   with its dates).
2. **Not the streak.** **Longest run** is per novel and ignores the daily goal, unlike the
   writer-wide streak on **Today** (`getStats`). Its label says "days in a row writing this
   novel", so the two aren't confused.
3. **Source.** Use `daily_words` for the range, so records work before migration 0023. Hide a
   card when it has no data. Records are computed in the Worker from the same day rows that
   step 1 already reads.

### Response

```ts
records: {
  best_day: { day: string; words: number } | null;
  best_week: { start: string; words: number } | null;
  longest_run: { start: string; end: string; days: number } | null;
};
```

### Tests

- `worker/stats.test.ts`:
  - best day and best week, including a week that spans a month boundary;
  - a run broken by a day with net words of 0 or less;
  - a range with only negative days gives `null` everywhere;
  - another novel's days are never counted.
- Browser, in `e2e/writing.spec.ts`: after the saves the test already makes, **Best day** shows
  today's net words.

### README (**Using it**)

Add: **Records** shows your best day, best week and longest run of writing days on this novel in
the range. It is separate from your streak on **Today**.

## Not in this spec

- **A manuscript length curve.** Adding up `daily_words` doesn't give the book's length, because
  imports, restores, replacements and accepted AI drafts change the length but add 0. A true
  length curve needs `chapter_snapshots` word counts or milestone lengths. It should get its own
  spec on the **Book** tab, next to **Milestone comparison**.
- **Where readers stop**, **chapter churn** from History, **story time against page time** and
  **prose patterns** are separate **Book**-tab ideas, each needing its own spec.
- **Revision burndown** needs a new table of status changes, so it needs a migration and a spec
  of its own.
- **Analytics through the MCP connector.** Nothing here adds a tool. Writing habits stay in the
  app.
