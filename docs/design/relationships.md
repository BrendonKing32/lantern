# Story Guide relationships: implementation spec

> **Status: Shipped** — [PR #396](https://github.com/BrendonKing32/lantern/pull/396), [PR #399](https://github.com/BrendonKing32/lantern/pull/399) and [PR #400](https://github.com/BrendonKing32/lantern/pull/400) implement the three steps.

**Story Guide** entries stand alone: that Mara is Tom's sister is written in her notes, his notes,
both or neither. A **relationship** joins two entries with a few words and shows on both.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Any two entries can be joined,** not only characters: "lives at" Mill House, "owner of" the
   ring.
2. **The writer's own words.** There is no list of relationship types. A relationship has a label
   read from the first entry ("sister of" Tom) and, if wanted, one read from the second ("brother
   of" Mara).
3. **One label is enough.** With no second label, Tom's card says "Mara: sister of Tom", which is
   right whatever the words are. Lantern doesn't guess an opposite.
4. **Both ends show it, and either end can change or remove it.** It is one record.
5. **A series' relationships belong to the series.** Two series entries are joined in the series
   guide, and every novel in the series shows it, read-only, as it does the entries.
6. **A novel's entry can be joined to a series entry,** from the novel. That relationship belongs to
   the novel: the series guide and other novels don't show it. If the novel leaves the series it is
   kept but not shown, and comes back if the novel does. Removing the series removes it.
7. **Facts, not a timeline.** A relationship doesn't record when it is true. For one that changes
   during the story, the words can say so: "married to (from Part Two)".
8. **It isn't in the book.** Relationships aren't exported, shared or sent to the built-in Claude
   checks. They are in backups.
9. **Limits:** 60 characters a label and 100 relationships an entry. Two entries can have more than
   one ("sister of", "employer of"), but not the same first label twice in the same direction.

## 2. Storage

There are two tables because novel and series entries are in two tables. Take the next free
migration number.

```sql
-- How Story Guide entries relate to each other, for a novel's guide and a series' guide.
CREATE TABLE entry_relationships (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_id            TEXT NOT NULL REFERENCES bible_entries(id) ON DELETE CASCADE,
  to_entry_id        TEXT REFERENCES bible_entries(id) ON DELETE CASCADE,
  to_series_entry_id TEXT REFERENCES series_entries(id) ON DELETE CASCADE,
  label              TEXT NOT NULL,
  back_label         TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK ((to_entry_id IS NULL) <> (to_series_entry_id IS NULL))
);
CREATE INDEX idx_entry_relationships_project ON entry_relationships(project_id);

CREATE TABLE series_entry_relationships (
  id         TEXT PRIMARY KEY,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  from_id    TEXT NOT NULL REFERENCES series_entries(id) ON DELETE CASCADE,
  to_id      TEXT NOT NULL REFERENCES series_entries(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  back_label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_series_entry_relationships_series ON series_entry_relationships(series_id);
```

- Deleting an entry only sets `deleted_at`, so the cascades don't run then. Every read must check
  that both ends are live. The cascades are for restoring older backups and for removing a series.
- In a novel's row the novel's entry is always `from_id` when the other end is a series entry.
- Add both to `TABLES` in `worker/backups.ts`, cleared before the entries. Rows are restored in
  `TABLES` order, so list both after `series_entries`.
- **Download everything** doesn't include series guides, so a ZIP can't hold the far end of a
  relationship to a series entry. Put relationships between two of the novel's entries in
  `lantern.json` as `relationships`, read with `.default([])`. In the entry's Markdown file list all
  of them by name, so the reader still has them. The README's **Download everything** entry must say
  that relationships to series entries aren't restored from a ZIP.

## 3. API

A relationship as the page sees it, the same for both guides:

```ts
export interface EntryRelationship {
  id: string;
  /** Which guide it belongs to, and so where it can be changed. */
  owner: "novel" | "series";
  from: string;       // entry ids
  to: string;
  label: string;
  back_label: string;
}
```

| Route | Does |
|---|---|
| `GET /api/projects/:id/relationships` | The novel's, and its series' if it is in one |
| `POST /api/projects/:id/relationships` | `{ from, to, label, backLabel? }` |
| `GET /api/series/:id/relationships`, `POST` the same | For the series guide |
| `PATCH`, `DELETE /api/relationships/:id` | A novel's |
| `PATCH`, `DELETE /api/series-relationships/:id` | A series' |

The Worker checks that both entries are live and in the right guide, that they differ, that a novel
joins only to its own series, and the limits. For a novel, `from` must be the novel's own entry; a
series entry there is a `400`. Two entries of the series are joined through the series' route.

Labels are trimmed, and must be one line. The names in a label aren't links.

Keep the list on this device beside the guide's entries (`bible:` in `src/local.ts`), so it can be
read offline.

## 4. In the app

**On an entry,** a **Relationships** section comes after the notes and before **Attachments**.

- Each is a line: "sister of **Tom Hale**". From the other end, "brother of **Mara**" if there is a
  second label, else "**Mara**: sister of Tom Hale". The name is a button that opens that entry.
- **Add a relationship** opens a small form: the words, then a picker of entries grouped by kind,
  with the series' own group. Under them: "On Tom's card (optional)", for the second label. The form
  reads as a sentence, "Mara is … Tom", so the direction is clear.
- **Edit** and **Remove** are on each line. Removing doesn't ask, and offers **Undo** until the
  writer leaves the entry. Undo makes it again.
- Lines are in the order they were made. Those from the series come after the novel's own, marked
  **series**, and changed in the series guide.
- A series entry's card in a novel shows the series' lines, read-only, and this novel's, which can
  be edited or removed there. A new one is added from the novel's entry, since the card is
  read-only.
- Offline they can be read, not changed, as entries can.
- Deleting an entry with relationships adds to its question: "Its 3 relationships go with it."

**In the link peek,** the lines show under the notes, first six then "and 4 more", which opens the
entry. Choosing a name shows that entry in the peek.

**In the series guide,** the same section, for series entries only.

When a novel's own entry hides a series entry of the same name, relationships still point to the
entry they were made with. They are joined by id, not by name, so renaming an entry never breaks
one.

## 5. Steps

### Step 1: Relationships in a novel's Story Guide

The `entry_relationships` table with both kinds of far end, the novel's routes, the section, the
peek, backups and the ZIP. Until step 2 the picker offers series entries but there are no
relationships between them. Worker tests: each check above, a deleted end, a novel leaving and
rejoining its series, an older backup, and a ZIP out and back in. New `e2e/relationships.spec.ts`:
add from one entry, see it on the other and in the peek, rename an entry, edit, remove and undo, and
offline. README: extend **Story guide** and **Download everything**.

### Step 2: Relationships in the series guide

The `series_entry_relationships` table, its routes, the section in the series guide, and the
read-only lines in novels. Browser test: join two entries in the series guide and see it from two
novels. README: extend **Series**.

### Step 3: Let the connector read them

`get_story_entry` lists an entry's relationships by name, and says which come from the series. Reading
only. Update the README's connector section and [`mcp-tools.md`](mcp-tools.md).

## 6. Out of scope

- A picture of the relationships, such as a family tree. The records here are what one would need,
  so it can come later.
- Relationships that start or end at a point in the story.
- Adding them through the connector, or Claude suggesting them.
- Restoring relationships to series entries from a novel's ZIP.
