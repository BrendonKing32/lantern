# Submission tracker: implementation spec

> **Status: Shipped** — Phase 3, item 6; [PR #208](https://github.com/BrendonKing32/lantern/pull/208), [PR #215](https://github.com/BrendonKing32/lantern/pull/215), [PR #216](https://github.com/BrendonKing32/lantern/pull/216), and [PR #217](https://github.com/BrendonKing32/lantern/pull/217).

Phase 3, item 6 (see [`docs/roadmap.md`](../roadmap.md)). Querying agents or submitting to
magazines is a project of its own, usually kept in a spreadsheet beside the book. This item keeps it
in the novel:

1. **Where to submit:** a list per novel of agents, publishers, magazines and competitions, with
   how to reach them and what they want (a query letter, a synopsis, a sample).
2. **Query letter and synopsis:** short documents kept with the novel, with word counts and
   History, separate from the manuscript.
3. **Submissions:** each one records when it went, to whom, which milestone it sent and which
   version of the query and synopsis, then every reply (a request, a rejection, an offer, or none).
   A reply that is overdue is shown on the shelf and in the novel until the writer deals with it.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Milestones are described in [`revision-workflow.md`](revision-workflow.md) (section 6), History in
the README (**Using it → History**) and `worker/handlers/history.ts`.

---

## 1. Decisions (fixed; do not revisit)

1. **Everything here belongs to one novel.** Recipients, letters and submissions have a
   `project_id`. A writer querying a second novel can copy recipients from another novel
   (section 4.4); the copies are independent.
2. **Letters are not chapters.** The query letter and synopsis live in their own table and R2
   folder. They never appear in the chapter list, the book's word count, exports of the book,
   **Search**, review links, the continuity or whole-book checks, or milestones.
3. **Letters keep History like chapters do,** with their own snapshot table, the same 10-minute
   automatic copies, a copy before every restore and conflict overwrite, and one more reason:
   `sent`, kept whenever a submission includes the letter (decision 6).
4. **Writing letters isn't writing the book.** Letter words add nothing to daily words, revised
   words or the streak.
5. **Lantern never changes a submission by itself.** An overdue reply is a reminder, never an
   automatic "no reply". Only the writer records a reply. Reminders are shown in the app; Lantern
   sends no email or notification.
6. **A submission is a record of what was sent.** It keeps the milestone's id *and* name, and the
   History copy of each letter as it was that day, so later edits, renames and deletions never
   change what the record says was sent.
7. **Dates are the writer's days.** Sent, reply and due dates are `YYYY-MM-DD` local days chosen
   in the app (default today, from `localDay()` in `src/when.ts`). The Worker never works out
   "today"; endpoints that need it take `today` from the client.
8. **Structural actions need a connection,** as elsewhere: adding, changing and deleting recipients,
   submissions and replies say so when offline. Letter text edits work offline (section 5.4). The
   view itself reads from the cache offline.
9. **Private, like notes, and backed up like everything else.** Nothing in this item is shown to
   readers. Every new table joins `TABLES` in `worker/backups.ts`; R2 is already backed up whole.
10. **No new colours.** Statuses are words with existing tokens for emphasis.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Recipient** | An agent, publisher, magazine, competition or other place the novel may go. In the UI: the **Where to submit** list. |
| **Letter** | A query letter, a synopsis, or another short document (a bio, a pitch) kept with the novel. |
| **Sample** | The pages of the book a recipient wants: a number of chapters, pages or words. |
| **Submission** | One sending of the novel to one recipient on one day. |
| **Reply** | Something recorded against a submission: a request, rejection, offer, no reply, withdrawal, or a nudge. |
| **Open** | A submission whose latest reply (nudges aside) is none or a request not yet answered. |
| **Reply due** | The day after which an open submission is overdue. |
| **Overdue** | Open, with a reply due before today. |

## 3. Migrations

| Step | File |
|---|---|
| 1 | `0028_recipients.sql` |
| 2 | `0029_letters.sql` |
| 3 | `0030_submissions.sql` |

`0027` is taken by the research attachments spec (`attachments.md`), which comes first. Steps 1
and 2 can be built in either order: if the step you are building finds its number already used
by another migration, take the next free number, keep the order 1, 2, 3 for this spec's files,
and say so in the pull request. Never renumber a migration that has shipped.

Step 4 needs no migration. Each migration starts with a one-line comment saying why it exists.
Each step adds its tables to `TABLES` in `worker/backups.ts`.

---

## 4. Step 1: where to submit

### 4.1 Data (`0028_recipients.sql`)

```sql
-- Keep the agents, publishers and magazines a writer may submit a novel to.
CREATE TABLE recipients (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  kind          TEXT NOT NULL,             -- 'agent', 'publisher', 'magazine', 'competition' or 'other'
  name          TEXT NOT NULL,             -- the person or the publication
  organisation  TEXT NOT NULL DEFAULT '',  -- agency or imprint
  submit_at     TEXT NOT NULL DEFAULT '',  -- a web address, an email address or any words
  wants_query   INTEGER NOT NULL DEFAULT 1,
  wants_synopsis INTEGER NOT NULL DEFAULT 0,
  sample_unit   TEXT NOT NULL DEFAULT '',  -- 'chapters', 'pages', 'words' or '' for none
  sample_amount INTEGER,                   -- NULL when sample_unit is ''
  response_days INTEGER,                   -- how long they usually take; NULL for unknown
  no_reply_means_no INTEGER NOT NULL DEFAULT 0,
  exclusive     INTEGER NOT NULL DEFAULT 0, -- wants to be the only one reading
  closed        INTEGER NOT NULL DEFAULT 0, -- not open to submissions right now
  notes         TEXT NOT NULL DEFAULT '',  -- guidelines, what they like, markdown
  position      INTEGER NOT NULL,          -- the writer's order in the list
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_recipients_project ON recipients(project_id, position);
```

Limits, checked by the Worker: `name` 1 to 200 characters, `organisation` and `submit_at` at most
300, `notes` at most 20,000, `sample_amount` 1 to 1,000,000, `response_days` 1 to 730.

### 4.2 API (`worker/handlers/recipients.ts`)

- `GET /api/projects/:id/recipients`: not deleted, in `position` order.
- `POST /api/projects/:id/recipients`: creates at the end. `response_days` defaults by kind when
  not given: agent 56, publisher 90, magazine 90, others NULL.
- `PATCH /api/recipients/:id`: any field above except ids and dates.
- `PUT /api/projects/:id/recipients/order` with `{ ids }`: the whole order, as chapter reordering
  does; refuses a list that isn't exactly the novel's recipients.
- `DELETE /api/recipients/:id`: soft delete. Step 3 adds the rule for recipients with submissions.
- `POST /api/projects/:id/recipients/copy` with `{ from_project_id, ids }`: copies those recipients
  (from another of the writer's novels, not deleted) to the end of this one, with new ids.

`Recipient` goes in `shared/types.ts` with its schema in `src/schemas.ts`.

### 4.3 The view (`src/components/SubmissionsView.tsx`)

- **Submissions** joins the views at the top of a novel, after **Story Guide** and before
  **Analytics**. Inside it, three tabs: **Submissions** (step 3), **Where to submit**, and
  **Query and synopsis** (step 2). Until step 3 lands, the view opens on **Where to submit**.
- **Where to submit** lists recipients in the writer's order: name, organisation, kind, and a
  line of what they want ("Query, synopsis, first 3 chapters · usually 8 weeks"). **Closed**
  recipients are shown dimmed with "Closed to submissions". Reorder by dragging the handle or
  with Space and the arrow keys, as chapters do.
- **Add** and selecting a row open a form with every field. What they want is three controls:
  **Query letter**, **Synopsis**, and **Sample** (none, or an amount of chapters, pages or words).
  **Usually replies in** takes weeks or days and stores days. `submit_at` is shown as a link when
  it is a web address (`https:` only) or an email address (`mailto:`), else as text.
- **Copy from another novel** lists the writer's other novels' recipients, grouped by novel, with
  checkboxes.
- Delete asks first: "Remove ‹name› from this novel's list?"
- Empty state: "Keep the agents, publishers and magazines you might send this novel to. **Add**
  one, or **Copy from another novel**."
- Offline: the list reads from the cache (`cache` store, key `recipients:‹projectId›`); every
  change says "Changing the list needs a connection."

### 4.4 Tests

- The API: create with kind defaults, limits, update, reorder (and its refusals), soft delete,
  copy from another novel (not from a deleted one, not across to a deleted one).
- Recipients of a deleted novel aren't listed. Backups include the table.
- The view: list, form, sample controls, links only for `https:` and email, copy dialog, empty
  state, offline refusal.

---

## 5. Step 2: query letter and synopsis

### 5.1 Data (`0029_letters.sql`)

```sql
-- Keep a novel's query letters and synopses, with their own History, apart from the chapters.
CREATE TABLE letters (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  kind        TEXT NOT NULL,           -- 'query', 'synopsis' or 'other'
  name        TEXT NOT NULL,           -- "Query letter", "One-page synopsis"
  word_count  INTEGER NOT NULL DEFAULT 0,
  version     INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX idx_letters_project ON letters(project_id, position);

CREATE TABLE letter_snapshots (
  id          TEXT PRIMARY KEY,
  letter_id   TEXT NOT NULL REFERENCES letters(id),
  version     INTEGER NOT NULL,
  word_count  INTEGER NOT NULL,
  reason      TEXT NOT NULL,           -- 'auto', 'restore', 'conflict' or 'sent'
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_letter_snapshots ON letter_snapshots(letter_id, created_at);
```

Text goes in R2 at `projects/{projectId}/letters/{letterId}.md`, History at
`projects/{projectId}/letters/{letterId}/history/{snapshotId}.md`. Add `letterKey` and
`letterSnapshotKey` to `worker/db.ts`.

A novel has no letters until the writer makes one. **Query and synopsis** offers **Start a query
letter** and **Start a synopsis** when it has none of that kind.

### 5.2 API (`worker/handlers/letters.ts`)

- `GET /api/projects/:id/letters`: rows, in order. `GET /api/letters/:id`: the row and its text.
- `POST /api/projects/:id/letters` with `{ kind, name }` (name 1 to 120 characters).
- `PATCH /api/letters/:id` with `{ name?, position? }`.
- `PUT /api/letters/:id/text` with `{ content, base_version, snapshot? }`. Exactly the
  `saveChapter` pattern: claim `version + 1` with `WHERE version = ?`, keep the previous text in
  History first, refuse to save if that copy fails, roll back on failure, and answer `409` with the
  current text and version when `base_version` is stale. `snapshot` is `auto` (default),
  `restore` or `conflict`. At most 50,000 characters. No daily words (decision 4).
- `DELETE /api/letters/:id`: soft delete; text and History stay in R2. Step 3 adds the rule for
  letters on submissions.
- History: `GET /api/letters/:id/history` and `GET /api/letters/:id/history/:snapshotId`, the same
  shapes as the chapter routes. Generalise `snapshotBeforeSave` in `worker/handlers/history.ts` to
  take the table and key function, rather than copying it.

### 5.3 The editor (`src/components/LetterEditor.tsx`)

- **Query and synopsis** lists the novel's letters on the left (name, kind, word count) with
  **New letter**, and opens the selected one on the right.
- The editor is CodeMirror with `proseExtensions` from `src/editorSetup.ts` and the desk's
  grammar setting, without story guide links, notes, scene cards or read aloud. Italics and bold
  are markdown, as in chapters.
- Under the editor: "312 words" for a query; for a synopsis "1,140 words · about 2 pages" (at 500
  words a single-spaced page, rounded up). The writer's own limit is not tracked here.
- **History** opens the existing `HistoryPanel` for the letter: generalise its loaders so it takes
  the list, read and restore calls as props. Restore asks first and saves with `snapshot: restore`.
  Copies marked `sent` read "Sent to ‹recipient› on ‹date›" (step 3 fills the label; until then
  "Sent").
- **Copy** puts the letter on the clipboard as plain text (markdown marks removed, scene-break
  lines kept) and as HTML with italics and bold, via `ClipboardItem`, falling back to plain text.
  Query letters are usually pasted into an email or a form.
- **Export** saves a synopsis or other letter as a Word file: the existing docx builder with one
  section titled with the letter's name and no title page (add a `titlePage` option to the
  builder). File name `‹novel› – ‹letter›.docx`.
- Rename by double-clicking the name, delete from the row's menu ("Delete ‹name›? Its History is
  kept.").

### 5.4 Saving and offline

Letters save like chapters, simplified:

- Every change is written to a local draft at once, and saved about a second after the writer
  pauses. Keep letter drafts in `localStorage` under `lantern:letter-draft:‹letterId›` as
  `{ content, base_version, saved_at }`, never in the chapter `drafts` store, which `src/sync.ts`
  treats as chapters. If `localStorage` throws, the editor says "This browser won't keep unsaved
  writing on this device, so the letter can't be edited here." and opens read-only.
- Offline, drafts wait; the editor shows "Not saved yet: offline". On reconnect, and whenever a
  letter is opened, a waiting draft is sent.
- On `409`, the editor stops and asks, as chapters do: **Keep this device's version** (saves with
  `snapshot: conflict` against the new version, so the other is kept in History) or **Use the
  other version** (discards the draft).
