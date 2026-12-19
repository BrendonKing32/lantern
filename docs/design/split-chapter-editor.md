# Split the chapter editor: implementation spec

> **Status: Shipped** — [PR #311](https://github.com/BrendonKing32/lantern/pull/311), [PR #314](https://github.com/BrendonKing32/lantern/pull/314), [PR #318](https://github.com/BrendonKing32/lantern/pull/318), [PR #321](https://github.com/BrendonKing32/lantern/pull/321), [PR #323](https://github.com/BrendonKing32/lantern/pull/323) and [PR #324](https://github.com/BrendonKing32/lantern/pull/324) implement the six steps.

Split `src/components/ChapterEditor.tsx` (1,268 lines) into smaller pieces without changing how the
writer uses Lantern. The novel-view split ([spec](split-novel-view.md)) made `ProjectView.tsx`
smaller; the chapter editor is now the largest component, and it sits on the save path. Implement
one numbered step per pull request, in order. Each step must leave `main` working: `npm test`,
`npm run typecheck`, and `npx vite build` pass. Run the browser tests named for the step. If the
code no longer matches this spec, describe the difference in the pull request instead of
inventing a different design.

Repository conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
This is a refactor. It is not a redesign of saving, a new state library, or a change to the API,
the database, or what the writer sees.

## 1. Decisions

1. **The writer's text and saves do not change.** Keep save timing (`SAVE_DELAY` 1,200 ms, retry
   5,000 ms, 400 ms follow-up, 300 ms after recovering a draft), IndexedDB drafts (`src/local.ts`:
   `drafts.read/adopt/write/acknowledge/clearOwned`, draft generations and ownership), sync
   (`src/sync.ts`: `loadChapter`, `rememberSaved`, `openEditors`, `moveRetryDelay`), version
   checks, History snapshots (`keepCopy` "restore"/"conflict"), the conflict notice and both of its
   choices, and daily words (revised words, `notWritten` for accepted AI drafts, the initial count).
   A refactor must not start a second save, drop a save, reorder a save against a draft write,
   replace unsaved text, or change which device's text wins.
2. **Everything else the editor does stays the same.** The AI draft notice, review panel, side by
   side comparison and remembered split; Accept and Discard and their error messages; `[[link]]`
   marks, completion and clicks; scene labels; margin notes and their markers; grammar and the
   browser spellcheck fallback; read aloud, its player, voices and follow; focus mode (typewriter
   and dimming); reading mode and phone plain-text editing; the on-screen keyboard margin;
   markdown formatting shortcuts, the scene-break keymap and CodeMirror's own search keymap.
3. **The editor's lifetime stays the same.** `ProjectView` mounts `ChapterEditor` with
   `key={selected.id}`, and leaving **Write** unmounts it. Inside, a new CodeMirror view is made
   only when `editorKey` changes (restore, **Switch to the other version**, an accepted draft, or
   remote text arriving while the view is out of step). Do not add a remount, keep a hidden
   editor, or recreate the editor when an option changes: options keep switching through
   compartments. The `extensions` array must keep one identity for the life of the component, or
   `@uiw/react-codemirror` reconfigures the editor.
4. **One owner for the save session.** The text, version and dirty/blocked/in-flight refs, the
   pending save timer, `keepCopy`, `replacementBase`, `revisionEpoch`, `revisionToken`,
   `draftGeneration`, `editSerial` and `pendingRevised` stay together in one place. No piece gets
   its own copy of the text or version; pieces receive read functions and callbacks.
5. **Hooks and effects keep their order.** React runs effects, and their cleanups, in the order
   they are declared. Moving an effect into a hook moves it to wherever the hook is called. Call
   the hooks so the overall order of effects is unchanged, and record the order in each PR.
   In particular the `controls` effect, the load effect (with its unmount flush) and the remote
   check effect must keep their relative order and dependency lists.
6. **Keep latest-value refs as they are.** Many callbacks read the latest props through refs
   (`linkHost`, `sceneHost`, `noteHost`, `cb`, `plainTextRef`, `grammarOnRef`, …) so extensions
   are built once. Keep that pattern. Where today a closure deliberately or accidentally captures
   an older render (for example `controls.restore` is set once, in an effect that depends only on
   `controls`), keep the behaviour and note it in the PR rather than fixing it in the refactor.
7. **No visual or copy changes.** Keep the rendered DOM order, class names, roles, labels and
   messages, so CSS and the browser tests apply unchanged. No new colours or styles.
8. **Tests stay as they are.** Existing unit and browser tests must pass unchanged. Add tests;
   do not rewrite an expectation to fit the refactor.

## 2. Current boundaries

`ChapterEditor` today is one function component plus a few module-level helpers. Line numbers are
from `main` at the time of writing; recheck them at the start of each step.

