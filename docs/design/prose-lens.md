# Prose lens: implementation spec

> **Status: Shipped.** All four steps are in Lantern.

A **prose lens** marks one habit of style in the open chapter, so the writer can look for it on
purpose while revising. There are six, used one at a time:

| Lens | Marks |
|---|---|
| **Filter words** | Verbs that put a character between the reader and the scene: *saw*, *felt*, *noticed*. |
| **Echoes** | A word used again soon after its last use. |
| **Rhythm** | Sentences tinted by length, and runs of sentences about the same length. |
| **Adverbs** | Words ending in *-ly* that are adverbs. |
| **Dialogue** | Tags other than *said* and *asked*, and long exchanges with no speaker named. Added later: see [`dialogue-lens.md`](dialogue-lens.md). |
| **My words** | A list the writer keeps. Added later: see [`own-words-lens.md`](own-words-lens.md). |

A lens shows; it doesn't correct. A mark means "look here", not "this is wrong", so there are no
suggested fixes, scores or grades.

Build [`grammar-bar.md`](grammar-bar.md) first: it makes the bar a lens uses.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say
so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **It runs on the device, with plain rules.** No Claude, no Harper, no new dependency. It works
   offline, and the chapter text never leaves the browser.
2. **The chapter text is never changed.** Marks are CodeMirror decorations. A lens doesn't save,
   touch History or count words.
3. **One lens at a time, off by default.** The choice is kept for the tab (`sessionStorage`, like
   focus mode), so Lantern never opens to a marked-up page on another day.
4. **It's a revising tool, so it stays out of drafting.** Marks and bar are hidden in Focus mode
   and in the plain-text editor used for writing on a phone, and return afterwards. They do show
   when reading a chapter on a phone.
5. **Nothing depends on hovering.** A lens uses the bar grammar uses, with a count, **Previous** and
   **Next**, and explains the current mark there. The same controls work by mouse, touch and
   keyboard.
6. **Lenses are built-in extensions.** Each is one object in a list (section 2). The menu, bar and
   marks are drawn from that list and know nothing about a particular lens, so a new lens is a
   new file and one line. A lens gets text and returns ranges; it can't reach the editor, the
   network or storage. Loading lenses written outside Lantern is not part of this spec.
7. **Grammar keeps working as it does.** Turning on a lens doesn't change the grammar setting. A
   word can carry both marks.
8. **No new colours.** Marks use `--sage`, which no other mark in the chapter text uses: notes and
   read aloud use `--lamp`, spelling `--rose`. Every theme already defines `--sage`.

## 2. The pieces

| File | Holds |
|---|---|
| `src/proseLens/types.ts` | The types below |
| `src/proseLens/readable.ts` | `readableText`, words and sentences |
| `src/proseLens/filterWords.ts`, `echoes.ts`, `rhythm.ts`, `adverbs.ts` | One lens each |
| `src/proseLens/index.ts` | `LENSES`, the list in menu order |
| `src/proseLensEditor.ts` | The CodeMirror extension |
| `src/proseLensSettings.ts` | The chosen lens and its options |
| `src/components/useProseLens.tsx` | The hook, which gives the shared `ReviewBar` its props |

Everything in `src/proseLens/` is pure: no DOM, no React, no CodeMirror.

```ts
export interface Finding {
  from: number;            // offsets in the chapter text as written
  to: number;
  note: string;            // shown in the bar
  mark: "word" | "short" | "medium" | "long" | "run";
  /** False for marks that only colour the page: not counted, and Next passes over them. */
  stop: boolean;
  /** The word **Ignore** would add (step 4), or absent if this can't be ignored. */
  word?: string;
}

export interface LensInput {
  text: string;            // the chapter as written
  readable: string;        // same length, markdown blanked out
  dialogue: TextRange[];   // dialogueRanges(text)
  links: Link[];           // findLinks(text)
  names: Set<string>;      // lowercased words from Story Guide names and aliases
  ignored: Set<string>;    // lowercased; empty until step 4
  options: LensOptions;
}

export interface LensOptions {
  skipDialogue: boolean;               // default true
  echoDistance: 30 | 75 | 150;         // in words; default 75
}

export interface Lens {
  id: "filter" | "echoes" | "rhythm" | "adverbs";
  label: string;                       // "Filter words"
  options: (keyof LensOptions)[];      // which options its bar shows
  /** Findings in order of `from`. */
  find: (input: LensInput) => Finding[];
}
```

