# Connector: safe retries, Claude's own notes, chapter order and more of the novel

> **Status: Shipped** — Step 1 [#348](https://github.com/BrendonKing32/lantern/pull/348), Step 2
> [#344](https://github.com/BrendonKing32/lantern/pull/344), Step 3
> [#343](https://github.com/BrendonKing32/lantern/pull/343), Step 4
> [#346](https://github.com/BrendonKing32/lantern/pull/346), Step 5
> [#345](https://github.com/BrendonKing32/lantern/pull/345), Step 6
> [#347](https://github.com/BrendonKing32/lantern/pull/347) and Step 7
> [#342](https://github.com/BrendonKing32/lantern/pull/342). This is the original spec; each pull
> request's description lists where the code differs from it. Use the current code and README for
> shipped behavior.

The connector now has 31 tools and 4 prompts ([`mcp-tools.md`](mcp-tools.md),
[`connector-series.md`](connector-series.md)). A review of the tools against the Worker's routes
found four gaps that affect the writer, and several features a connected client can't read:

- **Retrying a call can make a second copy.** Only `create_chapter` takes an `operation_id`. If a
  client retries `create_scene`, `add_margin_note` or `create_task` after a lost response, Lantern
  makes a second scene card, note or task. Nothing can be deleted through the connector, so the
  writer has to remove the copy themselves. A retried `create_story_entry` fails with a name
  clash. That error is confusing, but it doesn't make a copy.
- **Claude can't look after its own margin notes.** It can add a note but can't change, resolve
  or reopen it, even when the writer asks it to tidy up its suggestions.
- **Chapter order and acts are read-only.** `get_outline` shows acts, but a client can't move a
  chapter, start an act or rename one. `create_chapter` always adds at the end.
- **A client can't see what the connector changed.** The app lists Claude's changes
  (`/api/projects/:id/claude-changes`), but the connector doesn't. A new chat can only see
  pending AI drafts, not changes to scene cards, the Story Guide, chapter details or notes.
- **Some of the novel can't be read through the connector at all:** check findings, the novel's
  dictionary words, front and back matter, writing progress, research attachments and series
  entry mentions.

Do only the step named by the issue. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If this spec conflicts with the code, stop and
describe the conflict in the pull request instead of redesigning around it.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
The connector's tools are in `worker/mcp/tools.ts`, `worker/mcp/writes.ts` and
`worker/mcp/seriesTools.ts`; scopes and instructions are in `worker/mcp/server.ts`. Connector
tests are in `worker/mcp*.test.ts`.

## 1. Decisions (fixed; do not revisit)

1. **The decisions in [`mcp-tools.md`](mcp-tools.md) §2 still apply.** Chapter text changes stay
   draft-only, nothing is deleted, pagination never skips silently, telemetry never logs tool
   arguments, manuscript text or tokens, and write tools need `lantern:write`.
2. **Same handlers as the app.** Every new write goes through the app's own handler (with
   `viaApp` in `worker/mcp/writes.ts`), as the existing scene and Story Guide tools do, so it
   follows the same validation, guards and version checks. No new SQL path for a change the app
   already makes.
3. **Every new write is logged** with `logClaudeChange`, with a summary written for the writer.
4. **Retries are safe without being required.** `operation_id` is optional on the four tools in
   Step 1, so existing clients keep working. The tool descriptions ask clients to send one. Never
   change `create_chapter`'s existing receipts or migration `0020`.
5. **Claude manages only what Claude wrote.** `update_margin_note` changes notes with
   `author = 'claude'` only. The writer's notes and readers' comments are refused, whatever the
   arguments say.
6. **Moving chapters never touches text.** Reordering changes positions and acts only. No
   History entry, no daily words, no AI draft.
7. **New read tools are read-only and run nothing.** They never start a check, never call
   Anthropic and never spend the writer's AI budget. They show what the app already stored.
8. **Private stays private.** Writing progress and check findings are the writer's own, like
   submissions. Tool descriptions say not to quote them outside the conversation with the writer.
9. Every user-visible connector change updates the README's **Using it** connector section.

## 2. Step 1: safe retries for scenes, notes, tasks and Story Guide entries

Add an optional `operation_id` (a UUID, as on `create_chapter`) to `create_scene`,
`add_margin_note`, `create_task` and `create_story_entry`.

### 2.1 Storage

Add migration `0043_mcp_operations.sql` with one table for all four tools:

```sql
-- Keep connector retries from making a second scene card, note, task or Story Guide entry.
CREATE TABLE mcp_operations (
  project_id   TEXT NOT NULL REFERENCES projects(id),
  operation_id TEXT NOT NULL,
  tool         TEXT NOT NULL,
  input_hash   TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (project_id, operation_id)
);
```

Use the next free migration number if `0043` is taken by the time this step starts.

### 2.2 Behaviour

- **First call:** create the row as today and write the receipt in the same D1 batch, as quick
  capture does (`worker/handlers/captures.ts`). If a handler can't take the receipt in its own
  batch, use the lease pattern from `createChapterWithOperation` instead, and say which one each
  tool uses in the pull request.
- **Retry with the same input:** return the first result. Create nothing and log nothing.
- **Same `operation_id`, different input or a different tool:** refuse with "That operation_id
  was already used for something else. Use a new ID."
- **No `operation_id`:** behave exactly as today.
- `input_hash` covers the tool name and every argument except `operation_id`.
- Receipts older than 30 days are removed by the daily cron, after milestone cleanup and before
  the backup.

### 2.3 Tests

- A retried call with the same `operation_id` returns the same id and makes one row, for each of
  the four tools.
- A reused `operation_id` with different input is refused and changes nothing.
- Two concurrent calls with the same `operation_id` make one row.
- A call without `operation_id` behaves as before (existing tests pass unchanged).
- A failed create leaves no receipt, so a retry can succeed.
- The cron removes old receipts and keeps recent ones.

## 3. Step 2: `update_margin_note` for Claude's own notes

Add a write tool:

| Argument | Notes |
|---|---|
| `note_id` | From `list_margin_notes` |
| `body` | Optional. New text, up to 4,000 characters |
| `resolved` | Optional. `true` resolves the note, `false` reopens it |

At least one of `body` or `resolved` is required. Run the change through `updateNote` in
`worker/handlers/notes.ts`, so the chapter guard and failed-write handling stay the same. Refuse
before calling it if the note's author isn't `claude`: "Only notes Claude added can be changed
through this connection. This one is the writer's." (or "…a reader's."). Annotate it with
`EDITS`. Log it as `update_margin_note` with a summary like "Resolved a margin note in
“Chapter title”".

Update the server instructions in `worker/mcp/server.ts` to say Claude can change and resolve its
own notes only.

### Tests

- Claude's note can be edited, resolved and reopened, and each change is logged.
- A writer's note and a reader's comment are refused and unchanged.
- The tool is absent from read-only connections.
- A deleted chapter's note is not found.

## 4. Step 3: `list_claude_changes`

Add a read-only tool listing what the connector changed in a novel, newest first: when, the
action, what it changed (scene, chapter, Story Guide entry, note), the chapter, the summary and
the detail. Read the same `claude_changes` rows as `listClaudeChanges`.

- Arguments: `novel_id`, optional `chapter_id`, `limit` (default 50, at most 100), `cursor`.
- Page with a cursor of `created_at` and `id`, as `list_history` does, so equal timestamps
  neither repeat nor go missing.
- The description says the log keeps 180 days, and that logging never blocks a change, so a
  change can be missing from the log. Pending AI drafts are in `list_pending_drafts`.
- Register it for read-only connections too: it shows changes, it makes none.

### Tests

- Changes list newest first, page with no gaps or repeats, including equal timestamps.
- `chapter_id` narrows the list, and a chapter from another novel is refused.
- Another novel's changes never appear.

## 5. Step 4: chapter order and acts

Add three write tools. Like the app's own reordering, they take no lock: chapter order isn't
chapter text.

### 5.1 `move_chapter`

| Argument | Notes |
|---|---|
| `chapter_id` | The chapter to move |
| `before_chapter_id` | The chapter it goes in front of, or `null` for the end |
| `act_id` | Optional. The act it ends up in, or `null` for none. Left out: the act of the chapter it now follows, as the app does when a chapter is dragged |

Build the full new order from the current chapter list and send it through `reorderChapters` in
`worker/handlers/acts.ts`. If a chapter is added or deleted between building the list and saving
it, the handler refuses with a 409. Pass that on as "The chapters changed while moving this one.
Read the outline again with get_outline and try again." Annotate it with `EDITS`.

### 5.2 `create_act`

`novel_id`, optional `title` and optional `start_chapter_id`, through `createAct`. Like the app,
the new act takes that chapter and the ones after it in the same act. Annotate it with `ADDS`.

### 5.3 `rename_act`

`act_id` and `title`, through `updateAct`. Annotate it with `EDITS`.

Acts can't be deleted through the connector. Log all three, and update the server instructions.

### Tests

- A chapter moves to the front, the middle and the end, and its text, version, History and daily
  words don't change.
- `act_id` puts the chapter in that act; `null` takes it out of any act.
- A chapter added while the move runs, a chapter from another novel and an act from another novel
  are refused.
- `create_act` with `start_chapter_id` matches the app's split.
- The tools are absent from read-only connections and logged on write connections.

## 6. Step 5: check findings, dictionary words and front and back matter

Three read-only tools for the writing itself.

### 6.1 `list_check_findings`

The latest stored continuity check of each chapter and the latest whole-book check, as
`lastChapterCheck` and `lastBookCheck` give them: each finding's kind, chapter, quote,
explanation, suggestion and whether the writer marked it done. Optional `chapter_id` and
`include_done` (default `false`). Include when each check ran, so a client can tell if the
chapter changed since. Never start a check.

### 6.2 `get_word_lists`

The novel's English dialect and its dictionary words (`grammar_words`), so a client respects
deliberate spellings and invented words. Leave out ignored problems: they are stored as hashes and
mean nothing to a client.

### 6.3 `get_publication`

The novel's front and back matter pages (text and whether each is on) and its print settings,
as `getPublication` returns them.

### Tests

- Each tool returns what the app's route returns for the same novel, trimmed as described.
- Done findings are left out unless asked for.
- A novel with no checks returns an empty list, not an error.
- Another novel's data never appears.

## 7. Step 6: writing progress, attachments and series mentions

### 7.1 `get_writing_progress`

For one novel: words written per day for the last 30 days (default) or 90, from `daily_words`;
the daily goal and the current streak, as the app counts them; the novel's target words and
date, and the pace needed to reach it. Reuse the analytics code in `worker/handlers/stats.ts`
and don't write a second version of the streak rules. The description says daily words count
only the writer's own writing.

### 7.2 `list_attachments`

The novel's research attachments: name, caption, file type, size, image dimensions and the
Story Guide entry or scene card each belongs to, using `listAttachments`'s filtering of deleted
owners. Metadata only, never file contents.

### 7.3 `list_series_mentions`

For a series Story Guide entry, where its names appear across the series' novels, using the
engine behind `seriesEntryMentions` with the same limits and cursor. Archived novels are left out
unless asked for, and the reply says how many were left out, as `search_series` does.

### Tests

- Progress matches **Analytics** for the same days, and AI edits and restores add nothing.
- Attachments of deleted entries, scenes and chapters don't appear, and no file bytes are
  returned.
- Mentions page with no gaps or repeats and match the app's **Mentioned in**.

## 8. Step 7: small fixes

- `list_tasks` takes `include_completed` (default `true`, so existing clients see no change).
- The `add_margin_note` description says the quote must be in the saved chapter, not in a
  pending AI draft.

## 9. Not in this spec

- **Letter drafts.** Letting a client draft changes to a query letter or synopsis, kept beside it
  like an AI draft of a chapter. This changes the letters' History and submission records and
  needs its own spec.
- **Reading attachment files.** Images and PDFs through the connector need size limits and
  content types worked out first.
- **Searching notes, scene cards and the Story Guide** with `search_book`.
- **MCP resources** for chapters.
- Accepting or discarding drafts, deleting anything, editing the series Story Guide, running
  checks, marking findings done, and anything else ruled out in [`mcp-tools.md`](mcp-tools.md) §9.

## 10. Build order

| Step | Scope | Depends on |
|---|---|---|
| 1 | Safe retries for scenes, notes, tasks and Story Guide entries | `main` |
| 2 | `update_margin_note` for Claude's own notes | `main` |
| 3 | `list_claude_changes` | `main` |
| 4 | `move_chapter`, `create_act`, `rename_act` | `main` |
| 5 | Check findings, dictionary words, front and back matter | `main` |
| 6 | Writing progress, attachments, series mentions | `main` |
| 7 | `list_tasks` filter and description fix | `main` |

Steps 1 to 4 fix what the writer can feel. Steps 5 to 7 can come in any order after them.
