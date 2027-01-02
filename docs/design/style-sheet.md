# Style sheet: implementation spec

> **Status: Built** in [PR #438](https://github.com/BrendonKing32/lantern/pull/438) and
> [PR #445](https://github.com/BrendonKing32/lantern/pull/445), which added what reads **Spellings**.
>
> Differences from the spec:
>
> - The page looks for words spelled two ways itself each time it opens, rather than asking whether
>   **Spellings** has been looked at. **Decide them** opens **Spellings** with those words listed. If a
>   chapter can't be read, it doesn't say how many there are.
> - A choice about a name that is left out of the sheet is left out too, unless the word is also an
>   ordinary one in the book.
> - Choices are kept in lowercase, so a name takes its capitals from the book, or else the **Story Guide**.
> - Two spellings that are both right are in alphabetical order: "cafe or café".
> - A series' entry with a name the novel's own guide uses isn't listed a second time.
> - **Other words** leaves out a hidden name, and a name first appears where a ticked one does.
> - The count of entries never mentioned is of the novel's own, not its series'.
> - A stale save says to reopen the style sheet, where **Publication pages** says to reopen Export.

A copy editor works from a style sheet: how names are spelled, which spelling the book uses, and the
writer's own rules. Lantern already has most of it, in the **Story Guide**, the dictionary and the
choices made in **Spellings**. This puts it on one page to send.

Build [`spellings.md`](spellings.md) first. This reads its choices.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Made fresh each time,** so it can't fall behind the book. Only your own rules are stored.
2. **Names and words only.** An entry's notes, relationships, **Born** and pictures are private and
   are never in it. A test checks this.
3. **You see it before you send it,** and can leave out any name. A twist is often in another name.
4. **It's a file you send yourself.** There's no link to share.
5. **It changes nothing** in the book.

## 2. What is in it

| Section | From |
|---|---|
| **General** | The title, US or UK English, the word count and today's date |
| **People**, **Places**, **Things** | The novel's entries of each kind and, in a series, the series' entries the book mentions. Name, other names, and the chapter each first appears in |
| **Spellings** | Each choice from **Spellings**: "grey, not gray". Pairs that are both right: "café or cafe" |
| **Other words** | The novel's dictionary words that aren't part of a name above |
| **Rules** | Your own words |

- Each list is in alphabetical order, by the book's language, ignoring "the", "a" and "an" in places
  and things.
- The first chapter comes from the text on this device, by the counting the **Story Guide** uses for
  mentions. An entry the book never mentions is left out, and the preview says how many.
- Entries of the kind **Note** are left out.
- A section with nothing in it is left out.

## 3. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: a novel's own style rules, and the names kept out of its style sheet.
CREATE TABLE style_sheets (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  rules      TEXT NOT NULL DEFAULT '',
  hidden     TEXT NOT NULL DEFAULT '[]',   -- JSON: entry ids, and {"id","alias"} for one other name
  version    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
```

`GET` and `PUT /api/projects/:id/style-sheet`, with `baseVersion` checked as **Publication pages** are,
and the same wording for a stale save. Rules are up to 20,000 characters. Both are in the ZIP, where a
restore gives hidden ids their new ones.

## 4. In the app

**Export → Style sheet** opens it.

- A preview of the page, with each name ticked. Unticking one leaves it out, and unticking another
  name leaves out just that. Both are remembered for the novel.
- **Rules** is a text box, with an example in grey: "Numbers up to a hundred in words. Thoughts in
  italics. No comma before *too*."
- **Save as Word**, **Save as Markdown** and **Copy**. Word uses the code the other exports use, with
  ordinary headings, so an editor can add to it.
- If **Spellings** hasn't been looked at, or has pairs to decide: "6 words are spelled two ways.
  **Decide them**". The sheet can still be saved.
- If a chapter can't be read, say which, and leave out first appearances rather than the names.
- Offline it opens with what the device has, and can be saved. Changing rules or ticks needs a
  connection.

## 5. Steps

### Step 1: The whole thing

`src/export/styleSheet.ts` is pure and makes the sections; the formats take those. Unit tests: what is
left out, order, series entries, a hidden other name, and that no private field of an entry appears in
any format, by filling every one with a marker. Worker tests: a stale save, an older backup, and the
ZIP. New `e2e/style-sheet.spec.ts` opens the saved Word file and reads it. Guide: a section after
**Publication pages and settings**.

## 6. Out of scope

- A style sheet for a whole series.
- Reading one that an editor sends back.
- Checking the book against your rules.
- Named house styles, such as Chicago or Hart's.
