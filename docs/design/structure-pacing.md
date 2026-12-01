# Structure and pacing: implementation spec

Phase 3, item 7 (see [`docs/roadmap.md`](../roadmap.md)). Writing analytics show the writer's
habits; this view shows the shape of the saved book for revision:

1. **Lengths:** chapters and passages in reading order, with unusually short or long ones marked.
2. **Point of view and location:** the share of the book represented by each scene card label.
3. **Dialogue and narration:** an estimate for each chapter.
4. **Revision status:** chapter and scene statuses across the book at a glance.

Execute **one step at a time**, each as its own issue and pull request. Read the whole document,
then do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If this spec is wrong against the code, say so in
the pull request instead of inventing a different design.

See [`scenes-in-text.md`](scenes-in-text.md) for passages and matching, and
[`revision-workflow.md`](revision-workflow.md) for revision statuses.

## 1. Decisions (fixed; do not revisit)

1. **A read-only view of the saved book.** No text, cards, statuses, History, daily words or
   streaks are changed by the analysis. It does not send prose to Claude, the connector, or a
   third party. It is not part of exports, backups or reader links.
2. **Reading order, not story time.** Include non-deleted chapters in chapter order and their
   passages in text order. Deleted chapters and their cards are excluded. Unassigned cards and
   cards not matched to text are planning notes, not manuscript words.
3. **Use Lantern's existing counts.** Chapter length is `countWords` of the saved chapter.
   Passage length is `splitScenes`'s `words`, including a matching chapter-title heading. Empty
   chapters and empty passages are shown as zero, but are not length outliers.
4. **Shares measure passage words, not card counts.** A matched, confirmed card supplies its
   passage's point of view and location independently. A missing label, placeholder or unconfirmed
   match goes in the corresponding **Not attributed** bucket; do not guess. Every passage is
   counted once in each distribution. The denominator is all passage words, including unattributed
   words. Show it explicitly: in unusual Markdown the sum of passage counts can differ from the
   whole-chapter counts because `countWords` is applied to each passage separately.
5. **Dialogue is an estimate, not a judgment.** Use the existing quote heuristic, not AI; quoted
   thoughts or quotations can be counted as dialogue, and unquoted speech can be missed. Do not
   rewrite text or infer a speaker.
6. **Statuses are the writer's labels.** Chapter and scene status are separate; neither is
   inferred from the other. Counts of cards include planned and unassigned cards, but never
   placeholders, which have no status.
7. **Saved means server-saved.** Like today's **Analytics**, the view requires a connection.
   It never silently presents cached data as current, or treats local unsynced drafts as saved.
   Tell the writer to connect and sync drafts to include them. Refresh on re-entering the view
   and offer a refresh button; do not promise a live update while it is open.
8. **No new colours or dependencies.** Use existing theme tokens and text labels, not colour
   alone. The view and its data must be usable by keyboard, screen reader and at phone width.

## 2. Glossary

| Term | Meaning |
|---|---|
| Passage | Text between top-level scene breaks, including the first and last passages; a chapter without breaks has one. |
| Placeholder | A passage without a matched scene card. |
| Unconfirmed | A suggested card-to-passage match the writer has not confirmed in **Scenes**. |
| Outlier | A non-empty length outside the book's own range defined in section 4. |
| Not attributed | Passage words without a confirmed match and non-empty label for the distribution being shown. |

## 3. Migrations and data

No migration or persisted aggregate is needed. Compute from saved chapter text and existing
metadata on request; do not write an analytics cache. In particular, analysis must not trigger
scene-listing's repair, which can change card status. Keep writing-habit analytics and its API
intact.

## 4. Step 1: chapter and scene lengths

### 4.1 Data and API

Add `GET /api/projects/:id/structure`, requiring the same project access as the existing project
analytics route. Add its handler in `worker/handlers/`, route in `worker/index.ts`, response types
in `shared/types.ts`, validation in `src/schemas.ts`, and client method in `src/api.ts`. Return
only counts and identifiers, not chapter text or scene excerpts:

