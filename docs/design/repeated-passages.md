# Repeated passages in Search: implementation spec

> **Status: Shipped** — [PR #333](https://github.com/BrendonKing32/lantern/pull/333) and
> [PR #334](https://github.com/BrendonKing32/lantern/pull/334) implement the two steps.

The [consistency fixes](consistency-fixes.md) made a **Search** result open on its own match
rather than the word's first occurrence. They left one known limit (step 1, decision 6): if the
stretch of text a result sends to the editor appears more than once in the chapter, the editor
selects the first copy, whichever result was opened. This spec closes that limit for novel
**Search** and **Search series**. It adds no new view and changes no stored data.

Implement one numbered step per pull request, in order. Each must leave `main` working:
`npm test`, `npm run typecheck` and `npx vite build` pass, and the browser tests named in the step
pass under `npm run test:e2e`. Update the README's **Using it** section as each step says. If the
code no longer matches this spec, describe the difference in the pull request rather than
redesigning around it. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

Neither step reads, writes or reformats chapter text, adds to daily words, or needs a migration.

## When it happens

A result's stretch is the match plus up to 40 characters each side, never past its line
(`matchQuote` in `shared/searchQuote.ts`). A line shorter than about 80 characters is sent whole.
So the stretch repeats whenever a short line repeats, which is common in fiction:

- dialogue lines such as `"No."`, `"Yes."` or `"I know."`;
- a refrain, chant or repeated sign-off;
- a line that is only the searched word or name, such as a heading inside the chapter.

Searching `No.` in a chapter with five `"No."` lines gives five results today, and every one
selects the first.

## What happens today

- `locate(doc, quote)` in `src/editorPassage.ts` tries `doc.indexOf(quote)`, then a loose
  case- and whitespace-insensitive match, then the quote's first six words. Each try takes the
  first hit. `revealQuote` selects what `locate` found. `EditorControls.reveal(quote)` in
  `src/components/editorControls.ts` calls `revealQuote` (`ChapterEditor.tsx`).
- Novel **Search** (`src/components/SearchPanel.tsx`) calls `onOpen(match.chapterId, match.quote)`.
  `ProjectView.tsx` calls `openQuote(chapterId, quote)`, which retries `reveal` until the editor
  has loaded.
- **Search series** (`src/components/SeriesSearchView.tsx`) links each result to
  `chapterFindHash(projectId, chapterId, quote)`, an address like `#/p/:id/:chapter?find=…`.
  `src/router.ts` reads `find`, and `ProjectView.tsx`'s `find` effect calls `openQuote`.
- Other callers of `reveal` and `openQuote` (check findings, margin notes, reader comments,
  milestones, the revision pass) send quotes of their own and are not part of this spec.

The split of `ChapterEditor.tsx` has shipped, so changing `reveal` no longer needs to wait for it.

## Decisions

1. **The hint is an occurrence number.** With its quote, a result sends `occurrence`: how many
   exact copies of the quote start before this one in the text the search read, counted from 0.
   The editor selects that copy. An occurrence number is more reliable than a character
   position: typing elsewhere in the chapter doesn't change it, and it only goes wrong if a new
   copy of the same stretch is added or removed before the match.
2. **One way to count, in one place.** Add two helpers to `shared/searchQuote.ts`, used by novel
   **Search**, the Worker and `locate`:
   - `matchQuoteAt(line, column, length) → { quote, start }`. It returns the same `quote` as
     `matchQuote`, plus `start`, where that quote begins on `line` after trimming. `matchQuote`
     becomes a wrapper that returns `quote` only, so its callers and tests don't change.
   - `occurrenceAt(text, quote, position) → number`: the number of places before `position`
     where `quote` starts. Copies may overlap, so each search starts one character after the
     last copy found (`indexOf(quote, last + 1)`).
   - `nthIndexOf(text, quote, n) → number`: where the copy numbered `n` starts, using the same
     stepping, or −1 if there are fewer copies.
3. **Novel Search.** `SearchMatch` in `src/search.ts` gains `occurrence`. `quoteAt` uses
   `matchQuoteAt` to find where the quote starts in the content (line start plus `start`) and
   calls `occurrenceAt` with that position. The content is what Search already read, including
   drafts on this device and the editor's latest text for the open chapter, so the count matches
   the text the editor will show. The result button calls
   `onOpen(match.chapterId, match.quote, match.occurrence)`.
4. **Series search.** `SeriesSearchMatch` in `shared/types.ts` gains `occurrence: number`, with
   the matching field in `src/schemas.ts`. To count, the series handler needs the chapter text
   and where the match's line starts in it. `LineMatch` in `worker/search.ts` gains `offset`
   (where the line starts in the chapter text) and `text` (the chapter text the line came from,
   already in memory). `search_book`'s output, built by `findMatches`, does not change. The count
   is taken from saved text, as series search always is.
5. **Through the address.** `chapterFindHash(projectId, chapterId, text, occurrence?)` adds
   `nth=<occurrence>` when the occurrence is above 0, so the address is unchanged for the
   common case. `src/router.ts` reads `nth` into `Route.findOccurrence`, accepting only a whole
   number of 0 or more and ignoring anything else. `App.tsx` passes it to `ProjectView`, whose
   `find` effect hands it to `openQuote`. Dropping `find` from the address after opening also
   drops `nth`.
6. **In the editor.** `locate(doc, quote, occurrence = 0)`, `revealQuote(…, occurrence)`,
   `EditorControls.reveal(quote, occurrence?)` and `openQuote(chapterId, quote, occurrence?)`
   gain the optional hint. Only the exact try uses it: `locate` takes the copy numbered
   `occurrence`, and if there are fewer copies, the first exact copy, as today. The loose and
   first-six-words tries ignore the hint and take the first hit, as today; they only run when
   the text has changed since the search, and a count from the old text can't be trusted then.
   Callers that pass no hint behave exactly as before.
7. **What gets selected.** The whole stretch is still selected, as now. Narrowing the selection
   to just the matched word is a separate change and is not in this spec.
8. **Known limits.**
   - Series search counts copies in saved text. If this device has an unsaved draft of that
     chapter that adds or removes a copy of the stretch before the match, the editor selects the
     copy next to it. The chapter still opens on the right stretch of text.
   - If the chapter changed between searching and opening so that the copy no longer exists,
     the first copy is selected, as today.

## 1. Novel Search selects the right copy

Decisions 2, 3 and 6, plus `openQuote`'s new argument in `ProjectView.tsx`.

### Tests

- `shared/searchQuote.test.ts` (new; `matchQuote` is tested today in `src/search.test.ts`):
  - `matchQuoteAt` returns the same quote as `matchQuote` for a long line, a short line, and a
    match at either end, and its `start` points at that quote in the line;
  - `occurrenceAt` counts 0, 1 and 2 for three copies of `"No."` on separate lines, and counts
    overlapping copies (`"ha ha"` in `"ha ha ha"` has copies at 0 and 3);
  - `nthIndexOf` gives each copy's position and −1 past the last.
- `src/editorPassage.test.ts`: `locate` with occurrence 2 selects the third exact copy; with
  an occurrence past the last copy, the first; with no exact copy, the loose match, ignoring
  the hint; with no occurrence, the first copy, as today.
- `src/search.test.ts`: a chapter with `"No."` on three lines gives three matches with the same
  quote and occurrences 0, 1 and 2. A word three times on three different long lines still gives
  three different quotes, each with occurrence 0.
- `src/components/SearchPanel.test.tsx`: opening the second of three identical results calls
  `onOpen` with occurrence 1.
- Browser, in `e2e/novel-search.spec.ts`:
  The selected text alone can't tell identical copies apart, and typing over it would change the
  chapter, so these tests check which editor line holds the selection: the `.cm-line` around
  `window.getSelection().anchorNode`, and the text of the line after it.
  - **The same line three times.** Create a chapter whose paragraphs alternate `"No."` with three
    different sentences. Search `No.` and open **Match 3**. The selection is on a `"No."` line
    and the line after it is the third sentence.
  - **An unsaved local edit.** Offline, type a new `"No."` paragraph at the start of the chapter,
    then search `No.` and open **Match 4**, the original third line. The line after the
    selection is still the third sentence. Go back online afterwards.
  - The existing three tests in that file pass unchanged.

### README (**Using it**)

In **Search**, after "even when the word appears many times in the chapter", add: "or the same
line is repeated".

## 2. Series search selects the right copy

Decisions 4 and 5.

### Tests

- `worker/seriesViews.test.ts`: a saved chapter with `"No."` on three lines gives three matches
  with the same quote and occurrences 0, 1 and 2. Existing expectations change only by the new
  field.
- `worker/search.test.ts` (new): `lineMatches` gives each match's `offset`, where its line starts
  in the chapter text. `search_book`'s output in `worker/mcp.test.ts` is unchanged.
- `src/router.test.ts`: `chapterFindHash` leaves out `nth` for occurrence 0 and adds it above 0;
  parsing reads `nth=2` as 2, and ignores `nth=-1`, `nth=1.5` and `nth=abc`.
- Browser, in `e2e/series-views.spec.ts`: in a series novel, save a chapter with `"No."` on
  lines, alternating with three different sentences. Use **Search series** to find `No.` and
  open the third result. The line after the selection is the third sentence, checked as in step
  1. Back returns to the results, as today.

### README (**Using it**)

In **Series**, change "open one to go to that chapter in its novel with the passage selected" to
"open one to go to that chapter in its novel with that match selected, even if the same line
appears more than once".

After step 2, update [`consistency-fixes.md`](consistency-fixes.md)'s decision 6 in step 1 to
link here, and mark this spec shipped in the roadmap.
