# Connector: series search and the series timeline

> **Status: Shipped** — [PR #308](https://github.com/BrendonKing32/lantern/pull/308).
> This is the original spec; use the current code and README for shipped behavior.

Series shipped in [PR #299](https://github.com/BrendonKing32/lantern/pull/299),
[PR #301](https://github.com/BrendonKing32/lantern/pull/301) and
[PR #302](https://github.com/BrendonKing32/lantern/pull/302) (spec: [`phase-4.md`](phase-4.md) §5).
[PR #304](https://github.com/BrendonKing32/lantern/pull/304) let the connector read series
Story Guide entries and made `list_novels` name each novel's series and book number. A connected
client still searches one novel at a time and has no way to compare story times across books.
This spec adds two read-only tools that give the client what the app's **Search series** and
**Timeline** pages show. It is one step and one pull request.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Connector decisions in [`mcp-tools.md`](mcp-tools.md) §2 still apply: pagination never skips
silently, telemetry never logs tool arguments, manuscript text or tokens, and nothing here writes.

## 1. Decisions (fixed)

1. **Same engine, same rules as the app.** Series search uses `worker/search.ts` with the same
   limits as `search_book` and **Search series**: 50 matches, 20 chapters or 20 MB a call, at least
   one chapter. It covers the same text: saved chapter text of the series' live novels, in book
   order, then chapter order. It never reads letters, notes, reader feedback, matter,
   attachments, AI drafts, History, the Story Guide or deleted chapters.
2. **Same novels as the app.** Soft-deleted novels never appear. Archived novels are left out
   unless the client asks for them, and the reply says how many were left out. Book numbers count
   archived novels, as `list_novels` and the app do.
3. **A series or a novel in one.** Both tools take `series_id` (from `list_novels`) or `novel_id`.
   A novel resolves to the series it is in now. A novel outside any series is refused with a
   message pointing at `search_book` or `get_outline`. Exactly one of the two must be given.
4. **One ordering, in `shared/`.** The series timeline's arranging lives in
   `shared/seriesTimeline.ts`, used by the app's **Timeline** page and the Worker tool, so the two
   can't drift. `sceneOrderNumbers` moves to its own `shared/sceneOrder.ts`, which the novel
   timeline also uses.
5. **Read-only.** No write tools, no new OAuth scope. Both tools are registered for read-only
   connections.

## 2. `search_series`

Input: `series_id` or `novel_id`; `query` (1–200 characters); `match_case` (default false);
`include_archived` (default false); `cursor` (the previous call's `next_cursor`).

Reply:

- `series`: `{ id, title }`.
- `novels`: the novels searched, in book order: `{ novel_id, title, book, archived }`.
- `archived_left_out`: how many archived novels were skipped.
- `matches`: `{ novel_id, novel_title, book, chapter_id, chapter, chapter_title, line, text }`.
  `chapter` is numbered within its own novel, from 1, as `search_book` numbers it. `text` is the
  line around the match, as in `search_book`.
- `total`, `complete`, `stopped_because`, `chapters_scanned`, `bytes_scanned` and `next_cursor`
  mean what they mean in `search_book`. `chapters` is how many chapters the series search covers,
  and `chapters_searched` how many come before where the next call starts.

The cursor is tied to the series, `include_archived`, `match_case` and the query. A cursor from a
different search, or one that isn't a cursor, is refused with a message saying to search again.
If chapters or novels change so the next call would no longer start at the same chapter, or the
chapter a page stopped inside is saved again, the call is refused with a message saying to start
again. Nothing is skipped or repeated across pages, including across a novel boundary.

`search_book`'s description already says a series is searched novel by novel; it now points to
`search_series` instead.

## 3. `get_series_timeline`

Input: `series_id` or `novel_id`; `include_archived` (default false).

The scene cards of the series' novels, read with the novel timeline's parser
(`shared/storyTime.ts`) and arranged by `arrangeSeriesTimeline`:

- `calendar`: cards with a calendar date, from every novel, in story-time order. Ties go by series
  book order, then chapter order, then the card's place in its chapter.
- `day_numbers`: one group per novel, in book order: `{ novel_id, novel_title, book, events }`,
  each sorted by day within that novel. Day numbers count from each novel's own Day 1, so they are
  never compared or merged across novels.
- `no_story_time`: cards with no story time, or one Lantern can't read, in book and reading order.
- `rule`: the rule above in one sentence, so a client can repeat it to the author.

Each event: `{ scene_id, title, summary, pov, location, novel_id, novel_title, book, chapter,
scene, story_time, read_as }`. `chapter` is `{ id, title, number }` (numbered within its novel) or
null for a card in no chapter; `scene` is its place in that chapter, from 1, or null.
`story_time` is the writer's own words, unchanged; `read_as` is Lantern's reading of it
("Thursday 14 June 1888, 19:00"), or null in `no_story_time`.

Cards in deleted chapters are hidden, as in the app. Cards with no chapter are included, after
their novel's chapters in reading order.

## 4. Ready-made prompts

`continuity_pass` gains one sentence in its search step: when the novel is in a series
(`list_novels` shows it), use `search_series` to check a name or detail against the other books,
and `get_series_timeline` when the chapter depends on when something happened in another book.
It must not compare day numbers between novels. No new prompt is added: a series-wide continuity
job is the same job with wider tools, and the author can ask for it in their own words.
`scene_card_check`, `synopsis_draft` and `query_letter_draft` stay about one novel.

The server instructions mention both tools in one line.

## 5. Tests

Worker tests on the real-SQLite D1 double and in-memory R2, through the MCP client:

- paging with `next_cursor` across a novel boundary, nothing skipped or repeated, and the chapter
  limit; a foreign or malformed cursor; a cursor gone stale after a reorder or a save
- results naming novel, book and per-novel chapter numbers; book order
- deleted chapters, archived novels (left out and counted, or included in their book place) and
  soft-deleted novels
- a novel outside any series, and an unknown series; giving both or neither id
- the timeline: day numbers kept per novel, ties by book then chapter then scene, `story_time`
  kept beside `read_as`, unreadable times in `no_story_time`, hidden deleted-chapter cards
- telemetry logs no query, ids or manuscript text

The app's `seriesTimeline` tests move with the code to `shared/` and must still pass.

## 6. Not in this spec

- A `list_series` tool: `list_novels` already gives each novel's series id, title and book.
- Searching series Story Guide entries, letters or notes.
- Clash detection across novels (the novel timeline's point-of-view clashes).
