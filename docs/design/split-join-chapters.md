# Splitting and joining chapters: implementation spec

> **Status: Shipped** — [PR #402](https://github.com/BrendonKing32/lantern/pull/402), [PR #403](https://github.com/BrendonKing32/lantern/pull/403) and [PR #404](https://github.com/BrendonKing32/lantern/pull/404) implement the three steps.
> This is the original spec; use the current code and README for shipped behavior. The page differs
> in a few places. If no answer comes, the dialog stays open and sends the same request again. If a
> chapter changed somewhere else, the dialog closes and the page loads the chapters again. The join
> dialog leaves out **Scene break between them** when either chapter is blank, and says when joining
> without a break takes the second chapter's first card out of the text.

A chapter that has grown too long is split today by making a new chapter, cutting half the text and
pasting it there. The scene cards and notes stay behind, and the cut takes the words off today's
count. **Split chapter here** and **Join to next chapter** do it in one action and bring everything
along.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **The Worker does it, under the scene-move lock.** Both actions change two chapters, their cards
   and their notes, as `moveScene` in `worker/handlers/scenes.ts` does. Take the same
   `moving_until` lock, check both versions, and give the same `423` and `409` answers.
2. **Copy first, remove last.** If anything stops halfway, the passage is in both chapters, never in
   neither. Section 3 gives the order.
3. **History first.** Every chapter whose text changes gets a copy in **History** before the change,
   and nothing changes if that copy can't be made. The copy uses the existing reason `move`, so
   pages left open across the update can still list **History**.
4. **They add 0 to daily words,** and write nothing to `writing_activity`.
5. **The chapter boundary takes the place of the break.** Splitting takes out the blank lines on
   either side of the cut, and a scene break if the cut is at one. Joining puts back a scene break
   (the book's usual one, from `usualBreak`) or only a blank line, as the writer chooses. No other
   character changes.
6. **The first chapter keeps its identity.** After a split it keeps its id, title, synopsis and
   History, and the second half is a new chapter. After a join the first chapter keeps its id, title
   and synopsis, and the second goes to **Recently deleted** with its text and History whole.
7. **No Undo button.** Joining undoes a split, and splitting undoes a join. The dialogs say what
   happens, and **History** and **Recently deleted** hold the originals.
8. **They need a connection,** and say so when offline.
9. **An AI draft stops both.** With one waiting on either chapter, say "This chapter has an AI draft
   waiting. Accept or discard it, then try again." Its edits name passages that may be about to
   move.

## 2. What goes where

| | Split | Join |
|---|---|---|
| Scene cards in the text | Follow their passage. If the cut is inside a passage, its card stays with the first part | Move to the first chapter |
| Cards not in the text | Follow the in-text card before them. Those before any stay | Move to the first chapter, after its own |
| Margin notes and readers' passage comments, resolved or not | Move if their passage is wholly after the cut. A note across the cut stays and loses its place | Move to the first chapter |
| Readers' comments on a whole chapter, and how far they read | Stay | Stay with the deleted chapter, and stay listed in **Share** |
| To-do items | Stay | Move to the first chapter |
| Cuts, chapter checks and writing activity | Stay | Stay |
| Act and revision status | The new chapter copies the first's | The first chapter's |
| Milestones | Unchanged | Unchanged |

Moved notes need new `prefix` and `suffix` text where the cut or the join changed what is beside
them. `moveScene` does this for one passage. Take that part out into a helper both can use, without
changing what a scene move does.

## 3. API

| Route | Does |
|---|---|
| `POST /api/chapters/:id/split` | `{ newId, at, title, baseVersion }` |
| `POST /api/chapters/:id/join` | `{ nextId, separator, baseVersions: { first, next } }` |

- `at` is an offset into the saved text, counted as JavaScript does. The Worker works out the
  blank lines and the break to leave out, using `splitScenes`, so the page and the Worker can't
  disagree. A cut that would leave either half with no words is a `400`.
- `separator` is `"break"` or `"blank"`. `nextId` must be the next live chapter in the book, or
  the answer is a `409`. The next chapter can be in another act.
- The page makes `newId` (a UUID). Sending the same split again after a lost answer returns the
  first result. Sending the same join again finds `nextId` deleted and the first chapter one version
  on: answer with that chapter if it holds the joined text, otherwise `409`.
- A joined chapter over 5 MB is refused.

**Split, in order:** take the lock; read and check the text; copy it to History; write the new
chapter's text to R2; in one D1 batch insert the new chapter, move the later ones down and move the
cards and notes; write the shortened first chapter; raise its version; release the lock. If the
shortened text can't be written, take the new chapter and the moves back out. If that fails too, say
"The second half is now in both chapters. Delete one copy."

**Join, in order:** take both locks; copy the first chapter to History; write the joined text; raise
the version; in one D1 batch move the cards, notes and to-do items and delete the second chapter;
release the locks. If the batch fails, put the first chapter's text back, or say the same as above.

Run `afterChapterWrite` for each changed chapter at the end, as `moveScene` does, so cards match
their passages straight away. The other device's unsaved draft of a split chapter meets the normal
version conflict.

## 4. In the app

**Split chapter here** is in **Tools**, below **Set aside**, and works at the caret. It is off with
no chapter open, while reading on a phone, and during a version conflict. It isn't in the chapter's
menu, as there is no caret there.

1. The page saves the chapter first. If that fails, nothing is split and the page says why.
2. A dialog shows the last line of the first part and the first line of the second, so the writer
   can see where the cut is. It has a **New chapter's title** field, empty, with "Untitled chapter"
   as its placeholder.
3. **Split** makes the change and opens the new chapter at its start. A status message says "Split.
   The rest is in “Untitled chapter”."

**Join to next chapter** is in the chapter's ⋯ menu in the sidebar. It is left out for the last
chapter. The page saves both chapters first. The dialog says "Join “The ferry” to “Low water”? “Low
water” goes to Recently deleted, and its text, scene cards and notes go to the end of “The ferry”.",
with **Scene break between them** ticked. If the second chapter's text starts with a heading of its
own, the dialog says that it stays in the text.

After either, load the outline, scenes and notes again, and drop both chapters' copies on this
device so an old one can't be opened.

## 5. Steps

### Step 1: Split a chapter (Worker)

The split route and the shared helper for notes. Worker tests against the real SQL: every row of the
split column in section 2; a cut inside a passage, at a break, and in `CRLF` text; the same split
sent twice; a stale version; a held lock; an AI draft; a failure at each write; and unchanged
`daily_words`. Existing scene-move tests pass unchanged.

### Step 2: Join chapters (Worker)

The join route, with the same kinds of test. Also: chapters in different acts, a chapter that isn't
next, the size limit, and restoring the second chapter afterwards. A test splits and joins again and
gets the original text back when the cut was at the usual scene break or between paragraphs.

### Step 3: Split and join from the page

Section 4. New `e2e/split-join.spec.ts`: split at the caret with a card and a note on each side;
join them again; offline; an unsaved chapter; today's words unchanged; and both dialogs by keyboard.
README: a **Split or join chapters** entry after **Reorder**.

## 6. Out of scope

- Splitting at every scene break or heading at once.
- Joining more than two chapters in one go.
- Either action through the MCP connector.
- Splitting milestones or letters.
