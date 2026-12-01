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
daily goals, streaks, the lamp, themes, focus mode, writing analytics, backups and the MCP
connector.

**Phase 2: revising with others.**

| Item | Spec | Shipped |
|---|---|---|
| 1. Scenes in the text | [`scenes-in-text.md`](design/scenes-in-text.md) | #77 |
| 2. Revision workflow: Claude's drafts, revision status, milestones, margin notes | [`revision-workflow.md`](design/revision-workflow.md) | #98 |
| 3. Reader feedback: links per reader or round, passage comments, where readers stopped | [`reader-feedback.md`](design/reader-feedback.md) | #116 |

## Phase 3: from draft to finished book (proposed)

Phase 3 fills the gaps around the draft: getting a book into Lantern, keeping its story time
straight, writing away from the desk, and the work that comes after revision.

### 1. Import a manuscript

Spec: [`import.md`](design/import.md). **Shipped** (#143).

**Why first:** every other feature needs the book to be in Lantern. Today a writer with a
manuscript in progress has to paste it in chapter by chapter.

- Import a Word file (.docx), a Markdown file or .zip (the shape Lantern exports), or plain text.
- Split it into chapters at headings, and into scenes at scene breaks (`***`, `---`, `#`) or page
  breaks. Preview the split and let the writer adjust it before anything is saved.
- Import into a new novel, or add the chapters to the end of an existing one.
- Keep the author's text exactly as written: convert italics, bold and scene breaks to markdown
  and nothing else. Imported words don't count toward daily words or the streak.

### 2. Story timeline

Spec: [`timeline.md`](design/timeline.md). **Shipped** (#166).

**Why:** novels with several points of view or flashbacks go wrong on *when* things happen. The
continuity check already looks for timeline problems, but it has to guess from the prose.

- Give a scene card an optional story time: a date, a day number ("Day 3") or a label ("Before
  the war"), plus an optional duration.
- A **Timeline** view lays scenes out in story order beside reading order, coloured by point of
  view, so jumps and overlaps are visible.
- The continuity and whole-book checks read story times and flag contradictions with the text.
- The connector can read and set story times.

### 3. Writing on phones

Spec: [`phone-writing.md`](design/phone-writing.md).

**Why:** chapters open read-only on phones today, so the ten minutes on a train go unused.

- An editor sized for a phone: plain text with the keyboard up, the save state visible, and no
  side panels. Offline drafts and conflict protection work exactly as on the desk.
- Quick capture: a note or a new scene card from the shelf, filed later.
- A writer can still choose reading mode on a phone.

### 4. Read aloud

Spec: [`read-aloud.md`](design/read-aloud.md).

**Why:** hearing prose is the fastest way to catch clumsy rhythm and missing words.

- **Read aloud** in the editor uses the browser's speech voices, highlights the sentence being
  read and follows it down the page. Pause, resume, and start from the caret.
- Choose a voice and speed per device. Nothing leaves the device.
- **Add note** works while listening, on the sentence being read.

### 5. Research attachments

Spec: [`attachments.md`](design/attachments.md).

**Why:** maps, photos and source documents live in folders outside the book today.

- Attach images and PDFs to story guide entries and scene cards, stored in R2 beside the
  manuscript and included in backups.
- Show an entry's images in its link peek, and a card's in the Scenes view.
- Attachments are private, like notes: never in exports, review links or search.

### 6. Submission tracker

Spec: [`submissions.md`](design/submissions.md).

**Why:** querying agents or submitting to magazines is a project of its own, usually kept in a
spreadsheet.

- Keep a list of agents, publishers or magazines per novel, with where to submit and what they
  want (query, synopsis, first chapters).
- Record each submission: when it went, which milestone it sent, and the response (no reply,
  request, rejection, offer), with reminders when a reply is overdue.
- Store the query letter and synopsis with the novel, with word counts and History.

### 7. Structure and pacing

Spec: [`structure-pacing.md`](design/structure-pacing.md).

**Why:** analytics today are about writing habits. Revision needs analytics about the book.

- Chapter and scene lengths across the book, with outliers marked.
- Share of the book per point of view and location, from scene cards.
- Dialogue against narration per chapter.
- Revision status across the book at a glance.

## Not planned

- **Several writers on one novel.** Lantern stays single-writer. Readers and Claude take part
  through review links and drafts.
- **Lantern-hosted AI keys.** Claude features use the writer's own key or MCP client.