```ts
interface Structure {
  chapters: {
    id: string; title: string; words: number; revision_status: ChapterRevisionStatus;
    passages: {
      index: number; words: number;
      scene: { id: string; title: string; pov: string; location: string;
        status: SceneStatus; unconfirmed: boolean } | null;
    }[];
  }[];
}
```

Extract a read-only snapshot path from `sceneListing` in `worker/handlers/scenes.ts`, sharing
its `splitScenes` and `matchScenes` logic, but without `reconcileChapter` or `afterChapterWrite`.
The existing scene listing keeps its repair behavior. Read each chapter's row and R2 object once,
then match its cards against those exact passages. A listing's passage indexes cannot safely be
applied to a later chapter read. Use `countWords` on that text for chapter words and
`passage.words` for passage words; never use the card's stored word count to attribute a
different text version. Match by chapter ID and passage index, at most one card per passage; a
missing or ambiguous match is a placeholder. Do not expose anchors. If a stale card has not
yet been repaired by the normal scene-listing path, do not invent a match for it.

These are per-chapter snapshots, not a transaction across the book. If a chapter is locked for
a move, its R2 object is missing or cannot be read, or its text version is unknown or differs
from its chapter row's version, fail the request with a retryable error rather than combine
versions or substitute empty text. Recheck the row's version and move lock after reading each
object; a change during the read also fails the request. Do not return a partial book as
complete. Bound concurrent R2 reads as needed for large books. A save or card edit during the
request may appear on the next refresh; do not claim a book-wide atomic snapshot.

### 4.2 Lengths and outliers

In a pure, tested client module calculate chapter and passage outliers separately. From the
positive lengths sorted ascending, use the median (mean of the middle two for an even count).
With fewer than three positive lengths, mark none. Otherwise mark a length **Short** if it is
strictly below half the median, or **Long** if strictly above twice the median. Equal thresholds
are not outliers. Show the median, thresholds and sample size in the view so the writer can
interpret the markers; they are prompts to review, not errors.

Add a **Book structure** section to **Analytics**, clearly separate from the existing 30-day
writing-habit panels. Show chapter lengths in reading order and each chapter's passages in
passage order, with words and any outlier label. Use card titles where matched, mark unconfirmed
matches, and label placeholders **No card**. Include zero lengths and an empty-book state.
Chapter titles open the chapter in **Write** using the existing navigation. Use a labelled list
or chart with equivalent text values, not hover-only information. On a load or refresh failure
show what happened and a retry action; never display old results as fresh.

### 4.3 Tests and README

- Worker tests use the D1 and R2 doubles: ordering, deleted chapters, empty text, matching,
  placeholders, unconfirmed and unassigned cards, and the same-read/version/lock failure cases.
  Check no prose or anchors are returned and no manuscript or writer metadata is changed.
- Pure tests cover zeroes, small samples, even medians, thresholds, ties and independent chapter
  and passage populations. UI tests cover reading order, labels, navigation, empty, loading,
  offline, failure and retry states, including accessible values.
- Update README **Using it** with saved-only behavior, passage definitions and outlier rule.

## 5. Step 2: point of view and location

Use the step 1 response; no new API or migration. In the pure module make two distributions
independently. For each confirmed matched card, trim the relevant label and group labels
case-insensitively with `toLowerCase()`; display the first trimmed spelling in reading order.
Do not split labels on commas, resolve story guide links or merge aliases. Whitespace-only
labels, placeholders and unconfirmed matches contribute to **Not attributed**. Cards not
matched to a passage contribute nothing, even when assigned to a chapter. Keep a zero-word
passage visible in lengths but it contributes no words to a distribution.

