# Mentioned in for series entries inside a novel: implementation spec

> **Status: Shipped** — [PR #336](https://github.com/BrendonKing32/lantern/pull/336). The novel
> detail didn't include `archived_at` as decision 7 assumed; the pull request adds it to
> `GET /api/projects/:id` only.

The [consistency fixes](consistency-fixes.md) gave series Story Guide entries a **Mentioned in**
list (step 2, [PR #313](https://github.com/BrendonKing32/lantern/pull/313)), but only on the
series guide page. A series entry opened from a novel's **Story Guide** shows its notes and
**Edit in the series guide**, and no list. A writer looking up a character from inside a novel has
to leave the novel to see where that character appears. This spec adds the same list to that
card. It is one step and needs no new API, no migration and no change to stored data.

Implement it in one pull request. It must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and the browser tests named below pass under
`npm run test:e2e`. Update the README's **Using it** section as described below. If the code no
longer matches this spec, describe the difference in the pull request rather than redesigning
around it. Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

The change doesn't read, write or reformat chapter text, and doesn't add to daily words.

## What happens today

- A novel's **Story Guide** is `src/components/BibleView.tsx`. A selected novel entry opens in
  `EntryEditor`, with `Mentions` (counted in the browser over this novel's chapters, drafts on
  this device included) in its `extras`. A selected series entry opens in `SeriesEntryCard`,
  which is read-only. It says which of the entry's names this novel's own entries take over
  ("`[[Ash]]` links to this novel's own entry “Ash” instead."), and has
  **Edit in the series guide**.
- On the series guide page (`src/components/SeriesGuideView.tsx`), a series entry's `extras` is
  `<SeriesEntryMentions entry={selected} offline={offline} />`
  (`src/components/SeriesEntryMentions.tsx`). It pages through
  `GET /api/series-entries/:id/mentions`, counts saved chapters only, groups chapters under
  **Book N** and the novel's title, has an **Include archived novels** tick box (off at first),
  says in one line per novel when a novel's own entry takes over one of the names, and links each
  chapter to `#/p/:project/:chapter`.
- In a novel, changing only the chapter in the address selects that chapter but leaves the
  current view open. `openFromBoard` in `ProjectView.tsx` (passed to `BibleView` as
  `onOpenChapter`) switches to **Write** and selects the chapter; the novel's own `Mentions`
  uses it.

## Decisions

1. **The same list, under the card's notes.** `SeriesEntryCard` renders `SeriesEntryMentions`
   after the "This entry belongs to the whole series" line. It uses the same Worker route, the
   same paging and the same wording, so the list a writer sees in a novel matches the one on the
   series guide page. No new API.
2. **The whole series, in book order.** The list covers every novel in the series, not only the
   open one, since the entry belongs to the series. Book order isn't changed. The open novel's
   group heading adds "(this novel)" after its title, so the writer can find it.
3. **No repeated note.** The card already says which names this novel's own entries take over.
   The panel's "In Book N: …, so those mentions aren't counted." line for the open novel would
   say the same thing again, so it is left out for that novel. Lines for other novels stay.
4. **Opening a chapter of this novel.** A plain `#/p/:project/:chapter` link would leave
   **Story Guide** open. For chapters in the open novel, the panel shows a button that calls
   `onOpenChapter(chapterId)`, which switches to **Write** as the novel's own list does. Chapters
   in other novels keep their links, which open that novel. Back returns from another novel as
   it does today.
5. **An archived novel.** An archived novel can still be opened. If the open novel is archived,
   its chapters would be left out by default, which reads as "not mentioned here". So in an
   archived novel the **Include archived novels** box starts ticked. The writer can untick it.
   Everywhere else it starts unticked, as now.
6. **Saved chapters only.** The list keeps counting saved chapters, and keeps its
   "Counts saved chapters only." line. It doesn't merge this device's unsaved drafts for the open
   novel: then the two pages would disagree, and the number for this novel would depend on which
   page the writer opened it from. A novel entry's own list still counts drafts, as now.
7. **How the panel learns about the open novel.** `SeriesEntryMentions` gains one optional
   prop, used only from `SeriesEntryCard`:

   ```ts
   current?: {
     projectId: string;
     archived: boolean;
     onOpenChapter: (chapterId: string) => void;
   };
   ```

   With no `current`, the series guide page behaves exactly as before. `BibleView` gains an
   `archived: boolean` prop, which `ProjectView.tsx` passes from
   `detail?.project.archived_at !== null` (false until the novel has loaded). `SeriesEntryCard`
   gains `projectId`, `archived`, `offline` and `onOpenChapter`.
8. **Offline and errors.** These are unchanged: offline, the panel says "Finding mentions across
   the series needs a connection.", and the card's notes still show from what this device
   already has.
9. **Cost.** Opening a series entry in a novel now makes the same paged requests the series
   guide page makes, up to 50 chapters with mentions at first. Nothing is cached, as now. The
   request is only made while the card is open: the card is keyed by the entry's id, so choosing
   another entry starts a new list, and leaving cancels the old one (its `run` counter).

## Tests

- `src/components/SeriesEntryMentions.test.tsx` (new), with `api.seriesEntryMentions` mocked,
  in the style of `SearchPanel.test.tsx`:
  - without `current`, the output matches what the series guide page shows today, including
    links for every chapter and the line for each novel whose own entry takes over a name;
  - with `current`, the open novel's group heading says "(this novel)", its chapters are buttons
    that call `onOpenChapter` with the chapter id, other novels' chapters stay links, and the
    takeover line for the open novel is left out while other novels' lines stay;
  - with `current.archived`, the first request asks for archived novels and the box is ticked.
- Browser, in `e2e/series-guide.spec.ts`, against the real Worker, using the same setup as
  "a series entry lists the chapters across the series that mention it, by book":
  - Open the **Story Guide** of Book 2 and choose the series entry Ash. The card shows
    **Mentioned in**, with Book 1's chapter (1 link) and Book 2's chapter (1 unlinked) under
    "Book 2: Second … (this novel)".
  - Choosing Book 2's chapter switches to **Write** on that chapter.
  - Back in Book 2's **Story Guide**, choosing Book 1's chapter opens Book 1 at that chapter.
  - In Book 3, whose own entry is called Ash, the card's own note says `[[Ash]]` links to this
    novel's entry, and the panel has no second line about Book 3.
  - In the archived Book 4, **Include archived novels** starts ticked and Book 4's chapter is
    listed.
  - The existing series guide test passes unchanged.

## README (**Using it**)

In **Series**, after the paragraph about **Mentioned in** on the series guide page, add: "The same
list appears under a series entry opened from a novel's **Story Guide**. The novel you're in is
marked (this novel), and its chapters open in **Write**. In an archived novel, archived novels
are included from the start."
