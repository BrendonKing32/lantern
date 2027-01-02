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
shipped. Series group a writer's novels on the shelf with a shared Story Guide, a series-wide
search and a series timeline.

| Item | Spec | Shipped |
|---|---|---|
| Front and back matter, publish-ready exports | [`publish-exports.md`](design/publish-exports.md) | #266 |
| Revision pass | | #260 |
| Series: shelf groups, series Story Guide, series search and timeline | [`phase-4.md`](design/phase-4.md#5-item-3-series) | #299, #301, #302 |
| Connector reads series Story Guide entries and names each novel's series | | #304 |
| Connector series search and timeline | [`connector-series.md`](design/connector-series.md) | #308 |
| MCP connector prompts | [`mcp-tools.md`](design/mcp-tools.md) | `6fdd456` |

## Shipped since Phase 3

### Manuscript safety and independence

**Backups the writer can see** shipped in #219. Backup outcomes are recorded and shown in the app,
Workers observability is enabled, and a cross-platform restore has been drilled and documented
in the README's **Restore** section.

**A copy outside Cloudflare:** downloading every novel and restoring a whole novel from its ZIP
are shipped. The ZIP contains readable Markdown and `lantern.json`; **Import a manuscript**
restores it as a new copy. See [`restore.md`](design/restore.md).

**An off-site copy of the nightly backups** shipped in #338, #339, #341 and #350
([spec](design/offsite-backup.md)). When an S3-compatible bucket at another
provider is set up, the Worker copies each complete nightly backup there every hour, uploading
only what changed, with a key that can't delete. The shelf says when it last caught up.
`scripts/restore-backup.mjs --offsite` restores from it through Lantern, and two Node scripts
download a night or prune old ones without Lantern.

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

## Phase 4: after the finished book (shipped)

Phase 4 was about what comes after the draft is good: turning it into a book, writing the next
one, and working through feedback without hunting for it. Its build spec is
[`phase-4.md`](design/phase-4.md). Every item has shipped; see **Finished-book tools** above.
Series shipped in #299, #301 and #302.

## Shipped since Series

**Restore while Lantern is locked** shipped in #305 ([spec](design/restore-while-locked.md)). The
restore script signs in with a Cloudflare Access service token, which may reach only the three
backup routes while a passcode is set. It gets no session, so the app stays locked, and the
passcode and unlocked devices survive the restore.

**Series through the connector** shipped in #308 ([spec](design/connector-series.md)). The
read-only `search_series` and `get_series_timeline` tools use the same search engine and timeline
ordering as the app. The ordering now lives in `shared/seriesTimeline.ts`.

**Split the chapter editor** shipped in #311, #314, #318, #321, #323 and #324
([spec](design/split-chapter-editor.md)). The writer sees no change. Passage lookup, read aloud,
the editor's configuration, margin notes, the AI draft review and the save session each live in
their own module, and `ChapterEditor.tsx` went from 1,268 to 255 lines. Read aloud, focus mode,
grammar, accepting an AI draft while typing, and the save paths without browser tests (restore
over unsaved writing, the unmount flush, a milestone during a pending save) gained them.

**Writing analytics, part 2** shipped in #317, #320, #326 and #327
([spec](design/writing-analytics.md)). **Analytics → Writing** now has a range (30 days, 90 days,
a year or all time), **Where your words went** with net and revised words per chapter,
**Sessions** with sittings, their usual length and words per hour, and **Records** with the best
day, best week and longest run of writing days. It needed no migration and adds no tracking.

**Small consistency fixes** shipped in #313, #315 and #316
([spec](design/consistency-fixes.md)). Opening a novel **Search** result selects that match and
the words around it, as series search does. Series Story Guide entries show **Mentioned in** across
the series' novels, counted on the Worker from saved chapters. An open novel picks up a move into
or out of a series made in another tab.

**Unlocking with a number PIN** shipped in #328 and #329. The passcode can be a number PIN of at
least six digits, and the lock screen then shows a keypad.

**Halloween and Christmas themes** shipped in #330 and #331.

**Repeated passages in Search** shipped in #333 and #334
([spec](design/repeated-passages.md)). When the line around a match repeats in the chapter, as
short dialogue lines often do, opening a **Search** or **Search series** result selects that copy,
not the first.

**Mentioned in for series entries inside a novel** shipped in #336
([spec](design/series-mentions-in-novel.md)). A series entry opened from a novel's
**Story Guide** lists its mentions across the series, with the open novel marked and its chapters
opening in **Write**.

**Connector gaps** shipped in #348, #344, #343, #346, #345, #347 and #342
([spec](design/connector-gaps.md)). Retrying a connector call that adds a scene card, margin note,
task or **Story Guide** entry no longer makes a second copy when the client sends an
`operation_id`. Claude can change, resolve and reopen its own margin notes, move chapters, and
start and rename acts. It can list what the connector changed, and read check findings, the
novel's dictionary words, front and back matter, writing progress, research attachment details
and where a series entry is mentioned. `list_tasks` can leave out completed tasks.

**Grammar problems in a bar** ([spec](design/grammar-bar.md)) replaced the popups that opened on
hover. Clicking or tapping an underlined word opens the problem at the foot of the page with its
fixes, and **Previous**, **Next** and F8 go through the chapter. The prose lens uses the same
bar.

**Split the novel desk** shipped in #355, #359, #361, #362 and #363
([spec](design/split-novel-desk.md)). The writer sees no change. The sidebar, desk bar, status
line, side panels, focus mode, chapter drawer, chapter and act changes, and milestones each live
in their own files, and `ProjectView.tsx` went from 1,822 to 931 lines. Typing no longer redraws
every row in the chapter list, only the open chapter's (#362). Chapters, acts, the side panels,
focus mode, the drawer and restoring from a milestone gained browser tests, which found two
keyboard focus problems in the drawer, fixed in #357.

**Prose lens** shipped in #360, #365, #366 and the pull request that added this entry
([spec](design/prose-lens.md)). A lens in **Tools** marks one habit of style in the open chapter:
filter words, echoes, the rhythm of its sentences, or adverbs. A bar steps through the marks, and
**Ignore** leaves a word alone in that novel on every device. Nothing changes the chapter text.

**Cuts** shipped in #380, #381 and #382 ([spec](design/cuts.md)). **Set aside** takes a passage out
of a chapter and keeps it in the novel's **Cuts**, to read, copy or put back anywhere later. Moving
a passage either way adds nothing to the day's words.

**Plot threads** shipped in #384, #388 and #389 ([spec](design/plot-threads.md)). The writer names
the novel's threads, such as a subplot or a secret, and ticks them on scene cards. **By thread** in
**Scenes** shows where each appears, where it goes quiet and whether it is resolved, and an MCP
client can read the threads in the outline.

**Reference pane** shipped in #390 and #392 ([spec](design/reference-pane.md)). **Tools → Reference**
keeps another chapter or a **Story Guide** entry open, read-only, beside the page. **Swap** trades
the chapter in the pane with the one being written, each at the place it was.

**Dialogue lens** shipped in #395 ([spec](design/dialogue-lens.md)). A fifth **Prose lens** marks
dialogue tags other than *said* and *asked*, and long exchanges with no speaker named.

**Story Guide relationships** shipped in #396, #399 and #400 ([spec](design/relationships.md)). The
writer joins two entries with a few words that show on both, in a novel or across a series, and an MCP
client can read them.

**Split and join chapters** shipped in #402, #403 and #404
([spec](design/split-join-chapters.md)). The writer splits a chapter at the caret or joins it to the
next. Scene cards, notes and to-do items move with their text, **History** keeps a copy from before,
and today's words don't change.

**Habits across the book** shipped in #405 and #406 ([spec](design/book-habits.md)). **Habits** in
**Analytics → Book** lists the phrases a novel repeats, the words that crowd one chapter, and how
chapters open and close, with those alike marked. It runs on the device, and the results stay while
the novel is open.

**Search everything** shipped in #407 and #409 ([spec](design/search-everything.md)). **Search**
also covers synopses, scene cards, notes, the **Story Guide**, threads, cuts, letters and to-do
items, in groups, and keeps its results while the novel is open.

**Scene cards and the Story Guide** shipped in #410, #411 and #412
([spec](design/scene-guide-links.md)). Names on a card find their entry, so "Mara" and "Mara Hale"
count as one person. Cards suggest names and open entries, an entry lists its scenes, and renaming
one offers to keep its old name.

**Relationship map** shipped in #413 and #414 ([spec](design/relationship-map.md)). **Map** in the
**Story Guide**, and in a series' guide, draws who is joined to whom: everyone at once, or one entry
with those around it. The lines below say the same in words.

**Outline starters** shipped in #419 and #420 ([spec](design/outline-starters.md)). A new novel can
start with acts, empty chapters and planned scene cards: from **Three acts**, **A journey** or **A
mystery**, whose cards ask questions, or from the shape of one of the writer's own novels, with how
long each scene was and none of its text.

**Questions for readers** shipped in #421, #422 and #423 ([spec](design/reader-questions.md)). A
review link can ask questions after a chapter or at the end of the book. The answers are shown side by
side or by reader in **Share**, and wait in **Revision pass** until they are marked done. An MCP client
can read them with readers' comments.

**How the book grew** shipped in #424 ([spec](design/book-length.md)). **Analytics → Book** draws the
book's length over time, worked out from the copies in **History**, so it reaches back to the novel's
first day. Milestones and the target length are marked, and **As a list** says the same in words.

**Read aloud, chapter after chapter** shipped in #429 ([spec](design/read-on.md)). With **Voice → Carry
on to the next chapter** on, **Read aloud** opens the next chapter at the end of this one and goes on,
to the end of the book. It waits for **Next chapter** when the writer is typing.

**Ages and dates** shipped in #431 and #441 ([spec](design/ages.md)). Say when a character was **Born**,
and their age follows their name on dated scene cards, in **Timeline**, in the series' **Timeline** and
under their entry. Scenes dated before someone was born are counted. An MCP client can read and set it.

**Relationships that change** shipped in #434, #440 and #444 ([spec](design/changing-relationships.md)).
A relationship in the **Story Guide** can hold from one chapter, until another, or both, and **At** on
the **Map** shows who is joined to whom in any chapter. An MCP client can read the chapters too.

**Go to anything** shipped in #435 and #446 ([spec](design/go-to.md)). Press Ctrl+Alt+G and type part of a
name to open a chapter, scene, **Story Guide** entry, thread or view, or another novel. On the shelf it
finds novels and series' pages. It looks at names only, and works offline.

**Plants and payoffs** shipped in #430, #439 and #442 ([spec](design/payoffs.md)). The writer marks
on scene cards which clues, secrets and promises each scene plants, repeats or pays off. **Payoffs** in
**Scenes** lists those never paid off, or paid off too soon, and what the reader knows by any scene.
An MCP client can read them in the outline.

**Revision rounds** shipped in #432 and #443 ([spec](design/revision-rounds.md)). A round is one pass
through the book with one aim. **Revision pass** ticks its chapters off, measures a percentage to cut,
and compares the book with the milestone saved when the round began. Finished rounds are kept.

**A lens for your own words** shipped in #433 ([spec](design/own-words-lens.md)). A sixth **Prose
lens**, **My words**, marks the words and phrases on a list the writer keeps, in every novel. Words
can be added from **Echoes** and **Habits**, and the bar counts the ones used most.

**Style sheet** shipped in #438 and #445 ([spec](design/style-sheet.md)). **Export → Style sheet** puts the
book's names, the choices made in **Spellings**, the dictionary's other words and the writer's own rules
on a page for a copy editor, to save as Word or Markdown or to copy. Any name can be left out, and
nothing else from the **Story Guide** is in it.

**A note for next time** shipped in #437 ([spec](design/next-time-note.md)). **Tools → Note for next
time** keeps one short note with the novel, shown above the page on any device when the writer comes
back, until they press **Done**.

## Next

Each ships as one pull request per step, in this order.

1. **Spellings that disagree** ([spec](design/spellings.md)): words the book spells two ways, and choosing one. 2 steps.

## Not planned

- **Several writers on one novel.** Lantern stays single-writer. Readers and Claude take part
  through review links and drafts.
- **Lantern-hosted AI keys.** Claude features use the writer's own key or MCP client.
