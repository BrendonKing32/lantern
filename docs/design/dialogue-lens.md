# Dialogue lens: implementation spec

> **Status: Shipped** — [PR #395](https://github.com/BrendonKing32/lantern/pull/395) implements the one step.
> This is the original spec; use the current code and README for shipped behavior.

A fifth [prose lens](prose-lens.md). **Dialogue** marks how speech is attributed in the open
chapter: tags other than *said* and *asked*, and long exchanges where nobody is named.

It follows the prose lens's decisions: it runs on the device with plain rules, never changes the
text, uses one lens at a time, and shows without correcting. It is **one step in one pull request**.
`npm test`, `npm run typecheck`, `npx vite build` and `e2e/prose-lens.spec.ts` must pass.
Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. What it marks

| Mark | Stop? | Bar says |
|---|---|---|
| A tag other than said or asked, on the verb | Yes | "“murmured”" |
| A run of speech with no speaker named | Yes | "8 lines of speech with no speaker named" |
| *said*, *says*, *asked*, *asks* used as a tag | No, tinted only | |

Before a stop is chosen the bar says "3 other tags, 1 run, 42 said or asked", leaving out any that
are zero. With no stops: "No other tags or long runs in this chapter."

The plain tags are tinted so the writer can see how thick they are on the page. They aren't stops
because they are usually right.

## 2. The rules

Work line by line (a line is a paragraph) with `dialogueRanges(text)` for speech and `readable` for
words. `shared/dialogue.ts` already handles curly and straight, double and single quotation marks.

**Speech verbs** are one list in `src/proseLens/dialogue.ts`, past tense and third person present:
said, asked, replied, answered, whispered, murmured, muttered, mumbled, shouted, yelled, cried,
called, screamed, shrieked, snapped, barked, growled, hissed, snarled, sighed, groaned, moaned,
laughed, chuckled, giggled, sobbed, breathed, gasped, croaked, rasped, purred, cooed, drawled,
stammered, stuttered, exclaimed, declared, announced, stated, remarked, observed, commented, noted,
added, continued, began, finished, interrupted, interjected, insisted, protested, objected, argued,
retorted, countered, admitted, confessed, conceded, agreed, promised, warned, threatened, demanded,
ordered, commanded, begged, pleaded, urged, suggested, offered, explained, repeated, echoed, mused,
wondered, teased, joked, lied, quipped.

**A verb is a tag** in either case:

1. **After speech.** The speech doesn't end in a full stop before its closing mark, and the verb is
   one of the first five words after it, before any `.`, `!`, `?`, `;` or `:`. So "“No,” said Mara"
   and "“No!” old Tom Hale growled" have tags. "“No.” She sighed." doesn't: that is an action of its
   own.
2. **Before speech.** The narration just before the opening mark ends in a comma or colon, and the
   verb is one of its last six words, in the same sentence. So "Mara whispered, “No.”" has one.

The full stop after a title or an initial before a name ("Mr. Hale", "J. Hale") doesn't end a sentence.

Take the first verb that fits after speech, and the last that fits before it. One piece of narration
between two pieces of speech gives at most one tag.

**A run** is six or more spoken paragraphs in a row with no words outside the speech. Blank lines
between them don't matter. These end a run and aren't counted in it:

- a paragraph with any narration, tag or action;
- a scene break or heading;
- a paragraph whose speech is left open at its end, since that is one person speaking for several
  paragraphs.

The run is marked from its first character to its last. Six is a first guess; keep it as a named
constant.

## 3. What changes

- `src/proseLens/dialogue.ts`, added to `LENSES` after **Adverbs**, and `"dialogue"` added to
  `Lens["id"]`. It has no options.
- `Finding["mark"]` gains `"quiet"`. In `prose-lens.css` it shares `.cm-lens-short`'s tint, which is
  the lightest and already tested for contrast in every theme.
- `Lens.tally` is given the findings as a second argument, since this lens counts three things.
  **Rhythm** ignores it.
- **Ignore** works on other tags. The word is the verb as written, so ignoring *whispered* doesn't
  ignore *whispers*.
  - Add `"dialogue"` to `IGNORING_LENSES`, and an empty list for it wherever a `ProseIgnored` is
    made (`worker/handlers/proseIgnored.ts` and `src/proseIgnored.ts`).
  - In `src/schemas.ts` give it `.default([])`, so a page that loads during a deploy still accepts
    the older answer.
  - `prose_ignored.lens` has no `CHECK`, so there is no migration.

## 4. Tests

Unit tests in `src/proseLens/dialogue.test.ts`: every example above; both quotation styles; curly
and straight marks; markdown inside a tag; a tag between two halves of a sentence; five bare lines
and six; an open speech in the middle of a run; a scene break in one; a verb inside speech ("“He
shouted at me,” she said."), which is never a tag; and speech broken off with a dash.

In `e2e/prose-lens.spec.ts`: choose the lens, step through a tag and a run, **Ignore** a verb,
reload, and **Mark again**.

A 20,000-word chapter must take no longer than the slowest lens today.

README: add **Dialogue** to **Prose lens**. When it ships, add it to the table in
[`prose-lens.md`](prose-lens.md) with a link here.

## 5. Known limits

- Speech opened with a dash, as in French or Spanish, isn't recognised as dialogue anywhere in
  Lantern.
- The lens doesn't work out who is speaking, so a name spoken inside the speech doesn't end a run.
- Adverbs on tags ("she said softly") are for the **Adverbs** lens.
