# A note for next time: implementation spec

> **Status: Built** in [PR #437](https://github.com/BrendonKing32/lantern/pull/437).
>
> Differences from the spec:
>
> - `PUT` also takes `leftAt`, only when `was` is null. **Undo** sends it, so a note brought back still says
>   "3 days ago" rather than "just now".
> - Without `chapterId` the note keeps the chapter it has. **Edit** on the strip leaves it out, as correcting
>   a note isn't writing it somewhere else. **Tools → Note for next time** sends the open chapter.
> - The same note sent again, or a delete of one already gone, succeeds rather than answering `409`, so a
>   retry after a lost answer works.
> - If the other device marked the note done, the box says that instead of "changed".
> - Joining a chapter to the one before moves the note's link to the joined chapter, as it does for to-do
>   items. After a split it stays with the first half.
> - On a phone the three lines are the text. The buttons are in a row below.
> - What's typed in the box, like **Hide**, lasts until the page is reloaded or closed, through other views
>   and a visit to the shelf. The browser asks before closing the page on unsaved words.
> - The strip and the box are shown only in **Write**.

When you stop writing you often know exactly what comes next, and a week later you don't. This keeps
one short note with the novel, and shows it when you come back.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One note a novel.** It's a handover to yourself, not a list. **To-do** is for lists.
2. **It stays until you say it's done.** Opening the novel doesn't use it up, as you may only have
   come to check a name.
3. **It belongs to the novel, not the device,** so a note left at a desk shows on a phone.
4. **It isn't part of the book.** It's never in exports, review links, word counts, checks or the
   connector.
5. **Saving needs a connection,** as other notes do. Typed text stays in the box until it saves.

## 2. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: one line the writer leaves for the next time they open a novel, and the chapter it was written in.
CREATE TABLE next_notes (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

| Route | Does |
|---|---|
| `PUT /api/projects/:id/next-note` | `{ body, chapterId?, was }`. 1 to 500 characters |
| `DELETE /api/projects/:id/next-note` | `{ was }` |

- `was` is the `updated_at` on screen, or null for none. If another device has changed the note, both
  answer `409` with the newer one, checked inside the statement that writes.
- `GET /api/projects/:id` returns `next_note`, or null. The schema gives it `.default(null)`, as
  details kept on a device are older.
- Neither route touches the novel's `updated_at`: leaving a note isn't working on the book.
- **Download everything** keeps it as `next_note` in `lantern.json`, and a restore brings it back.

## 3. In the app

- **Tools → Note for next time** opens a small box under the desk bar with two lines of room,
  **Save** and **Cancel**. Ctrl/⌘+Enter saves. If there's a note already, it opens with it.
- When the novel opens, a strip above the page says "Last time you left a note, 3 days ago:" and the
  note, with **Done**, **Edit** and **Hide**. **Hide** puts it away until the novel is next opened in
  a new tab or after a reload. **Done** deletes it, with **Undo** until you leave the novel.
- If it was written in another chapter, **Go to The ferry** opens that one. A deleted chapter is just
  not mentioned.
- Right after saving, the strip isn't shown: you know what it says. The box closes with "Saved for
  next time."
- On a phone the strip is at most three lines, with the rest behind **More**. Focus mode hides it.
- Offline, a note kept on this device is shown, and **Done**, **Edit** and **Save** say they need a
  connection.
- After a `409`: "This note was changed on another device." with the newer note, and your words still
  in the box.

## 4. Steps

### Step 1: The whole thing

Worker tests: two devices at once, a deleted chapter, an older backup, a ZIP out and back in. New
`e2e/next-note.spec.ts`: leave a note, reload, open its chapter, mark it done, undo, offline and a
phone width. Guide: a section in **Getting around**, after **Continue writing**.

## 5. Out of scope

- More than one note, or a history of them.
- Reminders, or showing it on the shelf.
- Leaving a note offline.
