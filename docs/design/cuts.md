# Cuts: implementation spec

> **Status: Shipped** — [PR #380](https://github.com/BrendonKing32/lantern/pull/380), [PR #381](https://github.com/BrendonKing32/lantern/pull/381) and [PR #382](https://github.com/BrendonKing32/lantern/pull/382) implement the three steps.
> This is the original spec; use the current code and README for shipped behavior. The shortcut is
> Ctrl/Cmd+Alt+A, as Firefox opens its AI chatbot with Ctrl+Alt+X.

Cutting a passage you like is easier when it isn't gone. **Set aside** takes the selected passage
out of the chapter and keeps it in the novel's **Cuts**, where the writer can read it, copy it or
put it back anywhere in the book.

**History** already protects deleted text, but it keeps whole chapters by time. Finding one
paragraph cut three weeks ago means opening versions until it turns up. Cuts keeps the passage
itself.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Names.** The action is **Set aside**. The list is **Cuts**. Both are in **Tools**, beside
   **Notes** and **Add note**, which work the same way: one opens a panel, one acts on the
   selection.
2. **The copy is stored before the text is removed.** The Worker saves the cut first. Only when that
   has succeeded does the editor remove the passage. If anything fails in between, the passage is in
   both places, never in neither.
3. **It needs a connection,** as notes and other structural changes do, and says so when offline.
   The list is read online only in this spec.
4. **Exact text.** A cut holds the selected characters exactly. Setting aside removes exactly those,
   and putting back inserts exactly those at the caret. Lantern doesn't tidy blank lines on either
   side.
5. **Both are ordinary editor changes.** They go through the open editor and its normal autosave, so
   Undo, History, conflict handling and scene matching behave as they do for typing. No new code
   writes chapter text on the Worker.
6. **They are moves, so they add 0 to daily words.** Setting 500 words aside must not take 500 off
   today, and putting them back next week must not add 500 to that day. Section 4 says how.
7. **Putting back keeps the cut.** It moves to a **Put back** group in the panel and is not deleted.
   If the writer then undoes the change or loses it in a conflict, the passage is still there.
8. **Deleting a cut is permanent,** after a confirmation that says so. There is no second trash.
9. **Cuts are private and outside the book.** They aren't in word counts, **Search**, exports,
   review links, milestones or anything sent to Claude, and the MCP connector can't read them. They
   are in the nightly backup and in **Download everything**.
10. **Limits:** 1 to 50,000 characters a cut (about 9,000 words) and 2,000 cuts a novel.

## 2. Storage

Take the next free migration number.

```sql
-- Passages the writer set aside from a novel, kept until they're put back or deleted.
CREATE TABLE cuts (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id    TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_title TEXT NOT NULL,
  body          TEXT NOT NULL,
  word_count    INTEGER NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  put_back_at   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_cuts_project ON cuts(project_id, created_at);
```

- `ON DELETE` matters. A backup made before this table existed clears `projects` and `chapters`
  without knowing about `cuts`, and must still restore.
- `chapter_title` is the title when the passage was cut, for when the chapter has since been
  deleted.
- Add `cuts` to `TABLES` in `worker/backups.ts`, with its `DELETE` before those of `chapters` and
  `projects`. Rows are restored in `TABLES` order, so it goes after `chapters`.
- **Download everything:** write `<novel>/cuts.md` (each cut under its chapter title and date) and a
  `cuts` list in `lantern.json`. In `shared/restore.ts` add it with `.default([])`, so older ZIPs
  still open; the format version doesn't change. `checkBackupReferences` checks `chapter_id`. A cut
  whose chapter is in **Recently deleted** is exported with `chapter_id: null`.

## 3. API

In `worker/handlers/cuts.ts`, with types in `shared/types.ts` and matching schemas in
`src/schemas.ts`.

| Route | Does |
|---|---|
| `GET /api/projects/:id/cuts` | All the novel's cuts, newest first |
| `POST /api/projects/:id/cuts` | `{ id, chapterId, body }`. The page makes `id` (a UUID) |
| `PATCH /api/cuts/:id` | `{ note? , putBack? }`. `putBack: true` sets `put_back_at`, `false` clears it |
| `DELETE /api/cuts/:id` | Deletes it |

- Sending the same `id` with the same novel, chapter and body again answers with the first result,
  so a retry after a lost answer doesn't make a second copy. The same `id` with anything different
  is a `409`.
- The Worker counts the words with `countWords` and checks that the chapter belongs to the novel.
- Each route hides cuts of a deleted novel, as notes do.

## 4. Words that moved

`saveChapter` works out the day's words as the new count less the old one. It needs to be told how
much of that was a move.

- **In the editor:** a `movedWords` state effect (new file `src/movedWords.ts`) goes on the
  transaction that removes or inserts a cut. Its value is the change in the chapter's word count
  from that transaction, negative when setting aside. Register it with CodeMirror's
  `invertedEffects`, so undoing the change also undoes its count. Without that, setting 500 words
  aside and pressing Undo would credit 500 words.
- **In `useChapterSave`:** add `pendingMoved` beside `pendingRevised`: added to on each such
  transaction, sent with the save, reduced by what was sent once it succeeds, and cleared wherever
  `pendingRevised` is cleared. A move adds nothing to `pendingRevised`. Unlike `pendingRevised` it
  can be negative, so don't clamp it at 0.
- **In drafts:** store `moved` in the IndexedDB draft beside `revised` (missing means 0), carry what
  is left through `acknowledge`, and send it from `src/sync.ts` for chapters that aren't open. Send
  0 whenever `draftToSave` sends replacement text.
- **In the API:** `PUT /api/chapters/:id` takes an optional whole number `moved`. For an `auto`
  save, both `daily_words` and `writing_activity` get `words - row.word_count - moved`. Other
  reasons ignore it. Reject values beyond ±50,000.
- **On screen:** pass the moved words to `onWords` as `notWritten`, so the session count agrees.

## 5. In the app

**Setting aside.** Select a passage, then **Tools → Set aside** or Ctrl/Cmd+Alt+X.

1. With no selection: "Select a passage in the chapter, then choose Set aside." Over the limit:
   "Select a passage of 50,000 characters or fewer." Offline: "Setting a passage aside needs a
   connection. Reconnect and try again." Reading on a phone: the action is disabled until **Edit**
   is on.
2. Send the cut. While waiting, follow the selection through any typing with the editor's change
   mapping.
3. When it's saved, compare the text now in that range with what was sent. If it matches, remove it
   in one transaction. If it doesn't, or the chapter has been closed, remove nothing, delete the new
   cut and say "The passage changed while it was being set aside, so it's still in the chapter. Try
   again."
4. Say "Set aside. It's in **Cuts**." in a status message with **Undo**. **Undo** runs the editor's
   undo only while that is still the last change; after more typing the button goes away.

**The panel** is a new `DeskPanel` kind, `cuts`, beside the page like **Notes**. It covers the whole
novel, so it stays open when the chapter changes, as **Check** does.

- A **Find in cuts** box filters by text, note and chapter title.
- Each cut shows its first lines (**Show all** opens the rest), word count, chapter and date, and a
  one-line note the writer can edit.
- **Put back here** inserts it at the caret in the open chapter. With text selected it goes after the
  selection, so putting something back never removes anything. It is disabled with no chapter open, while reading, and during a version conflict.
- **Copy** copies the text. **Delete** asks "Delete this cut for good? It can't be brought back from
  Lantern."
- Put-back cuts are under **Put back**, closed at first, with the same actions.
- Empty: "Nothing set aside yet. Select a passage and choose **Set aside** to take it out of the
  chapter and keep it here."

**What else changes by itself.** A margin note on the passage loses its place, and finds it again if
the passage is put back in that chapter, because notes are matched by their text. A scene card whose
whole passage is cut comes out of the text as it does when the passage is deleted. Neither needs new
code; test both.

## 6. Steps

### Step 1: Count moved words apart from written ones

Section 4 only, with no visible change. Unit tests cover the effect and its undo, drafts with and
without `moved`, a save that fails and is retried, and more typing during a save. Worker tests cover
`daily_words` and `writing_activity` for negative and positive `moved`.

### Step 2: Keep cuts

Section 2 and section 3, with Worker tests against the real SQL: retries, the limits, a deleted
chapter, a backup from before the table, and a ZIP out and back in.

### Step 3: Set aside and put back

Section 5. New `e2e/cuts.spec.ts` covers: set aside, reload, and put back in another chapter with
today's words unchanged throughout; undo; a failed request leaving the chapter untouched; typing
while the request is held; offline; and the panel by keyboard. README: a **Cuts** entry after
**Notes**.

## 7. Out of scope

- Reading or adding cuts offline.
- Setting aside a whole chapter. Deleting it keeps it in **Recently deleted**.
- Cuts through the MCP connector.
- Sharing cuts between novels. **Copy** covers it.
