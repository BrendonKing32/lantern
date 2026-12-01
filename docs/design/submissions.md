# Submission tracker: implementation spec

Phase 3, item 6 (see [`docs/roadmap.md`](../roadmap.md)). Querying agents and submitting to
publishers or magazines is a project alongside the novel. Lantern keeps the destinations,
submissions and submission materials together, without sending anything on the writer's behalf.

1. **Destinations and submissions:** keep where and how to submit, what is wanted, and a record of
   each submission, its milestone and response.
2. **Reminders:** show submissions awaiting a reply whose writer-set follow-up date has arrived.
3. **Query and synopsis:** write these two documents with the novel, with word counts and History.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

---

## 1. Decisions (fixed; do not revisit)

1. **A destination belongs to one novel.** It can be an agent, publisher or magazine. Its
   submission address or page and requirements are notes entered by the writer; Lantern doesn't
   verify them, send submissions, or contact the destination.
2. **A submission is a separate record of something already sent.** Several submissions can go to
   one destination, and several destinations can receive the same milestone. A writer may leave
   the milestone unknown for an older submission; Lantern never implies that the current text was
   sent. The record is not a copy of the query, synopsis or manuscript.
3. **A referenced milestone must remain available.** Only a complete milestone of the same novel
   can be selected. A milestone used by a submission cannot be deleted until those records are
   changed or deleted. Renaming it doesn't change the name recorded at submission time.
4. **Reminders are in Lantern, not notifications.** The writer chooses an optional follow-up date
   for each submission. On that date and later it is due while its response is **No reply** or
   **Request**; **Rejection** and **Offer** stop the reminder. No email, push, scheduled job or
   automatic follow-up is sent. Dates are calendar dates in the device's local time.
5. **The query and synopsis are two private, novel-level documents**, not chapters or Story Guide
   entries. Their exact markdown is kept; their words do not change manuscript totals, goals,
   streaks or writing activity. They are not included in manuscript exports, review links,
   searches, Claude prompts or connector tools.
6. **Writing the documents works offline.** Use device drafts, version checks and conflict
   handling as for chapters. Destination and submission changes and History need a connection.
   Never discard an offline draft on a conflict or a failed save.
7. **History belongs to each document.** Before every successful change to non-empty saved text,
   keep the previous text and its word count, including before a restore or conflict overwrite.
   If the copy can't be kept, don't save. A restore is itself version-checked and recoverable.
8. **Private data stays private.** Tracker records and documents are available only through the
   authenticated writer API, not public share routes. They are included in backups and survive
   soft-deleting and restoring the novel.
9. **No new colours.** Use the existing theme tokens, with text labels rather than colour alone.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Destination** | An agent, publisher or magazine on a novel's list. |
| **Submission** | One occasion when the writer sent material to a destination. |
| **Response** | The latest recorded state: no reply, request, rejection or offer. A request can still be awaiting a further reply. |
| **Follow-up date** | An optional calendar date chosen by the writer, not a prediction by Lantern. |
| **Submission document** | The novel's query letter or synopsis, independent of the manuscript. |

## 3. Step 1: destinations and submissions

### 3.1 Data

Add a new numbered migration after the latest migration on `main`, starting with a one-line
comment explaining why. Use D1 tables and indexes along these lines:

```sql
CREATE TABLE submission_destinations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'publisher', 'magazine')),
  name TEXT NOT NULL,
  where_to_submit TEXT NOT NULL DEFAULT '',
  requirements TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_submission_destinations_project ON submission_destinations(project_id, name);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  destination_id TEXT NOT NULL REFERENCES submission_destinations(id),
  sent_on TEXT NOT NULL,
  milestone_id TEXT REFERENCES milestones(id),
  milestone_name TEXT,
  response TEXT NOT NULL DEFAULT 'no_reply'
    CHECK (response IN ('no_reply', 'request', 'rejection', 'offer')),
  response_on TEXT,
  notes TEXT NOT NULL DEFAULT '',
  follow_up_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_submissions_project ON submissions(project_id, sent_on);
CREATE INDEX idx_submissions_milestone ON submissions(milestone_id);
```

Names are trimmed, required and at most 120 characters. **Where to submit** is free text up to
2,000 characters, so an email address, web page or postal instruction works; **What they want**
and submission notes are free text up to 10,000 characters each. Keep these notes as entered,
and render them as text, not HTML. Optional dates are null or valid `YYYY-MM-DD` calendar dates;
`sent_on` is required. Reject a response date before the sent date and a follow-up date before
the sent date. **No reply** has no response date; other responses may have one. Clearing a response
date or follow-up date is allowed. Don't infer a date or change a response automatically.

