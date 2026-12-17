# Writing on phones: implementation spec

> **Status: Shipped** — Phase 3, item 3; [PR #264](https://github.com/BrendonKing32/lantern/pull/264).
> This is the original build spec; its numbered steps and notes about
> the former behavior are historical. Use the current code and README for shipped behavior.

Phase 3, item 3 (see [`docs/roadmap.md`](../roadmap.md)). A writer should be able to use a few
minutes away from the desk to write in a chapter, capture an idea, or read without bringing up
the keyboard.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If this spec is wrong against the code, say so in
the pull request instead of inventing a different design.

## 1. Decisions

1. **Keep one chapter editor and one save path.** Phone writing uses `ChapterEditor`, IndexedDB
   drafts, the existing version-checked saves, History, retry and conflict choices. It is not a
   second editor or a separate copy of the chapter.
2. **Reading is still a choice.** A chapter opens in reading mode on a phone, as it does today.
   **Edit** opens writing mode; **Done** returns to reading. Neither mode switch changes the
   chapter text or discards a pending draft. Opening another chapter starts in reading mode.
3. **Writing shows the markdown as plain text.** The writer sees and edits the actual characters,
   including markdown markers and `[[links]]`, without rendered formatting, scene labels or
   margin panels covering the text. Do not convert, normalize or rewrite the text when switching
   modes. Reading mode keeps the existing presentation.
4. **Quick capture belongs to a novel.** From the shelf the writer chooses a novel and creates
   either a **Story Guide** note or an unassigned **Scenes** card. These are the existing objects,
   not a new inbox or a chapter margin note. They can be edited and filed in their usual views.
5. **Chapter writing works offline; capture needs a connection.** Creating a note or scene card is
   a structural action, like creating one in the novel today. Do not silently queue it or claim
   it is saved on the device. Say a connection is needed, and retain text in the open form if a
   request fails. An uncached chapter cannot be opened offline.
6. **No new colours or dependencies.** Use the existing theme tokens and controls. The desktop
   editor and all themes, including Parchment, keep working.

## 2. Step 1: a phone-sized chapter editor

### 2.1 Modes and layout

- At the existing phone breakpoint (`max-width: 600px`), keep **Chapters**, **Edit** / **Done**
  and **More** reachable. The chapter opens unfocused, so reading does not summon the keyboard.
  Tapping **Edit** enters writing mode without automatically focusing the editor; tapping the
  text places the caret and opens the keyboard. **Done** blurs the editor and returns to reading.
- Writing mode uses the existing CodeMirror document and save callbacks, with a phone-only
  presentation compartment that shows literal text (including markdown syntax). Disable visual
  markdown decorations, link widgets and scene labels in this mode, not the underlying content
  or desktop extensions. Keep ordinary selection, undo, paste, native keyboard composition and
  spellcheck usable. Reconfigure presentation without remounting the editor or resetting its
  document, selection or undo history. Restore the normal presentation in reading mode and when
  the viewport leaves the phone breakpoint.
- Give the text the available width, wrap long lines and keep the caret scrollable into view.
  Use the visible viewport when the on-screen keyboard opens or closes, without assuming all
  browsers resize it the same way. Respect safe-area insets, orientation and enlarged text. At
  phone widths there is no persistent sidebar or side panel beside the text; **Chapters** remains
  a dismissible drawer. A panel already open when writing starts must close without losing any
  unsaved chapter text. Other views remain reachable under **More**.
- Keep the chapter save state visible with the keyboard up, including **Writing**, **Saving**,
  **Saved**, offline, signed-out, storage error and **Choose a version** states. Do not cover
  the caret or the conflict notice with the status bar. The conflict notice and both choices
  must be reachable by touch and keyboard at phone width, including with the keyboard open.
  The status must describe the real save state, not just whether the form has focus.
- Switching modes, chapters, orientation or views must not clear, overwrite or send a draft under
  a different base version. If another device has saved the chapter, use the existing conflict
  flow: keep the local text or switch to the other version, with the existing History protection.
  Do not hide a storage failure, conflict or signed-out state behind reading mode.
- Touch targets should be at least 44 CSS pixels, controls must have accessible names and visible
  focus, and status changes must remain available to assistive technology. The layout must remain
  usable with a hardware keyboard and at 200% zoom.

### 2.2 Tests and manual checks

- Test the read-first state, **Edit** / **Done**, no automatic focus, selecting another chapter,
  breakpoint changes and preservation of text, selection and undo across mode switches. Include
  markdown markers, scene breaks, links, non-ASCII text and multiline paste.
- Exercise the real draft and save path: offline editing and reload, reconnect and sync, a stale
  version conflict and each resolution, draft-storage failure and signed-out/error states. Verify
  that mode switches neither discard the local draft nor mark an unsent change as saved.
- Test that scene labels and side panels do not obscure writing, that reading restores the normal
  presentation, and that desktop behavior is unchanged.
- In a phone browser or device emulator, check portrait and landscape with the software keyboard
  open and closed: caret, status, conflict choices, drawer, safe areas, scrolling and enlarged
  text. Check a light and a dark theme. Record any browser limitations in the PR.
- Update **Using it** in the README for the phone modes and their save behavior.

### 2.3 Notes from implementation

These clarify section 2 against the code; they don't change the decisions in section 1.

- **What the presentation switch covers.** `ChapterEditor` keeps one CodeMirror view. Writing mode
  on a phone swaps one compartment between the styled presentation (`prosePresentation` in
  `src/editorSetup.ts`: syntax highlighting, heading/quote/list/scene-break line classes and
  underline marks; the `[[link]]` marks and their click; note highlights, the note gutter and the
  highlight click) and a plain one that only adds the `cm-plain-text` class. Scene labels are
  switched off through their existing compartment. The markdown language, its list-continuing
  Enter and Backspace, the formatting shortcuts, `[[` completion and the note anchors stay in both
  modes, so behaviour and saved notes don't change, only what is drawn over the text.
- **Breakpoint and orientation.** Most phones are wider than 600px in landscape, so turning one
  sideways shows the tablet layout: styled and always editable, as on any wider screen. The writing
  mode is not reset by crossing the breakpoint (it was before this step); coming back below 600px
  on the same chapter returns to the mode the writer left. Opening another chapter still starts in
  reading mode.
- **Panels.** At phone widths History, **Notes**, the check, link and scene peeks and the AI draft
  fill the screen, so none sits beside the text. Before this step they also covered the desk bar,
  so **Edit** couldn't be reached while one was open. They now open below the bar (`--desk-bar-bottom`
  on the root, measured by `followDeskBar` in `src/phoneWriting.ts` because larger text wraps the
  bar), and the bar and its menus sit above an open panel, so **Chapters**, **Edit** / **Done** and
  **More** stay in reach; the **Chapters** drawer sits above both. Entering writing mode on a phone,
  by **Edit** or by turning back to portrait while writing, closes any open panel, and writing mode
  closes the AI draft review. Opening one from **More** while writing is the writer's choice;
  closing it returns to writing with the text untouched.