- The letter list and each letter's last text and version are cached (`cache` store, keys
  `letters:‹projectId›` and `letter:‹letterId›`) so letters open offline.

### 5.5 Tests

- The API: create, rename, reorder, save with version check, `409` with current text, History
  copies (rate-limited auto, always for restore and conflict), refuse to save when the copy fails,
  50,000-character limit, soft delete, no daily words.
- The generalised `snapshotBeforeSave` still passes every chapter History test unchanged.
- After the refactor, chapter saves behave as before when their History copy can't be written
  (R2 put or D1 insert failing): a restore or replacement refuses, leaving the chapter's text and
  version unchanged, while the writer's own typing (an automatic copy) is still saved. A letter
  save refuses whatever its reason (section 5.2), leaving the letter unchanged.
- Letters never appear in the chapter list, the book word count, book export, **Search**, review
  links, milestones or the checks.
- The editor: word and page counts, local draft written before saving, offline then reconnect,
  conflict choices, read-only when storage is blocked, clipboard plain text and HTML.
- `HistoryPanel` works for both chapters and letters.

---

## 6. Step 3: submissions, replies and reminders

### 6.1 Data (`0030_submissions.sql`)

```sql
-- Record each time a novel is sent out, what went, and every reply.
CREATE TABLE submissions (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  recipient_id    TEXT NOT NULL REFERENCES recipients(id),
  follows_id      TEXT REFERENCES submissions(id), -- the submission whose request this answers
  sent_on         TEXT NOT NULL,                   -- YYYY-MM-DD, the writer's day
  reply_due       TEXT,                            -- YYYY-MM-DD, NULL for no reminder
  exclusive       INTEGER NOT NULL DEFAULT 0,
  milestone_id    TEXT,                            -- kept even after the milestone is deleted
  milestone_name  TEXT NOT NULL DEFAULT '',
  sample          TEXT NOT NULL DEFAULT '',        -- as sent: "First 3 chapters", "Full manuscript"
  query_snapshot_id    TEXT,                       -- letter_snapshots row, reason 'sent'
  synopsis_snapshot_id TEXT,
  other_snapshot_ids   TEXT NOT NULL DEFAULT '[]', -- JSON array, for 'other' letters
  note            TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'waiting', -- derived, see 6.2; stored for queries
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
);
CREATE INDEX idx_submissions_project ON submissions(project_id, sent_on);
CREATE INDEX idx_submissions_open ON submissions(status, reply_due);

CREATE TABLE submission_replies (
  id             TEXT PRIMARY KEY,
  submission_id  TEXT NOT NULL REFERENCES submissions(id),
  kind           TEXT NOT NULL,  -- 'request', 'rejection', 'offer', 'no_reply', 'withdrawn' or 'nudge'
  on_day         TEXT NOT NULL,  -- YYYY-MM-DD
  note           TEXT NOT NULL DEFAULT '',  -- "Asked for the full", "Personal: loved the voice"
  created_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_replies_submission ON submission_replies(submission_id, on_day);
```