### `readableText(text)`

Returns text **the same length**, with what a reader wouldn't read replaced by spaces and line
breaks kept. Offsets in the result are then offsets in the chapter, and nothing has to be mapped
back. This is the rule most likely to be broken by a small change, so it has its own test.

- Blanked whole: fenced code, `<!-- -->` comments, images, bare URLs, headings, scene breaks
  (`***`, `---`, a lone `#`).
- Links keep the words shown: `[[Mara|her sister]]` keeps `her sister`, `[[Tom]]` keeps `Tom`,
  `[inn](…)` keeps `inn`.
- Emphasis marks, backticks and `<u>` tags are blanked one character at a time.

Don't use `stripLinks` or `spokenText` here: both change the length.

### Words, sentences and names

- A word matches `/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu`, as in `countWords`. Compare it lowercased with
  `’` read as `'`.
- `src/readAloud.ts` already splits sentences well (abbreviations, ellipses, browsers without
  `Intl.Segmenter`). Export a function from it that lists every sentence in a chapter
  **without** its 400-character split, which exists only for speech. Read aloud must not change.
- Names come from `bibleWords` in `src/grammar.ts`. Move it to `shared/wikilinks.ts` and use it
  from both places.

### The editor extension

A `StateField` holds the findings and which one is current; a `StateEffect` replaces them.

- It sits in its own `Compartment` in `useEditorConfig`, set by the same three routes as the
  others: the first `extensions` array, an effect when the option changes, and `configure` for a
  new editor.
- On an edit, map the existing marks through the change at once and drop any left empty. Look
  again **300 ms** after the last change. Choosing a lens or changing an option looks at once.
- Look again when the Story Guide entries change, since names may have.
- While looking again, keep the current finding if one still starts at its mapped position.
- Drop a result if the document has changed since it was read.

Finding and marking may take at most **50 ms** for a 10,000-word chapter on a laptop. A rough
trial of these rules took about 7 ms for Echoes and 13 ms for sentence splitting at that size,
so this runs on the page and needs no worker.

## 3. Choosing a lens, and the bar

**Tools** (**More** on phones) gets a select under **Grammar**, with the accessible name "Prose
lens": **Lens off**, **Lens: Filter words**, **Lens: Echoes** and so on, listing only the lenses
that have shipped. It's disabled with no chapter open.

While a lens is on, the shared bar (`ReviewBar`, see [`grammar-bar.md`](grammar-bar.md)) sits at the
foot of the page:

> **Filter words** · 3 of 14 · "noticed" · **Previous** **Next** **Options** **Close**

- Before the writer moves to a mark, it reads "14 marked". With none: "None in this chapter."
- **Next** goes to the first stop after the caret and **Previous** to the last one before it, both
  wrapping. The passage is selected and scrolled to the middle, as `revealQuote` does. Because it
  is selected, **Add note** (⌘/Ctrl+Alt+M) then puts a note on it with no extra work.
- The buttons keep focus, so **Next** can be pressed repeatedly. Escape in the bar closes the lens
  and returns focus to the text.
- Clicking or tapping a mark makes it current. It must not stop the click placing the caret or
  opening a `[[link]]`.
- **Options** opens a small menu, like the player's **Voice**, with the options the lens lists:
  **Skip dialogue** and, for Echoes, **Distance** (**Near**, 30 words; **Medium**, 75; **Far**,
  150). Options are kept on this device in `localStorage`.
- Changes to the count are announced politely, at most once per look, and not while typing.
- With the read aloud player open, the two stack. With a grammar problem open, grammar has the bar
  until it's closed.
- **Close** turns the lens off.

Opening **History**, **Notes** or **Check** leaves the lens on.

### Marks

| Mark | Look |
|---|---|
| `word` | `--sage` underline, solid, 2px |
| `short`, `medium`, `long` | `--sage` background at three strengths, about 8%, 16% and 26% |
| `run` | `--sage` underline, solid, 2px, under the whole run |
| Current | A `--sage` outline as well, so it isn't shown by strength of colour alone |

Text must keep at least 4.5:1 contrast on the strongest tint in every theme, Parchment and GitHub
Light included. Lower the percentages if one falls short.

