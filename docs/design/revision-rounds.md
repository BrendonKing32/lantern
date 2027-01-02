# Revision rounds: implementation spec

> **Status: Built.** Step 1 is [PR #432](https://github.com/BrendonKing32/lantern/pull/432) and step 2 is
> [PR #443](https://github.com/BrendonKing32/lantern/pull/443). Where they differ from this spec:
>
> - The API can change a round's aim, note and percentage, but the spec names no button for it, so
>   there isn't one.
> - **Finish** saves unsaved writing first, so the length it keeps is right.
> - An earlier round counts the ticked chapters that are still in the book. How many chapters the book
>   had then isn't kept, so it doesn't say "of 32".
> - An earlier round with a percentage also says the length it was cutting to.
> - An open round whose milestone has been deleted says so too.

**Revision pass** gathers what is waiting to be fixed. It doesn't know what you're doing this month:
reading only for dialogue, or cutting a tenth. A **round** is one pass through the book with one aim,
with its chapters ticked off and a record of what it changed.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One round at a time.** That is what makes it a round. Finished ones are kept in a list.
2. **Starting a round saves a milestone.** That is the copy the round is compared with, so there's
   nothing new to store and the writer can go back to it. It counts as any other milestone does.
3. **A tick means "done in this round",** and is apart from **Drafting**, **Revising** and **Done**,
   which say where the chapter is overall. Neither changes the other.
4. **An aim is words.** The one aim Lantern can measure is length, so a round can also have a
   percentage to cut.
5. **It lives in Revision pass,** above the items. There's no new view.
6. **No praise and no deadline.** It says how far you've got.

## 2. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: passes through a novel with one aim, each compared with the milestone saved when it began.
CREATE TABLE revision_rounds (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  cut_percent  INTEGER,                       -- NULL when the aim isn't length
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  start_words  INTEGER NOT NULL,
  end_words    INTEGER,
  started_at   TEXT NOT NULL,
  finished_at  TEXT
);
CREATE UNIQUE INDEX idx_revision_rounds_open ON revision_rounds(project_id) WHERE finished_at IS NULL;

CREATE TABLE revision_round_chapters (
  round_id   TEXT NOT NULL REFERENCES revision_rounds(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  done_at    TEXT NOT NULL,
  PRIMARY KEY (round_id, chapter_id)
);
```

| Route | Does |
|---|---|
| `GET /api/projects/:id/rounds` | All of them, newest first, each with its ticked chapter ids |
| `POST /api/projects/:id/rounds` | `{ id, name, note?, cutPercent?, milestoneId }`. `409` if one is open |
| `PATCH /api/rounds/:id` | `{ name?, note?, cutPercent?, finished? }` |
| `PUT /api/rounds/:id/chapters/:chapterId` | `{ done }` |
| `DELETE /api/rounds/:id` | The round and its ticks. The milestone stays |

- The page saves the milestone with the route milestones use, named after the round, then sends its id.
  The page makes the round's `id`, so trying again finds the round rather than making a second.
- If the round can't be made, the milestone stays, and the page says so and tries again with it.
- **Joining** chapters keeps the first's tick only if both had one. **Splitting** gives the second
  half the first's tick. This is for the open round only, and the undo in each handler puts it back.
- Reopening a round is refused while another is open.
- Both tables come after `milestones` in `TABLES`. Rounds aren't in the ZIP, which has no milestones
  to compare with.

## 3. In the app

**With no round open:** "Going through the book with one thing in mind? **Start a round**". The form
has **Aim** ("Dialogue only"), a note, and **Cut the book by … %** from 1 to 50. It says "This saves a
milestone first, so you can see what the round changes." Unsaved writing is saved first, as for any
milestone.

**With one open,** at the top of **Revision pass**:

- The aim and note, and "9 of 32 chapters done".
- With a percentage: "112,400 words when you began, 109,050 now. 2,270 to go to 106,780."
- Every chapter in order, each with a tick box and how its length has changed since the round began.
  Its title opens it. **Next chapter** opens the first without a tick.
- **What's changed** opens the milestone comparison that **Milestones** has.
- **Finish** asks only if chapters are left: "23 chapters aren't ticked. Finish anyway?"

**In Write:** **Tools → Done in this round** ticks the open chapter, and is there only during a round.
The chapter list shows a small tick, with words for a screen reader, and only during a round.

**Earlier rounds** is a folded list: aim, dates, chapters done, and the words before and after, with
**What changed**, which compares its milestone with the text now and says so. If the milestone has been
deleted, that is said in its place. **Reopen** and **Delete** are there too.

New chapters join an open round without a tick. Everything needs a connection but reading the page's
last copy.

## 4. Steps

### Step 1: Start, tick and finish

Everything above but the percentage, **What's changed** and **Earlier rounds**. Worker tests: two
starts at once, a retry, a milestone of another novel, splitting and joining with their failures, and
an older backup. New `e2e/revision-rounds.spec.ts`. Guide: **Revision pass**.

### Step 2: Measure it

The rest. Tests: a deleted milestone, chapters added and deleted since, and a percentage met and
passed. Extend the browser test, with a phone width, and the guide.

## 5. Out of scope

- Ready-made rounds, or an order to do them in.
- Turning on a lens or a filter for the round's aim.
- Aims other than length that Lantern measures.
- Comparing two finished rounds with each other. Milestones would need comparing with each other first.
- Rounds through the connector.