| Lines | Piece | What it holds |
| --- | --- | --- |
| 1–121 | Imports, `SaveState`, `Props`, `EditorControls`, `EditorPlace` | `EditorControls` is used by `ProjectView`, `CheckPanel`, `useLabelSnapshot` and `ProjectView.test.tsx`. |
| 123–137 | `locate` | Finds a quote exactly, then ignoring spacing and case, then by its first six words. Used only by `controls.reveal`. |
| 139–144 | Timing constants | `REFRESH_INTERVAL`, `SAVE_DELAY`, `RETRY_DELAY`, `WORD_COUNT_DELAY`. |
| 174–227 | Component state and refs | Save session refs (see decision 4); `initialDoc`, `editorKey`, `conflict`, `loadError`; AI draft state; notes state; read-aloud state. |
| 229–331 | Extension hosts and compartments | `linkHost`, `noteHost` (add/open a note, including pausing read aloud on the sentence), `sceneHost`, `labelExtensions`, `readingMode`, the shared Harper `grammarExt` and `proofing`, typewriter and dimming. |
| 332–395 | Read aloud | `readerHost`, `startReading`, voice choice, online voices, stopping when no voice is left, cleanup on unmount. |
| 396–429 | Extension list | `presentationParts` (styled vs plain text, link completion, note core) and the one `extensions` array with seven compartments: presentation, scene labels, grammar, reading mode, typewriter, dimming, plus the fixed reading field and read-aloud change mapping. |
| 430–509 | Option effects | Notes to the editor, note loading (`NoteLoadGate`), reading mode, plain text (also closes the AI draft), visible-viewport follow, entries → links and grammar recheck, scene labels, typewriter, dimming, grammar on/off, dialect, shared grammar lists. |
| 511–576 | `controls` | `text`, `saveForMilestone`, `restore`, `reveal` (uses `locate`), `revealScene`, `place`, `returnTo`, `addNote`, `readAloud`, `toggleReadAloud`. |
| 577–718 | Save core | `keepCopy`, `cb`, word-count debounce, `status` (also re-renders for the draft panel), `schedule`, `persistDraft`, `saveRef` with every error branch. |
| 720–836 | Load effect | Waits for chapter activity, adopts the local draft, loads the chapter or writes on from the draft offline, sets the conflict, reports words and status; `beforeunload`; unmount flush. |
| 838–910 | Remote check | `refreshDraft` (AI draft poll), applying text saved elsewhere with `minimalChange`, the 30-second/focus/visibility check through `refreshChapter`. |
| 912–994 | Typing and replacement | `handleChange`, `keepMine`, `useTheirs`, `restore`. |
| 996–1123 | AI draft review | Close on History, split media query, `openDraft`, `draftFailed`, `acceptDraft` (saves first, then replaces the chapter), `discardDraft`, the `ClaudeDraftPanel` element. |
| 1125–1268 | Render | Load error; `HistoryPanel`; `NotesPanel` and jump-to-note; the draft panel above or beside the page; the page with the conflict notice, the AI draft notice, the title and `CodeMirror` (`onCreateEditor` reconfigures every compartment); `ReadAloudPlayer`. |

Some pieces named in the roadmap item are not in this file:

- **Toolbar and formatting.** The formatting commands and marks are in `src/formatting.ts`,
  wired through `proseBehaviour`/`prosePresentation` in `src/editorSetup.ts`. The **Tools** menu
  and save status display live in `ProjectView` and `ChapterStatus`; the editor only reports
  `onStatus`. Nothing to extract here.
- **Find.** CodeMirror's search keymap comes from `basicSetup`. "Passage selection" is `locate`
  plus `controls.reveal`, which `ProjectView.openQuote` (novel **Search**, `?find=` links from
  series search, **Check** results) calls.
- **Decorations.** Link marks and completion are already in `src/wikilinkEditor.ts`, scene labels
  in `src/sceneLabels.ts`, note markers in `src/noteDecorations.ts`, grammar in `src/grammar.ts`,
  focus mode in `src/focusMode.ts` and reading highlights in `src/readAloudEditor.ts`. What stays
  in the component is the wiring: hosts, compartments and the effects that reconfigure them.

**Shared state and its owner:**

- The **save session** (decision 4), `initialDoc`, `editorKey`, `conflict` and `loadError`: the
  save session, called from `ChapterEditor`.
- The **CodeMirror view** (`view` ref): `ChapterEditor`, set in `onCreateEditor`. Other pieces
  receive the ref.
- **AI draft open** (`draftOpen`): the AI draft piece. Adding or opening a note, turning on plain
  text and opening **History** close it, so it exposes `close()`.
