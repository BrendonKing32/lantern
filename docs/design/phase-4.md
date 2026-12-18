# Phase 4: the finished book

> **Status: Shipped** — Items 1 and 2 shipped in [PR #266](https://github.com/BrendonKing32/lantern/pull/266) and [PR #260](https://github.com/BrendonKing32/lantern/pull/260), with publication details refined in [the export spec](publish-exports.md). Item 3 (Series) shipped in [PR #299](https://github.com/BrendonKing32/lantern/pull/299), [PR #301](https://github.com/BrendonKing32/lantern/pull/301) and [PR #SERIES3](https://github.com/BrendonKing32/lantern/pull/SERIES3). Item 4 (connector prompts) shipped in [commit 6fdd456](https://github.com/BrendonKing32/lantern/commit/6fdd456).

Phase 4 takes a finished draft through publication, revision and into the writer's next novel.
It builds on the current client-side exports, revision checklist, story guide, timeline and MCP
connector; it does not replace them.

Implement one numbered item at a time, with each step in its own pull request. Read this spec in
full, then do only the step named by the tracking issue. Each step must leave `main` working:
`npm test`, `npm run typecheck` and `npx vite build` pass. Update the README's **Using it** section
when a step changes user-visible behavior. If this spec conflicts with the code, describe the
conflict in the pull request rather than redesigning around an assumption.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
The connector prompts described in roadmap item 4 have shipped; their spec is
[`mcp-tools.md`](mcp-tools.md).

## 1. Decisions (fixed; do not revisit)

1. **One writer.** Series group novels belonging to one writer; they do not add collaborators or
   change Cloudflare Access ownership checks.
2. **The manuscript stays the writer's text.** Front and back matter are separate from chapters.
   Export may format text but must not rewrite or normalize it. Revision tracking records work
   against existing material; it never edits a chapter.
3. **Private data stays private.** Matter, revision state and series guides are never exposed by
   review links. Nothing in this spec changes public routes or grants an MCP client new write
   powers.
4. **Do not count auxiliary writing as manuscript words.** Matter and series-guide text do not
   affect chapter/book word counts, daily or revised words, checks, search within a novel, or
   review links. Series search is an explicit exception: it searches chapter text across novels.
5. **Keep the present export path.** Build exports in the browser from the current export model.
   Include unsaved chapter drafts where today's export does; never make export depend on a Worker
   request.
6. **Keep source records authoritative.** The revision pass points to existing notes, comments,
   findings and AI drafts. Its completion state must not resolve/delete a note, alter a reader
   comment, modify a check result, or accept/discard an AI draft on the writer's behalf.
7. **No new colours.** Use existing style tokens and communicate states with words and existing
   emphasis.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Matter** | Optional title, copyright, dedication, epigraph, acknowledgements and author-bio pages saved with one novel, outside its chapters. |
| **Revision pass** | A read-through of one chapter or the whole novel, with a consolidated list of work still waiting. |
| **Revision item** | A link to an existing note, reader comment, check finding or AI draft, with a separate completion state when that source has no suitable state. |
| **Series** | An ordered group of the writer's novels, with a series-level Story Guide and combined chapter search and timeline. |

## 3. Item 1: front and back matter, and publish-ready exports

> **Status:** Shipped in #266. This section is the original implementation spec; its steps are
> historical. Use the current code and README for shipped behavior.

Today Export already creates Word, EPUB, PDF and Markdown files in the browser. Add saved,
optional matter and publication metadata, and extend EPUB/PDF output without changing the existing
manuscript and reading-copy choices.

### 3.1 Matter and book metadata

- Add a **Book details** editor for the novel's author name, language and optional cover image.
  These are per-novel values, not the account name or a device-only Export preference. The current
  Export author field may prefill a new novel's author value, but saved book details are
  authoritative for its publish-ready exports.
- Provide optional Markdown text for **Copyright**, **Dedication**, **Epigraph**,
  **Acknowledgements** and **About the author**. The title page uses the novel title and saved
  author name; do not make a separate editable title-page body.
- Page order is fixed: title, copyright, dedication and epigraph before the manuscript;
  acknowledgements and author bio after it. Omit empty pages. The manuscript's acts and chapters
  retain their current order.
- Matter has its own save state and is never a chapter, milestone chapter, History entry, scene,
  search result or review-link content. Editing matter must not affect manuscript word totals,
  daily goals, streaks or revised words.
- Persist matter and book details with the novel and include them in the existing nightly backup
  and restore. Add every new D1 table to `worker/backups.ts`.
- Matter editing follows the existing offline-first text-editing model. Book-detail changes that
  are structural (language and cover selection) require a connection and explain that when
  offline. Do not lose or silently overwrite offline matter edits on reconnect or conflict.
- Reuse existing attachment storage for cover images only if the cover can be embedded in the
  export without exposing private attachments through a public endpoint. Prevent deleting a
  selected cover without first clearing or replacing the selection.

### 3.2 EPUB e-book

- Extend the EPUB 3 package to include each non-empty matter page in the reading order above,
  with suitable EPUB semantic types and navigation entries where required.
- Add the selected cover image to the package and identify it as the cover. Do not fetch it from
  a public URL at reading time.
- Set EPUB language from the novel's saved language (default `en`); set title, creator, series
  name and position when present in package metadata. Escape metadata and page content as XML.
- Keep the current table of contents, chapter/act order, scene-break treatment, `[[link]]`
  rendering and accessible reader-controlled typography.
- Do not add a commercial DRM system or require an online service to open the EPUB.

### 3.3 Print PDF

- Add a separate **Print PDF** choice, leaving the current reading/printing PDF unchanged.
- Offer common trim presets: 5 × 8, 5.5 × 8.5 and 6 × 9 inches. State the chosen trim size in
  the file name or export dialog.
- Use mirrored inner/outer margins with a larger binding gutter. Start every chapter on a
  right-hand page; insert a blank page when needed. Acts begin on a right-hand page as well.
- Put front matter before the first act/chapter and back matter after the last chapter. Suppress
  running heads and folios on title, matter, act-opening and blank pages. Elsewhere, use the book
  title on left pages, the current chapter title on right pages, and folio numbers in the footer.
- Choose and document a consistent pagination convention for front matter; restart Arabic
  numbering at the manuscript. Do not print an empty header or footer when its value is absent.
- This is a trim-sized, print-ready interior PDF, not a cover/spine file. Do not promise bleed,
  crop marks, printer certification or a particular print-on-demand vendor's acceptance.

### 3.4 Steps and checks

| Step | Work |
|---|---|
| 1 | Save and edit per-novel book details and matter. Validate ownership, offline edits, conflict handling and backup/restore coverage. |
| 2 | Extend the export model and EPUB with matter, language, series metadata and embedded cover. Test package structure, reading order, escaping and omitted empty pages. |
| 3 | Add the separate print-PDF workflow and presets. Test trim dimensions, mirrored margins, right-hand openings, blank pages, running heads and folios. |

Test that matter and metadata never change chapter text or manuscript word counts. Update the
README's Export and novel-details instructions.

## 4. Item 2: a revision pass

> **Status:** Shipped in #260. This section is the original implementation spec; its steps are
> historical. Use the current code and README for shipped behavior.

Analytics already has a **Revision checklist** for chapters not marked Done and chapters with open
margin notes. Expand that starting point into a dedicated revision pass rather than duplicating
source records or replacing the existing note and feedback workflows.

### 4.1 What appears

- Offer a pass for one chapter and a pass across the whole novel. The whole-novel list is grouped
  by chapter in reading order; chapter view shows only that chapter. Unassigned material, if any,
  appears in a clearly named group rather than being attached to a guessed chapter.
- Include:
  - unresolved writer, Claude and reader margin notes;
  - unresolved chapter-level reader feedback;
  - findings from the latest saved chapter or whole-book check that still apply to the chapter
    version checked;
  - pending AI drafts for the chapter.
- Store chapter-check results for the pass only when the checked text matches a server-confirmed
  chapter version. A result run against unsaved text remains available in the existing check
  panel, but is not shared into the pass. Associate whole-book findings with the chapter versions
  checked; omit findings for chapters changed since that check.
- Show the source type, a short useful excerpt or summary, and the chapter/quote context when
  available. Never expose a reader's private feedback to another reader.
- Selecting an item opens its existing destination: the chapter and anchored passage for notes,
  the chapter's feedback in Share, the check result at its quote, or the AI draft review panel.
  If a passage no longer exists, use the existing "Passage not found" behavior rather than
  inventing an anchor.
- Keep the current Analytics checklist available; it can link into the corresponding pass.

### 4.2 Completion and freshness

- Resolving a margin note or reader comment remains the source's completion action. Accepting or
  discarding an AI draft remains its source action. Those items leave the waiting list through
  their existing lifecycle; the revision pass cannot mark them complete instead.
- A check finding has no existing completion state. Add a private, persistent "done for this
  pass" state for it, separate from the check result. Identify it by check run, chapter version
  and finding; a new check run or a changed chapter version makes the old completion
  inapplicable. Do not hide a new finding just because its quote resembles an older one.
- Starting a new pass creates a new pass identity and resets only the separate check-finding
  completion state. It does not reopen resolved notes/comments or restore accepted/discarded
  drafts. Deleting a novel deletes its pass state.
- Keep revision state private and include its D1 tables in `worker/backups.ts`. Mutations require
  a connection. Loading the available pass data may use the normal cached project view, but
  completion changes must not appear successful when the server write fails.
- Order the list by chapter position, then source type and creation time, with a stable tie-break
  by id. Do not imply that Lantern has judged a finding's severity.

### 4.3 Steps and checks

| Step | Work |
|---|---|
| 1 | Define the pass and revision-item types and read API. Persist/index check results against verified chapter versions; aggregate them with existing notes, feedback and drafts without changing source records. |
| 2 | Add persisted completion for check findings and pass lifecycle. Test stale findings, repeated checks, chapter-version changes, deleting a novel and failed writes. |
| 3 | Build the chapter and whole-novel revision views, navigation to every source and links from Analytics. Test empty, mixed and stale-source lists and keyboard/accessibility behavior. |

Do not add an automatic AI rewrite or one-click action that changes chapter text. Update the
README's revision, feedback and Analytics descriptions.

## 5. Item 3: series

> **Status: Shipped** in [PR #299](https://github.com/BrendonKing32/lantern/pull/299) (step 1),
> [PR #301](https://github.com/BrendonKing32/lantern/pull/301) (step 2) and
> [PR #SERIES3](https://github.com/BrendonKing32/lantern/pull/SERIES3) (step 3). This section is the
> original implementation spec.

Series group novels and add a shared Story Guide without merging their chapters or existing
novel-level data.

### 5.1 Series and Story Guide

- Create, rename, reorder and remove a series from the shelf. A novel belongs to at most one
  series; adding, removing or moving a novel between series requires a connection.
- Series have an explicit book order independent of title and last-edited time. Reordering novels
  changes only series order, not chapter order or any saved text.
- Archived novels remain in their series, but default series search and timeline to active novels.
  Soft-deleted novels are hidden from those views and retain their series position if restored.
- A series has its own entries with the same kinds, names, aliases and Markdown notes as a
  novel's Story Guide. Series entries are editable only from the series context.
- In a novel in a series, `[[Name]]` resolves to a novel-local entry first, then a series entry.
  A local name/alias therefore intentionally shadows the series entry. Keep the existing
  novel-only Story Guide view and **LinkPeek** behavior, extending them to identify a series
  result clearly. Names and aliases must resolve unambiguously within the series guide; reject a
  create or rename that would introduce a duplicate there. Never merge or overwrite novel-local
  and series entries.
- A novel outside the series keeps its local entries and links unchanged. Removing a series
  detaches its novels and, after a clear confirmation, removes only the series and its entries.
  It does not delete novels, chapters or novel-local entries.
- Series entries and links are private; they are excluded from novel exports, review links and
  checks unless a series feature explicitly uses them. Include them in the existing nightly
  backup and restore, and add every new D1 table to `worker/backups.ts`.

### 5.2 Series search and timeline

- Add **Search series** for the saved chapter text of novels in that series. Each result names its
  novel and chapter; opening it navigates into that novel at the match. Do not search letters,
  notes, reader feedback, matter, attachments or deleted chapters.
- Add a series timeline that combines the existing story-time data from each novel's scene cards.
  Show the novel and chapter for every event. Sort parseable events by story time; break ties by
  series book order, chapter order and scene order. Keep undated/unparseable events visible in a
  separate **No story time** group, ordered by series book and reading order.
- Do not silently convert one novel's relative dates or day numbers to another's timeline.
  Describe the ordering rule in the UI and retain the original value alongside any normalized
  display.
- Series search and timeline are read-only views. Existing novel search and timeline continue to
  work unchanged.

### 5.3 Steps and checks

| Step | Work |
|---|---|
| 1 | Add series and series-entry storage, backups, ownership-checked APIs and shelf management. Test order, membership, deletion and novel soft-delete/restore behavior. |
| 2 | Add series Story Guide lookup and editing, including local-first `[[Name]]` resolution and LinkPeek. Test collisions, aliases, moving novels and offline behavior. |
| 3 | Add series-wide chapter search and timeline. Test novel boundaries, deleted chapters, result navigation, ties, unknown times and empty series. |

Series content does not change novel word counts, chapter order, daily words or novel-only exports.
Update the README's shelf, Story Guide, search and timeline descriptions.

## 6. Item 4: connector prompts (shipped)

> **Status:** Shipped in commit `6fdd456`. This section is the original implementation spec; its
> build steps are historical.

The repeat-job prompts are complete in step 6 of [`mcp-tools.md`](mcp-tools.md):
`continuity_pass`, `synopsis_draft`, `query_letter_draft` and `scene_card_check`. They use existing
read tools and draft-only writes; this item adds no further work to Phase 4.