Show words and percentage for each label and **Not attributed**, in descending word order with
ties by first appearance; put **Not attributed** last. Percentages are `100 * words / total
passage words`, displayed to one decimal place independently (so rounded values may not total
100%). If the denominator is zero, show **No passage words yet** instead of percentages.
Explain that missing labels or unconfirmed cards can be fixed in **Scenes**, and show the total
passage-word denominator and the sum of chapter words if different.

Test independent missing labels, case and whitespace grouping, unconfirmed matches, unassigned
and unmatched cards, placeholders, zero words, ties, rounding and the denominator discrepancy.
Test the display and empty state. Update README **Using it** with the denominator and how to
attribute words.

## 6. Step 3: dialogue and narration

Extend the structure response with integer `dialogue_words` and `narration_words` per chapter.
Compute them from the same saved chapter text used for step 1. Move the pure `dialogueRanges`
heuristic and its helpers from `src/dialogue.ts` to `shared/dialogue.ts` so the Worker and grammar
checker use the same implementation; preserve the grammar checker's current behavior and tests.

Refactor the existing word counter to expose its exact Markdown-cleaning and word-tokenization
steps without changing `countWords`. Apply those same cleaning steps to the whole chapter, then
find dialogue ranges in the cleaned text and tokenize it with the existing Unicode word regex.
Count a token as dialogue when its entire range is inside a dialogue range, otherwise narration.
This keeps `dialogue_words + narration_words === countWords(chapterText)`, including Markdown
links and fenced code, without counting quote marks as words. The existing heuristic scans each
line separately: curly and straight double quotes and curly single quotes may run to line end
when unclosed; straight single quotes require a close and apostrophes are handled conservatively.
It does not detect dash-led speech or distinguish quotations from speech.

Show each chapter's two word counts and percentages, in reading order, labelled **Estimate**,
with a short explanation of those limitations. For zero words show counts of zero and a dash
instead of percentages. Make the counts available as text as well as any visual bar.

Test the invariant and heuristic on straight and curly quotes, apostrophes, unclosed and
multi-line speech, dialogue tags, Markdown links, images, fenced code, empty chapters and
unquoted or dash-led speech. Retain the grammar tests; test API validation and the view's
percentages, zero state and estimate label. Update README **Using it** with the method and
limitations.

## 7. Step 4: revision status at a glance

Keep the chapter `revision_status` from step 1. Extend the response with a separate list of
visible scene cards containing `id`, `title`, nullable `chapter_id`, `status`, `matched` and
`unconfirmed`, including assigned but unmatched and unassigned cards. `matched` means the card
is matched to a passage in this snapshot, not merely that its stored `in_text` flag is set.
Order assigned cards by
chapter then card position, unassigned cards last by position; break ties by ID. Use the same
read-only scene snapshot as step 1. Do not duplicate passage rows in status totals.

Show every chapter in reading order with **Drafting**, **Revising** or **Done**, plus counts
of chapters in each status. Separately show counts of scene cards in **Planned**, **Drafted**,
**Revising** and **Done**, and a list grouped by chapter plus **Unassigned**. Mark cards not
matched to text and unconfirmed matches; placeholders have no status. Show empty states for
no chapters and no cards. Chapter titles open **Write**; provide a way to open **Scenes** for
card changes. This is read-only, not a new status editor.

Test all statuses, empty and deleted chapters, mixed chapter/card statuses, unmatched,
unconfirmed and unassigned cards, and no double-counting of matched cards or placeholders.
Test the display, ordering, navigation and empty states. Update README **Using it** to describe
the two independent status summaries.

## 8. Build order

| Step | Issue / pull request | Depends on |
|---|---|---|
| 1 | Saved book lengths and outliers | This spec |
| 2 | Point-of-view and location shares | Step 1 |
| 3 | Dialogue and narration estimates | Step 1 |
| 4 | Revision status overview | Step 1 |

Each step includes its own tests and README update. Steps 2–4 are built in the order above;
none changes the manuscript or the existing writing-habit calculations.