- **Notes open**, **History open**, the selected chapter and `controls`: `ProjectView`, as now.
- **The reader** (`reader` ref): the read-aloud piece. Notes pause it and read its range; a new
  editor stops it.
- **Story Guide entries** (`linkHost`): read by both link marks and grammar, so it lives with the
  extension configuration.
- **Re-render on status.** `status()` bumps a counter so the draft panel's `chapterChanged` and
  `blockedBy`, which read refs, stay current. The draft panel must stay in the component that this
  counter re-renders.

## 3. Step 1: Move passage lookup out of the component

Move `locate` and the view-only parts of `reveal`, `revealScene` and `returnTo` into
`src/editorPassage.ts` as functions of an `EditorView` (selection, scroll to centre, focus unless
read-only). Move `EditorControls`, `EditorPlace` and `SaveState` into
`src/components/editorControls.ts` and re-export them from `ChapterEditor.tsx`, so existing
imports keep working. `controls` stays assembled in `ChapterEditor`; it now calls the helpers.

This is the step that touches the novel **Search** quote lookup (see section 9).

**Checks:**

- New `src/editorPassage.test.ts`: exact match, spacing and case differences, a quote whose
  opening six words match, a three-word quote that doesn't match, an empty quote, the first of two
  occurrences, and a series-search excerpt (40 characters either side, ellipses trimmed).
- Browser tests: `novel-views.spec.ts` (Search replacement, Story Guide return position),
  `series-views.spec.ts` (opens a match in its novel), `scene-labels.spec.ts`, `writing.spec.ts`.

## 4. Step 2: Read aloud

Move the read-aloud state, `readerHost`, `startReading`, voice and online-voice handling, the
"no local voice" effect, the unmount cleanup and the `ReadAloudPlayer` element into
`src/components/useReadAloud.ts`. It receives the `view` ref, `dialect` and a read-only ref; it
returns the reader ref (for notes and `onCreateEditor`), `start`, `toggle`, a `stopForNewEditor`
helper, the change-mapping extension and the player element. Keep the reading field and change
mapping in the one `extensions` array, in the same position.

**Checks:**

- Existing `readAloud.test.ts`, `readAloudEditor.test.ts`, `readAloudSettings.test.ts`,
  `ReadAloudPlayer.test.tsx`.
- Browser coverage is thin today (`writing.spec.ts` only checks the **Read aloud** button).
  Before moving the code, add a browser test with a stubbed `speechSynthesis`
  (`page.addInitScript`) that starts reading from the caret, pauses and resumes with the
  shortcut, adds a note from the player (reading pauses on that sentence) and stops when the
  chapter is restored from **History**. Land the test in this step's PR, passing before and after.
- `writing.spec.ts`, `phone.spec.ts`.

## 5. Step 3: Editor configuration

Move the hosts and compartments for presentation, scene labels, grammar, reading mode, typewriter
and dimming, `presentationParts`, the `extensions` array and the option effects (reading mode,
plain text, entries, scene labels, typewriter, dimming, grammar, dialect, grammar lists, visible
viewport) into `src/components/useEditorConfig.ts`. It returns `extensions` (built once) and
`configure(view)`, which `onCreateEditor` calls to dispatch the same reconfigure effects as now.
The note core and note marks are passed in as host functions; the notes themselves move in step 4.
The plain-text effect still closes the AI draft through a callback.

**Checks:**

- Existing `wikilinkEditor.test.ts`, `sceneLabels.test.ts`, `focusMode.test.ts`,
  `phoneWriting.test.ts`, `noteDecorations.test.ts`, `grammarLists.test.ts`, `formatting.test.ts`.
- Add a unit test that the hook's `extensions` keep one identity across renders and option
  changes (using the React mock pattern in `ProjectView.test.tsx`).
- Browser tests: `writing.spec.ts` (formatting shortcuts, links and structure, Tools menu),
  `scene-labels.spec.ts`, `phone.spec.ts` (plain text, Edit and Done keep selection and undo,
  breakpoint changes, keyboard), `view-menu.spec.ts`.
- Focus mode has no browser test. Add one that turns typewriter scrolling and dimming on and off
  and checks the text, selection and undo history survive.
- Grammar has no browser test. Add one that turns grammar checks on and off and checks the
  chapter text's `spellcheck` attribute switches without the editor losing its text or selection.

## 6. Step 4: Margin notes

Move the notes state, `NoteLoadGate`, the note loading effect, the notes-to-editor effect,
`noteHost` and the `NotesPanel` element with jump-to-note into
`src/components/useChapterNotes.ts`. It receives the `view` ref, `chapterId`, `projectId`,
`offline`, `notesOpen`, `onOpenNotes`, `onCloseNotes`, the reader ref (to pause on the sentence
being read) and the AI draft's `close`. Keep `addNote` in `controls`.

