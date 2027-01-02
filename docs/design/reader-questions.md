# Questions for readers: implementation spec

> **Status: Built.** Step 1 is [PR #421](https://github.com/BrendonKing32/lantern/pull/421), step 2 is
> [PR #422](https://github.com/BrendonKing32/lantern/pull/422) and step 3 is
> [PR #423](https://github.com/BrendonKing32/lantern/pull/423).
>
> Differences from the spec, in step 1:
>
> - A third table, `share_answer_writes`, notes when a link was sent an answer, without the question
>   or the reader, for an hour. A changed answer stays one row, so counting rows couldn't count it again.
> - Each question in the author's list has `asked`, which is false when the link doesn't show its
>   chapter. Those come last, after the end of the book.
> - **Copy questions from…** skips a question only if the same words are already asked at the same
>   place, so "Did this drag?" can be copied for every chapter. It copies all or none at the limit of
>   20, answers with the whole list, and keeps a question whose chapter the link doesn't show.
> - Changing an answer's words clears **Mark done**, as nobody has dealt with the new ones.
> - On a revoked link, questions can't be added, edited or moved (`409`). They can still be removed,
>   and answers marked done or deleted, as comments can.
> - A milestone link takes answers about a chapter deleted since, though it refuses comments there:
>   the reader was shown the question, and the answer belongs to it rather than to the chapter.
> - Joining moves questions, and splitting moves them to the second half, where the text they follow
>   now ends. A milestone link's stay where they are, because its copy still has the old chapters.
>
> And in step 2:
>
> - `answer_key` is sent in the request's body, never in an address, because request logs keep those.
> - A reader's page sends the question's words as it showed them. A first answer to words that have
>   changed since is refused (`409`, `reworded`). The answer doesn't say what the new words are, as the
>   question may have moved to a later chapter: the page opens its own chapter again to find them.
> - The privacy line also says that the author can tell which answers came from the same reader, which
>   **By reader** shows, and that the browser keeps a copy.
> - `GET /api/projects/:id/shares/revoked` lists the author's own revoked links with answers. For
>   reading only means no **Mark done** or **Delete** there, though the API still allows both.
> - An answered question has **Move** in place of **Edit**, beside "Answered, so its words can't change".
> - **By reader** uses the last name a reader gave, and numbers readers with the same name or none:
>   "No name (2)". A changed answer's date is when it was changed.
> - **Copy questions from…** offers links with questions, and revoked links that have answers.
> - The manual is now [`docs/user-guide.md`](../user-guide.md), not the README.
>
> And in step 3:
>
> - **Revision pass** includes answers from revoked links, and answers to questions their link no longer
>   shows, as it is the only screen where those can be marked done. Like comments, answers about a
>   deleted chapter are left out.
> - Answers about the end of the book come after the last chapter, under **The end of the book**, with
>   no **Open chapter**.
> - A changed answer shows and sorts by the date it changed in **Revision pass**. The connector keeps it
>   in its first place, so that paging skips nothing, and gives both dates.
> - In the connector an answer's `id` is null, as it has none without the reader's key. With
>   `chapter_id`, answers about the end of the book are left out.

A review link gives a reader the book and an empty comment box. Writers usually have particular
questions: "Where did you guess the ending?", "Did you believe Tom in this chapter?" This lets a
link ask them at the right point, and shows everyone's answers together.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Questions belong to a link.** Different readers can be asked different things. **Copy questions
   from…** brings them from another link of the same novel.
2. **Each is asked after a chapter,** or at the end of the book. The reader sees it below that
   chapter's text.
3. **No spoilers.** A question can give the story away, so the page only receives those for the
   chapter it has opened. Opening the book doesn't send the rest.
4. **Answering is optional,** and nothing stops a reader who doesn't. Answers are plain text.
5. **Private, as comments are.** A reader never sees another's answers, or the author's note of who
   has answered.
6. **An answer can be changed** from the same browser while the link works.
7. **A question's words are fixed once someone has answered it,** or the answers would be to a
   different question. It can still be moved, or removed with its answers after a confirmation.
8. **Answers aren't tied to reading progress.** That is recorded as "Reader 2", and an answer may
   have a name on it. Joining the two would identify the reader.
9. **Limits:** 20 questions a link, 300 characters a question, 2,000 characters an answer.

## 2. Storage

Take the next free migration number.

```sql
-- Questions a review link asks its readers, and what they answered.
CREATE TABLE share_questions (
  id         TEXT PRIMARY KEY,
  share_id   TEXT NOT NULL REFERENCES project_shares(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,  -- NULL: the end of the book
  body       TEXT NOT NULL,
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_share_questions_share ON share_questions(share_id, position);

CREATE TABLE share_answers (
  question_id  TEXT NOT NULL REFERENCES share_questions(id) ON DELETE CASCADE,
  answer_key   TEXT NOT NULL,             -- random, made by the reader's browser for answers only
  display_name TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL,
  resolved_at  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (question_id, answer_key)
);
```

- Add both to `TABLES` in `worker/backups.ts` after `project_shares` and `chapters`, and to the
  `DELETE` list before them.
- **Download everything** leaves out review links, so it leaves these out too.
- Revoking a link keeps its questions and answers for the author, as it keeps comments.

## 3. API

For the author, checked with `ownedShare`:

| Route | Does |
|---|---|
| `GET /api/shares/:id/questions` | The questions in order, each with its answers |
| `POST /api/shares/:id/questions` | `{ chapterId, body }` |
| `POST /api/shares/:id/questions/copy` | `{ fromShareId }`. Skips those already there word for word |
| `PATCH /api/share-questions/:id` | `{ body?, chapterId? }`. `409` for `body` once answered |
| `DELETE /api/share-questions/:id` | With its answers |
| `PATCH /api/share-questions/:id/answers` | `{ key, answer, resolved }`. `409` (`changed`) if `answer`, the words on screen, is no longer what the reader says |
| `DELETE /api/share-questions/:id/answers` | `{ key, answer }`. One answer, with the same `409` |
| `GET /api/projects/:id/shares/revoked` | Their revoked links that have answers |

For the reader:

- `GET /api/share/:token/chapters/:chapterId` gains `questions: { id, body }[]`. The last chapter
  also gives those for the end of the book. A question whose chapter this link doesn't have is never
  sent, and the author's list says so.
- `PUT /api/share/:token/questions/:id/answer` takes `{ key, question, displayName, body }`. The same
  `key` replaces the earlier answer. `question` is its words as the page showed them: `409` for a
  first answer if they have changed. Answers count toward the link's limit of 50 comments an hour, in the
  same check, and a changed answer counts again.
- The answer says only `{ ok: true }`. The page keeps the reader's own answers in its local storage
  to show them again, by token and question.
- Each write checks the link is still active in the same statement. Never log an answer or a name.

If chapters are split or joined ([`split-join-chapters.md`](split-join-chapters.md)), questions on
the second chapter of a join move to the first. Whichever of the two ships second does this.

## 4. In the app

**Share.** Each link gets **Questions**, beside **Reading**, with a count.

- Add one with its words and a chapter list, which starts on **The end of the book**. They are in
  reading order, and can be moved to another chapter, edited or removed. Editing gives way to
  "Answered, so its words can't change" once it has an answer.
- Under each question are its answers side by side, one card each: the name or "No name", the date,
  the text, **Mark done** and **Delete**. On a phone they are one below another.
- **By reader** groups the same answers by reader instead, so one person's view reads through.
  Answers with the same `answer_key` are one reader.
- "No answers yet" where there are none. A revoked link that has answers stays listed under
  **Revoked links with answers**, for reading only.

**The reader's page.** Below the chapter's text, before **I stopped here**: a heading, "The author
asks", each question with a box, one optional name for all of them, and **Send answer** on each.
After sending: "Sent to the author. You can change it here." The page keeps what was typed but not
sent while the reader moves between chapters. The privacy line says that answers go only to the
author with the name given, and aren't joined to reading progress.

**Revision pass** and the connector's `list_reader_feedback` include open answers as reader
feedback, with the question before the answer.

## 5. Steps

### Step 1: Keep questions and answers (Worker)

Sections 2 and 3. Worker tests: someone else's link, a revoked link, a milestone link, a chapter not
in it, a question about a later chapter never being sent, changing an answer, the shared hourly
limit, the wording lock, an older backup, and copying.

### Step 2: Ask and answer

Section 4 except **Revision pass** and the connector. New `e2e/reader-questions.spec.ts`: write
questions, answer as two readers, change an answer, see them side by side and by reader, at phone
width and by keyboard. README: extend **Review links**.

### Step 3: Answers in Revision pass and the connector

README: extend **Revision pass** and the connector's section. Update [`mcp-tools.md`](mcp-tools.md).

## 6. Out of scope

- Ratings, tick boxes and other kinds of question.
- Totals or charts of answers.
- Telling the author by email when an answer arrives.
- Making a reader answer before the next chapter.
- A set of questions kept apart from any link. **Copy questions from…** covers it.
