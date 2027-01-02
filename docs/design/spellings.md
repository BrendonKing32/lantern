# Spellings that disagree: implementation spec

> **Status: Proposed.** Nothing here is built.

Over a long draft "grey" becomes "gray", "good-bye" loses its hyphen, and Katherine is Katharine for
two chapters. Grammar checking can't see it, as each spelling is right on its own. This finds words
the book spells two ways and lets you choose one.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Only when the book does both.** Lantern never says which is right, only that there are two.
2. **Four kinds of pair, each from a rule,** so a result can always be explained. No guessing from
   sound, and no AI.
3. **On the device, when asked,** in the web worker **Habits** uses, and reading what it reads.
4. **Choosing is remembered for the novel.** Keeping "grey" means a later "gray" is listed again as
   going against your choice. **Both are right** takes a pair off the list.
5. **Changing the text is a separate press,** and goes through the save that **Replace across the
   book** uses: a preview first, a check that no chapter has changed since, and a copy in **History**.
6. **Speech counts.** A character may say "gonna", but the same word spelled two ways is as likely to
   be a slip there. Uses in speech are marked, and can be left out of a change.
7. **English only.**

## 2. What is compared

`src/spellings.ts` is pure, and uses `readableText`, `wordsIn` and `dialogueRanges`. Words inside code
and web addresses are left out.

| Kind | Rule | Example |
|---|---|---|
| **Hyphens** | The same letters, joined, hyphenated or as two words. Two separate words count only if the book also joins or hyphenates them | good-bye, goodbye |
| **US and UK** | A list of pairs, and endings: *-our/-or*, *-ise/-ize*, *-yse/-yze*, *-re/-er*, and a doubled *l* before *-ed*, *-ing*, *-er* | grey, gray |
| **Accents** | The same letters with and without | café, cafe |
| **Names** | Two words that always have a capital in mid-sentence, 5 letters or more, the same but for one letter added, dropped, changed or swapped | Katherine, Katharine |

- Word endings are compared together where the rule allows, so "colour", "colours" and "coloured"
  against "color" is one row.
- Endings are checked against a list of words that only look alike: *four/for*, *wise/wize*,
  *prise/prize*, *metre/meter*, *practise/practice* and so on. Keep it beside the rules.
- Leave out pairs that differ in meaning as well as spelling: *everyday/every day*,
  *anyone/any one*, *maybe/may be*, *altogether/all together*, *already/all ready*.
- Two names that are both in the **Story Guide**, as a name or another name, aren't a pair.
- The novel's US or UK setting puts that form first, and decides nothing.
- At most 100 pairs, those with the most uses of the rarer form last: one stray "gray" among ninety
  is the likeliest slip.

Before the rules are final, run them on three out-of-copyright novels and put the counts of true and
false pairs in the pull request. If more than one pair in four is false, tighten the rule that causes
them.

## 3. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: which of two spellings the writer keeps in a novel. keep is NULL when both are right.
CREATE TABLE spelling_choices (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pair       TEXT NOT NULL,   -- the two spellings, lowercased, in order, with a line break between
  keep       TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, pair)
);
```

`GET`, `PUT` and `DELETE /api/projects/:id/spellings`, each answering with the whole list. `keep` must
be one of the two. At most 2,000. They are in the ZIP as `spelling_choices`, with `.default([])`.

## 4. In the app

**Analytics → Book** gets **Spellings** under **Habits**, with **Look for spellings**, **Stop** and
the same words while it works. Each row: "grey 41 times, gray 2 times. US and UK spelling."

- Opening a row lists the uses of the rarer form first, each with the words around it, opening the
  chapter at it as **Habits** does.
- **Keep grey** and **Keep gray** save the choice. Then **Change 2 to “grey”…** shows each use with a
  tick box, in its chapter, with those in speech marked. **Change** does those ticked.
- A change keeps the capitals: Gray becomes Grey and GRAY becomes GREY. A use inside a `[[link]]`'s
  entry name is listed and can't be ticked: "Rename the entry instead."
- It finishes with "Changed 2 in 2 chapters. A copy of each is in **History**." If a chapter has
  changed since the preview, nothing is changed, and it offers to look again.
- Groups: **Against your choice**, **To decide**, and a folded **Decided**, with **Decide again**.
- Nothing found: "No word is spelled two ways."
- Looking and opening work offline. Choosing and changing need a connection.
- Changed words add 0 to daily words, as replacing does.

## 5. Steps

### Step 1: Find them and choose

Sections 2 and 3, and the list without **Change**. Unit tests for each rule and each exception, and a
150,000-word book in under 3 seconds. New `e2e/spellings.spec.ts`. Guide: a part of **Book**.

### Step 2: Change them

First move the saving out of `SearchPanel.tsx` into a function both use, in its own commit, with no
change in what it does. Then **Change**. Tests: capitals, a hyphen at the end of a line, speech left
out, links, a chapter changed on another device, one chapter that fails to save, and History. Extend
the browser test and the guide.

## 6. Out of scope

- Capitals: "the Council" and "the council". Both are often right in one book.
- Numbers, such as "forty" and "40".
- Warning while you type.
- Across a series. Names there are worth it, once this has been used.
