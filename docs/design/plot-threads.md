# Plot threads: implementation spec

> **Status: Shipped** — [PR #384](https://github.com/BrendonKing32/lantern/pull/384), [PR #388](https://github.com/BrendonKing32/lantern/pull/388) and [PR #389](https://github.com/BrendonKing32/lantern/pull/389) implement the three steps.
> This is the original spec; use the current code and README for shipped behavior.

A **thread** is a line of story that runs through a novel: a romance, a debt, a missing brother. The
writer names threads and marks which scene cards carry each one. Lantern then shows where each
thread appears, where it goes quiet and whether it is ever resolved.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Threads are tagged on scene cards,** not on chapters or passages. Cards already follow their
   passage as the text changes, so a thread does too.
2. **A thread has a name, an optional note and an order.** It has no colour: there are eleven themes
   and no spare colours, and names are clearer for everyone.
3. **A card can carry several threads,** and can be marked as **resolving** any of them. A thread is
   resolved when at least one of its cards resolves it. There is no separate setting to keep in
   step.
4. **It's a second look at Scenes, not a new view.** **Scenes** gets a **By thread** button, as
   **Timeline** has **By point of view**. The view list is long enough already.
5. **Reading order, not story time.** The question is what the reader has been told and when.
   **Timeline** already answers the other one.
6. **It reports and doesn't judge.** Gaps are given in words and chapters. Lantern doesn't decide
   that a gap is too long.
7. **Everything is worked out on the device** from the scene list already loaded, so **By thread**
   works offline. Changing threads needs a connection, as editing cards does.
8. **No chapter text, History or daily words are touched.**
9. **Limits:** 50 threads a novel, 80 characters a name, 2,000 a note. Names are unique in a novel,
   ignoring case.

## 2. Storage

Take the next free migration number.

```sql
-- Story lines the writer follows through a novel, and the scene cards that carry each one.
CREATE TABLE plot_threads (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_plot_threads_project ON plot_threads(project_id, position);
CREATE UNIQUE INDEX idx_plot_threads_name ON plot_threads(project_id, name COLLATE NOCASE);

CREATE TABLE scene_threads (
  scene_id  TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES plot_threads(id) ON DELETE CASCADE,
  resolves  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scene_id, thread_id)
);
CREATE INDEX idx_scene_threads_thread ON scene_threads(thread_id);
```

- `COLLATE NOCASE` folds only A to Z, so the handler also compares names with `toLowerCase()`, as
  `assertNameFree` does. The index catches two requests at once.
- Cascades let a backup from before these tables restore, and clear a deleted card's tags.
- A later migration that rebuilds `scenes` must keep these rows: dropping the old table would
  cascade to them. Say so in the migration's comment.
- Add both to `TABLES` in `worker/backups.ts`, clearing `scene_threads` first. Rows are restored in
  `TABLES` order, so list `plot_threads`, then `scene_threads`, after `scenes`.
- **Download everything:** `threads` in `lantern.json`, each with its `scenes: [{ scene_id, resolves
  }]`, read with `.default([])`. Leave out tags for cards the ZIP leaves out. Name each card's
  threads in `scenes.md`.

## 3. API

| Route | Does |
|---|---|
| `GET /api/projects/:id/threads` | The threads in order |
| `POST /api/projects/:id/threads` | `{ name, note? }`, added at the end |
| `PATCH /api/threads/:id` | `{ name?, note? }` |
| `PUT /api/projects/:id/threads/order` | `{ ids }`, which must list every thread once |
| `DELETE /api/threads/:id` | Deletes it and its tags. Cards stay |

`SceneMeta` gains `threads: { id: string; resolves: boolean }[]`. The scene list and the chapter's
scene labels both return it. In `src/schemas.ts` give it `.default([])`, and read it as `?? []` from
the copy on this device, which may be older.

`PATCH /api/scenes/:id` takes `threads`, the card's whole list. Every id must be a thread of the same
novel. Write the tags in the same batch as the card: delete the old rows and insert the new ones
only `WHERE EXISTS` the card with the `updated_at` this request just wrote. If the card's own
guarded update didn't apply, its tags must not change either.

## 4. Working out the threads

`shared/plotThreads.ts` is pure:

```ts
export interface ThreadPlace {
  scene_id: string;
  resolves: boolean;
  /** Words of the book before this scene, or null when the card isn't in the text. */
  at: number | null;
}
export interface ThreadRow {
  id: string;
  /** In reading order. */
  places: ThreadPlace[];
  resolved: boolean;
  /** The most words between two of its scenes in the text, and the scene where it returns. */
  longest_gap: { words: number; next: string } | null;
  /** Words from the end of its last scene in the text to the end of the book. */
  after_last: number | null;
}
export function threadRows(threads, scenes, placeholders, chapters): ThreadRow[];
```

- **Reading order:** chapters in book order. In a chapter, passages by `passage_index`, both cards
  and passages with no card, since those have words too. Then that chapter's cards that aren't in
  the text, by `position`, with no words.
- Unassigned cards count toward **Unassigned** in the grid, but not toward gaps.
- Gaps are measured from the end of one scene to the start of the next, as **Character appearances**
  in **Analytics → Book** measures them.

## 5. In the app

**On a card.** The card editor gets **Threads**: a tick box for each, with **Resolves it here**
beside the ticked ones, and **Add a thread**, which makes one by name and ticks it. A saved card
lists its threads in one line: "Threads: The debt, Mara and Tom (resolved here)".

**By thread.** A grid with a row for each thread and a column for each scene, under chapter
headings.

- A filled dot marks a scene that carries the thread, and a ring with a tick one that resolves it. A
  line joins the first dot to the last. Dots use `--lamp`, lines `--rule`.
- Each dot is a button. Its name is the thread, scene and chapter, such as "The debt, in The ferry,
  chapter 4", with "resolved here" where it applies. It opens the card.
- Under each thread's name is a plain sentence: "9 scenes. Longest gap 18,200 words, before The
  ferry in chapter 12. Not resolved; last seen in chapter 14, 22,000 words before the end."
- Empty columns are kept, so gaps look like gaps. The first column stays in place as the grid
  scrolls sideways.
- On a phone each thread is a list of its scenes in order, with the gaps between them in words. The
  same list is what a screen reader gets.
- **Threads** at the top adds, renames, reorders and deletes them. Deleting asks "Delete “The debt”?
  Its 9 scene cards stay, without this thread."
- Empty: "No threads yet. Add one, such as a subplot or a secret, then tick it on the scene cards
  that carry it."

A grid for 200 scenes and 50 threads must scroll without stutter: draw the lines with CSS, make
buttons only for dots, and don't draw it again while a chapter is being typed in.

## 6. Steps

### Step 1: Keep threads and tag cards

Sections 2 and 3, and the card editor. Worker tests cover tags on a card whose update is refused, a
thread from another novel, deleting each side, moving a card between chapters, an older backup, and
a ZIP out and back in. Browser test: add a thread from a card, reload, and see it. README: extend
**Scenes**.

### Step 2: By thread

Sections 4 and 5. Unit tests for `threadRows` cover passages with no card, planned and unassigned
cards, two cards for one thread in a chapter, and a thread with none. New `e2e/plot-threads.spec.ts`
covers the grid, the keyboard, a phone width and offline.

### Step 3: Let the connector read them

`get_outline` gives the novel's threads and names each card's. Reading only. Update the README's
connector section and [`mcp-tools.md`](mcp-tools.md).

## 7. Out of scope

- Threads shared across a series.
- Claude suggesting or tagging threads.
- Writing threads through the connector.
- Threads on the corkboard, or a filter by thread in **Timeline**. Consider these once threads have
  been used on a real book.