---

## Step 1: Filter words, with everything around it

Everything in sections 2 and 3 except **Distance**, with one lens.

**The rule.** Mark a word that is one of these, unless it is a Story Guide name:

> saw, see, sees, seeing, seen, watched, watches, watching, heard, hear, hears, hearing, felt, feel,
> feels, feeling, noticed, notices, noticing, realized, realizes, realizing, realised, realises,
> realising, wondered, wonders, wondering, decided, decides, deciding, seemed, seems, seeming,
> appeared, appears, appearing, remembered, remembers, remembering

*Look*, *sound*, *know* and *think* are left out: they are too often doing other work to be worth
stopping at. With **Skip dialogue** on, words inside `dialogueRanges` aren't marked. The note is
the word itself, in quotes.

**Known limit.** It matches spelling, not grammar, so it marks *felt* the cloth and *saw* the tool.

**Tests**

- `readable.test.ts`: for a sample with every kind of markdown above, the result is the same
  length, line breaks are in the same places, and every word left sits at its original offset.
- `filterWords.test.ts`: finds the listed words in any case; skips dialogue only when asked; skips
  a Story Guide name; finds `saw` in `*saw*` and in `[[Mara|saw her]]` at the right offsets; finds
  nothing in headings, code and comments.
- `proseLensEditor.test.ts`: marks move with an insertion before them; a deleted mark goes; the
  current finding survives a new look; a stale result is dropped.
- `useProseLens.test.tsx`: count, wrapping, "None in this chapter.", and handing the bar to a
  grammar problem and back.
- `readAloud.test.ts` passes unchanged.
- Browser, `e2e/prose-lens.spec.ts`: choose the lens, step with **Next** and check the selection;
  type a filter word and see the count rise; add a note on the current mark; enter and leave Focus
  mode; reload and find the lens still on. The saved chapter text is identical before and after.
  Repeat choosing and stepping at phone width in reading mode, and check that **Edit** shows no
  marks.

**README.** Add a **Prose lens** entry after **Grammar and spelling**, and add it to the list of
what **Tools** holds.

## Step 2: Echoes

**The rule.** Two uses of a word echo when at most `echoDistance` words separate them. Every use
that has an echo before or after it is marked.

1. Reduce each word to a key, so *look*, *looked* and *looking* match. In order: drop a final `'s`;
   turn `-ies` and `-ied` into `y`; drop `-ly`; drop `-es` after `ss`, `x`, `z`, `ch` or `sh`, and
   otherwise a final `-s` (not from `-ss`, `-us` or `-is`); drop `-ing` or `-ed` (not from `-eed`), then
   `-ly` again (*supplying*, *supply*); undouble a final consonant, whether or not an ending went
   (*running* → *run*, and *fall* like *falling*); drop a
   final `e`; turn a final `i` into `y`. Never leave fewer than three letters, or no vowel, when
   dropping `-ly`, `-ing` or `-ed`. The key is only for comparing and is never shown.
2. Skip common words: articles, pronouns, prepositions, conjunctions, auxiliaries, contractions,
   numbers, *said* and *asked*, and everyday words such as *just*, *back*, *like*, *then*. Keep the
   list in `echoes.ts`. Don't skip by length: *eye* and *sky* are worth catching.
3. Skip Story Guide names and anything inside a `[[link]]`. Dictionary words are **not** skipped:
   being spelled right doesn't make a word fine to repeat.
4. Skipped words still count towards the distance, dialogue included.
5. Echoes don't cross a heading or scene break.

The note gives the word as written and the nearer gap: "“glass”, 12 words after the last" or, for
the first use, "“glass”, again in 12 words". Uses next to each other read "“glass”, twice running".

**Known limits.** Irregular forms (*ran*, *run*) don't match. A few unrelated words share a key
(*hoped*, *hopped*) and a few related ones don't (*gentle*, *gently*).

**Tests**

- Keys: *look/looks/looked/looking*, *run/running*, *carry/carried*, *glass/glasses*,
  *quiet/quietly* and *happy/happily* match; *thing*, *king*, *need* and *red* stay whole.
- A repeat at exactly the distance echoes and one word further doesn't, for all three distances.
- A chain of three marks all three, with the nearer gap in each note.
- Names, links, common words, scene breaks and skipped dialogue behave as above.
- Browser: change **Distance** and see the count change; reload and find it kept.

