# Consistency fixes after Series: implementation spec

> **Status: Shipped** — [PR #313](https://github.com/BrendonKing32/lantern/pull/313),
> [PR #315](https://github.com/BrendonKing32/lantern/pull/315) and
> [PR #316](https://github.com/BrendonKing32/lantern/pull/316) implement the three steps.

Series ([PR #299](https://github.com/BrendonKing32/lantern/pull/299),
[PR #301](https://github.com/BrendonKing32/lantern/pull/301) and
[PR #302](https://github.com/BrendonKing32/lantern/pull/302), spec in
[`phase-4.md` §5](phase-4.md#5-item-3-series)) left three places where the novel and series views
behave differently. This spec closes them. It adds no new feature and changes no stored data.

Implement one numbered step per pull request. The steps are independent and can land in any
order. Each must leave `main` working: `npm test`, `npm run typecheck` and `npx vite build` pass,
and the browser tests named in the step pass under `npm run test:e2e`. Update the README's
**Using it** section as each step says. If the code no longer matches this spec, describe the
difference in the pull request rather than redesigning around it. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

None of these steps reads, writes or reformats chapter text beyond what a step names, adds to daily
words, or needs a migration.

## Coordination with the `ChapterEditor.tsx` split

Another spec splits `src/components/ChapterEditor.tsx`. **None of the three steps edits
`ChapterEditor.tsx`.** They rely on two things it already does, and the split must keep both:

- `EditorControls.reveal(quote)` selects a passage found by `locate` (exact text first, then a
  loose, case- and whitespace-insensitive match, then the first six words). Step 1 depends on it.
- Changing the `entries` prop dispatches `entriesChanged` and rechecks grammar without touching
  the document, the draft or the selection. Step 3 depends on it.

So the steps can land before, during or after the split. If the split changes either behaviour,
the step that depends on it should say so in its pull request.

| Step | Files it changes | Touches `ChapterEditor.tsx` | Touches `ProjectView.tsx` |
|---|---|---|---|
| 1 | `src/search.ts`, `src/components/SearchPanel.tsx`, a new shared helper, `worker/handlers/seriesViews.ts` (import only) | No | No |
| 2 | `worker/search.ts`, `worker/handlers/seriesViews.ts`, `worker/index.ts`, `shared/`, `src/schemas.ts`, `src/api.ts`, `src/components/BibleView.tsx`, `src/components/SeriesGuideView.tsx` | No | No |
| 3 | `src/components/useStoryGuideEntries.ts` | No | No |

## 1. The novel Search lands on the exact match

### What happens today

- The novel **Search** view is `src/components/SearchPanel.tsx`. It reads every chapter with
  `chapterText` (this device's draft, else the cached copy, else the Worker) and uses the editor's
  latest text for the open chapter. `findBookMatches` in `src/search.ts` returns a `SearchMatch`
  per match with `text` (the matched characters only) and `index`.
- A result calls `onOpen(match.chapterId, match.text)`. `ProjectView.tsx` passes that to
  `openQuote`, which opens the chapter and calls `editorControls.current.reveal(quote)`.
- `reveal` uses `locate` in `ChapterEditor.tsx`, whose first try is `doc.indexOf(quote)`. Given one
  word, it selects that word's **first** occurrence in the chapter, whichever result was opened.
- Series search (#302) instead sends a `quote`: up to 40 characters each side of the match,
  within its line, cut from the saved text, with the `…` markers stripped and the ends trimmed
  (`lineExcerpt(m, 40, 40)` in `worker/handlers/seriesViews.ts`). It reaches the same `openQuote`
  through `#/p/:id/:chapter?find=`, which `ProjectView.tsx`'s `find` prop handles.

### Decisions

1. **Send the same stretch.** `SearchMatch` gains `quote`: the same rule as series search, up to
   40 characters before and after the match, never past the line the match is on, from the text
   Search read (drafts on this device included), with no `…` and both ends trimmed. The result
   button calls `onOpen(match.chapterId, match.quote)`. `match.text` stays for the replace
   examples.
2. **One rule, one place.** Move the stretch rule into a small shared helper, for example
   `matchQuote(line, column, length)` in `shared/searchQuote.ts`, and use it from both
   `src/search.ts` and `worker/handlers/seriesViews.ts`. Series search output must not change:
   `worker/seriesViews.test.ts` keeps passing unchanged. `findBookMatches` already has the content
   and `index`; it finds the line around the index (from the last `\n` before it to the next one
   after the match) and calls the helper with the column on that line.
3. **The excerpt is not the quote.** The result list keeps its whitespace-collapsed `excerpt` for
   display. Only the exact `quote` goes to the editor, since the collapsed excerpt wouldn't be
   found exactly.
4. **What gets selected.** As with series search, the editor selects the whole stretch, which
   contains the match. Narrowing the selection to the matched word would need a change to
   `reveal` in `ChapterEditor.tsx`; that is left out so this step stays clear of the split.
5. **When the text moved.** If the chapter changed between searching and opening the result (it
   was saved from another device, or the open chapter was edited further), the exact stretch may
   no longer be there. `locate` then falls back to its loose match, as it does for series search
   and note passages. If nothing matches, the chapter opens without a selection, as today.
6. **Known limit, same as series.** If the same stretch appears twice in a chapter (a repeated
   line, or a line that is only the word), the first occurrence is selected. The pull request
   should not try to fix this; it needs `reveal` to take a position hint. (Fixed later by
   [`repeated-passages.md`](repeated-passages.md).)
7. **Replace.** **Replace across the book** is a separate, literal replace-all with its own
   preview. It does not use results or quotes, and its preview, version checks, History copies
   and draft handling don't change. One fix that follows from this step: after **Replace all**
   succeeds, the result list above it shows text that no longer exists, so its quotes can't be
   found. Clear the result list and set the search status to "Search again to see the changed
   text." A failed or cancelled replacement leaves the results as they were.

### Tests

- `src/search.test.ts`:
  - a word three times in one chapter gives three different quotes, each containing its match;
  - the quote never crosses a line break and keeps the line's own spacing and case;
  - a match at the start or end of a line, and a line shorter than 80 characters;
  - the shared helper gives the same quote as series search did for the same line (a fixture
    copied from `worker/seriesViews.test.ts`).
- `src/components/SearchPanel` (a new `SearchPanel.test.tsx` beside it, with `api`, `local` and
  `sync` mocked): opening the second result calls `onOpen` with that
  match's quote, and a successful **Replace all** clears the results and shows the new status.
- Browser, in `e2e/writing.spec.ts` or a new `e2e/novel-search.spec.ts`, against the real Worker:
  - **A word several times in a chapter.** Create a chapter with "lamp" in three different
    sentences. Search "lamp" and open **Match 3**. The selection
    (`window.getSelection().toString()`) contains "lamp" and words only the third sentence has.
  - **An unsaved local edit.** Go offline, type a new sentence containing "lamp" at the start of
    the chapter (so the text is only a draft on this device and every later match has moved),
    open **Search**, search "lamp" and open the match that was the original third. It selects the
    third sentence's stretch, not the new one. Go back online afterwards.
  - **The fallback.** Search, then save a changed chapter through the API (as another device
    would) that changes only the spacing inside one result's stretch, and open that result. The
    loose match still selects it.

### README (**Using it**)

In **Search**, change "open a result to jump to it in the chapter editor" to say that opening a
result selects that match and the words around it in the chapter, even when the word appears many
times; and that after **Replace all** the results are cleared, so search again to see the changed
text.

## 2. Mentioned in for series Story Guide entries

### What happens today

- A novel entry's **Mentioned in** is `Mentions` in `src/components/BibleView.tsx`. It runs in the
  browser over every chapter of the novel, reading each with `chapterText` (drafts on this device
  included). For each chapter it counts:
  - **links**: `[[…]]` links (`findLinks`) whose target name, compared with `linkKey`
    (trimmed, ignoring case), is the entry's name or one of its other names;
  - **unlinked**: the name or another name in running text outside any `[[…]]`, ignoring case,
    as a whole word (not preceded or followed by a letter or digit), longest names tried first.
  It lists chapters with either count, in chapter order, as "2 links, 1 unlinked", and says how
  many chapters weren't on this device. Deleted chapters are never in the list.
- Series entries are edited on the series guide page (`src/components/SeriesGuideView.tsx`), which
  reuses `EntryEditor` with no `extras`, so it shows no **Mentioned in**. In a novel's **Story
  Guide** view, a series entry opens read-only (`SeriesEntryCard`), also without one.

### Decisions

1. **Same meaning of "mentioned".** Move the counting out of `BibleView.tsx` into
   `shared/mentions.ts` (for example `countMentions(text, names) → { links, plain }`), and use it
   in the novel's `Mentions` and on the Worker. The novel list's behaviour doesn't change.
2. **Where it shows.** On the series guide page, under a series entry's notes, as
   **Mentioned in**, passed to `EntryEditor` as `extras`. The novel's read-only `SeriesEntryCard`
   doesn't get a list in this step; its **Edit in the series guide** reaches it.
3. **On the Worker, with the search engine.** A series spans novels whose chapters may not be on
   this device, so the list is built by the Worker from saved chapter text, like series search.
   Add `GET /api/series-entries/:id/mentions?archived=1&cursor=` in
   `worker/handlers/seriesViews.ts` (route in `worker/index.ts`). 404 for an unknown or
   soft-deleted series entry. Unsaved changes on this device aren't counted, and the panel says
   so ("Counts saved chapters only.").
4. **Which novels and chapters.** Use `seriesBooks` and `seriesChapters`, exactly as series
   search does: novels in book order, soft-deleted novels never, archived novels only with
   `archived=1` (the response says how many were left out), deleted chapters never. The panel
   has the same **Include archived novels** tick box as **Search series**.
5. **Bounded cost.** Refactor `searchPage` in `worker/search.ts` so its paged R2 reading loop is
   shared: read chapters in list order, stop after `SEARCH_CHAPTER_LIMIT` (20) chapters or
   `SEARCH_BYTE_LIMIT` (20 MB), always reading at least one, and return a cursor. `searchPage`
   keeps its line matching on top of that loop and its output doesn't change (`search_book` and
   series search tests unchanged). Mentions use the same loop with `countMentions` per chapter,
   and a page also stops at `SEARCH_LIMIT` (50) chapters with mentions. A result is a whole
   chapter, so a page always ends between chapters and the cursor needs no text-version pin. The
   cursor's fingerprint covers the series, the entry id, its names and the archived flag, so a
   renamed entry or a changed tick box refuses an old cursor with 400 and the existing "Search
   again" wording. A reordered chapter list gives 409, as for series search.
6. **Novel entries that hide a series entry.** In a novel whose own entry (not deleted) uses one
   of the series entry's names or other names, `[[that name]]` links reach the novel's entry,
   not the series one (`guideIndex` in `shared/wikilinks.ts`). So, per novel, the Worker works
   out which of the series entry's names are still its own there, and counts only those, both
   links and unlinked mentions. If every name is hidden in a novel, none of its chapters are
   read for this entry. The response lists each novel where any name is hidden, with the names
   and the novel entry hiding each, and the panel says so in one line per novel:
   "In Book 2: *Title*, `[[Ash]]` links to that novel's own entry “Ash”, so those mentions aren't
   counted." Counting them would claim a mention the reader of that novel sees as a different
   entry.
7. **The response.** A new shared type, with its schema in `src/schemas.ts`:
   `SeriesEntryMentions { books, archived_left_out, chapters, searched, hidden: [{ project_id,
   names: [{ name, by }] }], mentions: [{ project_id, chapter_id, chapter_title, chapter, links,
   plain }], next_cursor }`. `chapter` is the number within its own novel, as in series search.
8. **The panel.** Like **Search series**, the client reads pages until it has 50 chapters or the
   end, then offers **Show more chapters**. Results are grouped by **Book N** and novel title.
   Each chapter shows "2 links, 1 unlinked" as for novel entries, and opens that chapter in its
   novel (`#/p/:id/:chapter`). The list reloads when the entry's names change after a save, as
   the novel's does. Offline it says "Finding mentions across the series needs a connection."
   Nothing is cached.
9. **Privacy.** The endpoint is an authenticated route only. It reads saved chapter text and
   `bible_entries`/`series_entries`; never letters, notes, reader feedback, matter, attachments,
   AI drafts or History. Nothing new reaches review links, exports or checks.

### Tests

- `shared/mentions.test.ts`: links by name and by other name ignoring case and spacing,
  `[[Name|shown]]`, unlinked whole-word matches, no match inside a longer word or inside a link,
  longer names tried first. `BibleView`'s novel **Mentioned in** gives the same counts as before.
- `worker/seriesMentions.test.ts` on the real-SQLite D1 double with in-memory R2:
  - links and unlinked mentions in chapters of two novels, in book then chapter order, with
    chapter numbers restarting in each novel;
  - a novel entry hiding one name: that name isn't counted in that novel and is counted in the
    others, and `hidden` names the novel and the hiding entry; a novel entry hiding every name
    leaves the novel's chapters unread; a deleted novel entry hides nothing;
  - deleted chapters, soft-deleted novels and novels outside the series never appear; archived
    novels only with `archived=1`, with `archived_left_out` otherwise;
  - AI drafts, History copies and series/novel entry notes that contain the name are never
    counted;
  - paging: the 20-chapter and 50-result limits, a series crossing a page boundary with nothing
    skipped or repeated, a stale cursor after renaming the entry (400) and after reordering
    chapters (409);
  - 404 for an unknown or deleted series entry, and an empty series.
- Unchanged and passing: `worker/seriesViews.test.ts`, `worker/mcp-search.test.ts`,
  `worker/mcp.test.ts`.
- Browser, in `e2e/series-guide.spec.ts`, against the real Worker: a series entry mentioned with
  a link in Book 1 and unlinked in Book 2 lists both chapters under their books; a Book 3 entry of
  the same name shows the "links to that novel's own entry" line and no Book 3 chapters; opening a
  chapter goes to it in its novel; an archived novel appears only after ticking **Include archived
  novels**; offline shows the connection message.

### README (**Using it**)

In **Series**, after the series **Story Guide** paragraph: each series entry lists the chapters
across the series' novels that mention it, linked or not, grouped by book; it counts saved
chapters only, leaves archived novels out unless included, and doesn't count a name in a novel
whose own entry uses that name. Finding mentions needs a connection.

## 3. Pick up a series move in another tab

### What happens today

- `useStoryGuideEntries` (`src/components/useStoryGuideEntries.ts`) fetches the novel's series
  guide (`loadNovelSeriesGuide`, `GET /api/projects/:id/series-guide`) once, when the novel
  opens. Moving the novel into, out of or between series happens on the shelf, which an open
  novel doesn't watch. So an open novel keeps its old series guide until it is opened again.
- The novel view doesn't sync the series list at all; only the shelf and series pages read it.
  `startSync` in `src/sync.ts` re-runs on `online`, on `visibilitychange` to visible and every
  60 seconds, but it only sends drafts. `ProjectView.tsx` already re-checks AI changes on window
  `focus` while online.
- When the `entries` prop changes, `ChapterEditor` re-marks links and rechecks spelling through
  `entriesChanged`, leaving the document, draft and selection alone.

### Decisions

1. **Notice on return.** A move made elsewhere can only matter once the writer comes back to the
   novel's tab. In `useStoryGuideEntries`, fetch the series guide again when the window gains
   `focus`, when `document.visibilityState` becomes `visible`, and on `online`. This also covers
   a move on another device and series entries edited in another tab. No new sync channel
   (`BroadcastChannel`, `storage` events) and no polling: one small D1 read on return is enough,
   and it works across devices too.
2. **Only when it can help.** Skip the fetch while offline, and while an earlier one is still
   running. Ignore a reply that arrives after the novel has changed (`live` guard, as today).
3. **Change only what changed.** Replace `seriesGuide` only if the series id or title, or the set
   of entries (`id` and `updated_at`), differs. Otherwise keep the same object, so a plain return
   to the tab doesn't re-mark links or recheck spelling.
4. **What a change does.** The new guide flows through the existing `index` and `linkEntries`:
   link marks, the dashed series underline, **LinkPeek**, `[[` suggestions and spelling update in
   place, and the **Story Guide** view's **From the series** group follows. Chapter text, this
   device's drafts, the selection and scroll position are untouched. `loadNovelSeriesGuide` keeps
   writing its offline cache as now.
5. **Open things that went away.** If a series entry open in **LinkPeek** or the **Story Guide**
   view is no longer reachable, they behave as for a deleted entry today: the peek offers to add
   the name, and the Story Guide view shows "Choose an entry…". Nothing is shown about the move
   itself.
6. **No `ChapterEditor.tsx` or `ProjectView.tsx` change.** The hook already feeds both.

### Tests

- `src/components/useStoryGuideEntries.test.ts` (new, with `sync` mocked): a `focus` or
  visibility change fetches the guide again; an unchanged reply keeps the same `seriesGuide`
  object; a changed reply updates `index` and `linkEntries`; nothing is fetched offline or while a
  fetch is running; a late reply after changing novels is ignored.
- Browser, in `e2e/series-guide.spec.ts`, against the real Worker, with two pages in one context:
  - Page A has a novel open in a chapter with `[[Ash]]` (a series entry) and an unsaved edit.
    Page B (or the API) moves the novel to a series without Ash. Bring page A to the front: the
    link turns to the dotted "no entry" mark without a reload, and the chapter text, including
    the unsaved edit, is unchanged and still saves.
  - Moving it back into a series with Ash: the link gets the dashed series mark again and `[[As`
    suggests **Ash** marked **series**.
  - Taking it out of all series: **From the series** disappears from the **Story Guide** view.

### README (**Using it**)

In **Story guide**, replace "its links reach the new guide the next time it opens" with: an open
novel picks up the new guide when you come back to its window or tab, without reloading; its text
never changes.