- **Keyboard.** The editor follows `window.visualViewport` and sets `--keyboard-inset` on the root
  to the part of the window the keyboard covers (0 when the browser resizes the window instead).
  The status bar sits on the keyboard, and a CodeMirror scroll margin keeps the caret above the
  status. Nothing changes while no keyboard is up, so desktop layout and scrolling are as before.
- **Conflicts.** With the conflict notice possibly far above the caret, the phone status
  **Choose a version** is a button that moves focus to **Keep what's on this screen**. The
  existing History protection applies as before: keeping this screen's text keeps the other
  device's text in History; switching to the other version replaces the editor (a new undo
  history, as on desktop) and does not keep the local text in History.
- **Edit / Done** is a single button whose label names the action, so it carries no
  `aria-pressed`. Neither switch focuses the editor; **Done** blurs it.
- **Browser tests** (`e2e/phone.spec.ts`) run in desktop Chromium at 390×844. It has no on-screen
  keyboard, so the keyboard case stands in a smaller `visualViewport`. Real-device checks (iOS
  Safari, Android Chrome, enlarged text, landscape with the keyboard up) remain manual.

## 3. Step 2: quick capture from the shelf

### 3.1 Writer's flow

- Add **Quick capture** on the shelf, available at phone and desktop widths. The form asks for an
  active novel, **Note** or **Scene card**, a title and optional text. It never silently chooses
  a novel. An empty shelf explains that a novel must be created first. Archived and deleted novels
  are not offered.
