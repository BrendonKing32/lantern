# Outline starters: implementation spec

> **Status: Built.** Step 1 is [PR #419](https://github.com/BrendonKing32/lantern/pull/419) and step 2 is
> [PR #420](https://github.com/BrendonKing32/lantern/pull/420).
>
> Differences from the spec, in step 1:
>
> - Only the novel's id is worked out from `operationId`. Chapter, act and card ids are new for each
>   request, so no two requests share an R2 key. With shared keys, a second request still running
>   when the first one finished could empty or remove a chapter the author had begun.
> - The **Corkboard** shows a chapter for each act, but only lists scenes that are in the text. The
>   planned cards are in **Scenes**.
> - With **Blank** chosen, the line on what will be made is "One empty chapter."
> - Sending the same request after deleting the novel it made is refused, and trying again then makes
>   another.
> - The manual is now [`docs/user-guide.md`](../user-guide.md), not the README.
>
> And in step 2:
>
> - A passage of under 25 words, which would round to 0, is "fewer than 25 words".
> - A passage with no words, and so a chapter with no text, makes no card. **Scenes** lists one there.
> - A card with no title or no point of view leaves that part out of the summary.
> - **Leave out what happened there** also drops the old novel's title from the cards: "About 1,850
>   words." Acts keep their names, as section 3 has them copied.
> - A very long name in a summary is cut with "…" at the length its own field allows.
> - A novel whose chapters are all deleted gives one empty chapter, so there is somewhere to write.
> - The shelf knows how many chapters a novel has, but not its acts or scenes without reading it. The
>   line is "12 chapters in the same acts, with a scene card for each scene."
> - The choice isn't offered until there is a novel to copy.
> - If one chapter of the old novel can't be read, nothing is made.

A new novel opens on one empty chapter. Some writers want that. Others start by planning, and have
to make every act and card by hand first. A starter fills a new novel with empty acts, chapters and
scene cards, from a common shape or from one of the writer's own books.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Only for new novels,** chosen as one is made. **Blank** is the default and is exactly what
   happens today.
2. **It makes ordinary things.** Acts, chapters and **Planned** cards, which can be changed or
   deleted like any other. The novel doesn't remember which starter it came from.
3. **Chapters are empty.** A starter never puts words in the book. Its prompts are on the cards.
4. **Prompts are questions in our own words.** They ask what happens, and don't say what must. No
   published method is copied or named.
5. **From your own book, the shape and not the story.** Acts, how many chapters and scenes, and how
   long each was. No text, synopses, notes, entries or threads are copied.
6. **All or nothing.** The whole outline is made in one D1 batch, so there is never half of one.

## 2. The built-in starters

They are data in `shared/starters.ts`. Each act gets one empty chapter, "Chapter 1" and so on,
holding that act's cards.

**Three acts**

| Act | Cards |
|---|---|
| Beginning | **An ordinary day**: Who is this about, and what do they want before anything changes? · **Something happens**: What breaks the routine? · **No way back**: What do they decide, and why can't they undo it? |
| Middle | **New ground**: What is different here, and who do they meet? · **A win, or a loss**: What do they learn at the halfway point that changes the aim? · **It gets worse**: What does each attempt cost? · **The lowest point**: What do they lose or give up? |
| End | **One more try**: What do they know now that they didn't before? · **The reckoning**: What do they face, and what do they choose? · **Afterwards**: What is an ordinary day now? |

**A journey**

| Act | Cards |
|---|---|
| Leaving | **Home**: What is missing here? · **The call**: Who or what asks them to go? · **Doubt**: Why do they hesitate? · **Setting out**: What do they leave behind? |
| Away | **Friends and enemies**: Who can be trusted? · **The hardest place**: What do they most fear finding? · **What they find**: What was it worth? |
| Returning | **The road back**: What follows them? · **The last test**: What have they become? · **Home again**: What do they bring, and who notices? |

**A mystery**

| Act | Cards |
|---|---|
| The question | **Before**: What does everyone believe is true? · **The crime, or the absence**: What is wrong, and who finds it? · **Taking it on**: Why does this person look into it? |
| The search | **First answers**: Who had a reason? · **A false trail**: What looks true and isn't? · **A second blow**: What makes it urgent? · **The missed detail**: What was in plain sight? |
| The answer | **Putting it together**: What changes when the pieces are moved? · **Face to face**: How is it proved, and at what risk? · **What it leaves**: Who is worse off for knowing? |

## 3. From one of your novels

- Its acts, with their titles and order.
- A chapter for each live chapter, titled "Chapter 1" and on. If the old chapter had a title of its
  own, the new one doesn't take it.
- A card for each scene break passage, found with `splitScenes` as **Scenes** does, titled "Scene 1"
  and on within its chapter. Its summary says how long the old one was and what its card said: "In
  The Salt Road: The ferry, about 1,850 words, Mara's point of view." Without a card: "In The Salt
  Road: about 1,850 words." Lengths are rounded to the nearest 50.
- Planned cards that never reached the text aren't copied.
- **Leave out what happened there** drops the title and point of view, so the summary is only the
  length.
- Limits: 500 chapters and 2,000 cards. Over that: "That novel is too long to copy the shape of."

Archived novels can be chosen. Deleted ones can't.

## 4. API

`POST /api/projects` takes an optional `starter`:

```ts
type Starter =
  | { kind: "built-in"; id: "three-acts" | "journey" | "mystery" }
  | { kind: "novel"; projectId: string; lengthsOnly?: boolean };
```

Without one, the request and the result are as now. The page sends `operationId` (a UUID) with a
starter, and the Worker makes the new ids from it as `imports.ts` does (move `derivedId` somewhere
both can use). A retry after a lost answer then finds the same novel.

Write the empty chapter texts to R2 first, then insert every row in one D1 batch, with the cards and
chapters passed as JSON through `json_each`, so a long book doesn't need a statement each. If the
batch fails, remove the R2 objects. Cards have `in_text = 0` and the status `planned`.

The shared list and copying code go in `shared/starters.ts`, which has no Worker or page code in it.

## 5. In the app

The new novel form on the shelf gets **Start with**: **Blank**, **Three acts**, **A journey**, **A
mystery**, and **The shape of one of my novels…**, which adds a list of novels and the tick box.
Under it is one line on what will be made: "3 acts, 3 chapters and 10 scene cards."

A novel made from a starter opens on the **Corkboard**, where the acts and cards are. A blank one
opens as now. If it can't be made, the form stays as it was filled in, with what went wrong.

Starting from a shape needs a connection, as making a novel does.

## 6. Steps

### Step 1: Built-in starters

Sections 2, 4 and 5 without the novel option. Worker tests: a blank request unchanged, each starter,
the same request twice, an unknown id, and a failed batch leaving nothing. New
`e2e/outline-starters.spec.ts`: make one, see it on the **Corkboard** and in **Scenes**, and write
in the first chapter. README: a **Start with an outline** entry after **Quick capture**.

### Step 2: The shape of your own novel

Section 3. Worker tests: acts, chapters with no act, passages with and without cards, lengths only,
the limits, a deleted novel, and no text from the old book anywhere in the new one's chapters.
Extend the browser test and the README.

## 7. Out of scope

- Adding a starter to a novel that already exists.
- Saving, editing or sharing starters. A novel kept for its shape does this.
- Story Guide templates.
- Setting a target length from the old book.
- Claude filling the cards in.
