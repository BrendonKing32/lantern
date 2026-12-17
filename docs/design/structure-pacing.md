# Structure and pacing: implementation spec

> **Status: Shipped** — Phase 3, item 7; [PR #212](https://github.com/BrendonKing32/lantern/pull/212), [PR #213](https://github.com/BrendonKing32/lantern/pull/213), and [PR #214](https://github.com/BrendonKing32/lantern/pull/214).
> This is the original build spec; its numbered steps
> and descriptions of the former behavior are historical. Use the current code and README for
> shipped behavior.

Phase 3, item 7 (see [`docs/roadmap.md`](../roadmap.md)). **Analytics** today is about writing
habits: words per day, streaks, hours of the day. Revision needs analytics about the book itself.
This item adds a **Book** page to **Analytics** that measures the manuscript as it stands:

1. **Lengths and revision status:** every chapter and scene measured in reading order, with
   unusually short and long ones marked, and the book's revision status at a glance.
2. **Point of view, location and dialogue:** each point of view's and location's share of the book,
   where in the book each point of view appears and goes missing, all taken from scene cards; and
   how much of each chapter is dialogue.
3. **The connector:** Claude can read the same measurements, so it can talk about the book's
   structure without reading every chapter.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Scene cards and passages are described in [`scenes-in-text.md`](scenes-in-text.md); revision status
in [`revision-workflow.md`](revision-workflow.md).

---

## 1. Decisions (fixed; do not revisit)

1. **Measure, don't judge.** The page reports lengths, shares and statuses. It never says a chapter
   is "too long" or a point of view "underused". Outliers are marked as *unusual for this book*,
   in words a writer can check ("About twice your typical chapter").
2. **Everything is computed from saved text and scene cards, on request.** No migration, no stored
   counts, nothing cached between requests. The Worker already reads every chapter for the scene
   listing (`sceneListing` in `worker/handlers/scenes.ts`); this item reuses it. Unsynced offline
   drafts aren't counted, and the page says "Based on saved text".
   This item stores nothing of its own, but `sceneListing` can still write: when a chapter's scene
   cards are stale it calls `afterChapterWrite`, which re-matches cards to passages and updates
   their rows. So the structure GET can update scene rows, exactly as opening **Scenes** does. That
   is expected; don't work around it.
3. **No Claude.** Every number comes from deterministic code in `shared/structure.ts`. Nothing
   leaves Lantern, and it works without a Claude key.
4. **A scene is a passage of chapter text.** Scene lengths come from `splitScenes`
   (`shared/scenes.ts`), so a chapter with scene breaks but no cards still has measured scenes. A
   passage tied to an in-text card carries that card's title, point of view, location and status.
   Cards not in the text have no words; they are counted as *not in the text* and never as length.
   "Planned" on this page always means a card's status, never this.
5. **Outliers are relative to the book's median, with fixed, explainable thresholds.** A chapter or
   scene is **long** at twice the median length or more, and **short** at half the median or less.
   Medians ignore empty chapters and scenes. Outliers are marked only when the book has at least 5
   non-empty chapters (for chapters) or 8 non-empty scenes (for scenes); below that the page shows
   lengths without marks.
6. **Names are compared as typed, ignoring case and surrounding spaces**, the same rule as timeline
   clashes. "Mara", "mara " and "MARA" are one point of view, shown with the spelling used on the
   most words (ties: the first in reading order). Names are not linked to Story Guide entries in this
   item.
7. **Dialogue is text inside quotation marks**, found by the same scanner the grammar checker uses
   (`dialogueRanges`, moved to `shared/dialogue.ts`). Books that mark speech another way (dashes,
   no marks) show little or no dialogue, and the page says how dialogue is found.
8. **Chapter totals use the chapter's own word count** (`chapters.word_count`), so the Book page
   agrees with the chapter list, the Corkboard and the target. Scene words are passage words, which
   can differ from the chapter total by a heading's few words.
9. **The page is read-only.** It opens chapters and passages; it changes nothing. Status changes stay
   where they are today (chapter list, Corkboard, Scenes).
10. **No new colours.** Bars use existing theme tokens. Statuses and outliers are told apart by fill
    strength, a pattern or an outline, *and* a text label, never by colour alone.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Passage** | A stretch of chapter text between scene breaks (`***`, `---`, a lone `#`), from `splitScenes`. |
| **Scene** | On this page, a passage. Named after its in-text card when it has one, else "Scene 3". |
| **Not in the text** | A card that isn't tied to a passage, in a chapter or unassigned, whatever its status. It has no words. |
| **Median** | The middle length of the book's non-empty chapters (or scenes). |
| **Long / short** | At least twice / at most half the median (decision 5). |
| **Share** | A point of view's or location's words as a part of the words in passages with cards. |
| **Absence** | The longest run of the book, in words, between two scenes of one point of view. |
| **Dialogue share** | Words inside quotation marks as a part of a chapter's words. |

## 3. Migrations

None. Each step adds a pure module, a route and UI.

---

## 4. Step 1: lengths and revision status

### 4.1 Shared module (`shared/structure.ts`)

A pure module with no I/O, used by the Worker (and by the connector in step 3):

```ts
import type { Act, ChapterMeta, ChapterRevisionStatus, SceneMeta, SceneStatus } from "./types";
import type { Passage } from "./scenes";

export interface StructureInput {
  acts: Act[];
  /** In book order, with each chapter's passages from splitScenes. */
  chapters: { chapter: ChapterMeta; text: string; passages: Passage[] }[];
  /** Every visible card, with passage_index set for in-text cards (as sceneListing gives them). */
  scenes: SceneMeta[];
}

export type Length = "short" | "long" | null;

export interface StructureScene {
  passage_index: number;
  words: number;
  length: Length;
  /** The in-text card on this passage, or null. */
  card_id: string | null;
  title: string | null;
  status: SceneStatus | null;
}

export interface StructureChapter {
  id: string;
  title: string;
  act_id: string | null;
  revision_status: ChapterRevisionStatus;
  words: number;            // chapters.word_count
  length: Length;           // null also for empty chapters
  scenes: StructureScene[]; // one per passage, in order
  not_in_text: number;      // cards in this chapter not tied to a passage, any status
}

export interface BookStructure {
  words: number;                          // sum of chapter words
  median_chapter: number | null;          // null when there are no non-empty chapters
  median_scene: number | null;
  marks_chapters: boolean;                // decision 5's minimum was met
  marks_scenes: boolean;
  acts: { id: string; title: string; words: number }[];  // in order; chapters with no act are not an act
  chapters: StructureChapter[];
  status: Record<ChapterRevisionStatus, { chapters: number; words: number }>;
  scene_status: Record<SceneStatus, number>;              // count of all cards, in text or not
  unassigned: number;                                     // cards with no chapter, any status
}

export function measureBook(input: StructureInput): BookStructure;
export function median(values: number[]): number | null;  // of the non-zero values; mean of the middle two for even counts, rounded
export function lengthMark(words: number, median: number | null, marks: boolean): Length;
```

`lengthMark` returns null for 0 words, when `marks` is false or `median` is null; `"long"` when
`words >= 2 * median`; `"short"` when `words <= median / 2`; otherwise null.

### 4.2 API

- `GET /api/projects/:id/structure` → `BookStructure`, in a new `worker/handlers/structure.ts`.
  It calls `sceneListing(env, id)` for the chapters, their text and passages and the cards, reads the
  acts, and returns `measureBook(...)`. Add the route to `worker/index.ts`.
- Add the types to `shared/types.ts` (re-exported from `shared/structure.ts` or defined there and
  re-exported, whichever matches how `storyTime.ts` did it) and the matching schema to
  `src/schemas.ts`, and `api.bookStructure(projectId)` to `src/api.ts`.

### 4.3 UI

- **Analytics** gets two tabs at the top: **Writing** (everything it shows today, unchanged) and
  **Book** (new). The last tab chosen is remembered per device (`localStorage`, wrapped in
  `try`/`catch` like other per-device settings). `AnalyticsView` keeps the Writing content; the
  Book tab is a new `src/components/BookStructure.tsx`.
- **Book** fetches the structure each time the tab is opened. Header: "**94,210** words in
  **32** chapters and **118** scenes · Based on saved text". Offline: "The Book page needs a
  connection." Error: "The Book page didn't load." with the error detail, like the Writing tab.
- **Lengths** panel: one row per chapter in reading order, under act headings when the book has
  acts (each heading with its words and share of the book: "Part Two · 31,400 words · 33%").
  - Each row: chapter title, words, and a horizontal bar scaled to the longest chapter. The bar is
    split into its scenes, each segment's width its share of the chapter, with a thin gap between
    segments.
  - A marked chapter shows a label after its words: "Long, about 2.3× your typical chapter" or
    "Short, about 0.4× your typical chapter" (the ratio to the median, one decimal). A marked
    scene's segment gets an outline, and the label appears in its tooltip and in the expanded row.
  - A median line runs down the panel, labelled "Typical chapter: 2,940 words".
  - Selecting a row expands it to list its scenes: name (card title, or "Scene 3"), words, mark,
    status, and "+2 not in the text" for cards not tied to a passage. Selecting a scene opens the chapter at
    that passage (the same `revealScene` path **Timeline**'s **Show in chapter** uses). **Open**
    on a chapter row opens the chapter.
  - Below the minimums of decision 5: "Lengths are marked once the book has 5 chapters with text."
    (or "8 scenes").
- **Revision status** panel:
  - A single strip across the panel: one segment per chapter in reading order, width by words,
    filled by its chapter status (Drafting: outline only; Revising: half fill; Done: full fill),
    with the chapter title in its tooltip. Selecting a segment opens the chapter. Empty chapters
    get a hairline segment so they aren't lost.
  - Totals beside it: "Done 12 chapters · 31,050 words (33%)", then Revising and Drafting.
  - Scene cards: "Scene cards: 20 planned · 64 drafted · 22 revising · 12 done", counting every
    card, plus "4 unassigned" when there are cards with no chapter.
- Empty novel: "Write a chapter to see the book's shape here."
- Phone width: the panels stack; rows keep the title above the bar.

### 4.4 Tests

- `median`: odd and even counts, zeros ignored, all zeros → null.
- `lengthMark`: exactly 2× and ½× the median mark; just inside doesn't; 0 words and too few chapters
  never mark.
- `measureBook`: passages become scenes in order with card titles and statuses from in-text cards;
  passages without cards are untitled; cards not in the text count as `not_in_text` per chapter and
  `unassigned`, whatever their status; act totals; status totals by chapters and words; scene-status counts include cards in
  and out of the text.
- The route returns the structure for a seeded novel (real SQL and in-memory R2), 404s for another
  or deleted novel.
- `BookStructure` renders lengths with act headings, marks and the median line, expands a chapter
  into scenes and opens a passage, renders the status strip and totals, the below-minimum note,
  and the empty, offline and error states. The Writing tab is unchanged and the tab choice is
  remembered.

---

## 5. Step 2: point of view, location and dialogue

### 5.1 Dialogue (`shared/dialogue.ts`)

Move `src/dialogue.ts` and its test to `shared/dialogue.ts` unchanged, and update the imports in
`src/grammar.ts`. Add:

```ts
/** Words inside quoted speech in `text`, counted with countWords. */
export function dialogueWords(text: string): number;
```

It counts the words of each range from `dialogueRanges`, quotation marks included (they add no
words).

### 5.2 Additions to `shared/structure.ts`

```ts
export interface StructureScene {
  // …step 1 fields…
  pov: string;           // the card's, trimmed, or "" with no card
  location: string;
  dialogue_words: number;
}

export interface StructureChapter {
  // …step 1 fields…
  dialogue_words: number;   // dialogueWords(text)
}

export interface ShareRow {
  name: string;             // display spelling (decision 6)
  words: number;            // words of its passages
  scenes: number;           // passages with it
  not_in_text: number;      // cards with it not tied to a passage, any status
  /** Chapter ids where it has at least one passage, in reading order. */
  chapters: string[];
  /** Longest run between two of its passages, or from the start or to the end of the book. */
  absence: { words: number; after_chapter: string | null; before_chapter: string | null } | null;
}

export interface BookStructure {
  // …step 1 fields…
  pov: ShareRow[];           // by words, descending
  locations: ShareRow[];
  /** Words in passages with a card, the base for shares. */
  carded_words: number;
  /** Words in passages with a card but an empty point of view / location, and with no card. */
  no_pov_words: number;
  no_location_words: number;
  uncarded_words: number;
  dialogue_words: number;
}
```

- **Shares** are of `carded_words`, so a book only half covered by cards still shows sensible
  shares, and the page states the coverage ("Scene cards cover 62% of the book").
- **Absence** is measured in words of passages in reading order between one of a point of view's
  passages and its next, including from the start of the book to its first and from its last to the
  end. `after_chapter` / `before_chapter` name the chapters either side (null at the book's ends).
  It is null when the point of view has no passages. Absence is computed for points of view only.

### 5.3 UI (added to the Book tab)

- **Point of view** panel:
  - One row per point of view: name, words, share ("Mara · 41,300 words · 52% · 38 scenes"), and
    "+3 not in the text" when it has cards not tied to a passage. A last row "No point of view" for carded passages
    without one, when there are any.
  - Under each row, a thin **presence strip** the width of the book: one cell per chapter in
    reading order, width by words, filled where the point of view has a passage. This makes long
    stretches without a point of view visible beside the others.
  - When a point of view's absence is more than a quarter of the book's words: "Not seen for
    23,800 words, between Chapter 8 and Chapter 15" (or "from the start until Chapter 6", "after
    Chapter 27"). Selecting it opens the chapter after the gap.
  - Coverage line: "Scene cards cover 62% of the book. Tie cards to passages in **Scenes** to
    measure the rest." Hidden at 100%.
  - No points of view at all: "Give scene cards a point of view in **Scenes** to see each
    one's share of the book."
- **Locations** panel: the same rows and coverage line, without presence strips or absences, and
  "No location" in place of "No point of view". The ten largest are shown, then "Show all 23".
- **Dialogue** panel:
  - One row per chapter in reading order: title and a bar split into dialogue and narration, with
    the dialogue share as a number ("34% dialogue"). A line marks the book's share ("Book: 29%").
  - Selecting a chapter lists its scenes' dialogue shares, and selecting a scene opens it.
  - A note under the heading: "Dialogue is text inside quotation marks."
  - When the whole book is under 2% dialogue but has more than 5,000 words: "Lantern finds
    dialogue by quotation marks. If your book marks speech another way, this panel won't
    see it."

### 5.4 Tests

- `dialogueWords`: curly and straight quotes, an apostrophe that isn't a quote, a speech left open
  across paragraphs, no dialogue.
- The moved dialogue tests still pass from `shared/`, and grammar checking is unchanged.
- `measureBook`: names grouped ignoring case and spaces with the majority spelling; shares of carded
  words; not-in-the-text counts; the no-point-of-view, no-location and uncarded totals; presence chapters;
  absence at the start, in the middle and at the end, and null with no passages; dialogue per scene,
  chapter and book.
- The UI renders the point of view rows with presence strips and the long-absence line, the
  coverage line and its 100% case, the locations list with **Show all**, the dialogue bars and book
  line, the quotation-mark note, and each empty state.

---

## 6. Step 3: the connector

- A read-only tool `get_book_structure` (`worker/mcp/tools.ts`), taking `novel_id` and returning the
  same `BookStructure` as JSON, trimmed for size: scenes keep `passage_index`, `title`, `words`,
  `length`, `pov`, `location`, `status` and `dialogue_words`; chapters keep `id`, `title`, `act_id`,
  `revision_status`, `words`, `length`, `not_in_text`, `dialogue_words` and their scenes. Its description:
  "Measurements of the whole book: chapter and scene lengths with unusually long or short ones
  marked, revision status, each point of view's and location's share of the words, and dialogue
  per chapter. Computed from saved text and scene cards; reads no chapter text into the reply."
- It uses the same `measureBook` path as the route, so the two never disagree.
- Add it to the README's connector tool list.

### 6.1 Tests

- The tool returns the trimmed structure for a seeded novel, matching the route's numbers, and
  refuses an unknown novel.

---

## 7. Not in this item

- Readability scores, sentence-length or "pace" curves, or any measure that rates prose.
- Comparing structure between milestones.
- Claude's reading of the structure (the connector tool makes this possible from the writer's own
  client).
- Linking points of view and locations to Story Guide entries, or aliases.
- Changing statuses, cards or text from the Book page.

## 8. README

Each step updates **Using it**: under **Analytics**, describe the **Writing** and **Book** tabs and
what each Book panel shows, including how outliers are decided (twice or half the typical length)
and how dialogue is found.

## 9. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Lengths and revision status | `main` |
| 2 | Point of view, location and dialogue | 1 |
| 3 | The connector | 2 |

Each PR body names its step and ends with `Fixes #<issue>`.