### 6.2 Status (`shared/submissions.ts`)

A pure module with tests, used by the Worker to keep `submissions.status` and by the app:

```ts
export type SubmissionStatus =
  | "waiting" | "requested" | "answered" | "rejected" | "offer" | "no_reply" | "withdrawn";
export function submissionStatus(replies: Reply[], answeredBy: boolean): SubmissionStatus;
export function isOpen(status: SubmissionStatus): boolean;       // waiting or requested
export function isOverdue(s: { status: SubmissionStatus; reply_due: string | null }, today: string): boolean;
export function addDays(day: string, n: number): string;          // YYYY-MM-DD arithmetic, UTC-safe
export function describeSample(unit: string, amount: number | null): string; // "First 3 chapters"
```

- Replies count in `on_day` order, ties by `created_at`. Nudges never change the status.
- The status is the latest non-nudge reply's kind (`request` → `requested`), or `waiting` when
  there is none.
- A `requested` submission becomes `answered` once a live submission `follows` it. It is no longer
  open; the follow-up is.
- `isOverdue`: open and `reply_due < today`. A `requested` submission is a prompt to send, not a
  wait for a reply, so it is never overdue; it is listed under **To send** instead (6.4).

The Worker recomputes and stores the status in the same batch as any change to a submission's
replies or follow-ups.

