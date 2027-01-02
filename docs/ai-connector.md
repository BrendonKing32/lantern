# Connect an AI client

Lantern can let an AI assistant you already use read your novel and, if you allow it, suggest
changes. It does this through a remote MCP connector at `https://lantern.bkbuilds.dev/mcp`. MCP is
a standard way for AI apps to work with other tools; in this guide, your AI app is called the
client.

Use Claude, ChatGPT, Gemini, Gemini CLI, Grok CLI, Copilot in VS Code, or another client that
supports **Streamable HTTP** and **OAuth**. The client reads your real manuscript; Lantern doesn't
choose its model. Availability depends on your client's plan and settings.

To set it up, see [MCP setup](mcp-setup.md).

Connector calls use your AI client's plan or billing, not Lantern's Anthropic API key or its
[spending limits](ai-setup.md). The built-in **Claude** panel and **Continuity check** still use
Anthropic; this connector doesn't change them.

When you connect, you choose what it may do: [read only](#read-only), or
[read and edit](#read-and-edit).

## How AI edits are kept safe

- **AI writing stays separate from yours.** A client never changes a chapter's text directly. Its
  edits, additions and the opening text of chapters it adds collect in an **AI draft** of that
  chapter, kept beside the chapter until you decide. Until you accept it, your chapter, word
  counts, search and export show only your own text.
- **You review, then accept or discard.** When a chapter you open has a draft waiting, a notice
  above the title says so. **Review draft** opens it beside the chapter: **Original AI changes**
  shows the lines the client added, removed and changed, with a couple of unchanged lines around
  each for context; in a changed line the replaced words are struck through and the new words
  highlighted. **Read draft** shows the whole text. **Accept draft** puts it in the chapter;
  **Discard draft** throws it away and leaves the chapter as it is. Both need a connection.
- **Accepting can be undone.** The chapter's text goes into its History first, marked **Before AI
  changes**; if that copy can't be kept, nothing is changed. Restore it from History to undo.
  Unsaved writing is saved before the draft goes in. If the chapter changed after the AI draft
  began, **Original AI changes** stays the same, even after reopening the chapter. **Changes that
  fit now** shows what accepting will apply to your current text. Edits that no longer fit are
  listed, not forced. Your newer writing stays in the chapter. For older drafts, the original
  comparison is available only if Lantern can find the chapter text from when the draft began.
- **Scene moves:** clients can't move a scene while either chapter has a draft waiting. Accept or
  discard the draft first. You can still move scenes yourself.
- **Nothing changes unseen.** Every edit names the version the client read: the chapter's, or the
  draft's once there is one. If that has changed since, the edit is refused and the client reads
  it again. If a client edits the draft while you're reviewing it, accepting is refused until
  you've looked again. Two edits made at once can't overwrite each other: one lands and the other
  is refused. A draft change is stored whole before it counts, so a read or an accept never sees
  half of one, and a change that fails leaves the draft as it was.
- **Small, exact changes.** Clients replace passages they quote exactly, and each must appear
  exactly once, so an edit can't land in the wrong place.
- **Your streak is yours.** AI words don't count toward your daily words, even once you accept
  them.
- **An open chapter notices a new draft** within about 30 seconds, or at once when you come back
  to the window.
- Story guide, scene, chapter-detail, chapter-order and act changes follow the same rules as edits
  in the app.
- **See every AI change** under **More → AI changes**: one line per change, newest first. When the
  same thing was changed the same way more than once in a day, those changes share one line with a
  count and the times; click the count to see each one. Lines link to the chapter (where its draft
  waits) or its History, the story guide entry or the scenes. A dot on **More** and a count show
  changes this device hasn't shown you yet. The list keeps 180 days.

All clients share one pending **AI draft** per chapter and the same change log. Another client's
edits must use the latest draft version too. Existing drafts and connections still work; older log
entries may still name Claude.

To change what an existing connection may do, disconnect it in your client and connect again,
choosing the other option.

## Read only

This section and the next list exactly what a connected client can see and do. The names in `code`
are the tools your client may show when it uses them.

The client can list novels, read outlines, chapters, scene cards, the story guide, **History**,
**Milestones** and margin notes, and search the text. The client can read a milestone's saved
chapters and compare them with your current chapters. Milestones cannot be changed through the
connector. Margin notes include readers' passage comments from review links, with the reader's
name and the link's label. Margin notes come in pages of 50 by default; the client can continue
from the `next_offset` value. Long chapter, History and milestone reads are sliced; continue from
the offset in the reply.

A chapter or AI draft slice also gives its version, and the next slice must name it: if you save
the chapter (or the draft changes) in between, the client is told to start again from the
beginning rather than mixing two versions. Searches cover at most 20 chapters and 50 matches per
call; when there's more, the client continues from `next_cursor` and gets every remaining match in
order, none skipped or repeated, even within one chapter. Each reply says whether the search
reached the end of the novel and what its match count covers.

If a chapter is saved again or the chapters are reordered while a search is paged, the client is
told to start the search again.

### Outline, tasks and History

The outline (`get_outline`) also lists the novel's plot **Threads**, in your order, each with its
note and whether any scene resolves it, and names the threads each scene card carries. If the
notes come to more than 10,000 characters together, the long ones are cut short and marked, so
they can't crowd out the outline. The client can't add, change, tick or delete a thread.

It lists the novel's **Plants and payoffs** too, by where each first comes in the book, each with its
note and how it stands: paid off too soon, never planted, not paid off, left open, paid off or not
in a scene yet. Each scene card says what it plants, reminds the reader of or pays off. Long notes are
cut short in the same way, and the client can't add, change, mark or delete any of these.

`list_tasks` reads the novel's **To-do** list in pages using `next_offset`. Completed tasks are
included unless the client asks for open tasks only.

**History** lists come 100 versions at a time, newest first; the client continues from
`next_cursor`. If a version's saved text is missing from storage, the client is told so rather
than shown an empty version.

### Story Guide and series

In a novel that belongs to a series, the story guide also lists the series' shared **Story Guide**
entries, each marked as the novel's or the series' (with the series' name). A `[[Name]]` link
reaches the novel's own entry first, as in Lantern, so the client is told when a novel entry hides
a series entry of the same name.

`get_story_entry` reads one entry in full with its **Relationships**, each worded as on the
entry's card and marked as this novel's or the series'. One that holds in only part of the book
comes with the chapters it holds **From** and **Until**, and the client is told when one of them is
in **Recently deleted** or they're now the other way round. The client can't add, change or remove a
relationship.

A character's entry also gives when they were **Born**, in your words. A client that can make changes
can set it with `create_story_entry`, or with `update_story_entry` on the novel's own entries; it
can't change a series entry.

`list_novels` names each novel's series and its place in it. `search_series` searches the saved
chapters of every novel in a series, in book order, with the same limits and continuation as novel
search; each match names its novel, book number and chapter.

`get_series_timeline` lines up the series' scene cards as **Timeline** does: calendar dates in one
list across the books, day numbers in a list per novel (never compared between novels), and cards
with no story time apart, each with your story time as written beside Lantern's reading of it.

`list_series_mentions` gives a series **Story Guide** entry's **Mentioned in** list: the chapters
across the series that link to it or name it, with the same limits and continuation as series
search, and the names a novel's own entry takes there. These three series tools leave archived
novels out unless the client asks for them, and none can change anything.

### Measurements and progress

`get_book_structure` gives the client the measurements from **Analytics → Book** (chapter and
scene lengths, revision status, point-of-view and location shares, dialogue per chapter) without
sending any chapter text.

`get_writing_progress` reads a novel's numbers from **Analytics**: net words and words revised on
each of the last 30 or 90 days, your word target, deadline and the pace needed to meet it, with
your daily goal and streak (which cover all your novels, as in Lantern). Only your own writing
counts: imports, restores, moves and AI edits add nothing, even once you accept them. The client
is told to keep these numbers to your conversation.

`list_attachments` lists the images and PDFs attached to **Story Guide** entries and scene cards
(name, caption, type, size, image dimensions and what each belongs to), leaving out those of
deleted entries, cards and chapters. It never sends the files themselves. None of these three
tools can change anything.

### Submissions and reader feedback

`list_submissions` reads the **Submissions** record: the **Where to submit** list, the letters,
and every submission with its replies and what was sent. `read_letter` reads a query letter or
synopsis, now or as it was sent. Neither can change anything.

`list_pending_drafts` lists the chapters with an **AI draft** waiting for you (versions, word
count, when it last changed), without the draft text. Neither this nor
`list_reader_feedback` can change anything.

`list_reader_feedback` reads what readers sent through your review links: comments on whole
chapters, and answers to the questions a link asks, each with its question. They come newest first,
with the link's label, the reader's name as they gave it, the chapter or the end of the book, the
date and whether you marked it done. It only shows links you created, revoked ones included, and
never a link's address. Asked for one chapter, it leaves out answers about the end of the book. It
doesn't say which answers came from the same reader; **By reader** in **Share** does. Passage
comments stay in margin notes.

### AI changes and checks

`list_claude_changes` lists what was changed through the connector in a novel, newest first, the
same log as **More → AI changes**: when, what changed (a chapter, scene card, **Story Guide**
entry or margin note), the chapter, a summary and the detail. It can narrow to one chapter, comes
50 changes at a time (up to 100), and continues from `next_cursor`. The log keeps 180 days, and a
change can be missing from it if logging failed; the change itself is still saved. It can't change
anything.

`list_check_findings` reads the latest stored **Continuity check** of each chapter and the latest
whole-book check: each finding's chapter, quote, explanation and suggestion, when the check ran
and when the chapter last changed. Findings you marked done are left out unless the client asks
for them. It never runs a check and spends nothing from your AI budget.

`get_word_lists` reads the novel's English dialect and its dictionary words, so the client leaves
your names, invented words and deliberate spellings alone; the problems you chose to ignore aren't
shared. `get_publication` reads the front and back matter pages and print settings from
**Export**, and which pages are in the export: empty pages are left out, except the title page,
which shows the book title and author when it's empty. Like `list_check_findings`, neither can
change anything, and the client is told to keep check findings, dictionary words and unpublished
pages to its conversation with you.

## Read and edit

The client can also draft changes to chapter text (exact passages, or adding to the end), add
chapters, rename chapters and change synopses, and add or change the novel's own story guide
entries and scene cards, and add margin notes to passages in the saved chapter. The client can
also use `move_scene` to move in-text scenes with their passages, keeping a copy in **History**,
and `link_scene` to tie a planned scene card to an uncarded passage in its own chapter, as
**Scenes** does when you choose a passage for a card.

Series entries can't be changed through the connector; you edit them in the series' **Story
Guide**. Linking needs the chapter version the client read, never changes the text, and never
moves a card to another chapter. When the client changes, moves or links a card, the card keeps
its **Threads** and its **Plants and payoffs**.

`update_margin_note` changes the text of a margin note the client added, or resolves or reopens
it, and shows up under **More → AI changes**. Your own notes and readers' comments are refused:
only you can change those. The client can't delete margin notes or add readers' comments, and
nothing can be deleted through the connector.

`create_task` and `update_task` add, edit, complete or reopen **To-do** tasks; deleting a task
remains in Lantern.

`move_chapter` moves a chapter to another place in the book or into another act, and `create_act`
and `rename_act` start and rename acts, as the chapter list does. Left without an act, a moved
chapter joins the act of the chapter it now follows, as when you drag it.

`create_act` with a starting chapter takes that chapter and the rest of its act, like **Start an
act here**. These change only the order and acts: never a chapter's text, its **History** or your
daily words. Acts can't be removed through the connector. If chapters are added or removed while a
move runs, the move is refused and changes nothing.

## Ready-made jobs

Clients that support MCP prompts also list four ready-made jobs, each filled in with the novel or
chapter you choose: **continuity_pass** (check a chapter against the **Story Guide** and the
chapters around it, and the other books of its series), **synopsis_draft** (a synopsis from the
outline and chapters), **query_letter_draft** (a query letter from the synopsis, optionally for
one recipient on your **Where to submit** list) and **scene_card_check** (does a chapter still
match its **Scenes** cards?). They only tell your client which tools to use; they give it no new
powers.

On a read-only connection they suggest changes in the reply. On a read-and-edit connection they
still say that text changes go into an **AI draft**, and wait for you to ask before making any.
They keep your submissions out of the story and leave reader feedback alone unless you ask for it.

## Retrying after a lost answer

If adding a chapter reports that its creation is still in progress, retry with the same
`operation_id`; using a different one starts a separate chapter creation.

Adding a scene card, margin note, task or **Story Guide** entry can also take an `operation_id`.
When a client sends one and retries after losing the answer, Lantern returns the card, note, task
or entry it already made instead of adding a second copy, and logs the change once. If the same
`operation_id` comes with different details, or with another kind of change, Lantern refuses it
and changes nothing: the client should use a new ID. Clients that don't send one work as before.
Lantern forgets these IDs after 30 days.
