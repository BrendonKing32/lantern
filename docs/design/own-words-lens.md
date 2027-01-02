# A lens for your own words: implementation spec

> **Status: Shipped** — [PR #433](https://github.com/BrendonKing32/lantern/pull/433) implements the one step.
> This is the original spec; use the current code and user guide for shipped behavior. It differs in a
> few places:
>
> - **Very common words are found only as typed,** except forms of *say*, *ask*, *go*, *come*, *get*
>   and *let*. Echoes never compares common words, and its rules would take *here* for *her*, *one*
>   for *on* and *as* for *a*.
> - **A phrase of 6 or 7 words in Habits has no Add to My words,** as an entry holds 5 at most.
> - **A phrase doesn't run past a line either,** as in Habits. A comma inside one doesn't stop it.
> - **Once a word is on the list,** the **Echoes** bar and **Habits** say so in place of the button.
> - **Locking Lantern removes the copy on the device.** It is read again after unlocking.
> - **Restoring a backup older than the list** leaves the list as it is.

The **Prose lens** marks words from Lantern's lists. Every writer has others: "just", "somehow",
"a little". This is a sixth lens, for a list you keep.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One list for every novel.** They are your habits, not the book's.
2. **Words and short phrases,** up to 5 words, and 200 in all.
3. **A single word is found in all its forms,** as **Echoes** compares them: "look" finds *looked* and
   *looking*. A phrase is found as typed, ignoring case, and never runs past a sentence.
4. **No Ignore.** To stop marking a word, take it off the list.
5. **Story Guide names and dictionary words are marked** if they're on the list: you put them there.
6. **It starts empty.** Lantern doesn't suggest what you overuse. **Habits** shows that.

## 2. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: words and phrases the writer wants the My words lens to mark, in every novel.
CREATE TABLE lens_words (
  word       TEXT PRIMARY KEY,   -- lowercased, single spaces
  created_at TEXT NOT NULL
);
```

`GET`, `POST` and `DELETE /api/lens-words`, with `{ word }`, each answering with the whole list. Letters,
numbers, apostrophes, hyphens and single spaces. A curly apostrophe is stored straight, and both are
matched. The list belongs to no novel, so it isn't in a novel's ZIP. It is in the nightly backup.

The list is kept on the device, so the lens works offline. Changing it needs a connection.

## 3. In the app

- **My words** comes last in the **Prose lens** menu. `LensInput` gains `own: string[]`; the other
  lenses don't read it.
- Its bar counts each: "23 marked: just 14, somehow 6, a little 3", the five most used, then "and 4
  more". On a mark it says "“just”, 3 of 14".
- **Options** has **Skip dialogue**, and the list with a field and **Add**, and **Remove** on each.
  Marks change as soon as it saves.
- **Add to My words** is in the **Echoes** bar beside **Ignore**, and on a phrase in **Habits**. A
  phrase from Habits is added in its most common spelling.
- With an empty list, choosing the lens opens **Options**: "Add a word or phrase you use too much."
- Where two entries overlap, such as "a little" and "little", the longer is marked.
- An older page that meets the remembered lens `own` must open with no lens, as `lensById` does for
  any it doesn't know. Check it.

## 4. Steps

### Step 1: The whole thing

Unit tests: forms, phrases over a line end, overlaps, both apostrophes, a word inside another, links,
and 200 entries on a 10,000-word chapter in under 50 ms. Worker tests: limits, two adds at once, and
an older backup. Extend `e2e/prose-lens.spec.ts`. Guide: **Prose lens**, with its list of lenses.

## 5. Out of scope

- A list for one novel, or several named lists.
- Patterns, such as "anything ending in -ly". **Adverbs** does that one.
- Suggested replacements.
- Counting your words across the book. **Search** and **Habits** do.