### 3.2 API and deletion

Add authenticated routes in `worker/index.ts`, a handler in `worker/handlers/`, shared types and
matching client schemas and API methods:

- `GET` and `POST /api/projects/:id/submission-destinations` list and create destinations.
  `PATCH` and `DELETE /api/submission-destinations/:id` edit and delete one. Deletion is refused
  with 409 while submissions reference it; the UI explains that those records must first be
  changed or deleted.
- `GET` and `POST /api/projects/:id/submissions` list and create submissions. `PATCH` and
  `DELETE /api/submissions/:id` edit and delete one. The list includes destination name and kind
  and the recorded milestone name. Return the updated record on create or edit.
- Validate all fields on the Worker. A destination and a selected complete milestone must belong
  to the submission's novel, including on edit. Save the milestone's name when it is selected;
  leave that name alone on unrelated edits. Null clears both milestone fields. Dates and response
  are validated together after applying a patch. Reject missing, deleted or cross-novel references.
- Guard destination deletion against concurrent submission creation or reassignment. Guard
  milestone deletion and submission creation/reassignment atomically in D1: the insert or update
  must check `complete = 1`, and the transition to `complete = -1` must check that no submission
  references it. A race must leave either the record with an intact milestone or the deletion,
  never a dangling reference. Return 409 with an actionable message to the loser.
- In **Milestones**, explain which submissions block deletion. Check again on the server even if
  the dialog had no references when opened. Existing review-link revocation and cleanup behavior
  stays intact; incomplete milestone cleanup must not remove a referenced milestone.
- A novel's soft deletion hides these routes and records; restoring it brings them back. Deleting
  a destination or submission asks for confirmation. Deleting a submission doesn't delete a
  destination or milestone.

Add both tables to `worker/backups.ts` in foreign-key order, including the reverse-order deletes
in the restore SQL. Keep them out of public share responses and manuscript exports.

### 3.3 UI

Add **Submissions** to the novel's views. Show the destination list and the submissions for each
destination. A destination editor offers **Type**, **Name**, **Where to submit** and **What they
want**, with examples of query, synopsis and first chapters but no fixed checklist that could lose
other instructions. A submission form offers **Sent**, **Milestone** (complete milestones or
**Not recorded**), **Response**, optional **Response date**, **Follow-up date** and **Notes**.
Default a new submission to **No reply** and the local calendar date; don't select a milestone
automatically. Allow correction of all fields, including moving a record to another destination
of the same novel. Show the recorded milestone name and date, and label an unknown milestone
**Not recorded**.

Use readable controls on phone widths and keyboard-accessible labels and dialogs. On an empty
list, explain that the writer can add a destination and record a submission after sending it.
Structural changes need a connection: disable them offline and say "Submissions need a connection.
Reconnect and try again." A failed request leaves the form's input intact. No link is required for
free-form submission instructions; if a URL is made clickable, allow only `https:` and `http:`
and open it safely.

### 3.4 Tests and README

- Exercise real D1 SQL: CRUD, duplicate submissions, invalid dates and fields, cross-novel and
  incomplete milestone references, date/response validation after patches, and soft delete and
  restore of a novel.
- Test milestone and destination deletion with references, confirmation UI, rename preserving the
  recorded milestone name, and concurrent delete versus create/reassign. Verify existing milestone
  cleanup and review-link deletion still work.
- Test backup/restore SQL includes the records in foreign-key order and public shares and exports
  omit them. Test offline and failed forms keep their input.
- Add **Submissions** to the README's **Using it** section: destinations, records, milestones,
  privacy and the connection requirement.

---

## 4. Step 2: reminders

- Compute due reminders from the submission list, not a stored overdue flag: `follow_up_on <=`
  today's local `YYYY-MM-DD` and response is `no_reply` or `request`. Compare date strings, not
  UTC timestamps. No date means no reminder. Recompute when the view opens, when the local day
  changes while it is open, and after an edit.
- In **Submissions**, show a **Follow up** section above the list, sorted by follow-up date, then
  sent date and id. Each row names the destination, sent date and follow-up date and opens the
  record. Mark due rows in the list too. An empty section says "No submissions to follow up."
  The writer can change or clear the date or record a response; a request stays due until its date
  is changed or cleared, or a final response is recorded.
- The list can be cached per novel for offline reading, like **Scenes**. If it is cached, label it
  as an offline copy and calculate reminders from that copy; don't claim it is current. Without a
  cached list, say a connection is needed. Edits still require a connection.
