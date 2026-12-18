# Lantern roadmap

Lantern is a single-writer novel app. This file is the list of what to build next, in order. Each
item becomes a design spec in `docs/design/` before any code, then ships as a tracking issue with
one pull request per step, as the Phase 2 items did. Update this file when an item ships or the
order changes.

## Shipped

**Phase 1: the writing desk.** Novels and chapters, the live-markdown editor with autosave,
offline writing and conflict protection across devices, History, acts, the corkboard, the story
guide with `[[links]]`, search and replace across the book, grammar and spelling (US and UK),
continuity and whole-book checks with Claude, exports (Word manuscript, PDF, EPUB, Markdown),
daily goals, streaks, the lamp, themes, focus mode, writing analytics, backups, quick capture,
phone writing and the MCP connector.

**Phase 2: revising with others.**

| Item | Spec | Shipped |
|---|---|---|
| 1. Scenes in the text | [`scenes-in-text.md`](design/scenes-in-text.md) | #77 |
| 2. Revision workflow: Claude's drafts, revision status, milestones, margin notes | [`revision-workflow.md`](design/revision-workflow.md) | #98 |
| 3. Reader feedback: links per reader or round, passage comments, where readers stopped | [`reader-feedback.md`](design/reader-feedback.md) | #116 |

**Phase 3: from draft to finished book.**

| Item | Spec | Shipped |
|---|---|---|
| 1. Import a manuscript | [`import.md`](design/import.md) | #143 |
| 2. Story timeline | [`timeline.md`](design/timeline.md) | #166 |
| 3. Writing on phones | [`phone-writing.md`](design/phone-writing.md) | #264 |
| 4. Read aloud | [`read-aloud.md`](design/read-aloud.md) | #181, #182, #183 |
| 5. Research attachments | [`attachments.md`](design/attachments.md) | #196, #208 |
| 6. Submission tracker | [`submissions.md`](design/submissions.md) | #208, #215, #216, #217 |
| 7. Structure and pacing | [`structure-pacing.md`](design/structure-pacing.md) | #212, #213, #214 |

**Finished-book tools.** Front and back matter, publish-ready EPUB and print-interior PDF exports,
and a revision pass that gathers open notes, reader feedback, check findings and AI drafts are
shipped. Ready-made MCP prompts for continuity, synopsis, query-letter and scene-card work are also
shipped.

| Item | Spec | Shipped |
|---|---|---|
| Front and back matter, publish-ready exports | [`publish-exports.md`](design/publish-exports.md) | #266 |
| Revision pass | | #260 |
| MCP connector prompts | [`mcp-tools.md`](design/mcp-tools.md) | `6fdd456` |

## Shipped since Phase 3

### Manuscript safety and independence

**Backups the writer can see** shipped in #219. Backup outcomes are recorded and shown in the app,
Workers observability is enabled, and a cross-platform restore has been drilled and documented
in the README's **Restore** section.

**A copy outside Cloudflare:** downloading every novel and restoring a whole novel from its ZIP
are shipped. The ZIP contains readable Markdown and `lantern.json`; **Import a manuscript**
restores it as a new copy. See [`restore.md`](design/restore.md). A second backup provider remains
optional and is not scheduled.

**Browser tests for paths that can lose writing** shipped in #220. The browser suite covers
autosave and reload, offline writing and reconnect, conflicting tabs, AI draft decisions and
reader feedback.

**Self-hosted fonts** shipped in #236. Lantern bundles Literata, Instrument Sans and IBM Plex Mono,
without loading them from Google Fonts.

### Performance work

Steps 1–5 of the [performance implementation spec](design/performance.md) shipped in #249, #251,
#252, #254 and #255. They reduce duplicate chapter reads, scope scene-label loads, cache baseline
scene parsing, index local chapter versions and avoid downloading unchanged editor text. The spec
is an implementation record, not a pending roadmap item.

### Split the novel view

The three steps of the [novel view split](design/split-novel-view.md) shipped in #297, #300 and
#296. The writer sees no change except a short loading message, or an error with **Try again**,
when a view's code has not loaded yet.

- **Submissions**, **Timeline**, **Analytics** (with **Book**) and the theme designer now load on
  their own and are downloaded in the background, so they still open offline. Opening a novel
  now downloads 1,353 KiB (410 KiB gzipped), down from 1,430 KiB (428 KiB). The four views
  (83 KiB, 24 KiB gzipped) are no longer part of that download.
- Each view's state lives in its own hook. `ProjectView.tsx` went from 2,070 to 1,796 lines.
- `src/styles.css` is now an ordered list of imports from 44 files in `src/styles/` (`base/`,
  `shared/` and `views/`). The built CSS is byte-identical to before.

## Phase 4: after the finished book (proposed)

Phase 4 is about what comes after the draft is good: turning it into a book, writing the next
one, and working through feedback without hunting for it. The build spec is
[`phase-4.md`](design/phase-4.md); connector prompts are already specified in
[`mcp-tools.md`](design/mcp-tools.md) and shipped.

### 1. Series

**Why:** a story guide and timeline are per novel. A writer with a second book in the same world
copies characters by hand, and they drift apart.

- Group novels into a series on the shelf.
- A series story guide that each novel in it can link to with `[[Name]]`, beside its own entries.
- Series-wide search and a series timeline.
- Still one writer; this is about one writer's several books.

## Not planned

- **Several writers on one novel.** Lantern stays single-writer. Readers and Claude take part
  through review links and drafts.
- **Lantern-hosted AI keys.** Claude features use the writer's own key or MCP client.
