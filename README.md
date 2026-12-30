# Lantern

A single-writer markdown novel app on Cloudflare, with a live CodeMirror editor,
autosave and conflict protection, offline drafts, scenes and revision tools,
story and submission research, exports and an MCP connector.

For a map of setup, development, and design documentation, see the
[documentation index](docs/README.md).

- **Front end:** React, TypeScript, and CodeMirror 6, served as static assets
- **API:** a Cloudflare Worker (`worker/index.ts` is the entry point and route table; handlers live in `worker/handlers/`, one module per feature)
- **Text:** plain `.md` files in R2 (`lantern-manuscripts`), one per chapter
- **Metadata:** D1 (`lantern-db`), holding projects, chapter order, titles, word counts, and versions
- **Login:** Cloudflare Access in front of `lantern.bkbuilds.dev`

The R2 bucket and D1 database already exist in your Cloudflare account and are wired up in `wrangler.toml`.

## Setup and operations

The [operations guide](docs/operations.md) collects standalone operator
procedures:

- [Cloudflare setup and deployment](docs/deployment.md), including Access,
  previews, GitHub deploys and Changelog configuration.
- [Backups and restores](docs/backups.md), including nightly backup monitoring
  and full-app recovery.
- [MCP setup](docs/mcp-setup.md), including OAuth, client configuration and
  local testing.

## Backups

Lantern makes a nightly backup to a separate private R2 bucket and keeps
complete backups for 30 days. The shelf reports the last complete backup and
warns if none has completed for two days. You can also have each night's backup
copied to a bucket outside Cloudflare, such as Backblaze B2 or AWS S3. See
[Backups and restores](docs/backups.md) for setup, the off-site copy, monitoring,
restoring a downloaded manuscript, and full-app recovery.

## Claude (optional)

Lantern can call Claude for writing help. It needs an Anthropic API key, which is
billed by use, separately from any claude.ai subscription.