- Tests cover the day before, on and after a due date, local-day boundaries, every response,
  clearing/changing dates, day rollover, cached and uncached offline views, and ordering. Update
  the README to say reminders appear only in Lantern, not as emails or notifications.

---

## 5. Step 3: query letter and synopsis

### 5.1 Data and saves

Add a new numbered migration with two D1 tables: `submission_documents` keyed by
`(project_id, kind)`, where kind is `query` or `synopsis`, containing exact `content`, `version`,
`word_count` and `updated_at`; and `submission_document_snapshots` with id, project id, kind,
version, content, word count, reason (`save`, `restore` or `conflict`) and created time. Index
snapshots by document and creation time. A missing document reads as empty, version 0, word count
0; create both rows on first access or save in a race-safe way. Limit each document and snapshot to
256 KiB UTF-8, and use `shared/wordcount.ts` for counts.

Unlike chapter text, these short documents and their snapshots live together in D1 so the
version claim, previous text and new text can be committed in one transaction. In a D1 batch,
insert the previous non-empty text as a snapshot only if the stored version matches the supplied
base version; update the document with `WHERE version = ?` in the same transaction. On a stale
version return 409 with the current version and make no change or snapshot. A failed batch leaves
both unchanged. Restore reads a snapshot of the same novel and kind and uses the same transaction,
snapshotting the current text first. The client must not mark a save complete on an ambiguous
network failure: retain the draft and resolve against the server version on reconnect.

Add both tables to backup and restore ordering. Do not update chapter rows, manuscript word totals,
`daily_words` or `writing_activity`. Novel soft deletion hides the documents and their History;
restoring the novel restores access. Do not silently truncate text or snapshots.

### 5.2 API and History

- `GET /api/projects/:id/submission-documents/:kind` returns `{ kind, content, version,
  word_count, updated_at }`. `PUT` accepts `{ content, baseVersion, reason? }` and returns the
  new version, count and timestamp. Only `save` and `conflict` are accepted as client save reasons.
- `GET /api/projects/:id/submission-documents/:kind/history` lists snapshot metadata, newest first,
  up to 500; `GET .../history/:snapshotId` returns metadata and content. `POST
  .../history/:snapshotId/restore` accepts `{ baseVersion }` and returns the new version and
  count. Validate kind, project, snapshot ownership, size and version on every route.
- Add shared types, client schemas and authenticated API methods. Reuse the History comparison
  presentation where practical, but don't route these documents through chapter History or chapter
  save endpoints. Display History's connection error without hiding the device draft.

### 5.3 Editor and offline

In **Submissions**, add **Query letter** and **Synopsis** editors, each with a live word count,
save state and **History**. Use the existing markdown editor and History comparison patterns.
Open the two documents independently; text is never normalized. History shows date, reason, word
count, comparison and **Restore**, with confirmation. A restore requires a connection and must
not overwrite an unsaved device draft: save or explicitly resolve that draft first.

Extend IndexedDB and sync with separate document keys `(projectId, kind)`; don't reuse chapter ids.
Cache the last server text and version, persist each edit as a device draft with its base version,
and prefetch both documents when a novel is opened online. Reuse chapter draft ownership,
generation and queued-save protections, including multi-tab safety and keeping newer edits when
an older request finishes. On network failure read cached text or the draft; if neither was ever
loaded, say a connection is needed to open it. On reconnect send drafts with their base version.
On 409 keep both versions and offer comparison and explicit choice, as for chapter conflicts;
choosing the device version snapshots the server text before overwriting it. Storage failure must
be visible, not presented as a successful offline save.

### 5.4 Tests and README

- Real-SQLite API tests: first read/save, both independent documents, exact markdown and word
  counts, size and kind validation, version conflicts, competing saves, snapshot failure rollback,
  restore and restore conflicts, snapshot ownership, and no chapter or daily-word changes.
- Offline tests: prefetch/cache, uncached offline, draft persistence, reconnect, failed/ambiguous
  saves, multi-tab ownership, edits during an in-flight save, conflict resolution and restore
  with an unsaved draft. Test History display and restore, backup/restore, and privacy boundaries.
- Extend the README's **Submissions** entry with the two documents, their word counts and History,
  offline behavior and exclusion from manuscript totals and exports.

---

## 6. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Destinations and submissions | `main` |
| 2 | Reminders | 1 |
| 3 | Query letter and synopsis | 1 |

Steps 2 and 3 can run in parallel after step 1. Each PR body names its step and ends with
`Fixes #<issue>`.