**Checks:**

- Existing `NotesPanel.test.tsx`, `noteLoad.test.ts`, `noteDecorations.test.ts`.
- Browser tests: `writing.spec.ts` (a note on a passage), `review.spec.ts` (a reader's note shown
  in the chapter and opened from its marker), `phone.spec.ts` (Edit closes the panel without losing writing),
  `novel-views.spec.ts` (Analytics opening Notes), the read-aloud test from step 2.

## 7. Step 5: AI draft review

Move the AI draft state (`claudeDraft`, `draftOpen`, view, split, `splitFits`, busy, error), the
split media query, `refreshDraft`, `openDraft`, `draftFailed`, `discardDraft`, the close-on-History
effect, the `ClaudeDraftPanel` element and the **AI draft** notice into
`src/components/useClaudeDraftReview.ts`. It is still called from `ChapterEditor`, so the status
re-render keeps the panel current.

`acceptDraft` replaces the chapter, so its chapter-replacing part stays beside the save core:
the hook receives `accept(mode, expectedText, draft)` from `ChapterEditor` and keeps only busy and
error handling around it. The remote-check effect keeps calling `refreshDraft` through the hook.

**Checks:**

- Existing `ClaudeDraftPanel.test.tsx`.
- Browser tests: all of `drafts.spec.ts` (accept with History, discard, line highlights, original
  comparison after hand edits and reload, side by side stays editable), `phone.spec.ts`,
  `writing.spec.ts`.
- Add a browser test: type while an accept is in flight and check the conflict notice offers
  both versions, and that an accepted draft adds 0 to today's words.

## 8. Step 6: The save session

Last, and on its own: move the save session into `src/components/useChapterSave.ts`. That is the
refs in decision 4, `initialDoc`, `editorKey`, `conflict`, `loadError`, word-count debounce,
`status`, `schedule`, `persistDraft`, `saveRef`, the load effect with `beforeunload` and the
unmount flush, the remote-check effect, `handleChange`, `keepMine`, `useTheirs`, `restore`,
`saveForMilestone` and the chapter-replacing part of `acceptDraft`. Move the conflict notice into
`src/components/ConflictNotice.tsx` with the same markup and text.

The hook returns what render and `controls` need (`text()`, `handleChange`, `initialDoc`,
`editorKey`, `conflict`, `keepMine`, `useTheirs`, `restore`, `saveForMilestone`, `accept`, and
read functions for `dirty`, `inFlight`, `blocked` and `version` used by the draft panel). Move code
as written: no new abstraction over saving, no merged effects, no changed dependency lists. Keep
the timing constants in this file or move them with it unchanged.

After this step `ChapterEditor` should only call the hooks in order, assemble `controls`, and
render.

**Checks:**

- Existing `sync.test.ts`, `local.test.ts`, `chapterRefresh.test.ts`, `editorWordCount.test.ts`,
  `revisedWords.test.ts`, `minimalChange.test.ts`, and the Worker save tests.
- Browser tests, all of them, and in particular `writing.spec.ts` (autosave and reload, live word
  count through a remote replacement, offline then reconnect, version choice, picking up another
  device's change), `phone.spec.ts` (offline through Done and reload, version choice, signed-out
  and draft storage failures), `novel-views.spec.ts` (unsaved writing through view changes offline
  saves once; version choice survives another view), `drafts.spec.ts`, `lock.spec.ts`,
  `capture.spec.ts`.
- Add browser tests for paths without one: restore from **History** while unsaved, switching
  chapters with unsaved text (the unmount flush saves once), and a milestone saved while a save is
  pending.
- In the PR, list the effect order before and after.

## 9. Coordination with Search

A later roadmap item changes how novel **Search** opens a match: it will pass the surrounding
text, as series search already does through `?find=`, so the editor selects the right occurrence.
That work goes through `ProjectView.openQuote` and `controls.reveal`, which uses `locate`.

**Step 1 moves that code.** Order the two so they don't overlap: either land step 1 first and
build the Search change on `src/editorPassage.ts` (preferred; its new tests then cover the lookup),
or land the Search change first and have step 1 move the result. Steps 2–6 don't touch the
lookup. Note that today `reveal` selects the whole quote it is given; if Search passes surrounding
text and wants only the match selected, that is a behaviour change for the Search item, not this
refactor.

## 10. Completion

After each step run `npm test`, `npm run typecheck`, and `npx vite build`, plus the browser tests
named for that step. CI also runs all Playwright tests. Record in each PR the line counts of
`ChapterEditor.tsx` and the new files. The README's **Using it** section doesn't change, since
nothing the writer sees changes. When all steps ship, mark this spec shipped with the PR links and
update the roadmap.
