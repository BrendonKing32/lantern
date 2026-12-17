# Import a manuscript: implementation spec

> **Status: Shipped** — Phase 3, item 1; [PR #143](https://github.com/BrendonKing32/lantern/pull/143).
> This is the original build spec; its numbered steps and descriptions
> of the former behavior are historical. Use the current code and README for shipped behavior.

Phase 3, item 1 (see [`docs/roadmap.md`](../roadmap.md)). Today a writer with a book in progress
has to paste it into Lantern one chapter at a time. This item lets them bring the whole manuscript
in at once:

1. **Read the file on the device:** Word (.docx), Markdown (.md), a Markdown .zip (the shape
   Lantern exports), or plain text (.txt), turned into a list of chapters, optionally grouped into
   acts.
2. **Preview and adjust:** the writer sees the chapters Lantern found and fixes the split before
   anything is saved.
3. **Save it in one step:** into a new novel, or added to the end of an existing one. An import
   either lands whole or not at all.
4. **Word comments become margin notes** (last, and optional): an editor's comments in a .docx
   arrive as notes on the passages they were attached to.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

---

## 1. Decisions (fixed; do not revisit)

1. **Files are read in the browser, never uploaded.** Parsing runs on the device. The Worker only
   ever receives the finished chapters as text. `.docx` is a zip of XML: read it with `fflate`
   (already a dependency) and the browser's `DOMParser`. Add no new dependency.
2. **The author's words arrive exactly as written.** Import converts formatting to markdown
   (italic, bold, scene breaks, headings that become chapter titles) and nothing else. It never
   rewrites, trims inside paragraphs, "smartens" quotes or fixes spelling.
3. **Text that would read as markdown is escaped.** A literal `*`, `_`, `[`, `]` or `\` in a Word
   or plain-text paragraph, and a line that would otherwise start a heading, quote or list, gets a
   backslash, so it shows exactly as the author typed it. Markdown files are taken as they are,
   because they are already markdown.
4. **Scene breaks become `***`.** In Word and plain text, a paragraph that is only break
   characters (`*`, `#`, `~`, `-`, `•`, `◆`, spaces, in any mix, such as `* * *` or `#`) becomes
   `***`. A Word page break inside a chapter becomes a scene break. Markdown files keep their own
   breaks, since `***`, `---` and `#` are already recognised.
5. **Nothing is saved until the writer confirms the preview.** The preview is the only place the
   split can be changed. After import, chapters are ordinary chapters.
6. **An import is all or nothing, and safe to retry.** The client gives each import an id. The
   Worker writes chapter text to R2 under ids derived from it, then creates the novel, acts and
   chapters in one D1 batch. A failed import leaves nothing visible. Retrying the same import
   returns the first result instead of importing twice.
7. **Imported words aren't writing.** They add nothing to daily words, the streak, revision counts
   or writing analytics. A new chapter has no History until it is first edited.
8. **No scene cards are created.** Scene breaks are in the text. The writer links cards to
   passages in **Scenes** as usual.
9. **Limits:** at most 500 chapters and 20 MB of text per import, and the existing 5 MB per
   chapter. The preview says what's over a limit before **Import** can be pressed.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Import plan** | What the parser produces and the preview edits: a title, chapters with titles and markdown text, optional acts, and warnings. |
| **Split rule** | How the parser decides where chapters start: heading level, "Chapter …" lines, or page breaks. |
| **Front matter** | Title page, copyright, dedication and contents at the start of a file. The preview offers to leave them out. |
| **Warning** | Something in the file that doesn't come across, such as an image, a table or a footnote, listed in the preview with where it was. |

## 3. Migrations

| Step | File |
|---|---|
| 3 | `0025_imports.sql` |

Steps 1 and 2 need no migration. Each migration starts with a one-line comment saying why it
exists. Every new table goes in `TABLES` in `worker/backups.ts`, with its `DELETE` placed before
the tables it references.

---

## 4. Step 1: read Markdown and plain text into an import plan

The parser and the plan, with no UI yet. Pure functions with tests.

### 4.1 The plan (`src/import/plan.ts`)

```ts
export interface ImportChapter { title: string; content: string }   // content is markdown
export interface ImportAct { title: string; chapters: ImportChapter[] }
export interface ImportWarning { kind: "image" | "table" | "footnote" | "comment" | "tracked-change" | "field" | "unknown"; where: string; count: number }
export interface ImportPlan {
  title: string;               // from the file's metadata, its first Title paragraph, or its name
  acts: ImportAct[];           // a book without parts is one act with an empty title
  frontMatter: ImportChapter[]; // detected title page, copyright, contents, dedication
  warnings: ImportWarning[];
}
export type SplitRule = { kind: "heading"; level: 1 | 2 | 3 } | { kind: "chapter-lines" } | { kind: "page-breaks" } | { kind: "none" };
```

`plan.ts` also has the operations the preview uses, each returning a new plan: `mergeWithPrevious`,
`splitAt(chapter, offset)`, `rename`, `moveFrontMatter` (in either direction) and `planStats`
(chapter count, words with `countWords`, bytes, and which limits are exceeded).

### 4.2 Splitting (`src/import/split.ts`)

The parsers first produce a flat list of **blocks**: `{ kind: "heading", level, text }`,
`{ kind: "paragraph", markdown }`, `{ kind: "break" }` (scene) and `{ kind: "page" }`. `splitBlocks(blocks, rule)` turns them into acts and chapters:

- **heading N:** a heading of level N starts a chapter, and its text is the chapter's title. If
  headings one level above N also occur, they start acts.
- **chapter-lines:** a short paragraph (at most 60 characters) matching
  `^(chapter|part|book|prologue|epilogue|interlude)\b` or a bare number (`12`, `XII`) starts a
  chapter. "Part" and "Book" lines start acts.
- **page-breaks:** each page break starts a chapter, titled by its first line if that line is
  short, else "Chapter N".
- **none:** one chapter.
- Text before the first chapter start is front matter.
- **Choosing the default:** the first rule, in the order above (heading 1, heading 2, heading 3,
  chapter-lines, page-breaks), that gives at least two chapters. If none does, use "none".
- Front matter is suggested, never forced: a block before the first chapter whose text matches
  title page, copyright, dedication, contents or acknowledgements patterns, or that is under 60
  words, is listed under **Front matter**. The preview shows it, left out by default.

### 4.3 Markdown and text (`src/import/markdown.ts`, `src/import/text.ts`)

- **.md:** `#`, `##` and `###` lines are headings. Everything else is kept byte for byte inside its
  chapter, including the author's own scene breaks and `[[links]]`. CRLF becomes LF.
- **Lantern's Markdown .zip:** use the files under `chapters/` in name order, and folders as acts,
  as written by `markdownZip` in `src/export/index.ts`. Each file is one chapter, titled by its
  filename without the number. The whole-book file is ignored. The plan's title comes from the
  folder name. Any other .zip of `.md` files: one chapter per file, in name order.
- **.txt:** paragraphs are separated by blank lines, or by single newlines when the file has no
  blank lines. Apply decisions 3 and 4. Headings come only from chapter-lines.

### 4.4 Tests

- Each split rule on a small book, including acts from two heading levels.
- The default rule picks the first rule with two or more chapters.
- Front matter is detected but kept in the plan.
- Escaping: `2 * 3`, `_init_`, `[[not a link]]` and `# not a heading` in .txt come through
  unchanged when rendered by `marked`.
- Scene break lines (`* * *`, `#`, `~~~`, `◆`) become `***` in .txt, and are left alone in .md.
- Round trip: `markdownZip` output for a book with acts imports to the same acts, titles and
  chapter text.
- `mergeWithPrevious`, `splitAt` and `rename` keep every character of the text.
- `planStats` flags 501 chapters, a 5 MB chapter and 20 MB in total.

---

## 5. Step 2: read Word files

### 5.1 Reading .docx (`src/import/docx.ts`)

Unzip with `fflate`, then parse `word/document.xml`, `word/styles.xml` and `docProps/core.xml`
with `DOMParser`.

- **Headings:** a paragraph whose style (or style it is based on) is `Title`, `Heading1` to
  `Heading3`, or whose outline level is 0 to 2. `Title` is the book's title, not a chapter.
- **Runs:** italic (`w:i`) becomes `*…*`, bold (`w:b`) `**…**`, both `***…***`. Merge adjacent
  runs with the same formatting first, so `*one* *two*` doesn't appear where the author wrote
  "one two" in italics. Formatting markers never sit inside whitespace: `* word*` becomes ` *word*`.
- **Breaks:** `w:br w:type="page"` and `w:pageBreakBefore` are page blocks, and so is a section
  break. `w:br` without a type is a line break inside a paragraph, written as a markdown hard break
  (two spaces then a newline). `w:tab` is a tab character.
- **Tracked changes:** take insertions (`w:ins`), drop deletions (`w:del`), as Word shows the final
  text. Add a `tracked-change` warning with the count.
- **Fields** (page numbers, contents): keep the displayed result. Contents fields are front matter.
- **Not imported, with a warning saying where:** images and drawings, tables (cell text comes
  through as paragraphs), footnotes and endnotes (their reference mark is dropped and the note
  text is listed in the warning so nothing is lost silently), text boxes, and comments until
  step 4.
- **Title:** `dc:title` from `core.xml`, else the `Title` paragraph, else the file name.
- Apply decisions 3 and 4 to all paragraph text.

### 5.2 Tests

Build small .docx files in the test with `fflate` (a minimal `[Content_Types].xml`,
`document.xml` and `styles.xml`). Don't commit binary fixtures.

- Headings by style, by based-on style and by outline level.
- Italic and bold merging across runs, and markers never inside whitespace.
- Page breaks and section breaks as page blocks, plain `w:br` as a hard break.
- Tracked insertions kept, deletions dropped, with a warning.
- Images, tables and footnotes produce warnings with counts, and footnote text appears in the
  warning.
- A scene break paragraph (`* * *`, centred) becomes `***`.
- A Word file saved by Google Docs and one saved by LibreOffice (their XML differs in namespaces
  and run properties) both parse.

---

## 6. Step 3: preview and import

### 6.1 Data (`0025_imports.sql`)

```sql
-- Remember each import so a retried request returns its first result instead of importing twice.
CREATE TABLE imports (
  id          TEXT PRIMARY KEY,           -- the client's import id
  project_id  TEXT NOT NULL REFERENCES projects(id),
  input_hash  TEXT NOT NULL,              -- SHA-256 of the request body
  chapters    INTEGER NOT NULL,
  words       INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);
```

### 6.2 API (`worker/handlers/imports.ts`)

`POST /api/imports` with
`{ importId, projectId?, title?, acts: [{ title, chapters: [{ title, content }] }] }`.

- `importId` is a UUID. Without `projectId`, the import creates a new novel called `title`.
  With `projectId`, the chapters go after the novel's last chapter.
- Check the limits from decision 9 and each title (as `cleanTitle`). Return 413 "This
  manuscript is larger than Lantern can import at once (20 MB of text or 500 chapters). Split it
  into two files and import each into the same novel." when the request is over them.
- **Idempotent:** if `imports` has `importId` with the same `input_hash`, return its result with
  200. With a different hash, return 409 "This import has already been used for different
  chapters. Start the import again."
- **Write text first:** chapter ids are `uuidv5(importId, index)` (or SHA-256 of
  `importId:index` formatted as a UUID), so a retry overwrites the same R2 keys. Put each
  chapter's text with `chapterPut(…, version 0)`.
- **Then one D1 batch:** the new project (if any), new acts for any act with a title, every
  chapter row with its position, act, `word_count` from `countWords`, version 0, and the
  `imports` row. Appending to a novel continues positions after its last chapter. Untitled acts
  put their chapters in the novel's last act, as `insertChapter` does.
- If the batch fails, delete the R2 objects just written (best effort) and return 500
  "The import didn't finish, so nothing was added. Try again." Orphaned R2 objects from a crash
  are harmless: retrying overwrites them, and nothing refers to them otherwise.
- No `daily_words`, `writing_activity` or History rows (decision 7).
- Returns `{ projectId, chapters: number, words: number }`, 201.

### 6.3 Import dialog (`src/components/ImportDialog.tsx`)

- **Shelf:** **Import a manuscript** beside **New novel**. **Novel:** **More → Import chapters**,
  which appends to the open novel. Both need a connection and say so when offline.
- **Choose a file:** a file picker for `.docx, .md, .markdown, .txt, .zip`, or drop a file on the
  dialog. Parse it on the device and show the preview. Files that can't be read say why: "This
  looks like an older Word file (.doc). Open it in Word and save it as .docx, then import that."
- **Preview:**
  - The novel's title (new novel only) and a **Chapters start at** choice listing the split rules
    that give at least one chapter, with how many chapters each gives.
  - The list of acts and chapters: title (editable), word count and the first line of text. Each
    chapter has **Merge with previous** and **Split here** (which opens the chapter's text and
    splits at the clicked paragraph). An act title can be renamed or cleared.
  - **Front matter**, collapsed, left out by default, each piece with **Import as a chapter**.
  - **Warnings**, grouped by kind with counts, each with where it was ("Chapter 4: 2 images").
  - Totals and any limit exceeded. **Import** is disabled while over a limit.
- **Import** sends the plan with a new `importId`. While it runs: "Importing 42 chapters…". On a
  network failure, **Try again** resends the same request with the same `importId`. On success,
  open the novel at its first imported chapter.

### 6.4 README

Add **Import** to **Using it**: what files are read, that nothing leaves the device until you
press **Import**, what doesn't come across, and that imported words don't count toward goals.

### 6.5 Tests

- The API imports a new novel with acts and chapters, sets word counts, and adds no daily words,
  writing activity or History.
- Appending puts chapters after the last chapter, into a new act or the last act.
- A retry with the same `importId` and body returns the first result and creates nothing more. A
  different body with the same id returns 409.
- A failed D1 batch leaves no project, chapters or `imports` row, and removes the R2 objects it
  wrote.
- 413 for 501 chapters, for 20 MB plus one byte, and for a 5 MB chapter.
- Backups include `imports`.
- Dialog: choosing a split rule rebuilds the plan, merging and splitting keep the text, and front
  matter left out isn't sent.

---

## 7. Step 4: Word comments become margin notes

### 7.1 Reading comments

From `word/comments.xml` and the `w:commentRangeStart` / `w:commentRangeEnd` markers in
`document.xml`, record each comment's author, text and the character range it covers in the
chapter's markdown. A comment with no range covers the paragraph holding its reference.
Replies (`commentsExtended.xml`) are joined under their parent as "Author: reply" lines.

### 7.2 Import

- The plan gains `notes: { chapterIndex, quote, prefix, suffix, body }[]`. Build anchors with
  `makeAnchor` on the chapter's final markdown, after merges and splits in the preview, so offsets
  match what is saved. The body is "‹Author›: ‹comment›".
- The preview shows **Word comments: 12, imported as margin notes**, with a checkbox (on by
  default) to leave them out.
- `POST /api/imports` accepts `notes` and inserts them in the same D1 batch as margin notes with
  author `writer`. They appear in **Notes** like any note. The `comment` warning goes away.

### 7.3 Tests

- A comment over a phrase becomes a note anchored to that phrase. One with no range anchors to
  its paragraph. Replies are joined.
- Anchors still resolve after the preview merges or splits the chapter that holds them.
- Notes are inserted in the same batch, so a failed import leaves no notes.

---

## 8. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Read Markdown and plain text into an import plan | `main` |
| 2 | Read Word files | 1 |
| 3 | Preview and import | 1 (works with step 2 when it has merged) |
| 4 | Word comments become margin notes | 2 and 3 |

Steps 2 and 3 can run in parallel once step 1 has merged. Each PR body names its step and ends
with `Fixes #<issue>`.
