# MCP tools: reliability and writer workflows

> **Status: Shipped** — [Roadmap: finished-book tools](../roadmap.md#shipped); [draft consistency](https://github.com/BrendonKing32/lantern/commit/db128f9), [search pagination](https://github.com/BrendonKing32/lantern/commit/c43b02b), [History pagination](https://github.com/BrendonKing32/lantern/commit/2a13649), [pending drafts and reader feedback](https://github.com/BrendonKing32/lantern/commit/f19033a), and [MCP prompts](https://github.com/BrendonKing32/lantern/commit/6fdd456).

This spec improves the existing Lantern MCP connector and adds a small set of
writer-focused tools. Execute it one step at a time, each step as its own pull
request. Do only the step named by the issue. Each step must leave `main`
working: `npm test`, `npm run typecheck` and `npx vite build` pass. If this
spec conflicts with the code, stop and describe the conflict in the pull
request instead of redesigning around it.

Repository conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
The connector is registered in `worker/mcp/tools.ts` and
`worker/mcp/writes.ts`; its OAuth scopes and instructions are in
`worker/mcp/server.ts`. Existing connector tests are in
`worker/mcp.test.ts` and `worker/mcp-writes.test.ts`.

## 1. Background

The connector already exposes read tools for novels, outlines, chapters,
scenes, the Story Guide, History, milestones, margin notes, submissions and
book structure. Write-enabled connections can add draft-only chapter edits,
chapters, scene cards, Story Guide entries and margin notes, update chapter
details and move in-text scenes. Chapter text edits remain drafts for the
writer to accept in Lantern.

Added since, by [`plot-threads.md`](plot-threads.md) step 3: `get_outline` also
returns `threads`, the novel's plot threads in the writer's order, each
`{ name, note, resolved }`. A scene card that carries any has
`threads: [{ name, resolves }]`, in the outline and in the replies of
`update_scene`, `link_scene` and a `move_scene` to another chapter; a card with
none has no `threads` field. Notes past 10,000 characters together are cut to an
equal share each and marked `note_truncated`. Threads are read-only: no tool
adds, changes, tags or deletes one.

Added since, by [`payoffs.md`](payoffs.md) step 3: `get_outline` also returns
`payoffs`, the novel's plants and payoffs by where each first comes in the book,
each `{ name, note, status }`. `status` is `paid_off_too_soon`, `never_planted`,
`not_paid_off`, `left_open`, `paid_off` or `not_in_a_scene`, the groups in
**Payoffs**. A scene card that carries any has `payoffs: [{ name, role }]`, with
`role` `plant`, `remind` or `pay`, in the same replies as `threads`; a card with
none has no `payoffs` field. Notes are cut as thread notes are, with 10,000
characters of their own. Reading only: no tool adds, changes, marks or deletes one.

Added since, by [`relationships.md`](relationships.md) step 3: `get_story_entry`
also returns `relationships`, the entry's lines as its card shows them, each
`{ text, entry: { id, name, source }, source }`. The outer `source` is `series`
for one that belongs to the series, and `entry.source` is the guide the other
entry is in. An entry with none has an empty list. Reading only: no tool adds,
changes or removes one.

Added since, by [`changing-relationships.md`](changing-relationships.md) step 3:
a relationship that holds in only part of the book says so at the end of `text`
and has `from_chapter`, `until_chapter` or both, each `{ id, number, title }`, or
`{ id, deleted: true }` for a chapter in **Recently deleted**. Both are included,
in reading order. `chapters_reversed: true` marks one that now ends before it
starts, which counts as always holding. A side that isn't set has no field.

Added since, by [`ages.md`](ages.md) step 2: `get_story_entry`,
`create_story_entry` and `update_story_entry` return `born` for a character, the
writer's words or an empty string, and no `born` for other kinds. The last two
also take it, up to 80 characters; an empty string clears it, and it's refused
on an entry that isn't a character. Series entries stay read-only.

Several edges can make a client report incomplete or inconsistent information:

- Draft metadata is versioned in D1 while its text is stored in R2. A draft
  write can expose a new version before its corresponding text is available.
- `search_book` caps results at 50 but advances by chapter page, so matches
  beyond that cap in the scanned chapters cannot be fetched.
- Long chapter and draft reads use offsets without pinning later slices to the
  same version.
- `read_version` reports a missing History object as empty text.
- History listing is limited without a continuation mechanism.

The connector also lacks a direct way to see all pending drafts, read
chapter-level reader feedback, or link a planned scene card to a passage.
Repeated writing jobs are better served by MCP prompts built from these
existing tools, rather than new powers to modify manuscript text.

## 2. Decisions (fixed; do not revisit)

1. **The writer remains in control.** The connector never accepts or discards
   an AI draft. Chapter text changes remain draft-only; nothing can be deleted
   through MCP.
2. **A version always identifies the text returned or changed.** A client
   must not receive a version paired with stale text, nor combine slices from
   different versions without an explicit conflict.
3. **Pagination must not silently skip results.** Every capped list or search
   provides a usable continuation value or says that results were truncated
   and cannot be continued.
4. **No manuscript text or tool arguments in telemetry.** Preserve
   `registerConnectorTool` logging of names, outcomes, durations and response
   sizes only.
5. **Respect the OAuth scopes.** Read tools are registered for read-only
   connections; all changes, including scene-to-passage linking, require
   `lantern:write`.
6. **Reader feedback stays private.** Feedback is available only to the
   owner of its review link. Do not expose reader identities beyond information
   already shown in Lantern.
7. **Prompts use existing safe tools.** Prompts may guide analysis and draft
   changes, but must not add direct chapter saves, draft acceptance, deletion,
   or other authority not already available to the connection.
8. Every user-visible connector change updates the README's **Using it**
   connector section and the relevant tool list.

## 3. Step 1: consistent draft writes and sliced reads

### 3.1 Draft consistency

Make draft metadata and R2 content behave as one versioned document to
connector clients. Serialize concurrent edits to the same chapter draft, and
ensure reads and acceptance cannot observe a partially committed draft write.
On failed writes, leave the prior committed draft text, version, word count
and operations intact. Do not report success until the corresponding text and
metadata are committed.

Do not weaken the existing chapter-version and draft-version checks, exact
passage matching, 5 MB cap, move lock, author-only daily word counts, or
draft-only write behavior. Preserve the existing draft operation replay
semantics used when the writer accepts a draft.

### 3.2 Resumable reads

Keep the current first-slice behavior usable by existing clients. Include the
version and a continuation value in each long `read_chapter` and `read_draft`
reply. A continuation request must identify the expected version; if the
underlying text changed or the version no longer matches, return a clear
conflict and tell the client to restart from offset zero. The first reply
must clearly distinguish saved chapter text from a pending AI draft.

Apply the same contract to other mutable text only if the implementation
actually slices it. Immutable milestone copies and History snapshots do not
need version conflict checks.

### 3.3 Tests

- Concurrent draft edits cannot overwrite one another or mismatch stored
  operations, version and text.
- A draft read or accept during an in-progress write sees a complete committed
  version or a clear retry/conflict, never a mixed state.
- A failed R2 write leaves the prior draft fully usable.
- The first slice includes a version and continuation; the next slice returns
  the rest of that exact version.
- A save between slices causes an explicit conflict rather than mixed text.
- Existing exact-edit, stale-version, draft-acceptance and read-only scope
  tests continue to pass.

## 4. Step 2: complete search pagination

Change `search_book` so a capped result set can be continued without skipping
matches in already-scanned chapters. Keep literal matching, reading order,
case behavior, bounded chapter and byte scanning, and the 50-match response
limit.

Return a continuation cursor that identifies the next match position, not
merely the next chapter. It must be possible to retrieve every match in a
scanned chapter page over successive calls. State the scope of each `total`
count (the scanned portion, not the entire novel unless the whole novel was
scanned). If the result is bounded before all chapters are scanned, the
response must make that clear and provide a cursor for continuing.

If a chapter changes while a search is paged, do not silently combine results
from different text versions. Either bind continuation to the scanned
versions and return a clear stale-cursor error, or use another approach that
preserves this invariant without retaining server-side session state.

### Tests

- More than 50 matches in one chapter can all be retrieved, once each, in
  reading order.
- Matches spanning multiple chapter pages are not skipped or duplicated.
- Byte-limit and chapter-limit responses provide accurate continuation state.
- A changed chapter invalidates a cursor clearly if the chosen cursor contract
  pins text versions.
- Literal matching and case-sensitive/insensitive behavior remain unchanged.

## 5. Step 3: trustworthy, pageable History

Make `read_version` return an explicit not-found/storage error when the
snapshot metadata exists but its R2 object is missing. Do not present missing
data as a valid empty version.

Make the cap in `list_history` discoverable and continuable. Preserve newest
first ordering and ensure successive pages neither repeat nor omit snapshots
when timestamps are equal. Use a stable cursor that includes a deterministic
tie-breaker. Keep snapshot reads scoped to the requested chapter.

### Tests

- A genuinely empty saved snapshot reads as empty text.
- Missing snapshot metadata and missing snapshot content both return clear
  errors.
- More snapshots than one page can be listed with no gaps or duplicates,
  including equal timestamps.
- A snapshot id belonging to another chapter cannot be read.

## 6. Step 4: pending drafts and reader feedback

### 6.1 `list_pending_drafts`

Add a read-only tool that lists chapters with an AI draft waiting for the
writer. Include enough context to act on the result: novel and chapter ids,
chapter title, draft version, base chapter version, draft word count and
updated time. Do not include draft text; `read_draft` remains the way to read
it. Do not expose deleted chapters or novels. The response is a current
snapshot, not a promise that a draft will still exist when read.

### 6.2 `list_reader_feedback`

Add a read-only tool for chapter-level feedback left through review links.
Passage comments remain available through `list_margin_notes`; avoid
duplicating them in this tool. Support filtering by novel and, optionally,
chapter, and include the link label, chapter identity, comment body, date and
resolved state needed for the writer to review it.

Enforce ownership using the authenticated MCP user's identity and existing
review-link ownership rules. Do not infer identity from tool arguments. Never
return a token, secret URL or data from another owner's link. Do not add
resolve or delete actions to the connector. Reader progress and stop markers
are not part of this step.

Since [questions for readers](reader-questions.md) step 3, the tool also lists
answers to the questions a review link asks:

- `kind` is `comment` or `answer`. Comments keep the fields they had.
- An answer has `question_id`, `question` (before `body`, the answer),
  `updated_at` and `asked_after`: `chapter` or `end_of_book`. At the end of the
  book `chapter_id` and `chapter_title` are null.
- An answer's `id` is null: it is stored under its question and the reader's
  answer key. The key is never returned, and nothing says that two answers are
  from the same reader.
- Comments and answers share one order, newest `created_at` first, with ties
  broken the same way on every page, and one `limit` and `offset`. A changed
  answer keeps its place, so a change between pages moves nothing.
- `chapter_id` covers answers to questions asked after that chapter and leaves
  out those at the end of the book. `include_resolved` covers both kinds.

### Tests

- Pending drafts list correct metadata, excludes drafts with missing or
  deleted parents, and remains read-only.
- Feedback is scoped to the authenticated owner and requested novel/chapter.
- A different owner cannot read feedback by supplying another novel, link or
  comment id.
- Feedback fields contain no link token or answer key; passage comments are not
  duplicated.
- Comments and answers with equal dates page with no gaps or duplicates.
- README documents both tools and their read-only behavior.

## 7. Step 5: link a scene card to a passage

Add a write-scoped action to link an existing planned scene card to an
uncarded passage in its chapter. Take the scene id, chapter id, passage index
and chapter version observed by the client. Reject a stale chapter or a
passage that is missing or already has a card. Linking must use the existing
scene-linking behavior so anchors, position, word count, status and scene
matching stay consistent with the app.

Do not allow this action to relink a card already in the text, edit chapter
text, or silently move the card to another chapter. Keep `move_scene` as the
only connector action that moves an in-text passage. Record the change in
`claude_changes`.

### Tests

- A valid planned card links to an uncarded passage with the same resulting
  metadata as the app's linking action.
- Stale chapter version, missing passage, already-carded passage and
  already-linked card are refused without changing text or card state.
- The action is absent from read-only connections and logged for write
  connections.
- README lists the action under read-and-edit capabilities.

## 8. Step 6: prompts for repeat writing jobs

> **Status:** The prompts in this step shipped in commit `6fdd456`; these implementation
> instructions are historical.

Register MCP prompts for these jobs:

- A continuity pass on one chapter, using the chapter, Story Guide and
  relevant surrounding context. Since Series shipped, `get_story_guide` and
  `get_story_entry` include the series entries a novel's links can reach,
  labelled by source, and the prompt tells the client that a novel entry
  hides a series entry of the same name.
- A synopsis draft based on the outline and chapter text.
- A query letter draft based on the novel's synopsis and relevant submission
  details.
- A comparison of a chapter's text with its scene cards.

Prompts must be concise, use the connector's registered tools and explain the
draft-only rule before suggesting text changes. A prompt must not assume a
tool result is complete when it has a continuation value, nor treat private
submission records as story content. Keep reader feedback private unless the
writer explicitly asks for it. No model calls are made by Lantern; the MCP
client runs the prompt.

### Tests

- Prompt names, arguments and descriptions are registered and discoverable.
- Each prompt returns instructions that reference valid tool names and
  preserve read/write scope.
- Prompts with optional chapter or novel identifiers validate inputs and
  describe how to discover missing ids.
- README and roadmap describe the available repeat-job prompts.

## 9. Not in this spec

- Accepting or discarding drafts, deleting chapters or other destructive MCP
  tools.
- Direct writes to chapter text, replacing existing chapter text, or bypassing
  History and version checks.
- Reader progress, stop-marker analytics, share-link creation or management.
- AI calls hosted or billed by Lantern.
- A generic MCP client API that exposes arbitrary Worker routes.

## 10. Build order

| Step | Scope | Depends on |
|---|---|---|
| 1 | Draft consistency and version-pinned slices | `main` |
| 2 | Complete search pagination | `main` |
| 3 | Trustworthy, pageable History | `main` |
| 4 | Pending drafts and private reader feedback | `main` |
| 5 | Link scene card to passage | `main` |
| 6 | MCP prompts | Existing read/write tools; may follow independently |
