# How the book grew: implementation spec

> **Status: Built** in [PR #424](https://github.com/BrendonKing32/lantern/pull/424).
>
> Differences from the spec:
>
> - `version` is read from `chapter_snapshots` too. A replacement in a chapter with unsaved writing keeps
>   two copies of one version: the saved text, then the writing that was never saved. Every copy of a
>   version counts as the length of its first. A conflict's copy is the other device's saved text, so it counts.
> - A chapter that has been saved and has no copies counts from its `updated_at`, not its `created_at`:
>   its text was blank until that save, or there would be a copy. Otherwise an outline's empty chapter,
>   filled weeks later in one go, would show its words from the first day.
> - `BookLength` has `months`, the length at the end of each month. Points a week apart can't give it.
> - Weeks are counted from the first day. Each point is the last day of its week, and the last is today.
> - **Change** says "Biggest day's change", or "Biggest week's change", and dates are in the writer's own
>   format, as in **Writing**.
> - The manual is `docs/user-guide.md`, not the README.

**Analytics** shows words written each day, but adding those up doesn't give the book's length:
imports, restores, replacements and accepted AI drafts change the length and add 0. The analytics
spec left a true length curve for later. This draws one from the lengths **History** already keeps.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md). It has one step.

## 1. Decisions

1. **It is in Analytics → Book,** above **Milestone comparison**, as **How the book grew**.
2. **Nothing new is recorded.** Every chapter's copies in **History** already have a word count and
   a time, so the line reaches back to before this ships. There is no migration.
3. **It is honest about gaps.** Automatic copies are at most one every 10 minutes, so a point is a
   close figure for the end of the day. The panel says so.
4. **Length, not work.** It isn't a goal, and nothing here counts toward the streak.

## 2. Working it out

`GET /api/projects/:id/length?timeZone=Europe/London` answers with a point for each day, or for each
week when there would be more than 400, and the novel's milestones:

```ts
export interface BookLength {
  bucket: "day" | "week";
  points: { day: string; words: number }[];
  milestones: { id: string; name: string; day: string; words: number }[];
  /** The first day the lengths can be known, for the line under the chart. */
  since: string;
}
```

A copy in `chapter_snapshots` holds the text as it was just *before* it was replaced. So a chapter's
length at the end of a day is:

1. 0 before its `created_at`, and from its `deleted_at` on;
2. otherwise the `word_count` of its first copy made **after** that moment;
3. otherwise its `word_count` now.

The book's length is the sum over all its chapters, deleted ones included for the days they were
live.

- The calculation goes in `shared/bookLength.ts`, as a function of rows and day ends. Go through
  each chapter's copies once, in order, rather than searching them for every day.
- Ends of days are in the writer's time zone, with clock changes. Check `timeZone` with
  `Intl.DateTimeFormat`; an unknown one is a `400`. Today's point is the length now.
- Read only `chapter_id`, `word_count` and `created_at`, for this novel's chapters. No text is read.
- Milestones have a `word_count` of their own. Draw them at that figure, not on the line, as theirs
  is exact.

**What it can't know**

- An empty chapter isn't copied, so one emptied and written again shows its later length in between.
  A chapter made blank and filled later shows its first copy's length from the day it was made.
  A replacement in a chapter whose saved text is blank keeps only the writing that wasn't saved, and
  that can't be told from the chapter's own text.
- A chapter deleted and later restored shows no gap.
- A novel restored from a ZIP keeps its chapters' first dates but not its History. Begin the line at
  the later of the novel's and the first chapter's `created_at`. If that would still draw a flat
  line over years, that is what is known.

## 3. In the app

- A line chart in SVG, drawn like the ones in **Writing**, with the length on the left. The line
  goes to 0 at the bottom, so growth isn't exaggerated.
- Milestones are diamonds with a name. Names that would overlap are left out of the drawing and are
  in the list below.
- With a target length, a dashed line marks it.
- Pointing at a day, or moving along it with the arrow keys, says "14 March: 41,200 words".
- **Change** below says what the line says, in words: "From 0 to 82,400 words since 3 January.
  Longest day's change: 4,100 words added on 9 February." A big drop is said as plainly as a rise.
- **As a list** shows the milestones with their lengths and the difference from the one before, and
  the length at the end of each month. It is what a screen reader gets.
- It needs a connection, like the rest of **Book**. With fewer than 2 days: "Come back after a few
  days of writing to see how the book grows."
- Under it: "Worked out from the copies in History, so a day can be out by a few minutes' writing."
- Colours from the tokens the other charts use.

## 4. Step

### Step 1: How the book grew

All of the above. Unit tests for `shared/bookLength.ts`: several saves in a day, a day with none, a
deleted chapter, an imported one, a clock change, weeks, and a restore from History. Worker tests
against the real SQL, including another novel's chapters. A book with 60 chapters and 20,000 copies
answers within a second. Extend the browser tests for **Analytics**. README: extend **Analytics**.

## 5. Out of scope

- A line for each chapter or act.
- Predicting when the book will be finished. **Target pace** does that.
- Lengths across a series.
- A connector tool. Writing habits stay in the app.
