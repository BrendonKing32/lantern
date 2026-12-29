# Habits across the book: implementation spec

> **Status: Shipped** — [PR #405](https://github.com/BrendonKing32/lantern/pull/405) and [PR #406](https://github.com/BrendonKing32/lantern/pull/406) implement the two steps.
> This is the original spec; use the current code and README for shipped behavior. It differs in a few
> places:
>
> - **Results stay while the novel is open,** with the same phrase open and the page where it was, not
>   only until the writer leaves the tab. A note beside **Look again** says when chapters may have
>   changed since. Splitting or joining chapters, closing the novel and locking Lantern clear them.
> - **The longest phrase is 7 words,** not 6, which broke "out of the corner of her eye" into pieces.
> - **"4 more uses on its own"** is measured against each longer phrase separately. An ignored phrase
>   still hides the shorter ones inside it.
> - **A line counts as a paragraph,** so a phrase, an opening or an ending never crosses a line break.
> - **Counting starts from single words** used 4 times, not from 3-word phrases, with the same result.
> - **A use selects just the phrase,** without the words around it that **Search** adds.
> - **Skip dialogue** applies to phrases and crowded words. Openings and endings always include speech.
> - **A crowded word opens at a use that Echoes marks.** The lens keeps its own options, and Lantern
>   says so when it marks none of them.

The **Prose lens** marks one chapter at a time, so it can't show that someone "let out a breath" in
nineteen different chapters. **Habits** is a new section of **Analytics → Book** for what only shows
across the whole book. The prose lens spec named that tab as the place for it.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Three lists:** phrases used again and again, words that crowd one chapter, and how chapters
   open and close.
2. **"Look here", not "this is wrong".** No scores, no targets, and no claims about what is normal.
3. **It runs on the device,** in a web worker, as **History**'s comparison does. No text is sent
   anywhere and Claude isn't involved.
4. **Only when asked.** It has to read every chapter, so it starts from a **Look for habits**
   button. The rest of the tab loads as now.
5. **It reads what Search reads:** `chapterText`, with drafts saved on this device, so a result can
   always be opened in the text it came from. The rest of the tab measures saved text only, and this
   section says that it differs.
6. **Dialogue is left out by default.** Characters repeat themselves on purpose. **Skip dialogue**
   turns it back on, and is remembered on the device.
7. **Ignoring works as it does in the lenses.** A word ignored in **Echoes** isn't listed as
   crowding a chapter. Phrases get a list of their own.
8. **English only,** like the lenses.

## 2. What is counted

Put this in `src/bookHabits.ts` as plain functions, using `readableText`, `wordsIn`, `echoKey` and
`dialogueRanges`. Move the **Echoes** list of common words to a file both can use.

**Phrases** are 3 to 6 words in a row, within one sentence.

- *my*, *your*, *his*, *her*, *its*, *our* and *their* count as the same word, so "shook his head"
  and "shook her head" are one phrase. The most common spelling is shown.
- At least one word must be neither common nor part of a Story Guide name. That drops "in the middle
  of" when every word in it is common, and "said Mara Hale".
- A phrase is listed from 4 uses. A shorter phrase inside a longer listed one is left out unless it
  has at least 4 more uses on its own.
- To keep memory small, count 3-word phrases first, and extend only those with 4 uses or more.
- The 50 most used are listed.

**Words that crowd a chapter:** compared by `echoKey`, not common and not names. A word is listed
for a chapter when it is there at least 6 times and at least 4 times as often, for the chapter's
length, as in the rest of the book. At most 5 a chapter. Chapters under 500 words are left out, and
so is the whole list for a book with fewer than 3 chapters with text.

**Openings and endings:** the first and last sentence of every chapter, in order. Two chapters whose
first two words match, ignoring case, are marked as alike, and the same for the last two words of
the endings. A line says how many chapters open with speech and how many close with it.

The numbers are first guesses. Keep them together as named constants.

## 3. In the app

- **Repeated phrases:** each row has the phrase, its count, and how many chapters it is in: "let out
  a breath: 19 times in 12 chapters". Opening a row lists each use with the words around it, under
  chapter titles. Selecting one opens the chapter with that use selected, by the quote and
  occurrence that **Search** already uses.
- **Crowded words:** under each chapter title, "river: 14 times here, 9 in the rest of the book".
  Selecting a word opens the chapter with **Lens: Echoes** on.
- **Openings and endings:** a switch between the two, with a row for each chapter. Marked rows say
  which other chapter they are like. A row opens the chapter at its first or last sentence.
- **Ignore** on a phrase takes it off the list on every device and shows it under **Ignored**, with
  **Mark again**. Add `phrases` to `IGNORING_LENSES` in `shared/proseIgnored.ts`. The key is the
  phrase with the possessive written as `their`. A page from before this must still read the list,
  and an older Worker's answer must still pass the schema, as PR #395 did for `dialogue`.
- While it works: "Reading 14 of 32 chapters…", with **Stop**. If a chapter can't be read, say
  which, and show nothing rather than a partial count.
- Results stay until the writer leaves the tab. **Look again** runs it afresh.
- Nothing found: "No phrase of three words or more is used four times."

## 4. Steps

### Step 1: Repeated phrases

The section, the web worker, phrases, and **Ignore**. Unit tests: every rule for phrases, sentence
and paragraph ends, wikilinks, both kinds of quotation mark, and a phrase that repeats in one line.
A 150,000-word book takes under 3 seconds on a normal laptop and the page doesn't stall. New
`e2e/book-habits.spec.ts`: find a phrase, open its third use, ignore it, mark it again. README:
extend **Analytics**.

### Step 2: Crowded words, openings and endings

Unit tests for each rule and the short-chapter limits. Extend the browser test and the README.

## 5. Out of scope

- A list of the most used single words. Most are names and ordinary verbs, which says little.
- Comparing with other books, by the writer or anyone else.
- Habits across a series.
- Reading level, sentiment or any other rating.
- A connector tool.
