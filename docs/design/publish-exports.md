# Front and back matter, and publish-ready exports

> **Status: Shipped** — [Roadmap: front and back matter, publish-ready exports](../roadmap.md#shipped); [PR #266](https://github.com/BrendonKing32/lantern/pull/266).
> This is the original build spec; its numbered steps are historical.
> Use the current code and README for shipped behavior.

Phase 4, item 1 in [`docs/roadmap.md`](../roadmap.md). Keep the pages around the
story with the novel, then make an EPUB or a print interior without changing the
author's chapters.

Execute the steps below in order, committing this spec first and each step
separately. Each step leaves the app working. Run `npm test`, `npm run typecheck`
and `npx vite build` before finishing.

## 1. Decisions

1. **Matter is not chapters.** Store six optional markdown pages in a separate
   per-project D1 publication record: title page, copyright, dedication, epigraph,
   acknowledgements and about the author. Empty pages are omitted. No chapter
   versions, History, search, scene parsing, book words or daily writing change.
   Use the existing export parser only when building a file.
2. **Publication settings belong to the novel.** The same record stores author
   (120 characters), series (120), language (BCP 47, default `en`), trim choice and
   an optional cover attachment id. Each matter page allows 20,000 characters.
   A version-checked whole-record PUT prevents another device's changes from
   being overwritten. A missing record reads as defaults at version zero.
3. **A cover is an explicit exception to attachment privacy.** Select an existing
   JPEG or PNG attachment from this novel, originally attached to a Story Guide
   entry or scene card. Only that image goes into the EPUB; captions, other
   attachments and thumbnails remain private. Do not reuse private research
   implicitly. Existing attachment upload limits, quota, R2 keys and backup
   copying remain authoritative. A deleted attachment clears the cover reference;
   a missing R2 object fails export rather than silently producing a coverless book.
   Print PDFs contain the interior only, not a wraparound cover.
4. **Use the current browser renderers.** `src/export/model.ts` gains optional
   publication data; `epub.ts` and the existing pdfmake renderer consume it.
   No server-side renderer or new dependency. Word manuscripts, Markdown,
   submission samples and letters retain their existing behavior.
5. **Publishing is opt-in in Export.** A checkbox for EPUB/PDF includes saved
   publication settings; ordinary reading exports remain available offline.
   Loading/saving publication data and downloading a selected cover need a
   connection. Unsaved chapter drafts still win, through `chapterTexts`.
   Unsaved publication form changes must be saved before a publish export.
   Milestone exports remain chapter-only: current matter must not be presented
   as part of a historical snapshot.
6. **Fixed reading order.** EPUB: cover, title page, copyright, dedication,
   epigraph, contents, acts/chapters, acknowledgements, about the author. A blank
   custom title page uses the generated book title and author. Print follows the
   same order without cover or contents. Every matter page and chapter starts on
   a new page. Existing act pages are retained.
7. **Print interiors are bounded, not printer certification.** Offer 5 x 8,
   5.5 x 8.5, 6 x 9 inches and A5, in points, with mirrored inside/outside
   margins, embedded fonts, chapter openings, running book/author heads and page
   numbers. Title page is unnumbered; subsequent pages number continuously from
   1, including matter. No recto-only openings or inserted blank pages. A PDF
   still needs proofing against the chosen printer's requirements.

## 2. Step 1: publication storage and API

- The shipped table is in the historical migration `migrations/0037_publications.sql`:
  `publications`, keyed by
  project, six text columns, metadata, trim, nullable cover foreign key and
  version. Project deletion/restoration retains it like other novel data.
- Add shared types/defaults and matching client response schemas. Register
  authenticated GET/PUT `/api/projects/:id/publication`, requiring an undeleted
  project. Validate the complete payload, lengths, language, trim and same-project
  JPEG/PNG cover. Reject bad input without truncating matter. Atomically insert
  at version zero or update `WHERE version = ?`; stale writes return 409.
- Include the table in `worker/backups.ts` after attachments for insertion and
  before attachments/projects for deletion. Nightly backups already copy all R2
  objects. Portable **Download everything**/import is not extended in this step;
  document that publication data currently requires the nightly backup.
- Tests: real SQLite first save, read, successive save, stale/concurrent save,
  malformed/over-limit fields, foreign-project/PDF cover, deleted project,
  unchanged chapter versions and writing totals, backup SQL restoration.
- Manual: save and reload on two devices, observe conflict without losing typed
  matter, delete/restore novel and verify settings survive.

## 3. Step 2: a publication form in Export

- Add a collapsible **Publication pages and settings** form to the existing
  `ExportDialog`, not a second manuscript editor. Show six named textareas,
  author, series, language, cover selector and trim. Fetch on open for current
  novels; keep legacy author convenience for ordinary exports.
- **Save publication settings** confirms the returned record/version. Errors
  retain fields; conflicts explain that the writer should reopen to load the
  other version. Loading failure must never replace saved data with defaults.
  Explain connection requirements and explicitly disclose the selected image
  will be published. Disable conflicting actions while loading/saving/exporting.
  Closing with unsaved matter asks before discarding it.
- Use current theme tokens, bounded dialog scrolling, accessible field labels
  and ordinary controls on phones and desktop. Update README **Using it**.
- Tests: shared response validation and publication assembly cover omitted empty
  pages, reading order and exclusion from chapter word counts.
- Manual: keyboard-only, phone width, Parchment and dark themes; failed load/save,
  stale save, unsaved close and chapter-only milestone behavior.

## 4. Step 3: EPUB publication package

- Assemble publication pages separately from chapters. Escape metadata and
  language in every XML attribute. Use saved language and author, and EPUB 3
  `belongs-to-collection`/`collection-type` metadata for series.
- Add cover bytes as a manifest `cover-image`, a cover XHTML page and spine
  reference. Add matter XHTML with semantic EPUB types and contents entries in
  fixed order. Keep act nesting and all ordinary EPUB behavior.
- Load only the selected attachment through the authenticated attachment endpoint;
  reject a missing or wrong-type response. Never add private attachments to
  ordinary exports. Chapter source strings remain untouched.
- Tests: unzip generated files; assert manifest/spine/contents order, cover type
  and bytes, custom/default title, escaped metadata, language, series, back matter,
  and ordinary-export privacy.
- Manual: open in an EPUB reader, inspect cover, navigation, italic matter and
  act/chapter order. Run EPUBCheck if available; record if unavailable.

## 5. Step 4: print interior PDF

- Extend the existing pdfmake definition with explicit trim sizes and mirrored
  margins only for publication exports. Retain Letter-sized ordinary reading
  PDFs. Fit title/act/chapter opening offsets to the smaller page.
- Render front/back matter using the existing format-neutral blocks. No word
  count is printed or added for matter. Add alternating book/author running
  heads and continuous page numbers after the title. Embed the existing fonts.
- Expose the definition for focused tests of dimensions, page breaks, margins,
  headers and numbering; generate a real PDF for every trim choice.
- Manual: inspect a multi-page interior at each trim, including long chapters,
  quotes, scene breaks, non-ASCII text and long matter. Proof page dimensions,
  inside margins and font glyphs before uploading to a printer.

## 6. Out of scope and limitations

Implementation note: pdfmake's public document definition supports fixed page
margins, not alternating inside/outside margins. Step 4 uses symmetric 54-point
(0.75-inch) margins on both sides rather than the mirrored margins originally
specified above. This keeps a binding allowance without private renderer hooks,
another dependency or a server-side renderer; printer-specific gutter adjustment
remains a limitation.

No editing chapter text, publishing service integration, ISBN management, custom
fonts, bleed, crop marks, wraparound covers, automatic hyphenation, recto-only
pagination, professional prepress certification or font glyph expansion. Series
is a name, not a series-number/catalogue system. No MCP tools for matter, offline
publication drafts, matter History or milestone snapshots of settings. Portable
novel ZIP import/export is unchanged; nightly SQL/R2 backups preserve publication
data and the original cover. Existing markdown export conventions (such as
rendered wikilinks and deduplicated chapter headings) apply only to output.