**README.** Add Echoes and **Distance** to the entry.

## Step 3: Rhythm

**The rule.** Count each sentence's words in the readable text and tint it:

| Length | Mark |
|---|---|
| 1–8 words | `short` |
| 9–20 words | `medium` |
| 21 or more | `long` |

These are colour only (`stop: false`). A **run** is four or more sentences in a row in one
paragraph whose longest and shortest differ by at most three words. Runs are what **Next** visits.
The note reads "5 sentences of 11 to 13 words".

With **Skip dialogue** on, a sentence wholly inside dialogue isn't tinted and ends a run. One that
is part speech and part narration counts whole. Take runs greedily from the start of the
paragraph, so no sentence is in two. Keep the numbers as named constants in `rhythm.ts`: they are
first guesses, to be adjusted after trying them on real chapters.

The bar counts runs ("2 runs"), and when there are none reads "No runs in this chapter." so the
tints aren't mistaken for findings.

**Tests.** Each boundary (8/9, 20/21); a run of three isn't marked and four is; a spread of three
is a run and four isn't; runs stop at paragraphs and at skipped dialogue; `Mr.` doesn't end a
sentence; a sentence over 400 characters is one sentence; `[[Mara|her]]` counts as one word.
Browser: tints show, **Next** visits only runs, and contrast holds in Parchment.

**README.** Add Rhythm, with what the three tints mean.

## Step 4: Adverbs, and words to ignore

**Adverbs.** Mark words of five or more letters ending in `-ly`, except Story Guide names, the
novel's dictionary words (they join `names` for this lens only) and a list in `adverbs.ts` of
words that aren't adverbs of manner: *only, early, family, reply, belly, bully, jelly, ally, rally,
apply, supply, imply, comply, multiply, assembly, anomaly, butterfly, italy, july, friendly, lonely,
lovely, lively, likely, unlikely, deadly, elderly, orderly, costly, cowardly, ghostly, homely,
leisurely, melancholy, silly, ugly, holy, chilly, hilly, curly, woolly, daily, weekly, monthly,
yearly*. **Skip dialogue** applies.

**Ignore.** For Filter words, Echoes and Adverbs, the bar gets **Ignore**: stop marking this word
with this lens in this novel, on every device. Without it a deliberate refrain is marked for ever.
**Options** lists the ignored words for the lens, each with **Mark again**.

- For Echoes, ignoring a word ignores every word with its key. Store the word, not the key, so the
  key rules can change later.
- A new table (take the next free migration number):

  ```sql
  -- Lantern: words the writer told a prose lens to leave alone, for each novel.
  CREATE TABLE prose_ignored (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    lens       TEXT NOT NULL,
    word       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, lens, word)
  );
  ```

  `ON DELETE CASCADE` lets a backup made before this table existed be restored: its SQL deletes the
  novels without clearing this table first.
- Add it to both places `worker/backups.ts` names `grammar_words`: the backed-up tables, and the
  tables a restore clears first.
- `GET`, `POST` and `DELETE /api/projects/:id/prose-ignored`. Words are lowercased and checked with
  `isDictionaryWord`, `lens` must be one of the three, and the limits match the grammar lists.
- The dictionary's offline store (`src/grammarLists.ts`) only ever adds. This list also removes, so
  don't extend that store: ignoring and **Mark again** need a connection and say so when offline.
  A copy in `localStorage` keeps existing choices working offline.
- The connector doesn't read or change this list.

**Tests.** The adverb list and names; the Worker's real SQL for add, repeat, remove, limits and an
unknown lens; backup and restore keep the rows; ignoring *looked* under Echoes also stops *looking*
and leaves Filter words alone. Browser: ignore a word, reload, find it still unmarked, then
**Mark again**.

**README.** Add Adverbs and **Ignore**. Mark this spec shipped here and in the roadmap.

---

## Not in this spec

- **Changing the grammar checker.** Its move to the shared bar is in
  [`grammar-bar.md`](grammar-bar.md).
- **Lenses written outside Lantern,** and any way to load code at run time.
- **Whole-book results,** such as a novel's most repeated words. **Analytics → Book** is the place
  for those.
- **Languages other than English.**