- **Note** creates a `kind: "note"` entry in the chosen novel's **Story Guide**: title is its
  name and text is its body. The writer can find, rename, change its kind or delete it there.
  This is not a passage-anchored **Notes** item. Enforce the existing Story Guide name rules and
  name/alias uniqueness; show a conflict in the form so the writer can choose another title.
- **Scene card** creates a planned, unassigned card with the title and text as its summary. It
  appears under unassigned cards in **Scenes**, where it can be edited and placed or linked to a
  passage later. Creating it does not create or alter chapter text.
- Apply existing title and body limits visibly in the form (Story Guide name 120 characters,
  body 200,000; scene summary 2,000, and the existing chapter/scene title rules). Do not silently
  truncate what the writer entered. Keep the text exactly as entered apart from the existing title
  cleaning rules. Do not count capture text as chapter words or daily writing.
- Show **Saving** while submitting and **Saved** only after the server confirms. On success offer
  **Capture another** and a link to the relevant **Story Guide** or **Scenes** view of that novel;
  neither action creates a second copy. Extend navigation to open that view and select the new
  entry or card; the current route only identifies a project and chapter. Closing an unsaved form
  asks before discarding its text.
  On a validation, sign-in or network error, keep the fields and explain what happened and what
  to do next. If offline, disable submission and say “Quick capture needs a connection. Reconnect
  to save.” A connection lost during submission is not proof that the server did not save it.

### 3.2 Atomic, retryable creation

The existing Story Guide creation accepts a body, but scene creation currently creates a blank
card and edits it in a second request. Quick capture must not lose the typed summary between
those requests or create duplicates after a lost response.

- Add one authenticated `POST /api/projects/:id/captures` for both kinds, with a client-generated
  UUID `captureId`, kind, title and text. Validate the active project and the same field rules as
  the corresponding existing creation/update paths. Return `{ kind, id }` for the created object,
  validated in `src/schemas.ts`. Reject invalid or over-limit input instead of truncating.
- Write the complete note or unassigned card and an idempotency receipt in one D1 batch. The
  receipt stores the capture id, project, a hash of the submitted kind/title/text, kind and object
  id, not a second copy of the note or card text. A retry with the same id and payload returns
  the same `{ kind, id }`, even if the object has since been edited or deleted; a different
  project or payload with that id is a 409. Concurrent identical requests must create only one
  object. If a batch fails, neither the receipt nor the object is visible. Preserve the existing
  project's update semantics.
- The receipt table is in the historical migration `migrations/0036_captures.sql`. Include it in
  backup and restore ordering (`worker/backups.ts`); make project deletion and restoration
  consistent with the receipt's project reference. Do not add a queue to IndexedDB.
- Generate the id once per submission. On an uncertain result, **Try again** sends the exact same
  id and payload. Do not allow the payload to change under that id: if the writer wants to edit
  it, first resolve the uncertain submission by retrying, then start a new capture. The open form
  must explain this. Do not automatically retry with a new id. If the page is closed or reloaded
  before confirmation, the form is not an offline draft; explain that the writer should check
  **Story Guide** or **Scenes** before trying again.
