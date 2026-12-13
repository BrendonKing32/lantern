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

## Next: keep the manuscript safe and make the novel view easier to maintain

Before proposed Phase 4 work, Lantern has a short pass on what protects the writer's text and on
the parts of the code that grew the most.

### 1. Backups the writer can see

**Shipped** (#219).

**Why:** a failed nightly backup only shows up as `scheduled backup failed` in the Worker logs.
Nobody reads those until they need a backup.

- Record each backup run's outcome in D1 and show **Last complete backup** in the app, with a
  warning when the last complete one is more than two days old.
- Turn on Workers observability in `wrangler.toml` so failures can be found and alerted on.
- Replace `scripts/restore-r2-backup.ps1` with a restore that runs on any machine and keeps each
  file's metadata (the Worker copies the files; `scripts/restore-backup.mjs` drives it). Do one
  restore drill, and write the steps into the README's **Restore** section.

### 2. A copy outside Cloudflare

**Download and restore are shipped.** Download everything and whole-novel restore are active;
a second backup provider remains optional.

**Why:** the README says backups don't survive losing the Cloudflare account.

- **Download everything** on the shelf: one zip of every novel's chapters, story guide, scenes,
  notes, letters and attachments, in a shape import can read back. **Shipped**: each novel is a
  folder of readable Markdown plus `lantern.json` with all of it as data; **Import a manuscript**
  restores one novel at a time as a new copy from the zip.
- **Restore a whole novel from the zip:** import the Story Guide, scenes (with their anchors),
  margin notes, letters, attachments, recipients and submissions from `lantern.json`, not just
  the chapters. **Shipped**; see [`restore.md`](design/restore.md) for format compatibility,
  limits and the atomic restore path.
- Optionally, push the nightly backup to a second provider the writer configures.

### 3. Browser tests for the paths that can lose writing

**Shipped** (#220).

**Why:** Playwright covers the shelf and themes only. The unit tests are thorough, but nothing
checks these flows end to end in a browser.

- Write, autosave, reload: the text is there.
- Write offline, reconnect: the draft syncs and the chapter version moves on.
- Two tabs edit one chapter: the second save gets the conflict choices, not a silent overwrite.
- Accept and discard an AI draft.
- A reader opens a review link, comments on a passage, and the writer sees it.

### 4. Self-host the fonts

**Shipped** (#236).

**Why:** `index.html` loads Literata, Instrument Sans and IBM Plex Mono from Google Fonts. That
is the only third-party request in an app that is otherwise private, and it tells Google when
the writer opens Lantern.

- Bundle the font files with the build and drop the Google Fonts links and the service worker's
  font caching for them.

### 5. Split the novel view

**Why:** `src/components/ProjectView.tsx` is about 1,850 lines with over 100 hooks, and its
chunk is about 890 kB (280 kB gzipped) because every view loads with it. Phone writing needs a
lighter first load, and every new view makes this file harder to change safely.

- Lazy-load **Submissions**, **Timeline**, **Analytics**, **Structure** and the theme designer.
- Move each view's state into its own hook, leaving `ProjectView` as layout and routing.
- Split `src/styles.css` (about 5,100 lines) by view, keeping the theme tokens in one place.
- No behaviour changes; the existing tests must pass unchanged.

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
