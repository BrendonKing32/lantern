# Relationships that change: implementation spec

> **Status: Built.** Step 1 is [PR #434](https://github.com/BrendonKing32/lantern/pull/434), step 2 is [PR #440](https://github.com/BrendonKing32/lantern/pull/440) and step 3 is
> [PR #444](https://github.com/BrendonKing32/lantern/pull/444).
>
> Differences from the spec, and choices it left open:
>
> - When chapters end up the other way round, the line still names them before it says so. The link
>   peek and the **Reference** pane say so without **Edit**, as they are read-only.
> - **At other times** is in the **Reference** pane too.
> - **Undo** after removing a relationship leaves out a chapter that has been deleted since, or two
>   that are the other way round.
> - On the map, one line can stand for several relationships. It is dashed only when none of them
>   holds all through the book.
> - The status line compares with the chapter chosen just before. Coming from **The whole book**, it
>   says "3 of 6 relationships hold here." It counts only what the map shows.
> - An entry joined to nobody in the chosen chapter stays in the middle of its circle, with a
>   sentence saying so. A series guide's map has no **At**.
> - The connector gives the chapters as fields as well as in the line's words, and says when one is
>   deleted or the two are the other way round.

A relationship in the **Story Guide** is true for the whole book. In the story, people marry, fall out
and find out who their father was. This says from which chapter a relationship holds and until which,
and lets the **Map** show any point in the book. [`relationships.md`](relationships.md) and
[`relationship-map.md`](relationship-map.md) left this for later.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **From a chapter, until a chapter,** both included, and both optional. With neither, a relationship
   always holds, so every one made before this means what it did.
2. **Reading order, not story time.** Most novels have no dates on their cards, and the question is
   how things stand at this point in the book. The guide says so, for books with flashbacks.
3. **The novel's own relationships only.** A series' relationships are shown in every book of the
   series and its chapters belong to one. They always hold.
4. **Nothing is removed when a relationship ends.** It stays on the card, with its chapters.
5. **The map changes only when asked.** It opens on the whole book, as now.

## 2. Storage and API

Take the next free migration number.

```sql
-- Lantern: the first and last chapters in which a relationship holds. NULL means from the start, or to the end.
ALTER TABLE entry_relationships ADD COLUMN from_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE entry_relationships ADD COLUMN until_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
```

- Create and update take `fromChapterId` and `untilChapterId`. Each must be a live chapter of the same
  novel, and `from` can't be after `until`.
- `EntryRelationship` gains both, with `.default(null)` in the schema and the ZIP. A restore gives
  them the new chapter ids, and leaves out one whose chapter isn't in the ZIP.
- `chapters` in `TABLES` comes before `entry_relationships` already.
- **Joining** two chapters points both columns from the second to the first, in the same batch as the
  cards and notes. **Splitting** one points `until_chapter_id` to the second half, so the relationship
  still holds to the end of what was one chapter. `from_chapter_id` stays. The undo in each handler
  must put them back.
- A chapter in **Recently deleted** keeps its place in the row. The page treats that side as not set,
  and the card says "from a deleted chapter". Restoring the chapter brings it back.
- Two entries still can't have the same words twice in one direction. Someone who marries the same
  person twice needs "married again to".

## 3. In the app

**On an entry.** Adding or editing a relationship gets **When does it hold?**, closed unless it's set,
with **From** and **Until** lists of chapters. The line then reads:

- "married to Tom Hale, from chapter 12, The wedding"
- "in service with the Hales, until chapter 3, Dismissed"
- If chapters have been moved so that it ends before it starts: "These chapters are now the other way
  round. **Edit**". It counts as always holding until that is fixed.

The link peek and the **Reference** pane give the same words. When a chapter is open in **Write**, the
peek lists those that hold there first, and the others under **At other times**.

**On the map.** **At** is a list: **The whole book**, then each chapter. Choosing one leaves out the
relationships that don't hold there. In the whole book, a relationship with a chapter set is drawn
dashed, and the lines below the map have the chapters in words.

- In **Everyone**, positions are worked out from the whole book and don't move as **At** changes, so
  what changes is easy to see. Entries joined to nobody at that point stay, in `--text-soft`.
- In one entry's circle, those not joined at that point are left out, and the circle is laid out again.
- Arrow keys in **At** step through the book, and a status line says "2 more than in chapter 11, 1
  fewer." so the change can be heard.
- The choice lasts for the visit.

## 4. Steps

### Step 1: Say when a relationship holds

Section 2, and the entry, peek and pane. Worker tests: a chapter of another novel, the wrong order,
splitting and joining with each column, a failed split and join, deleting and restoring a chapter, an
older backup, and the ZIP. Extend `e2e/relationships.spec.ts`. Guide: **Relationships**.

### Step 2: The map at a chapter

Unit tests: the positions in **Everyone** are the same at every chapter. Extend the map's browser
tests, with a phone width and the keyboard. Guide: **Map**.

### Step 3: Let the connector read them

Wherever the connector gives a relationship, it gives the chapters too. Reading only. Update
`ai-connector.md` and `mcp-tools.md`.

## 5. Out of scope

- A scene within a chapter, or a date, as the start or end.
- Relationships between series entries that change from book to book.
- Animating the map.
- Working out from the text when something changes.