### 6.3 API (`worker/handlers/submissions.ts`)

- `GET /api/projects/:id/submissions`: live submissions with their live replies and the
  recipient's name, newest `sent_on` first.
- `POST /api/projects/:id/submissions` with `{ recipient_id, sent_on, reply_due?, exclusive?,
  milestone_id?, sample?, letter_ids, follows_id?, note? }`:
  - `reply_due` defaults to `sent_on` plus the recipient's `response_days`, or NULL.
  - `milestone_id` must be a complete milestone of this novel; its name is copied.
  - For each letter in `letter_ids`, the Worker copies the letter's current text into its History
    with reason `sent` (always, never rate-limited; an empty letter is refused with "‹name› is
    empty.") and stores the snapshot id in the matching column. If any copy fails, nothing is
    recorded: "Couldn't keep a copy of ‹name›, so the submission wasn't recorded. Try again."
  - `follows_id` must be a `requested` submission of the same recipient.
  - The answer includes `warnings` (never refusals): an open exclusive submission elsewhere for
    this novel ("‹name› has this novel on exclusive until ‹date›."), an open submission to the same
    recipient, or an earlier rejection from them ("‹name› replied no on ‹date›."). The app asks
    for `warnings` first with `?check=1`, which records nothing, and shows them before **Record**.
- `PATCH /api/submissions/:id`: `sent_on`, `reply_due`, `exclusive`, `sample`, `note`. Not the
  recipient, milestone or letters: those are what was sent (decision 6). A wrong record is deleted
  and recorded again.
- `DELETE /api/submissions/:id`: soft delete, asks first. Its replies go with it; a follow-up keeps
  its record and its `follows_id`.
- `POST /api/submissions/:id/replies` with `{ kind, on_day, note? }`. A `nudge` may take
  `{ reply_due }` too, to move the reminder (default: `on_day` plus 28 days).
  `DELETE /api/replies/:id`: soft delete, for mistakes.
- `GET /api/submissions/due?today=YYYY-MM-DD`: across novels that aren't archived or deleted, the
  count per novel of overdue submissions and of `requested` ones, for the shelf.
- Step 1's recipient delete and step 2's letter delete are refused when a live submission uses them:
  "‹name› has submissions recorded. Mark them **Closed to submissions** instead." (recipients) or
  "‹name› was sent with a submission; its History copy is part of that record. Rename it instead."
  (letters).
- Deleting a milestone is unchanged. Its submissions keep `milestone_name` and show
  "(milestone deleted)". Add a line to the milestone delete confirmation when submissions use it:
  "‹n› submissions record sending this milestone. They keep its name."

### 6.4 UI

**Submissions** tab, the default once this step lands:

- At the top, only when non-empty: **Overdue** ("Literary Agency X · sent 3 March · reply due 28
  April", or "No reply by 28 April means no" when the recipient says so), each with **Record a
  reply**, **Nudged** and **Change date**; and **To send** (requested, not yet answered: "Asked for
  the full on 2 May"), each with **Record sending**, which opens the new-submission form with
  `follows_id` set and the recipient filled in.
- Then every submission, newest first, grouped by recipient when **By recipient** is on: date,
  recipient, what went ("Draft 3 · query, synopsis, first 3 chapters"), status in words ("Waiting",
  "Asked for more", "No", "Offer", "No reply", "Withdrawn", "Sent what was asked") and the latest
  reply's note. A follow-up is shown under the submission it answers.
- Selecting one shows its replies in date order with **Record a reply**, and **What was sent**:
  the milestone (opening its comparison) and each letter as it was (opening that History copy).
- Totals line: "14 sent · 6 waiting · 2 asked for more · 5 no · 1 no reply".
- **Record a submission** (also on each **Where to submit** row) opens a form: recipient, date
  sent (today), milestone (newest first, defaulting to the newest), which letters went (checked by
  what the recipient wants, the first letter of each kind), sample (prefilled from the recipient
  with `describeSample`, editable text), reply due (prefilled, editable, or **No reminder**),
  exclusive (from the recipient), note. Warnings appear above **Record**. Any unsaved letter draft
  is saved first; if that fails, the form says so and records nothing.
- **Record a reply**: kind, date (today), note. After an **Offer**, Lantern lists this novel's other
  open submissions: "Agents expect to hear about an offer. Tell them, then mark each one." with a
  **Told them** button per row that records a nudge with the note "Told about the offer".
- **Export the sample** on a submission, or in the form: builds the sample from the chosen
  milestone with the existing docx builder (title page included). For chapters, the first *n*
  whole chapters. For pages or words, whole paragraphs from the start until the next one would pass
  the amount (pages at 250 words, the manuscript-format page), always at least one paragraph; the
  form shows where it ends: "Ends in chapter 3, ‘She closed the door…’ · 12,380 words". File name
  `‹novel› – ‹sample›.docx`. Built in the browser from the milestone's text, so it needs the
  milestone's chapters (online, or cached by an earlier comparison).

**Reminders** (decision 5):

- On the shelf, a novel with overdue or requested submissions shows a line under its title:
  "2 replies overdue · 1 to send", opening the novel at **Submissions**. Fetched with
  `GET /api/submissions/due?today=‹localDay()›` when the shelf loads; offline, the line is absent.
- In the novel, the **Submissions** view button shows the overdue count as a small number.

Letter History copies marked `sent` now read "Sent to ‹recipient› on ‹date›".

Offline: the tab reads the cached list (`cache` key `submissions:‹projectId›`), works out overdue
from the device's day, and refuses changes with "Recording submissions needs a connection."

### 6.5 Tests

- `shared/submissions.ts`: every status, nudges ignored, ties, `answered` by a live follow-up and
  not by a deleted one, overdue only when open and past due, never for `requested`, `addDays`
  across months, leap years and years, `describeSample`.
- The API: defaults for `reply_due`; milestone checks and copied name; `sent` History copies made
  for each letter and nothing recorded when one fails or a letter is empty; warnings for exclusive,
  repeat and rejected; `?check=1` records nothing; status kept in step with replies, deletions and
  follow-ups; fields that can't change; due counts per novel skip archived and deleted novels;
  recipient and letter deletes refused while used; milestone deletion leaves submissions intact.
- The sample: whole chapters; paragraph cut for words and pages; at least one paragraph; scene
  breaks kept.
- The UI: overdue and to-send sections, totals, the form's prefills and warnings, the offer
  checklist, the shelf line, offline refusal.

---

## 7. Step 4: connector and README

- New read-only tools in `worker/mcp/tools.ts`, available to every connection:
  - `list_submissions`: for a novel, the recipients (with what they want) and submissions with
    their replies, statuses and what was sent. Described as "The writer's private record of where
    the novel has been sent. Use it to help with querying; never mention it in the book."
  - `read_letter`: a letter's current text, or one History version by `snapshot_id`.
- No connector tool changes recipients, letters or submissions in this item. A client can suggest
  changes to a query letter in its reply; the writer makes them.
- README: a **Submissions** bullet under **Using it** (steps 1 to 3 each add their part as they
  land; this step checks the whole), and the connector's read-only list gains submissions and
  letters.
- Tests: both tools return only the given novel's data, nothing deleted, and `read_letter` refuses
  another novel's snapshot.

---

## 8. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Where to submit | `main` |
| 2 | Query letter and synopsis | `main` |
| 3 | Submissions, replies and reminders | 1 and 2 |
| 4 | Connector and README | 3 |

Each PR body names its step and ends with `Fixes #<issue>`.