1. At [console.anthropic.com](https://console.anthropic.com), add billing and set a
   monthly spend limit, then create a key under **API Keys**.
2. Run `npx wrangler secret put ANTHROPIC_API_KEY` and paste the key. Cloudflare
   stores it encrypted; it never goes in the repo, and it survives deploys.
3. On the shelf, open **Claude** and use **Test connection**.

Every call goes through the same safeguards (`worker/ai.ts`):

- **Daily limit:** at most `AI_DAILY_LIMIT` calls in any 24 hours (30 by default).
- **Monthly budget:** `AI_MONTHLY_BUDGET_USD` per calendar month, UTC ($10 by default).
  The most a call could cost is reserved before it's made, and the call is refused
  if that could pass the budget, so the limit holds even with calls running at once.
- **Size caps** on what's sent and on how long a reply can be.
- **A log** of every call with its tokens and estimated cost, shown in the Claude
  panel. Calls Anthropic rejects aren't counted; interrupted ones count at their maximum.

The model and both limits are in `wrangler.toml` under `[vars]`. Costs shown are
estimates from published prices; the Anthropic Console has the actual bill, and its
spend limit is a second, independent cap.

## Connect an AI client (optional)

Lantern offers a remote MCP connector at `https://lantern.bkbuilds.dev/mcp`.
Use Claude, ChatGPT, Gemini, Gemini CLI, Grok CLI, Copilot in VS Code, or another client that supports
**Streamable HTTP** and **OAuth**. The client reads your real manuscript; Lantern
doesn't choose its model. Availability depends on your client's plan and settings.
When you connect, you choose what it may do:

- **Read only:** list novels, read outlines, chapters, scene cards, the story guide,
  **History**, **Milestones** and margin notes, and search the text. The client can read a
  milestone's saved chapters and compare them with your current chapters. Milestones
  cannot be changed through the connector. Margin notes include readers' passage comments
  from review links, with the reader's name and the link's label. Margin notes come in pages of 50 by default;
  the client can continue from the `next_offset` value. Long chapter, History and milestone
  reads are sliced; continue from the offset in the reply. A chapter or AI draft slice also gives
  its version, and the next slice must name it: if you save the chapter (or the draft changes) in
  between, the client is told to start again from the beginning rather than mixing two versions. Searches cover at most 20 chapters
  and 50 matches per call; when there's more, the client continues from `next_cursor` and gets
  every remaining match in order, none skipped or repeated, even within one chapter. Each reply
  says whether the search reached the end of the novel and what its match count covers. If a
  chapter is saved again or the chapters are reordered while a search is paged, the client is
  told to start the search again.
  The outline (`get_outline`) also lists the novel's plot **Threads**, in your order, each with its
  note and whether any scene resolves it, and names the threads each scene card carries. If the notes
  come to more than 10,000 characters together, the long ones are cut short and marked, so they can't
  crowd out the outline. The client can't add, change, tick or delete a thread.
  `list_tasks` reads the novel's **To-do** list in pages using `next_offset`. Completed tasks are
  included unless the client asks for open tasks only.
  **History** lists come 100 versions at a time, newest first; the client continues from
  `next_cursor`. If a version's saved text is missing from storage, the client is told so rather
  than shown an empty version.
  In a novel that belongs to a series, the story guide also lists the series' shared **Story Guide**
  entries, each marked as the novel's or the series' (with the series' name). A `[[Name]]` link reaches
  the novel's own entry first, as in Lantern, so the client is told when a novel entry hides a series
  entry of the same name. `get_story_entry` reads one entry in full with its **Relationships**, each worded
  as on the entry's card and marked as this novel's or the series'. The client can't add, change or remove
  a relationship. `list_novels` names each novel's series and its place in it. `search_series` searches the saved
  chapters of every novel in a series, in book order, with the same limits and continuation as novel
  search; each match names its novel, book number and chapter. `get_series_timeline` lines up the
  series' scene cards as **Timeline** does: calendar dates in one list across the books, day numbers
  in a list per novel (never compared between novels), and cards with no story time apart, each with
  your story time as written beside Lantern's reading of it. `list_series_mentions` gives a series
  **Story Guide** entry's **Mentioned in** list: the chapters across the series that link to it or
  name it, with the same limits and continuation as series search, and the names a novel's own entry
  takes there. All three leave archived novels out unless the client asks for them, and none can
  change anything.
  `get_book_structure` gives the client the measurements from **Analytics → Book** (chapter and
  scene lengths, revision status, point-of-view and location shares, dialogue per chapter)
  without sending any chapter text.
  `get_writing_progress` reads a novel's numbers from **Analytics**: net words and words revised on
  each of the last 30 or 90 days, your word target, deadline and the pace needed to meet it, with
  your daily goal and streak (which cover all your novels, as in Lantern). Only your own writing
  counts: imports, restores, moves and AI edits add nothing, even once you accept them. The client
  is told to keep these numbers to your conversation. `list_attachments` lists the images and PDFs
  attached to **Story Guide** entries and scene cards (name, caption, type, size, image dimensions
  and what each belongs to), leaving out those of deleted entries, cards and chapters. It never sends
  the files themselves. Neither can change anything.
  `list_submissions` reads the **Submissions** record: the **Where to submit** list, the letters, and
  every submission with its replies and what was sent. `read_letter` reads a query letter or
  synopsis, now or as it was sent. Neither can change anything.
  `list_pending_drafts` lists the chapters with an **AI draft** waiting for you (versions, word count,
  when it last changed), without the draft text. `list_reader_feedback` reads the chapter feedback
  readers left through your review links, with each link's label, the reader's name, the date and
  whether you resolved it; it only shows links you created, never a link's address. Passage
  comments stay in margin notes. Neither can change anything.
  `list_claude_changes` lists what was changed through the connector in a novel, newest first, the
  same log as **More → AI changes**: when, what changed (a chapter, scene card, **Story Guide** entry
  or margin note), the chapter, a summary and the detail. It can narrow to one chapter, comes 50
  changes at a time (up to 100), and continues from `next_cursor`. The log keeps 180 days, and a
  change can be missing from it if logging failed; the change itself is still saved. It can't
  change anything.
  `list_check_findings` reads the latest stored **Continuity check** of each chapter and the latest
  whole-book check: each finding's chapter, quote, explanation and suggestion, when the check ran and
  when the chapter last changed. Findings you marked done are left out unless the client asks for them.
  It never runs a check and spends nothing from your AI budget. `get_word_lists` reads the novel's
  English dialect and its dictionary words, so the client leaves your names, invented words and
  deliberate spellings alone; the problems you chose to ignore aren't shared. `get_publication` reads
  the front and back matter pages and print settings from **Export**, and which pages are in the
  export: empty pages are left out, except the title page, which shows the book title and author
  when it's empty. None of the three can change anything, and the client is told to keep check
  findings, dictionary words and unpublished pages to its conversation with you.
- **Read and edit:** also draft changes to chapter text (exact passages, or adding to the
  end), add chapters, rename chapters and change synopses, and add or change the novel's own story guide entries
  and scene cards, and add margin notes to passages in the saved chapter. The client can also
  use `move_scene` to move in-text scenes with their passages, keeping a copy in
  **History**, and `link_scene` to tie a planned scene card to an uncarded passage in its own
  chapter, as **Scenes** does when you choose a passage for a card. Series entries can't be changed through the
  connector; you edit them in the series' **Story Guide**. Linking needs the chapter
  version the client read, never changes the text, and never moves a card to another chapter.
  When the client changes, moves or links a card, the card keeps its **Threads**.
  `update_margin_note` changes the text of a margin note the client added, or resolves or
  reopens it, and shows up under **More → AI changes**. Your own notes and readers' comments are
  refused: only you can change those. The client can't delete margin notes or add readers'
  comments, and nothing can be deleted through the connector.
  `create_task` and `update_task` add, edit, complete or reopen **To-do** tasks; deleting a
  task remains in Lantern.
  `move_chapter` moves a chapter to another place in the book or into another act, and
  `create_act` and `rename_act` start and rename acts, as the chapter list does. Left without an
  act, a moved chapter joins the act of the chapter it now follows, as when you drag it.
  `create_act` with a starting chapter takes that chapter and the rest of its act, like
  **Start an act here**. These change only the order and acts: never a chapter's text, its
  **History** or your daily words. Acts can't be removed through the connector. If chapters are
  added or removed while a move runs, the move is refused and changes nothing.

Clients that support MCP prompts also list four ready-made jobs, each filled in with the novel
or chapter you choose: **continuity_pass** (check a chapter against the **Story Guide** and the
chapters around it, and the other books of its series), **synopsis_draft** (a synopsis from the outline and chapters),
**query_letter_draft** (a query letter from the synopsis, optionally for one recipient on your
**Where to submit** list) and **scene_card_check** (does a chapter still match its **Scenes**
cards?). They only tell your client which tools to use; they give it no new powers. On a read-only
connection they suggest changes in the reply. On a read-and-edit connection they still say that
text changes go into an **AI draft**, and wait for you to ask before making any. They keep your
submissions out of the story and leave reader feedback alone unless you ask for it.

If adding a chapter reports that its creation is still in progress, retry with the same
`operation_id`; using a different one starts a separate chapter creation.

Adding a scene card, margin note, task or **Story Guide** entry can also take an `operation_id`.
When a client sends one and retries after losing the answer, Lantern returns the card, note, task
or entry it already made instead of adding a second copy, and logs the change once. If the same
`operation_id` comes with different details, or with another kind of change, Lantern refuses it
and changes nothing: the client should use a new ID. Clients that don't send one work as before.
Lantern forgets these IDs after 30 days.

Connector calls use your AI client's plan or billing, not Lantern's Anthropic API key
or the limits above. The built-in **Claude** panel and **Continuity check** still use
Anthropic; this connector doesn't change them.

### How AI edits are kept safe

- **AI writing stays separate from yours.** A client never changes a chapter's text
  directly. Its edits, additions and the opening text of chapters it adds collect in
  an **AI draft** of that chapter, kept beside the chapter until you decide. Until
  you accept it, your chapter, word counts, search and export show only your own text.
- **You review, then accept or discard.** When a chapter you open has a draft waiting, a
  notice above the title says so. **Review draft** opens it beside the chapter: **Original
  AI changes** shows the lines the client added, removed and changed, with a couple of
  unchanged lines around each for context; in a changed line the replaced words are struck
  through and the new words highlighted. **Read draft** shows the whole text. **Accept draft** puts it in the chapter; **Discard draft** throws it away and
  leaves the chapter as it is. Both need a connection.
- **Accepting can be undone.** The chapter's text goes into its History first, marked
  **Before AI changes**; if that copy can't be kept, nothing is changed. Restore it
  from History to undo. Unsaved writing is saved before the draft goes in. If the chapter
  changed after the AI draft began, **Original AI changes** stays the same, even after
  reopening the chapter. **Changes that fit now** shows what accepting will apply to your
  current text. Edits that no longer fit are listed, not forced. Your newer writing stays
  in the chapter. For older drafts, the original comparison is available only if Lantern
  can find the chapter text from when the draft began.
- **Scene moves:** clients can't move a scene while either chapter has a draft waiting.
  Accept or discard the draft first. You can still move scenes yourself.
- **Nothing changes unseen.** Every edit names the version the client read: the chapter's, or
  the draft's once there is one. If that has changed since, the edit is refused and
  the client reads it again. If a client edits the draft while you're reviewing it, accepting
  is refused until you've looked again. Two edits made at once can't overwrite each other: one
  lands and the other is refused. A draft change is stored whole before it counts, so a read
  or an accept never sees half of one, and a change that fails leaves the draft as it was.
- **Small, exact changes.** Clients replace passages they quote exactly, and each must
  appear exactly once, so an edit can't land in the wrong place.
- **Your streak is yours.** AI words don't count toward your daily words, even
  once you accept them.
- **An open chapter notices a new draft** within about 30 seconds, or at once when you
  come back to the window.
- Story guide, scene, chapter-detail, chapter-order and act changes follow the same rules as edits in the app.
- **See every AI change** under **More → AI changes**: one line per change,
  newest first. When the same thing was changed the same way more than once in a day, those changes share
  one line with a count and the times; click the count to see each one. Lines link to the chapter (where
  its draft waits) or its History, the story guide entry or the scenes. A dot on **More** and a count show
  changes this device hasn't shown you yet.
  The list keeps 180 days.

All clients share one pending **AI draft** per chapter and the same change log.
Another client's edits must use the latest draft version too. Existing drafts and
connections still work; older log entries may still name Claude.

To change what an existing connection may do, disconnect it in your client and connect
again, choosing the other option.

### Connect and sign in

The connector uses Lantern's OAuth flow behind Cloudflare Access and only sends
tokens to configured callback URLs. See [MCP setup](docs/mcp-setup.md) for
production and local setup, supported clients, callback configuration, and how
to disconnect.

## Local development

```sh
cp .dev.vars.example .dev.vars   # skips Access locally
npm run db:migrate:local
npm run dev:api                  # API plus local D1/R2 on :8787
npm run dev                      # UI with hot reload on :5173 (proxies /api)
```

Local data is simulated and lives in `.wrangler/`. It never touches your real bucket.

`npm run test:e2e` runs the browser tests. They start their own Worker on :8788 with
an empty database and bucket in `.wrangler/e2e`, and the UI on :5174, so they don't
touch your local data or a dev server you have running. They cover writing that must
never be lost: autosave and reload, writing offline, two devices saving the same chapter,
accepting and discarding an AI draft, and a reader's comment from a review link.

## Installing as an app

Open Lantern in Chrome or Edge over HTTPS (or localhost), then use the browser's
address-bar install icon or **Install page as app** menu item. Lantern opens in
its own window and starts on the shelf. Sign-in and offline writing work just as
they do in a browser tab; installation does not make server-only features
available offline.

In Safari, choose **File > Add to Dock** on a Mac, or **Share > Add to Home
Screen** on an iPhone or iPad. Safari uses the Lantern icon from
`/icons/apple-touch-icon.png`.

The manifest and app icons contain no private data. If Cloudflare Access blocks
Chromium from fetching them during installation, add Access **Bypass**
applications for `lantern.bkbuilds.dev/manifest.webmanifest` and
`lantern.bkbuilds.dev/icons/*`, each with an **Everyone** policy. Keep the writing
app and private API protected.

## Using it

- **To-do:** open a novel's **To-do** view to add, edit, complete, reopen or delete tasks.
  Each task can have notes, a due date, a priority and a link to one chapter or scene.
  Tasks need a connection and are included in backups and downloaded novel data.
- **Formatting:** select text in a chapter or letter, then press Cmd/Ctrl+B for bold,
  Cmd/Ctrl+I for italic, Cmd/Ctrl+U for underline, or Cmd/Ctrl+Shift+X for strikethrough.
  Press the same shortcut again to remove that style. With nothing selected, the shortcut
  inserts formatting marks with the cursor between them. Underline uses `<u>text</u>`
  because Markdown has no standard underline syntax; it carries through to Word, EPUB,
  PDF and copied letters.
- **Markdown shortcuts:** Cmd/Ctrl+K inserts a link; Cmd/Ctrl+Shift+C formats inline code;
  Cmd/Ctrl+Alt+1–6 sets a heading; Cmd/Ctrl+Shift+7 or 8 toggles numbered or bulleted lists;
  Cmd/Ctrl+Shift+. toggles a quote. Press Cmd/Ctrl+Shift+/ or choose **Tools → Markdown shortcuts**
  to open the full reference. In letters, use the **Markdown shortcuts** button. Headings, lists
  and quotes leave blank lines in a selection unchanged; on a blank caret line they insert a marker.
  Inline code handles text containing backticks. In Chrome, Edge and Firefox, Cmd/Ctrl+Shift+C also
  opens the browser's developer tools, and the browser may take the shortcut first; if it does, type
  backticks around the text instead.

- **Write:** opening a chapter leaves the text unfocused. Click where you want to write to place the caret.
- **Reference:** choose **Tools → Reference** to keep another chapter or a guide entry open beside the
  page while you write. Pick from the novel's chapters, its **Story Guide** and, in a series, the
  series' entries; or click a `[[link]]` in your chapter and choose **Keep open beside the page** on
  its card. A link in the pane opens that entry there. The pane is for reading: you can scroll, select,
  copy and find in it (click its text, then Cmd/Ctrl+F), but not change it. **Open in Write**, **Edit
  in the Story Guide** and **Edit in the series guide** take you to where you can. **Swap** puts the
  chapter in the pane into **Write** and the one you're writing into the pane, each at the place it
  was, ready to type; **Swap** again to go back. Unsaved writing is kept and saved as when you move
  between chapters. The pane shows writing on this device that isn't saved yet, and says so; for the
  chapter you're writing in, it shows the last saved copy. It stays as you move between chapters and
  after a reload, for each novel in that tab, and works offline with chapters already on the device.
  Close it with **Tools → Reference**, its close button, or Escape while you're in the pane. An AI
  draft shown **Side by side** takes its place until you close the draft, and Focus mode hides it. It
  needs a window at least 1,025 pixels wide, and isn't offered on phones.
- **Quick capture:** on the shelf, at any screen size, **Quick capture** saves an idea straight into
  a novel without opening it. Choose the novel (it never picks one for you; archived novels aren't
  offered), then **Note** or **Scene card**, a title and optional text. A **Note** becomes a note in
  that novel's **Story Guide**, with your title as its name; it isn't a passage note like those in
  **Tools → Notes**, and its name can't match another entry's name or other names. A **Scene card**
  becomes a planned card under **Unassigned** in **Scenes**, with your text as its summary, ready to
  place in a chapter or link to a passage later. Story Guide names take up to 120 characters and
  their text up to 200,000; scene titles take up to 200 and summaries up to 2,000. The form shows
  the count and won't save over a limit rather than cutting your text. Capturing never changes a
  chapter and doesn't count toward your daily words. **Saved** appears only once Lantern confirms
  it; then **Open in Story Guide** or **Open in Scenes** takes you to it, and **Capture another**
  starts a fresh one. Quick capture needs a connection: offline, **Save** is disabled, and nothing
  is kept on the device. If Lantern refuses a capture (a name already in use, say), your text stays
  in the form to fix. If the connection drops before Lantern answers, it may or may not have been
  saved: **Try again** sends the same capture and never makes a second copy, and the text stays
  locked until it does. If you close the page first, check **Story Guide** or **Scenes** before
  capturing it again.
- **A quieter desk:** while you type, the bar along the top fades out. Move the pointer to the top
  of the window, click, or press Tab to bring it back. **Tools** holds the writing tools (**History**,
  **Notes**, **Add note**, **Cuts**, **Reference**, **Set aside**, **Split chapter here**, **Read aloud**, **Pomodoro timer**, **Markdown shortcuts**, **Check**, **Grammar problems**, **Scene labels**, grammar checking and the **Prose lens**); **More**
  keeps Import, **Milestones**, Export, **Share**, **AI changes**, **Lock** and **Lock settings**. In the sidebar, click the word
  count to show the target and your change since the latest milestone. The line at the bottom is
  one row: save state, chapter words, and today's goal (or this session's words if you have no goal).
- **Pomodoro timer:** open **Tools → Pomodoro timer** (or **More** on phones). Start a 25-minute
  focus session, then choose when to start a 5-minute break; every fourth focus session offers a
  15-minute break. Start each interval yourself, pause or reset at any time, and change the
  durations between intervals: new lengths apply from the next one, and your count of focus
  sessions is kept. Escape closes the timer. While an interval is under way the timer stays out
  of sight: move the pointer to the bottom-right corner to see the time left, or press Ctrl+Alt+O
  (⌘⌥O on a Mac) to open or close the timer. When an interval ends, the timer shows itself again.
  On a touch screen, open it from **Tools** (**More** on phones). The timer also opens from the Focus mode bar, works offline and
  continues while this tab is open or reloaded. Its on-screen notice appears when you return to
  the tab; it does not send browser notifications. Durations are kept on this device.
- **Lock:** stepping away? Press **Lock** on the shelf, **More → Lock** in a novel, or Ctrl+Alt+L
  (⌘⌥L on a Mac). Lantern closes your writing in every tab on this device and shows the lock screen
  until you type your passcode, through a reload too. You stay signed in to Cloudflare Access. The
  Worker enforces the lock: while this device is locked it refuses every request for your writing,
  so developer tools can't get past it. Locking works offline; unlocking needs a connection. Writing
  in a chapter is kept as you type, but a half-filled form (a note, a rename) is closed without
  saving. The first time, Lantern asks you to set a passcode. The Worker keeps it, as a slow salted
  hash, and it's the same on every device; your other devices ask for it once the first time it's
  set, and after that locking or unlocking one device leaves the others as they are. After
  five wrong tries, each try waits longer, up to an hour. **Lock settings** (on the shelf, or under
  **More**) changes or removes the passcode (your other devices stay unlocked; the new passcode is
  the one they'll ask for next time) and can lock
  Lantern by itself after 5, 15, 30 or 60 minutes without use. Under **Unlock with**, choose
  **A number PIN** (at least 6 digits) and the lock screen shows a keypad instead, quicker on a
  phone; a keyboard's number keys and Enter work too. Switching between a passcode and a PIN
  needs a new one. Forgot it? Clear it from your
  Cloudflare account, then reload: in your Lantern folder run
  `npx wrangler d1 execute lantern-db --remote --command "DELETE FROM lock_settings"`, or run
  `DELETE FROM lock_settings` in the **lantern-db** console under **D1** in the Cloudflare dashboard.
  The lock doesn't cover the Claude connector, which has its own sign-in, or the copies kept on this
  device for offline use, which someone with developer tools could still read. Restoring the
  nightly backup works while Lantern is locked, without removing the passcode; see
  [Backups and restores](docs/backups.md).
- **Milestones:** use **More → Milestones** to save a named copy of every chapter, with an
  optional note. Lantern saves your unsaved writing first; this needs a connection. Rename or
  delete milestones there without changing your chapters. The novel sidebar shows how many words
  you've gained or removed since the latest milestone. **Compare with now** shows chapter changes,
  including unsaved writing on this device. Open a chapter to compare its text, restore it, or add a
  deleted chapter back. **Export** saves the milestone in any of the usual formats.
  An MCP connection can read milestones but can't change them.
- **AI draft:** **Review draft** keeps the original comparison of pending connector edits from any AI client.
  If you wrote more since the draft began, **Changes that fit now** shows the edits that still fit
  your current text and lists the ones that don't. Save your writing, then review and accept the
  fitting edits or discard the draft. **More → AI changes** lists changes from all clients.
  On a wide screen, **Side by side** in the draft's header puts the selected draft view in the right half
  of the page and your chapter in the left, where you can keep writing; **Back to tray** returns
  it to the side tray. Lantern remembers the choice on that device. Narrower screens always use
  the tray.
- **On phones** (600px wide or less), chapters open for reading so the keyboard stays away.
  Tap **Edit** to write: the keyboard comes up only when you tap the text. While writing you see
  the plain characters, markdown marks and `[[links]]` included, with no scene labels or note
  markers over them, so you can tell exactly what you're changing. **Done** goes back to reading
  and shows the formatting again. Switching keeps your place, your selection and **Undo**, and never
  changes the text.
  Writing on a phone uses the same saving as anywhere else: it works offline and is kept on the
  device until it reaches the server. The status at the foot of the screen stays above the
  keyboard and shows the real state (**Writing**, **Saving**, **Saved**, offline, signed out or
  **Not saved**) in both modes. If another device saved the chapter first, tap **Choose a version**
  in the status to reach the choice.
  Turning the phone sideways shows the wider layout; turning it back returns to the mode you were in.
  Opening another chapter starts in reading again.
  Panels such as **History**, **Notes** and **Cuts** open below the bar, so **Chapters**, **Edit** / **Done**
  and **More** stay in reach. Tapping **Edit** closes an open panel and leaves your writing as it was.
  The other views, Search, the theme and the writing tools (**Tools** on larger screens) are under **More**, and **Chapters** opens the list.
- **On tablets and smaller laptop windows**, the views are in the **View** menu at the left of the desk bar. It
  shows the view you're in, and a dot on it means submission replies are overdue.
- **Rename** a chapter or the novel: double-click its title, or use the pencil button.
- **Reorder** chapters: drag the handle beside a chapter, or focus the handle and use Space plus the arrow keys.
- **Split or join chapters:** put the caret where a new chapter should start and choose **Tools →
  Split chapter here** (under **More** on phones, once you've chosen **Edit**). Lantern shows the
  text on each side of the cut and asks for a title, then opens the new chapter. To put two chapters
  together, choose **Join to next chapter** in the first one's ⋯ menu. The second goes to **Recently
  deleted**, and a scene break goes between them unless you untick it. Without the break, the scenes
  on either side become one: if both had a card, the second card stays in **Scenes** but leaves the
  text. Scene cards and margin notes move with their text. To-do items stay with the first chapter
  when you split, and move to it when you join. **History** keeps a copy from before, and neither
  changes your daily words. Both need a connection, save your writing first, and wait until any AI
  draft of the chapter is accepted or discarded.
- **Acts:** group chapters into acts, parts or any buckets you like. **Add act** puts every
  chapter into a first act, then adds empty acts at the end; **Start an act here** (in a
  chapter's ⋯ menu, or its hover tools) begins a new act at that chapter. Drag a chapter under
  another act's heading to move it there. An act's ⋯ menu renames it, moves it (its chapters go
  with it) or removes it; removing an act keeps its chapters where they are, in the act before.
  Chapter numbers run through the whole book. Exports show each act's title on a page of its
  own before its first chapter (in EPUB's contents too); the Markdown export files chapters in
  a folder per act.
- **Corkboard:** switch between **Write** and **Corkboard** at the top. Each chapter is an
  index card with its title, synopsis, word count and up to six in-text scenes with their word counts.
  Set a chapter's status to **Drafting**, **Revising** or **Done** on its card or in the chapter list.
  Done scenes have a check mark.
  Drag cards (or Space and the arrow keys)
  to reorder the book (a card dropped on another joins that card's act), click a synopsis to write one (Esc cancels, ⌘/Ctrl+Enter saves), and
  **Open** a card to write that chapter.
- **Scenes:** the **Scenes** view shows planned cards and cards matched to passages between
  scene breaks. Set each card's status to **Planned**, **Drafted**, **Revising** or **Done**.
  **When** says when the scene happens in the story, in your own words, and **How long** how long
  it lasts. Lantern places dates (`14 June 1888`), day numbers (`Day 3`) and times of day
  (`evening`, `9:30 pm`) on the story timeline, and says under the field how it reads what you
  typed; anything else (`Before the war`) is kept as written but not placed.
  In-text cards show their word counts and excerpts; **Open** takes you to the
  passage in **Write**. For a passage with no card, use **Add card** or **This is…** to link
  a planned card. Check suggested matches with **Looks right** or **Not this one**.
  Drag an in-text card within its chapter or into another chapter to move its passage
  with it. Drop on a passage to insert before it, or on the chapter to add at the end.
  Use **Up** and **Down** to reorder within a chapter. Lantern saves both chapters' drafts first;
  moving needs a connection, and **Undo** or **History** can reverse a move. To take a scene
  out of a chapter without placing it in another, cut its text in the editor. Edit summaries,
  POV and locations without changing chapter text.
  **POV**, **Location** and **Characters** suggest names from the **Story Guide**, and from the
  series' guide, as you type. Pick one with the arrow keys and Enter or Tab, or select it; Escape
  closes the list. In **Characters** the suggestions are for the name you're typing between commas.
  Any other name is fine too: **Add to the Story Guide** beside it makes an entry, as a place from
  **Location** and a character from the others, and leaves the card open. Adding needs a connection.
  A saved card keeps names as you typed them, and underlines each one that has an entry; select it
  to read the entry beside the cards.
  If you leave **Scenes**, turn on **By thread** or edit another card before saving one, Lantern asks
  before dropping your changes. If you keep typing while a card saves, it stays open so you can
  save the rest.
  **Threads** in a card's **Edit** follow a story line, such as a romance, a debt or a missing
  brother, through the scenes that carry it. Type a name and choose **Add a thread** to make one and
  tick it on the card; from then on every card in the novel offers it. Tick each thread the scene
  carries, and **Resolves it here** where the thread is settled. A saved card lists them in one line:
  "Threads: The debt, Mara and Tom (resolved here)". A novel can have 50 threads, with names of up to
  80 characters, each used once. A new thread is kept even if you cancel the card, and threads stay
  with a card when it moves.
  **By thread** at the top of **Scenes** shows where each thread appears, in reading order: a row for
  each thread and a column for each scene, under its chapter. A dot marks a scene that carries the
  thread, and a ring with a tick one that resolves it; select either to go to its card. Passages with
  no card keep their column, so a gap looks like a gap, planned cards come after their chapter's text,
  and cards in no chapter are at the end under **Unassigned**. Under each name Lantern gives the
  thread's longest gap in words, whether it is resolved, and how far from the end of the book it was
  last seen. Only scenes in the text count toward those words. On a phone each thread is a list of
  its scenes with the words between them. **Threads** in **By thread** adds, reorders (**Up** and
  **Down**) and deletes threads; deleting one takes it off its scene cards, which stay. **Edit** there
  renames a thread or gives it a note of up to 2,000 characters, such as what it's about or how it
  should end. The note shows under the thread's name in that list.
  **By thread** works offline from the cards and threads kept on this device, but changing threads
  needs a connection. Threads are for planning: they aren't in exports, review links or word counts.
  An [MCP connection](#connect-an-ai-client-optional) can read them but not change them; the
  built-in **Claude** panel and checks don't see them.
  **Edit** on a card also shows its **Attachments**, which work as they do in the Story Guide.
  A card with an image shows its first image at its top right; select it to see the card's
  images full size. A card with only PDFs shows a paperclip and count, as do scenes on the
  **Corkboard** and in **Timeline**. Attachments stay with the card when it moves, and deleting
  the card deletes them, after the confirm says so.
  In **Write**, scene labels show each passage's card; click a label to see its notes beside
  the page. Turn **Scene labels** on or off under **Tools** on this device. Press
  ⌘/Ctrl+Shift+Enter to insert a scene break in the chapter's usual style.
- **Timeline:** see scene cards in story order without changing the manuscript. Each row shows
  its reading order, point of view and location; **By point of view** puts them in labelled lanes
  on wider screens. Names that find the same **Story Guide** entry, such as "Mara" and "Mara Hale", are
  one person with one lane. Flashbacks are marked **Told earlier**, and gaps longer than a day are labelled.
  Cards with missing or unreadable times appear under **Unplaced**. Dates and day numbers are
  never mixed: the kind used by most cards sets the timeline (ties use the first in reading order).
  Select a title to find its card in **Scenes**, or **Show in chapter** to open its passage.
  **Timeline** and **Scenes** can show the last scene list kept on this device offline; editing
  cards needs a connection. A novel in a series also appears in its series' **Timeline** (see
  **Series** below); the novel's own **Timeline** is unchanged. Both views flag a point-of-view character at different locations
  at overlapping story times, without calling Claude. Two names for the same person or place in the
  **Story Guide** count as one. Missing points of view or locations
  aren't treated as clashes. Without a duration, a date or day number with no time of day
  covers the whole day; durations
  that just touch don't clash.
  **Continuity** checks use the chapter's cards and its neighbours in story time.
  **Whole book** checks use every chapter's cards, so Claude can flag text that contradicts
  your intended story times.
- **Notes:** select a passage and choose **Tools → Add note**, or press ⌘/Ctrl+Alt+M.
  Open **Tools → Notes** to jump to, edit, resolve or delete notes; resolved notes and notes
  whose passage is no longer found are listed separately. Highlights and margin markers open
  notes beside the page, and AI notes are labelled. Readers' comments from review links appear
  under **Reader feedback**, with a diamond marker and the reader's name, followed by the chapter's
  open whole-chapter feedback. You can resolve or dismiss them, or **Reply in a note** on the same
  passage, but not edit what a reader wrote. An MCP connection can read notes;
  a read-and-edit connection can also add them. Notes need a connection and stay
  private: they are not part of the chapter, its word count, search, exports or review links.
- **Cuts:** to take out a passage without losing it, select it and choose **Tools → Set aside**, or
  press ⌘/Ctrl+Alt+A. Lantern stores the passage first and only then takes it out of the chapter,
  exactly as selected; the blank lines around it are yours to tidy. If the request fails, or you
  change the passage before it's stored, it stays in the chapter. **Undo** in the message puts it
  back and leaves a copy in **Cuts**.
  **Tools → Cuts** lists every passage set aside from the novel, with its chapter, date and word
  count, and stays open as you move between chapters. **Find in cuts** looks in the text, notes and
  chapter titles, **Show all** opens a long cut, and each can have a one-line note. **Put back
  here** inserts a cut at the caret in the open chapter, or after the selection, and never replaces
  anything. The cut stays in the list, under **Put back**. **Copy** copies its text, and **Delete**
  removes it for good. On a phone, tap **Edit** before setting a passage aside or putting one back.
  Moving a passage either way adds nothing to your daily words. A margin note on it is listed as not
  found until the passage is back in that chapter. Cuts need a connection and hold up to 50,000
  characters each, 2,000 to a novel. They're private: they aren't in word counts, exports,
  review links or milestones, and neither Claude nor an MCP connection can read them.
- **Read aloud:** choose **Tools → Read aloud** to hear the chapter from the caret, or select a
  passage to hear just that. The sentence being read is highlighted and the page follows it; if you
  scroll away, **Follow** brings it back. **Back** and **Forward** move a sentence at a time,
  **Pause** stops at the sentence and **Resume** starts it again, and **Stop** ends reading. Keep
  writing while you listen: reading keeps its place. **Voice** chooses the voice and speed, kept
  on this device. Lantern uses only the speech voices on your device, so the text never leaves it,
  and it works offline. For more natural voices, download an Enhanced or Premium voice in your
  system's spoken-content settings. Where the browser also has online voices (Chrome's "Google …"
  voices, Edge's "… Online (Natural)" voices), **Voice → Online voices** lets you use them too:
  they often sound better, but they send the text being read to the browser's speech service and
  need a connection. It's off unless you turn it on, and kept on this device.
  **Add note** in the player pauses and opens a note on the sentence being read; so do
  **Tools → Add note** and ⌘/Ctrl+Alt+M when nothing is selected. Press ⌘/Ctrl+Alt+P to start
  reading from the caret, or to pause and resume. With focus in the player, Space pauses or
  resumes, ← and → go back and forward, and Escape stops and returns you to the page.
- **Search:** the **Search** view finds literal words or phrases across the whole novel: its
  chapters, including drafts saved on this device, and its synopses, scene cards, notes and readers'
  feedback, **Story Guide** (with its series' entries and relationships), threads, cuts, letters and
  to-do items. Choose whether to match case, and under **Look in** which of these to search;
  **Chapters only** leaves the rest out. The choice is kept on this device. Results come in groups,
  chapters first, and each heading folds its group away. Open a result in a chapter and the editor
  selects that match and the words around it, even when the word appears many times in the chapter
  or the same line is repeated. Open any other and Lantern goes to it: the card on the
  **Corkboard** or in **Scenes**, the note beside its chapter, the entry, the thread, the cut, the
  letter or the to-do item. Come back to **Search** and the results are still there, at the one you
  opened, until you search again or close the novel. Search shows up to 500 matches in chapters and
  100 items of each other kind. Everything but the chapters needs a connection.
  **Replace across the book** changes chapters only. It previews chapter counts first, includes this device's unsaved drafts, checks for version conflicts, and saves a
  restorable copy of each changed chapter in History before replacing. After **Replace all**, the
  chapter results are cleared; search again to see the changed text. To search every
  novel in a series at once, use **Search series** (see **Series** below).
- **Review links:** **Share** creates up to 20 unlisted links, each labelled for a reader or round.
  Choose current chapters or a saved milestone; milestone links always show its copied text. Readers
  can send private feedback on a whole chapter, or select a passage and choose **Comment on this
  passage**. Passage comments appear in the editor's margin and **Notes**; all feedback is listed in
  **Share**, with a filter by link and **Open passage** for passage comments. Readers never see each
  other's comments, and each link accepts up to 50 comments an hour.
  Copy a link on the device where it was created, rename it or revoke it at any time. Deleting a
  milestone revokes links to it. Review links need a connection.
- **Where readers stopped:** while a link's **Show me how far readers get** is on (the default), its
  reader page says so and records how far each reader scrolls in each chapter. Readers are numbered
  per link ("Reader 2"), never identified, and a link records up to 200 readers. Any reader can press
  **I stopped here** and optionally say why, even when progress isn't recorded. Open **Share →
  Reading** on a link to see, per chapter, how many readers opened and finished it, a bar of how far
  each got, and where they stopped. A chapter where readers stopped also says so in **Notes**.
- **Story guide:** the **Story Guide** view keeps the novel's characters, places, things and notes,
  each with a name, other names it goes by, and free-form notes that save as you type.
  Link to an entry from a chapter with `[[Name]]`, or `[[Name|shown text]]` to show different
  words; typing `[[` suggests entries. Links to an entry are underlined in amber and links to
  a name with no entry are dotted. Click a link to see the entry beside the page, or add it.
  Each entry lists the chapters that mention it, linked or not. Exports show links as plain
  text (`[[Mara|her]]` becomes "her"); the Markdown export keeps them as written.
  In a novel that belongs to a series, links also reach the series' own Story Guide: Lantern
  looks for the name among the novel's entries first, then the series'. A novel entry with the
  same name as a series entry hides it in that novel, on purpose, and neither entry changes.
  Links to a series entry have a dashed underline, `[[` suggestions mark them **series**, and the
  link peek says which series the entry comes from. The **Story Guide** view lists the series'
  entries under **From the series**, read-only, and says which of their names this novel's own
  entries hide; **Edit in the series guide** opens one where it can be changed. When a novel moves
  to another series or out of one, an open novel picks up the new guide when you come back to its
  window or tab, without reloading; its text never changes.
  **Relationships** under an entry's notes join it to any other entry in your own words: choose
  **Add a relationship**, write "sister of" and pick Tom Hale. It shows on both cards. Tom's reads
  "Mara: sister of Tom Hale", or "brother of Mara" if you also fill in **On Tom Hale's card**. Select
  a name to open that entry. Either card can **Edit** or **Remove** it, and **Undo** stays until you
  leave the entry. In a series, you can also join one of the novel's entries to one of the series',
  starting from the novel's own; only this novel shows it, and if the novel leaves the series it's
  hidden until the novel comes back. Removing the series removes it. Relationships between two of the
  series' entries belong to the series' own guide (see **Series** below) and are read-only here, marked
  **series**, after the novel's own. The link peek and the **Reference** pane list an entry's
  relationships too, and choosing a name there shows that entry in its place. A label can be 60
  characters and an entry can have 100 relationships. Renaming an entry keeps its relationships;
  deleting it takes them out of sight. They're never in exports or review links, or sent to the
  Claude checks, but they are in the nightly backup. Adding and changing them needs a connection;
  offline you can read them.
  **Map** at the top of the view draws them, and **List** goes back. It opens on **Everyone**: every
  entry that's joined to another, those joined to each other near together. Select a name, or choose one
  from **Entry**, to put it in the middle of a circle of everyone it's joined to; **Everyone** goes
  back. In a circle, each line has your words, as that entry's card says them, cut short if they're
  long: "sister of +2" stands for three relationships. Untick **Characters**, **Places**, **Things** or
  **Notes** to leave a kind out; the entry in the middle always stays. **See on the
  map** beside an entry's **Relationships** opens the map there, and **Open entry** goes to the entry
  in the list. **Two steps** adds a second circle: those the first circle's entries are joined to.
  Characters are rounded, places square, things have cut corners and notes are underlined, each with
  its kind in words; a series' entries have a dashed outline. Drag to move the map. **+**, **−** and
  **Fit** change its size, as do pinching and Ctrl or Cmd with the wheel. The lines under the map say
  everything it shows, and under **Everyone** they end with the entries not joined to anyone. The same
  guide always gives the same picture. Past 400 joined entries, **Everyone** is only the lines, as it
  is on a phone, where the map draws one entry's circle at a time. The map only draws: relationships
  are still added and changed on entries. It works offline.
  **Scenes** under an entry's relationships lists the scene cards that name it, by its name or another
  name you gave it: "Point of view in 12, in 9 more, set here 0". They're in reading order with their
  chapter, and cards not in the text come last, marked **planned**. Select one to open its card in
  **Scenes**. A series entry's card lists this novel's scenes. You can read the list offline once the
  novel's scene cards have been on this device.
  When you rename an entry and scene cards or links still use its old name, a line under the name says
  so: "3 scene cards and 5 links still say “Mara”." **Keep “Mara” as another name** lets them find the
  entry again, without changing the cards or your chapters. The line goes when you leave the entry.
  **Attachments** under an entry's notes keep its maps, photos and source documents: **Attach**
  (or drop files on the strip) takes JPEG, PNG, WebP and GIF images and PDFs, up to 20 MB each and
  1 GB across all novels; the line under the strip says how much is used. Lantern keeps each file
  exactly as uploaded. Select an image to see it full size (← and → go through the entry's
  images); PDFs open in a new tab. Each tile's ⋯ menu edits its caption, moves it left or right,
  downloads it or removes it. Attachments are private like notes: they aren't in exports, review
  links, search or anything sent to Claude, but they are in the nightly backup. The entry list
  shows a paperclip and count, and the link peek beside the page shows an entry's images and lists
  its PDFs. Attaching and changes need a connection; images already seen still show offline.
- **Submissions:** the **Submissions** view keeps everything about sending the novel out, in
  three tabs. It's all private: never in the book, exports or review links. It's in the nightly
  backup, reads from this device offline, and needs a connection to change.
  The **Submissions** tab, where the view opens, is the record of everywhere the novel has gone.
  **Record a submission** (there, or on a **Where to submit** row) notes who it went to, the day,
  which milestone it sent, which letters went (those the recipient wants are checked), the sample
  ("First 3 chapters", filled in from what they want), when a reply is due (from how long they
  usually take, or **No reminder**) and whether it's exclusive. Lantern saves any unsaved letter
  first and keeps a copy of each letter as it was that day, so later edits never change the
  record; before **Record** it warns about an exclusive elsewhere, an open submission to the same
  place, or an earlier no. **Export the sample** builds the sample from the milestone as a Word
  file: whole chapters, or whole paragraphs up to the pages (250 words each) or words asked for.
  **Record a reply** notes a request, a no, an offer, no reply or a withdrawal; after an offer
  Lantern lists your other open submissions so you can tell each one. A reply that's overdue
  appears under **Overdue** (with **Nudged**, which moves the reminder four weeks on, and **Change
  date**), and a request for more under **To send** with **Record sending**. Lantern never marks
  anything as no reply by itself. Overdue replies and requests also show as a line under the
  novel on the shelf, and the overdue count on the **Submissions** button. Select a submission to
  see its replies and what was sent. A recipient or letter used by a submission can't be deleted;
  mark the recipient **Closed to submissions** or rename the letter instead. Deleting a milestone
  leaves its submissions with its name.
  **Where to submit** lists the agents, publishers, magazines and competitions you might send the
  novel to. **Add** one with how to reach them (a web address or email address becomes a link),
  what they want (**Query letter**, **Synopsis**, and a **Sample** of chapters, pages or words),
  how long they **Usually replies in**, and your notes; agents start at 8 weeks and publishers and
  magazines at 90 days. Mark one **Closed to submissions** to keep it on the list, dimmed. Drag the
  handle (or Space and the arrow keys) to put the list in your order. **Copy from another novel**
  copies recipients from your other novels; the copies are separate.
  **Query and synopsis** keeps the novel's query letter, synopsis and other short pieces (a bio,
  a pitch), apart from the chapters: they're not in the book's word count, exports,
  review links, milestones or the checks, and writing them adds nothing to daily words.
  **Start a query letter** or **Start a synopsis**, or **New letter** for anything else. Letters
  save as you write and keep **History** like chapters do; under the editor is the word count,
  and for a synopsis about how many single-spaced pages it fills. **Copy** puts a letter on the
  clipboard with its formatting, ready to paste into an email or a form; **Export** saves a
  synopsis as a Word file. Double-click a letter's name to rename it. Writing works offline and
  saves when you reconnect; if the letter changed on another device meanwhile, Lantern asks which
  version to keep, and keeps the other in **History**.
  An AI client connected to Lantern can read all of this (see **Connect an AI client**), so it can
  help with querying, but it can't change any of it: it suggests changes to a letter in its reply,
  and you make them.
- **Continuity check:** while writing, **Check** sends the chapter on screen to Claude with
  the story guide entries it links to or names, the names of the other entries, and the synopses
  of earlier chapters. Claude returns contradictions with the story guide or earlier chapters,
  places the chapter contradicts itself, and new facts worth adding to the story guide, each
  quoting the passage; click a quote to jump to it. The panel shows what will be sent and
  the estimated cost first. For a new-fact finding, **Draft Story Guide entry** suggests a concise
  reference note from the chapter and selected passage. Review and edit the name, category,
  aliases and notes before adding it; nothing is saved automatically, and Claude never writes
  or changes the chapter. Needs Claude set up (see below); until then it says so.
- **Whole-book check:** the **Whole book** tab in the same panel sends every chapter in
  order (unsaved writing included) with the whole story guide, and reports contradictions between
  chapters, timeline problems, and where the story guide has fallen behind. Findings are grouped by
  chapter; click a quote to open that chapter at it. A run takes a few minutes, so keep the
  page open; the last result is saved and shows again on any device. Books up to about
  160,000 words fit in one check.
- **Grammar and spelling:** pick **Grammar: US English** or **Grammar: UK English** in the desk
  bar (or **Grammar off**), and [Harper](https://writewithharper.com) checks the chapter as you write and underlines problems: rose for spelling, amber for
  grammar, dotted for style. It checks when you pause for a moment, and leaves a word you're still
  typing alone until you move past it. Click or tap an underlined word to see
  the problem in a bar at the foot of the page, with its fixes, **Add to dictionary** and
  **Ignore**. Choosing one goes on to the next problem. **Previous** and **Next** (or Shift+F8 and
  F8) go through them without changing anything, **Tools → Grammar problems** starts from the
  caret, and Escape closes the bar. Harper runs entirely in the browser, so chapter text never leaves the device
  for these checks. Story guide names and aliases, and `[[links]]`, are never flagged as
  misspellings. The checks are tuned for fiction: long sentences and quotes left open across
  the paragraphs of a long speech aren't flagged, and inside dialogue only misspellings and
  repeated words ("the the") are, so characters can speak in fragments and say "gonna" or "ok".
  The checker downloads once (about 8.5 MB compressed), then works offline. With grammar
  checking on, it starts downloading in the background soon after you open a novel, so the
  first check doesn't wait for it; until it's ready, **Grammar problems** says **Checking…**.
  With Save-Data on, or on mobile data or a very slow connection, it waits until a chapter is
  first checked instead. With Grammar off, it's never downloaded. The US/UK choice, the dictionary and ignored problems belong to the
  novel, so every device checks it the same way; words added or problems ignored offline are
  sent when you reconnect. Each device keeps its own on/off setting. Words added on a device
  before dictionaries belonged to novels are copied into that device's existing novels the
  first time each is opened. With Grammar off, the browser's own spellcheck is used instead.
- **Prose lens:** choose a lens in **Tools** to mark one habit of style in the chapter while you
  revise. **Lens: Filter words** marks verbs that put a character between the reader and the scene
  (*saw*, *felt*, *noticed*, *seemed*). **Lens: Echoes** marks a word used again soon after its last
  use, counting *look*, *looked* and *looking* as one word, and says how many words lie between.
  Common words and anything in a `[[link]]` aren't marked, and echoes don't cross a heading or scene
  break. **Options → Distance** sets how far apart two uses can be: **Near** (30 words), **Medium**
  (75) or **Far** (150). **Lens: Rhythm** tints each sentence by its length: faint for 1 to 8 words,
  stronger for 9 to 20, and strongest for 21 or more. It underlines a run of four or more sentences
  in one paragraph that are all within three words of the same length, and **Next** goes from run to
  run. **Lens: Adverbs** marks adverbs ending in *-ly*, but not words like *only*, *family* and
  *friendly*, or words in the novel's dictionary. **Lens: Dialogue** underlines dialogue tags other
  than *said* and *asked* (*murmured*, *snapped*), and runs of six or more lines of speech with no
  speaker named. *Said*, *says*, *asked* and *asks* are only tinted, so you can see how thick they
  are; **Next** passes over them. It goes by the verb's place beside the speech, so now and then it marks
  an action, such as *offered* in "“No?” He offered his hand." A mark means "look here", not "this is wrong". A bar at the
  foot of the page counts them; **Previous** and **Next** select each in turn, so **Add note** goes
  on it, and clicking a mark goes to it. **Options → Skip dialogue** leaves out what characters say (a
  sentence that is only partly speech still counts in Rhythm); it's on to begin with. Each device remembers its options. Story guide names aren't marked. To
  keep a word you repeat on purpose, go to its mark and choose **Ignore**: that lens stops marking it
  in this novel, on every device (in Echoes, in all its forms; in Dialogue, only the form you ignored). **Options** lists the ignored words,
  each with **Mark again**. Both need a connection. **Close**, or
  Escape in the bar, turns the lens off. The marks never change your text, and are put away in Focus
  mode and, on a phone, while you're editing. The lenses run on
  your device and work offline. The
  lens stays on through a reload, but only in that tab.
- **Continue writing:** open a novel from the shelf to return to its last-used chapter on this device. If that chapter is no longer available, Lantern opens the first chapter instead.
- **Themes:** pick **Lantern**, **Hearth**, **Pine**, **Tide**, **Shadow**, **GitHub Dark**, **GitHub Light**, **Clay**
  (warm greys and terracotta, like the Claude desktop app), **Halloween** (pumpkin orange on
  aubergine black), **Christmas** (cranberry red and gold on evergreen), or **Parchment** (a light theme) from the menu on the shelf or in the desk bar. Each device remembers
  its own choice. On tablets and smaller laptops the theme menu is under **More**, so the desk bar stays one row.
- **Theme designer:** choose **Design a theme…** at the bottom of the theme menu. Start from any
  built-in theme and change its background, panels, lines, text, lamp, warning and done colours,
  with a colour picker or by typing a hex code. The whole app shows each change as you make it,
  and **Readability** flags any pair of colours that's hard to read (you can still save). **Save
  theme** keeps it on this device and switches to it; your themes appear under **Your themes** in
  the theme menu. To use a theme on another device, choose **Export theme code**, copy it, and paste
  it into **Import theme code** there. Leaving without saving puts your saved theme back.
- **The lamp:** the light behind the page brightens as you write. With a daily goal it reaches
  full glow when you meet the goal; without one, at 1,000 words in a session.
- **Daily goal and streak:** the panel at the top of the shelf shows today's words, your
  streak and the last 12 weeks. **Set a daily goal** to count only days that meet it toward the
  streak; with no goal, any day with writing counts. Today never breaks a streak before it ends.
  Words are net (deleting counts against the day), credited to your local date, and restoring a
  version from History doesn't count; your edits after a restore do.
  The panel also shows words revised (inserted and deleted words). Turn on **Count revising toward my streak**
  to count a day when either net words or revised words meet the goal; it's off by default.
- **Analytics:** open **Analytics** in a novel. It has two tabs, and remembers the last one on this
  device. **Writing** shows net writing and revision, active days and writing-time patterns for
  the range you choose (30 days, 90 days, a year or all time). Target pace always uses the last
  30 days. The range is remembered on this device too. It also shows chapter progress and stalled
  chapters.
  **Where your words went** lists the chapters you worked on in the range, with net and revised
  words for each. Select a title to open it.
  **Sessions** groups your saves into sittings. A pause of more than 30 minutes starts a new
  one. It shows how many sessions you had, how long they usually last, and your words per hour in
  longer sessions. Writing done offline is counted when it syncs, but isn't used for words per
  hour.
  **Records** shows your best day, best week and longest run of writing days on this novel in
  the range. It is separate from your streak on **Today**.
  Target pace uses days with net writing; a projected finish date appears only when a target length
  and enough recent writing data are available. Restores, moves and accepted AI drafts are excluded.
  Set a target length and date to see how many net words per week you need, alongside your average
  weekly pace across the last 30 calendar days. The **Revision checklist** lists chapters still
  **Drafting** or **Revising**, and chapters with open margin notes, in reading order. Select the note
  count to open that chapter's **Notes**.
- **Revision pass:** open **Revision pass** in a novel to gather open margin notes, reader feedback,
  findings from the latest chapter and whole-book checks, and AI drafts waiting for review. Each item
  opens its chapter or passage. Mark notes, reader feedback and check findings done from the list;
  review AI drafts in the chapter and accept or discard them there. Chapter check findings are saved
  across devices. Older chapter checks stay on the device where they were run. Run a check again
  to replace that chapter's earlier findings in the list.
  **Book** measures the manuscript as it stands, from saved text (unsaved drafts aren't counted) and
  scene cards; it needs a connection (except **Habits**, below) and changes nothing. **Lengths** lists every chapter in reading
  order, under its act with the act's share of the book, as a bar split into its scenes (the
  passages between scene breaks). A dashed line marks your typical (median) chapter. A chapter or
  scene at twice the typical length or more is marked **Long**, and at half or less **Short**, with
  how many times typical it is; chapters are marked once the book has 5 chapters with text, scenes
  once it has 8. Select a chapter to list its scenes (named after their scene cards) and cards not in
  the text; select a scene to open the chapter there, or **Open** for the chapter. **Revision
  status** shows every chapter in a strip sized by words (outlined for Drafting, half filled for
  Revising, filled for Done), with chapter and word totals per status, and counts scene cards by status.
  **Point of view** and **Locations** come from scene cards tied to passages: each one's words,
  share and scenes (names match ignoring capitals and spaces, and names
  that find the same **Story Guide** entry, by its name or another name you gave it, are one row under
  the entry's name; select it to open the entry), cards with it not in the text, and
  the words in carded passages with none. Shares are of the words in passages with cards, and the
  panel says how much of the book cards cover. Under each point of view, a strip shows the
  chapters it appears in; when it goes unseen for more than a quarter of the book, Lantern says
  where (select it to open the chapter after the gap). **Locations** lists the ten largest, then
  **Show all**. **Dialogue** shows each chapter's share of text inside quotation marks, against a
  line for the whole book; select a chapter for its scenes. Lantern finds dialogue only by
  quotation marks, so speech marked with dashes, or not marked, isn't counted.
  For **Character appearances**, enter names separated by commas in the **Characters** field on a
  scene card. Only cards tied to the text count. Select a name to see its scenes or select the
  longest gap to jump to the scene where the character returns. Names in the **Story Guide** are matched
  here too, and **Open in Story Guide** opens the entry. Your scene cards keep the names as you typed them. Untagged scenes can make a gap look
  longer. In **Milestone comparison**, choose a saved milestone to see chapters added, removed,
  renamed, reordered, or edited, even when the word count stayed the same. Select **Open** to review
  a chapter's changes without changing the current draft.
  **Habits** finds what you repeat across the whole book, which the **Prose lens** can't show a
  chapter at a time. Choose **Look for habits**. Lantern reads every chapter as it is on this device,
  with drafts that aren't saved yet, as **Search** does; the rest of **Book** measures saved text only.
  **Stop** ends it, and if a chapter can't be read Lantern says which and counts nothing.
  **Repeated phrases** lists the 50 phrases of three to seven words you use most, from four uses up,
  with how many times and in how many chapters. *My*, *your*, *his*, *her*, *its*, *our* and *their*
  count as one word, so "shook his head" and "shook her head" are one phrase. Phrases made only of
  common words and Story Guide names aren't listed, and a phrase never runs past the end of a sentence
  or line. Select a phrase to see each use under its chapter, and a use to open the chapter with it
  selected. A phrase in the list means "look here", not "this is wrong". **Skip dialogue** leaves out
  what characters say; it's on to begin with, and this device remembers it. Choose **Ignore** to take a
  phrase off the list in this novel on every device. It goes under **Ignored**, where **Mark again**
  brings it back; both need a connection.
  **Crowded words** lists, under each chapter, up to five words it uses much more than the rest of the
  book does: at least 6 times, and at least 4 times as often for the chapter's length. *Look*, *looked*
  and *looking* count as one word. Common words, Story Guide names and words you ignored in
  **Lens: Echoes** are left out, and so are chapters under 500 words. It needs three chapters with text.
  Select a word to open the chapter at it with **Lens: Echoes** on. Echoes keeps its own
  options and marks only uses near each other, so it may mark fewer than Habits counted; if it marks none,
  Lantern says why. **Openings and endings** shows the first or last sentence of every chapter, and
  marks chapters that share the first two words, or the last two. It also says how many open and close with
  speech, so **Skip dialogue** doesn't change it. Select a row to open the chapter at that sentence.
  The results stay while the novel is open, so you can open a use, come back to **Book** and carry on
  where you were. They are for the text as it was read: if chapters may have changed since, a note says
  so beside **Look again**, which reads the book afresh. Splitting or joining chapters clears them, as do
  closing the novel, locking Lantern and reloading the page. Habits works in English, runs on your device
  and sends your text nowhere.
- **Import:** bring in a manuscript you already have with **Import a manuscript** on the shelf (a new
  novel) or **More → Import chapters** in a novel (added after its last chapter). Lantern reads Word
  (.docx), Markdown (.md, or a .zip like the one **Export** makes) and plain text (.txt) on this
  device; nothing is saved until you press **Import**. A ZIP from **Download everything** restores
  a whole novel instead (see below). For manuscripts, a preview shows the chapters it found: choose
  where chapters start (headings, "Chapter …" lines or page breaks), rename, merge or split
  chapters, and leave out a title page or contents. Italic, bold and scene breaks come across, and
  Word comments (with their replies) become margin notes on the passages they were attached to,
  unless you untick them; images, tables and footnotes don't, and the preview lists them (footnote
  text included). An import lands whole or not at all, and imported words don't count toward your daily
  goal, streak or analytics.
- **Download everything:** at the foot of the shelf, **Download everything** saves one zip of
  every novel, archived ones included, for a copy that doesn't depend on Cloudflare. Each novel is
  a folder: the same Markdown files as **Export → Markdown**, one file per **Story Guide** entry
  (with its relationships),
  your scene cards (with their threads) and margin notes as readable lists, your cuts in `cuts.md`, letters, attachments under their own
  names, and `lantern.json` with all of it as data. To bring a novel back, pick the zip in
  **Import a manuscript** on the shelf, choose the novel under **Novel**, check the counts and
  press **Restore**. This makes a new copy with its settings, chapters, acts, **Story Guide** with
  the relationships between its entries,
  **Scenes** with their threads and anchors, margin notes (including resolved notes and reader attribution),
  **Cuts**, letters, original attachments, recipients, submissions, replies, sent-letter copies, and the
  publication pages and settings from **Export**, with the EPUB cover pointing at the restored image.
  You can rename the new novel; chapter layout stays fixed to keep anchors intact. Archived
  novels stay archived. Restoration adds no daily words and lands whole or not at all; after
  a connection failure, **Try again** retries the same restore without making a duplicate.
  History, milestones, review links, AI drafts and attachment thumbnails aren't restored; milestone
  names on submissions remain, without links. Follow-ups to submissions absent from the ZIP
  are kept without those links, with a preview warning.
  Relationships to entries in a series' **Story Guide** aren't restored from a ZIP, which doesn't hold
  the series guide; each entry's own file still lists them.
  The nightly backup keeps those, History, milestones and AI drafts.
  Older ZIPs keep their stored final newlines and cannot recover sent-letter copies; the preview
  warns about this. Missing files or text stop that novel's restore rather than silently dropping
  work; other healthy novels in the ZIP can still be selected.
  The ZIP can expand to at most 64 MB on this device, and each novel's restore (its text plus
  attachments, which grow by a third when sent) must fit in 24 MB; the preview says when a novel
  is too large. Manuscripts are limited to 500 chapters, 20 MB of text,
  and 5 MB per chapter, with up to 5,000 items per other metadata list.
  The usual 20 MB attachment and 1 GB shelf attachment limits still apply.
  Keep larger ZIPs and use the nightly backup restore instead.
  It needs a connection, and unsaved writing still on a device isn't included until it syncs.
  If a chapter comes out with no text, `Empty chapters.txt` at the top of the zip lists it. Chapters
  Lantern last counted words in are listed first, under **Text missing**: open them in Lantern, and
  if they're empty there too, restore them from **History** or the nightly backup.
- **Export:** the Export button in a novel saves it as a Word manuscript (.docx: standard
  manuscript format with a title page, running header and `#` scene breaks), a typeset PDF
  for reading or printing, an EPUB e-book, or a Markdown .zip (a file per chapter plus the whole
  book). Files are built in the browser
  from what's on screen, unsaved writing included, so export works offline too. A heading at
  the top of a chapter that repeats its title is dropped, and `***`, `---` or a lone `#` marks
  a scene break.
- **Publication pages and settings:** open this section in **Export** to keep a title page,
  copyright, dedication, epigraph, acknowledgements and about-the-author page with the novel.
  These optional Markdown pages are not chapters and do not count toward writing totals.
  Save the publication author, series, language tag and print trim there too. Choose an EPUB
  cover from JPEG/PNG attachments already on a **Story Guide** entry or scene card: only that
  selected image will be published, never its private caption or other research. An image
  whose **Story Guide** entry or chapter is in Trash can't be the cover: restore it from Trash
  or choose another.
  Loading and saving settings need a connection. A stale save keeps your form text and asks
  you to reopen **Export** to load the other device's version. Closing with unsaved changes
  asks before discarding them. Nightly backups and **Download everything** keep these settings
  and pages, and restoring a novel from its ZIP brings them back.
  For the current novel's EPUB or PDF, choose **Include saved publication pages and settings**.
  EPUB puts the cover and front matter before the story, and acknowledgements and author page
  after it, with saved author, series and language metadata. Ordinary exports and milestone
  exports remain chapter-only.
  PDF makes an interior at 5 x 8, 5.5 x 8.5, 6 x 9 inches or A5, with embedded fonts,
  chapter openings, alternating book/author running heads and page numbers. The title page
  is unnumbered; all following pages count from 1, including matter. Margins are a generous,
  symmetric 0.75 inches, not mirrored. There is no bleed, wraparound cover or automatic
  recto-only pagination. Proof the file against your printer's requirements before publishing.
- **Novel target:** under the novel's word count, **Set a target length**, optionally with a
  finish date, to see progress and the words a day needed to make it.
- **Saving:** every keystroke is kept on the device first (IndexedDB), then saved about a
  second after you pause. When you're offline it keeps retrying, and reloading is safe. If the
  browser blocks local draft storage, Lantern reports it and won't open a chapter it can't
  safely check for an unsaved draft.
- **History:** the History button shows earlier versions of the open chapter. Lantern keeps a
  copy at most every 10 minutes while you write, plus one before every restore, whole-book
  replacement and accepted AI draft, and before you replace another device's version. Pick one to read it, or switch to
  **Compare with current draft** to see added, removed and changed lines, with the changed words
  highlighted, including unsaved edits.
  Refresh the comparison to include newer edits. To revert the chapter, use **Restore this version**
  at the bottom of the panel; it asks before changing anything. Restoring
  is itself undoable from History. Copies live in R2 under each chapter's `history/` folder.
- **Offline:** once a novel has been opened online, the app, the shelf and every chapter of that
  novel are kept on the device, so Lantern opens and lets you write with no connection.
  Chapters download in the background; opening one can use its download already in progress.
  Unsaved writing from any chapter is sent when you reconnect, with up to four closed chapters
  saving at once. The open chapter saves through its editor. Creating, renaming, reordering, deleting
  and restoring still need a connection. **Submissions**, **Timeline**, **Analytics** and the theme
  designer load on their own and download in the background for offline use. If one doesn't open
  (offline before it finished downloading, say), it says so: choose **Try again** once you're
  connected, or **Back to Write** (**Back to shelf** for the theme designer) to carry on writing.
  If Lantern was updated while the page was open, it offers **Reload** instead.
- **Two devices:** if a chapter was saved somewhere else while you were writing (on another
  device), Lantern stops and asks which version to keep instead of overwriting
  either one. With nothing unsaved, an open chapter picks up the newer version by itself.
- **Deleted chapters** move to **Recently deleted** under the chapter list. The arrow button
  puts one back at the end of the book, with its text and history intact.
- **Archive a novel:** on the shelf, hover it and use the box button. Archived novels
  move to the **Archived** section at the bottom, where the arrow button puts them back.
- **Delete a novel:** the trash button, on the shelf or in Archived. It moves to **Deleted**
  at the bottom of the shelf, where the arrow button restores it with all its chapters.
- **Series:** group novels that belong together. Under the new novel form, **Start a series**
  and name it; the series appears at the top of the shelf with your other novels under
  **Other novels**. Use **Add a novel** to put a novel in it (a novel is in one series at most, so
  choosing one from another series moves it). Each novel shows its place, **Book 1**, **Book 2**,
  and the arrow buttons change that order without touching its chapters or text; the other
  button takes it out of the series. **Rename** and the arrows beside a series' name rename it
  or move it up and down the shelf. **Remove series** asks first, then deletes only the series:
  its novels stay on the shelf. An archived novel keeps its place in its series and says so in
  **Archived**; a deleted novel comes back to its old place when restored. Changing a series
  needs a connection; offline the shelf still shows your series and says so if you try.
  **Story Guide** beside a series' name opens the series' own guide: characters, places, things
  and notes shared by every novel in it, with the same names, other names and notes as a novel's
  entries. Each name and other name can be used once per series guide; if one is taken, Lantern
  names the entry using it so you can choose another or add to that entry. Series entries are
  private: they're never in exports, review links, checks or word counts, and removing the series
  deletes them. Like a novel's guide, a series guide can be read offline once opened, but
  changing it needs a connection.
  **Relationships** under a series entry's notes join it to other entries of the series, as they do in a
  novel's guide. Every novel in the series shows them on its series entries, marked **series** and
  read-only; change them here. A novel can also join its own entries to the series', and the
  series guide doesn't show those: they belong to that novel. Each guide counts its own toward the
  100 an entry can have. Deleting a series entry takes all its relationships out of sight, the
  novels' included, and removing the series deletes them. They're in the nightly backup but not in
  **Download everything**, which leaves out series guides.
  **Map** at the top of the series guide draws its entries and their relationships, as a novel's does,
  and **List** goes back. A novel's own map also has the series' entries, with a dashed outline.
  Under an entry's relationships, **Mentioned in** lists the chapters across the series' novels
  that mention it, linked or not, grouped by book, as "2 links, 1 unlinked"; open one to go to that
  chapter in its novel. It counts saved chapters only, not changes still on this device, and leaves
  archived novels out unless you tick **Include archived novels**. In a novel whose own entry uses
  one of the series entry's names, `[[that name]]` reaches the novel's entry, so that name isn't
  counted there and the list says so. Chapters come 50 at a time, with **Show more chapters** for
  the rest. Finding mentions needs a connection. The same list appears under a series entry opened
  from a novel's **Story Guide**. The novel you're in is marked (this novel), and its chapters
  open in **Write**. In an archived novel, archived novels are included from the start.
  **Search series** beside a series' name finds a literal word or phrase in the saved chapters of
  every novel in it, in book order. Results are grouped by novel and name each chapter; open one
  to go to that chapter in its novel with that match selected, even if the same line appears more
  than once, and use Back to return to the results. It reads only saved chapter text: not notes, letters, reader comments, front and back
  matter, attachments, deleted chapters or changes not yet saved from this device. Archived novels
  are left out unless you tick **Include archived novels**; deleted novels never appear. Matches
  come 50 at a time, with **Show more matches** for the rest. Searching a series needs a
  connection.
  **Timeline** beside a series' name shows the scene cards of every novel in it. Cards with a
  calendar date are listed together in story order across the series. Day numbers (`Day 3`) count
  from each novel's own Day 1, so each novel's day-numbered cards get a list of their own and are
  never matched against another novel's days or dates. Cards at the same time follow book order,
  then chapter and scene order. Cards with no story time, or one Lantern can't read, are under
  **No story time** in book and reading order. Each card shows its story time as Lantern reads it
  and as you wrote it, with its novel and chapter; select a title to open the card in its novel's
  **Scenes**. The series timeline leaves out archived novels unless you include them, can be read
  offline once opened, and never changes a card.
- **Backups:** the last line on the shelf says when Lantern last made a complete backup. If
  two days pass without one, the line is outlined and says what went wrong and where to look.
  If an off-site copy is set up, a second line says which backup it last copied, or how many
  files it has left while it catches up. It's outlined if three days pass without a copy, or
  straight away if a setting is missing.
