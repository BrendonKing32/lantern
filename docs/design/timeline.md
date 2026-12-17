# Story timeline: implementation spec

> **Status: Shipped** — Phase 3, item 2; [PR #166](https://github.com/BrendonKing32/lantern/pull/166).
> This is the original build spec; its numbered steps and descriptions
> of the former behavior are historical. Use the current code and README for shipped behavior.

Phase 3, item 2 (see [`docs/roadmap.md`](../roadmap.md)). Novels with several points of view or
flashbacks go wrong on *when* things happen. Scene cards already know their point of view and
location; this item gives them a time in the story, and uses it:

1. **Story time on scene cards:** an optional "when" for each card, such as `14 June 1888`,
   `Day 3, evening` or `Before the war`, plus an optional duration.
2. **The Timeline view:** scenes in story order beside reading order, by point of view, so
   flashbacks, jumps and overlaps are visible at a glance.
3. **Checks that know the timeline:** a point-of-view character in two places at once is flagged
   without Claude, and the continuity and whole-book checks are given the story times so they can
   catch the text contradicting them.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Scene cards are described in [`scenes-in-text.md`](scenes-in-text.md).

---

## 1. Decisions (fixed; do not revisit)

1. **The writer types a story time as words, and Lantern keeps exactly what they typed.** A card's
   story time is free text of up to 80 characters. It is shown as written everywhere.
2. **Lantern places a story time on the timeline only when it can read it.** It reads calendar
   dates, day numbers and times of day (section 4.2). Anything else (`Before the war`,
   `That summer`) is kept and shown, but is **unplaced**: listed beside the timeline, never guessed.
3. **Dates and day numbers are two kinds of time and are never compared.** A novel's timeline
   uses whichever kind most of its placed cards use. Cards of the other kind are listed as
   unplaced with "This card uses a date; the rest of the book uses day numbers" (or the reverse).
   Mapping "Day 1" to a date is not part of this item.
4. **Story order never changes the manuscript.** The timeline is a view of scene cards. Nothing
   in it moves text, reorders scenes or changes reading order.
5. **The parser is shared** (`shared/storyTime.ts`), so the editor, the Worker and the connector
   agree on what a story time means. The Worker stores the parsed values so queries can sort by
   them; the stored text is the source of truth and is re-parsed whenever it changes.
6. **A clash needs the same point of view, overlapping times and different locations.** Lantern
   flags only that, without Claude. Everything subtler (a character mentions Tuesday on a Monday)
   is for the continuity and whole-book checks.
7. **No new colours.** Points of view are told apart by labelled lanes, using the existing theme
   tokens for emphasis only.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Story time** | The "when" a writer types on a scene card, kept as typed. |
| **Placed** | A card whose story time Lantern can read, so it has a position on the timeline. |
| **Unplaced** | A card with no story time, one Lantern can't read, or one of the book's other kind. |
| **Duration** | How long a scene lasts in the story (`2 hours`, `3 days`), optional. |
| **Clash** | Two scenes with the same point of view, overlapping in time, at different locations. |
| **Reading order** | The order of scenes in the book: chapter order, then scene order. |

## 3. Migrations

| Step | File |
|---|---|
| 1 | `0026_story_time.sql` |

Steps 2 and 3 need no migration. Each migration starts with a one-line comment saying why it
exists.

---

## 4. Step 1: story time on scene cards

### 4.1 Data (`0026_story_time.sql`)

```sql
-- Let a scene card say when it happens in the story, and how long it lasts.
ALTER TABLE scenes ADD COLUMN story_time TEXT NOT NULL DEFAULT '';
ALTER TABLE scenes ADD COLUMN story_duration TEXT NOT NULL DEFAULT '';
-- Parsed from story_time by shared/storyTime.ts; NULL when it can't be read.
ALTER TABLE scenes ADD COLUMN story_kind TEXT;          -- 'date' or 'day'
ALTER TABLE scenes ADD COLUMN story_at INTEGER;         -- minutes since 0001-01-01, or since the start of Day 1
ALTER TABLE scenes ADD COLUMN story_minutes INTEGER;    -- parsed duration in minutes
CREATE INDEX idx_scenes_story ON scenes(project_id, story_kind, story_at);
```

### 4.2 Reading story times (`shared/storyTime.ts`)

```ts
export interface StoryTime { kind: "date" | "day"; at: number; precision: "day" | "part" | "minute" }
export function parseStoryTime(text: string): StoryTime | null;
export function parseDuration(text: string): number | null;   // minutes
export function formatStoryTime(t: StoryTime): string;        // for tooltips and checks only
```

`parseStoryTime` ignores case, surrounding spaces and a trailing full stop. It reads:

- **Dates:** `1888-06-14`, `14 June 1888`, `June 14, 1888`, `14 Jun 1888`, `Tuesday 14 June 1888`
  (the weekday is checked: a wrong weekday makes it unplaced, so the writer sees the mistake).
  Years 1 to 9999. English month names and three-letter abbreviations.
- **Day numbers:** `Day 3`, `day three` (one to twenty in words), `Day 3 of the voyage` (text after
  the number is ignored).
- **A time of day after either, after a comma or space:** `21:30`, `9:30 pm`, `9pm`, or a part of
  the day: dawn 06:00, morning 09:00, noon or midday 12:00, afternoon 15:00, dusk 18:00, evening
  19:00, night 22:00, midnight 00:00. Precision is `minute` for clock times, `part` for parts of the
  day and `day` for none.
- Anything else is `null`.

`at` is minutes: for dates, since 0001-01-01 00:00 in the proleptic Gregorian calendar; for days,
`(n - 1) * 1440` plus the time of day. A story time with no time of day sorts at the start of its
day, and **covers the whole day** when checking clashes (section 6.1).

`parseDuration` reads `N minutes|hours|days|weeks` (and singular forms, `an hour`, `half an hour`,
`a day`), returning minutes, else `null`.

### 4.3 API and types

- `SceneMeta` gains `story_time`, `story_duration` (as typed), and `story_kind`, `story_at`,
  `story_minutes` (parsed, nullable). Update `shared/types.ts` and `src/schemas.ts`.
- `PATCH /api/scenes/:id` and scene creation accept `story_time` and `story_duration` (trimmed, at
  most 80 characters each) and store the parsed values with them, in the same statement.
- Every other way a card is written (moves, imports of cards, restores) keeps the parsed columns in
  step: the only writers of `story_time` are the scene update and create paths, so parse there.

### 4.4 UI

- The scene card editor in **Scenes** gets **When** and **How long** fields under **Location**.
  While typing, a quiet hint under **When** says how Lantern reads it: "Day 3, 19:00", "Tuesday
  14 June 1888" or "Not placed on the timeline: Lantern reads dates, day numbers and times of day."
- A card shows its story time beside its point of view and location: "POV: Mara · Harbour ·
  Day 3, evening".

### 4.5 Connector

`get_outline` returns `story_time` and `story_duration` for each scene. `create_scene` and
`update_scene` accept them, described as "When this scene happens in the story, as the writer would
write it (a date, 'Day 3, evening', or any words)" and "How long it lasts, such as '2 hours'".

### 4.6 Tests

- The parser: every format in 4.2, a wrong weekday, years at the edges, day words, each part of the
  day, clock times with and without am/pm, durations, and text it must not read (`Day`, `June`,
  `the 14th`, `Before the war`).
- `at` ordering: `Day 2` < `Day 2, evening` < `Day 3`; `13 June 1888 21:00` < `14 June 1888`.
- The API stores and returns the text and parsed values, re-parses on change, and clears the parsed
  values when the text becomes unreadable.
- The connector reads and writes story times.

---

## 5. Step 2: the Timeline view

### 5.1 Data

No new API: the view uses `GET /api/projects/:id/scenes` (which now returns story times) and the
chapter list for reading order. Put the arrangement in a pure module, `src/timeline.ts`, with tests:

```ts
export interface TimelineRow { scene: SceneMeta; reading: number; start: number; end: number }
export interface Timeline {
  kind: "date" | "day" | null;      // the book's kind (decision 3); null when nothing is placed
  rows: TimelineRow[];               // placed cards in story order (ties by reading order)
  unplaced: { scene: SceneMeta; reason: "none" | "unread" | "other-kind" }[];
  lanes: string[];                   // points of view, in order of first appearance in story order; "" last
  jumps: Set<string>;                // ids of rows read before the row above them: flashbacks
}
export function arrangeTimeline(scenes: SceneMeta[], chapterOrder: string[]): Timeline;
```

`reading` is the scene's index in reading order (unassigned cards have none and are unplaced with
reason `none` unless they have a placed story time, in which case they appear, marked "not in a
chapter"). `end` is `start + story_minutes`, or the end of the day when precision is `day`, or
`start` otherwise.

### 5.2 The view (`src/components/TimelineView.tsx`)

- **Timeline** joins the views at the top of a novel, between **Scenes** and **Story Guide**.
- The default layout is a list in story order. Each row shows the story time as typed, the card's
  title and summary, its chapter and scene number in reading order ("Ch 4 · scene 2"), its point
  of view and location. Selecting a row opens the card in **Scenes**; **Show in chapter** opens the
  chapter at the passage for an in-text card.
- A row read *before* the row above it (a flashback, or a later chapter told earlier) is marked
  "Told earlier, in chapter 2" so non-linear structure is visible.
- **By point of view** switches to lanes: one column per point of view, rows still in story order,
  so it's clear whose story is moving when. Cards with no point of view go in a last lane, "No
  point of view".
- **Unplaced** lists the other cards with their reason: "No story time", "Lantern can't read
  'Before the war'", or decision 3's message. Each opens its card.
- Gaps of more than a day between consecutive placed rows show as a thin divider labelled with the
  gap ("3 days later", "2 years later").
- Empty state: "Give scene cards a story time in **Scenes** (When) to see them here in story order."
- Works offline from the cached scene list, read-only like **Scenes**. Phone width: the list only;
  lanes become the list with a point-of-view label on each row.

### 5.3 Tests

- `arrangeTimeline`: story order with reading-order ties; the book's kind chosen by majority, the
  other kind unplaced with its reason; unread and empty times unplaced; lanes in first-appearance
  order; jumps marked for flashbacks and not for linear runs; `end` for durations, whole days and
  instants.
- The view renders rows, lanes, the unplaced list, gap dividers and the empty state.

---

## 6. Step 3: checks that know the timeline

### 6.1 Clashes (`src/timeline.ts`)

```ts
export interface Clash { pov: string; a: TimelineRow; b: TimelineRow }
export function findClashes(timeline: Timeline): Clash[];
```

Two placed rows clash when they share a point of view (compared case-insensitively, trimmed, not
empty), their `[start, end]` ranges overlap, and both have locations that differ (case-insensitive,
trimmed; an empty location never clashes). Each pair is reported once.

- The Timeline view shows clashes at the top: "Mara is at the Harbour and at the Lighthouse on
  Day 3, evening", each opening both cards. Rows involved are marked.
- The **Scenes** view marks a card in a clash with a quiet "Clashes with ‹card›" line.

### 6.2 Story times in the continuity and whole-book checks

- **Whole-book check** (`worker/bookCheck.ts`): each `<chapter>` gains its scene cards'
  story times, as `<scene title="…" when="Day 3, evening" pov="Mara" location="Harbour"/>` lines
  before the text, only for cards that have any of these. The `timeline` finding kind's
  description adds: "Scene cards give the writer's intended story times; flag text that
  contradicts them, and cards that contradict each other."
- **Continuity check** (`worker/handlers/claude.ts`): the chapter's own cards are sent the same
  way, plus the story times of the scenes immediately before and after it in story order, so a
  chapter can be checked against its neighbours in time.
- No new finding kinds and no change to how findings are shown.

### 6.3 Tests

- `findClashes`: same point of view and overlapping times at different places clash; same place,
  different points of view, touching ranges, empty locations and unplaced cards don't; whole-day
  times overlap anything that day; each pair once.
- The whole-book and continuity prompts include scene lines with escaped attributes only for cards
  with story details, and nothing for a book without them.

---

## 7. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Story time on scene cards | `main` |
| 2 | The Timeline view | 1 |
| 3 | Checks that know the timeline | 2 (clashes) and 1 (prompts) |

Each PR body names its step and ends with `Fixes #<issue>`.
