# Search everything: implementation spec

> **Status: Shipped** in [#407](https://github.com/BrendonKing32/lantern/pull/407) and
> [#409](https://github.com/BrendonKing32/lantern/pull/409). Differences: readers' feedback on a
> whole chapter is `kind: "feedback"` and passage comments are notes; **Chapters only** turns into
> **Everything** once chosen; a group ticked after searching is searched then; coming back to
> **Search** puts the writer at the result they opened; a passage rewritten since the search says so
> when opened; and the Worker's logs leave out the query string, which holds the term.

**Search** looks only in chapter text. A writer who remembers writing "the brass key" somewhere may
have put it on a scene card, in a margin note or in a character's entry. This searches all of it
from the same box.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One box, results in groups.** The **Search** view keeps its field and **Match case**. Results
   come under headings, chapters first.
2. **What is searched:**

   | Group | Fields |
   |---|---|
   | **Chapters** | The text, as now |
   | **Synopses** | Each chapter's synopsis |
   | **Scene cards** | Title, summary, point of view, characters, location, when |
   | **Notes** | Margin notes (their text and the passage quoted) and readers' feedback, open or done |
   | **Story Guide** | Name, other names and notes, for the novel's entries and its series'; relationships |
   | **Threads** | Name and note |
   | **Cuts** | Text, note and chapter title |
   | **Letters** | Name and current text |
   | **To-do** | Title and notes |

3. **Cuts are now included.** [`cuts.md`](cuts.md) left them out of **Search** because results were
   the book's text. In a labelled group of their own they can't be mistaken for it. They stay out of
   exports, review links, milestones, Claude and the connector.
4. **Same matching everywhere.** Literal words, ignoring case unless **Match case** is on, using the
   same pattern as `findBookMatches`. SQL's `LIKE` ignores case for A to Z only, so it isn't used.
5. **One result per item outside chapters.** A card that says "key" four times is one result showing
   the first, with "4 matches".
6. **Replace stays in chapters.** **Replace across the book** says "Replaces in chapters only."
7. **Chapters still work offline.** The other groups need a connection. Offline, their place says
   "Cards, notes and the Story Guide need a connection to search."
8. **Not searched:** History, milestones, AI drafts, deleted items, attachments and submissions.

## 2. API

`GET /api/projects/:id/search?q=…&case=1` answers with everything but chapter text:

```ts
export interface PlanMatch {
  kind: "synopsis" | "scene" | "note" | "feedback" | "entry" | "series_entry"
    | "relationship" | "thread" | "cut" | "letter" | "task";
  id: string;
  /** The item's name, or its chapter's title for a note, comment or cut. */
  title: string;
  /** Which field matched first, for "in its summary". */
  field: string;
  excerpt: string;
  matches: number;
  /** Where to open it, when that isn't the item itself. */
  chapter_id: string | null;
  done: boolean;
}
export interface PlanSearch { results: PlanMatch[]; more: string[] }
```

- A term is 1 to 200 characters. Each kind gives at most 100 items, and `more` names those with
  others left over.
- Put the matching and excerpts in `shared/textSearch.ts` and use it from `src/search.ts` too, so
  chapters and planning can't drift apart. `findBookMatches` gives the same results as before.
- Read a group at a time. A novel can hold 2,000 cuts of 50,000 characters, so read cuts 50 at a
  time and stop at 101 matching items. Letters are in R2: read them with `mapConcurrent`.
- Readers' feedback belongs to the person who made the link, so check `owner_email` as
  `listShareComments` does.
- Each group applies the same rules as its own list for what is deleted.
- Never log the term or what matched.

## 3. In the app

- Tick boxes under the field choose the groups, all on at first, with **Chapters only** beside them.
  The choice is kept on this device.
- Chapter results and the others load at the same time and show as each arrives. If one fails, the
  other still shows, with what went wrong in the failed one's place.
- Each heading has its count, such as "Scene cards (3)", and can be closed. Groups with nothing
  found are listed in one line at the end: "Nothing in Cuts, Letters or To-do."
- Each result is a button with the title, the excerpt with the match marked, and where it is:
  "in its summary", "resolved", "from the series".
- Opening a result goes to the item:

  | Result | Opens |
  |---|---|
  | Synopsis | **Corkboard**, at that card |
  | Scene card | **Scenes**, with the card open |
  | Note or passage comment | The chapter, with **Notes** open at it |
  | Feedback on a whole chapter | **Share**, at **Private feedback** |
  | Entry or relationship | **Story Guide**, at the entry. A series entry opens its card in the novel |
  | Thread | **Scenes**, with **By thread** on and **Threads** open |
  | Cut | The **Cuts** panel, with **Find in cuts** set to the term |
  | Letter | **Submissions**, at the letter |
  | To-do item | **To-do**, at the item |

- Leaving and coming back to **Search** in the same visit keeps the term and results, so the writer
  can go through them one at a time. A new search or closing the novel clears them.

## 4. Steps

### Step 1: Search the planning (Worker)

Section 2. Worker tests: each group and field, capitals beyond A to Z (*É*), a term with regular
expression characters, deleted items of each kind, another novel's items, someone else's feedback,
the limits, and a large set of cuts. Unit tests show that chapter search is unchanged.

### Step 2: Show it in Search

Section 3. New `e2e/search-everything.spec.ts`: find a word in each group and open each result; turn
groups off; offline; a failed request; and coming back to the results. README: extend **Search**,
and correct **Cuts** and **Letters**, which say they aren't searched.

## 5. Out of scope

- Replacing in cards, notes or entries.
- Near matches, word forms and ranking.
- Searching other novels at once. **Search series** covers chapter text.
- Searching this way through the connector. The shared code makes that possible later.