- On success, refresh or invalidate the relevant cached list so later offline reads do not show
  an older list as if it included the capture. A failed refresh must not turn a confirmed creation
  into a second submission. If the returned object no longer exists, say so instead of recreating it.

### 3.3 Tests and manual checks

- Worker tests use the real SQLite D1 double: both kinds create complete ordinary objects in the
  selected project, with no chapter changes or writing counts. Cover invalid projects, limits,
  duplicate Story Guide names, same-id retry, changed-payload/project 409, simultaneous retries,
  failure of the batch and backup/restore of receipts.
- Form tests cover choosing the novel and kind, validation, offline and signed-out states,
  failure without losing text, uncertain-response retry with the same payload, success without
  duplicates, and navigation to the saved object. Verify an empty shelf and archived novels.
- Manually capture each kind from a phone-sized shelf, find and edit it in its usual view, and
  check the offline and failed-request messages. Update **Using it** in the README to distinguish
  Story Guide notes from passage notes and to state that capture needs a connection.

### 3.4 Implementation details

Clarifications checked against the code while building this step; they don't change the design.

- **Request and answers.** `POST /api/projects/:id/captures` takes `{ captureId, kind: "note" |
  "scene", title, text? }` and answers `201 { kind, id }`; a retry of the same capture answers
  `200` with the same body. Refusals carry a `code`: `invalid` (with `field: "title" | "text"`),
  `name_taken` (409, `field: "title"`), `project_archived` (409), `project_missing` (404),
  `capture_reused` (409) and `not_saved` (500, the batch failed and nothing was written).
- **Field rules.** The rules live in `shared/captures.ts` for both the form and the Worker. A title is
  required for both kinds: a scene card does not fall back to “New scene” as the blank-card path does.
  A note's title is trimmed and loses `[`, `]` and `|`, as `cleanName` in `worker/handlers/bible.ts`
  does; a card's title is trimmed. Limits are checked after that cleaning, in JavaScript string
  length as the existing `slice` limits are. Text is never trimmed. The existing creation and update
  paths still truncate silently; only capture rejects.
- **Writes.** A note is a `kind: "note"` entry with no aliases and leaves the novel's `updated_at`
  alone, as `createEntry` does. A card is planned, unassigned and placed after the other unassigned
  cards in the same statement, and bumps the novel's `updated_at`, as `insertScene` does. Both
  inserts, and the receipt, run only while the novel is neither archived nor deleted; the receipt
  insert requires the object row, so the batch lands whole or writes nothing.
- **Receipts.** `migrations/0036_captures.sql` adds `captures (id, project_id, input_hash, kind,
  object_id, created_at)`; `input_hash` is SHA-256 of the submitted kind, title and text, exactly
  as sent. The receipt is checked before the novel, so a retry still reports what the first request
  made after the novel is archived or deleted. Novels are only ever soft-deleted and restored, so a
  receipt's novel row always exists. A request that fails after a simultaneous identical one has
  landed (on the receipt key, or on the note's name that request just took) answers with that
  request's result. `captures` is backed up after `imports` and cleared before `projects`.
- **Uncertain results.** The form treats no answer, an answer it can't read and any 5xx except
  `not_saved` as “maybe saved”. Every other refusal is “not saved”: the text unlocks for editing and
  the next **Save** uses a new id.
- **Navigation.** `#/p/:projectId/guide/:entryId` and `#/p/:projectId/scenes/:sceneId` open the
  novel at **Story Guide** or **Scenes** with that entry or card selected. The novel view then returns
  the address to its usual chapter route, as it does today.
- **Saved lists.** After a confirmed capture the form fetches the Story Guide or scene list and saves
  it on the device; if that fails, it drops the saved list instead. The fresh list also shows
  whether the object still exists.

## 4. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Write comfortably in a chapter on a phone | `main` |
| 2 | Capture a note or scene card from the shelf | `main` |

The steps can run in parallel. Each PR body names its step and ends with `Fixes #<issue>`.
