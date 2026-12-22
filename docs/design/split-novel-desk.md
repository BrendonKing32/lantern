# Split the novel desk: implementation spec

> **Status: Shipped** — [PR #355](https://github.com/BrendonKing32/lantern/pull/355),
> [PR #359](https://github.com/BrendonKing32/lantern/pull/359),
> [PR #361](https://github.com/BrendonKing32/lantern/pull/361),
> [PR #362](https://github.com/BrendonKing32/lantern/pull/362) and
> [PR #363](https://github.com/BrendonKing32/lantern/pull/363) implement the five steps.
> See the [roadmap](../roadmap.md#shipped-since-series) for the measured result.

`src/components/ProjectView.tsx` is 1,822 lines, the largest file in the app. The
[novel view split](split-novel-view.md) (#296, #297, #300) moved each view's state into a hook and
took it from 2,070 to 1,796. It left what surrounds the views: the sidebar, the desk bar and its
menus, focus mode, the side panels, chapter and act changes, and milestones. This spec moves those
out. The writer sees no change.

Implement one numbered step per pull request, in order. Each step must leave `main` working:
`npm test`, `npm run typecheck` and `npx vite build` pass, and so do the browser tests. If the code
no longer matches this spec, describe the difference in the pull request instead of inventing a
different design. Repository conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **The writer's text and saves do not change.** Saving belongs to `ChapterEditor` and
   `useChapterSave.ts`, which this spec does not touch. Restoring a chapter from a milestone does
   write chapter text from `ProjectView`, so it moves last and on its own (step 5).
2. **`ProjectView` stays the coordinator.** It keeps `detail`, `live`, `view` and `setView`, the
   selected chapter, `editorControls`, `openQuote`, `openPassage`, `returnToChapter` and the
   `view-stage` switch. Pieces receive typed values and callbacks. No store, no context, no event
   bus, and no second copy of the novel.
3. **Components are declared at module level, in their own files.** One declared inside
   `ProjectView` would be a new type on every render and remount what it holds.
4. **The editor's lifetime stays the same.** `ChapterEditor` keeps `key={selected.id}` and its
   place under `view-stage`, whose key stays `view === "timeline" ? "scenes" : view`.
5. **Effects keep their order.** React runs effects in the order they are declared, and a hook's
   effects run where the hook is called. Two orders matter here:
   - `useNotesRequest` must run after the effect that closes **Notes** when the chapter changes,
     or **Analytics** can't open a chapter with its notes showing.
   - Key handlers on `window` fire in the order they were added, and the desk menus listen on
     `document`, which fires before `window`.

   Each PR lists the effects it moved and where they now run.
6. **Callbacks given to `ChapterRow` keep their identity.** It is memoized, so `select`,
   `rename`, `remove` and `onStartAct` keep their `useCallback`s and refs. Without that, every row
   renders again on each keystroke.
7. **The DOM does not change.** Same order, class names, roles, labels, titles and messages.
   No new styles.
8. **Existing tests pass unchanged.** Add tests; do not rewrite an expectation to fit the
   refactor. A bug found on the way is written down in the PR and fixed separately.

## 2. Current boundaries

Line numbers are from commit `1ad0473`. Recheck them at the start of a step.

| What | Where | Lines |
| --- | --- | --- |
| Hooks, effects and refs: 46 `useState`, 38 `useEffect`, 17 `useRef` | 97–753 | 657 |
| Focus mode, its shortcuts and foot bar, and the quiet top bar | 620–753 (within the above) | 134 |
| Chapter, act, title and dialect changes | 755–988 | 234 |
| View buttons and tool items | 1011–1152 | 142 |
| Sidebar | 1156–1269 | 114 |
| Desk bar | 1275–1417 | 143 |
| The view switch | 1420–1581 | 162 |
| Side panels and dialogs | 1583–1756 | 174 |
| Focus bar and status line | 1758–1817 | 60 |

What to know before moving any of it:

- **Five states act as one.** `historyOpen`, `notesOpen`, `checkOpen`, `peek` and `scenePeek` are
  separate, but every way of opening one closes the others by hand, so at most one is set. The
  closing code is repeated in `setView`, `enterFocus`, the `phoneWriting` effect, `openLink`,
  three tool buttons and two editor callbacks.
- **They don't all close together when the chapter changes.** **History**, **Notes** and the
  scene card close. **Check** and a link's card stay open, because **Check** follows the writer
  between chapters.
- **`setView` reaches into most of the desk:** it closes menus and panels, records the editor's
  place, clears the scene list, resets the save state and phone editing, and remembers the view.
- **Several of these paths have no browser test:** adding, renaming, deleting and restoring a
  chapter; everything about acts; renaming the novel; restoring a chapter from a milestone;
  Escape and Tab in the chapter drawer; and which panel closes which. Existing tests cover the
  View menu, phone editing, typewriter and dimming, and view switches with unsaved writing.

## 3. Step 1: Test what isn't tested

Add `e2e/novel-desk.spec.ts`, written against today's code. No change to `src/`. Cover:

- **Chapters:** add, rename and delete one, with its confirmation; deleting the open chapter opens
  the one before it; restore it from **Recently deleted**, which puts it last; the only chapter
  can't be deleted.
- **Acts:** the first act takes the whole book and starts in renaming; a later one starts empty at
  the end; rename, move and remove an act, whose chapters stay in place. Reload and check the
  server agrees.
- **A failed change:** make the rename request fail. The message shows, and the title goes back to
  what the server has.
- **Panels:** opening each of **History**, **Notes**, **Check**, a link's card and a scene's card
  closes the one before it. Changing chapter closes **History** and **Notes** and keeps
  **Check**. Changing view closes them all.
- **Focus mode:** Ctrl+Alt+F enters and leaves; Escape closes an open link card first and leaves
  focus mode on the next press; the foot bar shows a save problem.
- **Drawer** at 1,024 pixels wide: focus moves in, Tab stays inside, and Escape closes it and
  returns focus to **Chapters**.
- **Milestones:** restore a changed open chapter, a changed chapter that isn't open, and one that
  was deleted since. In the first two, the text it replaced is in **History**. If the chapter
  changed on the server while comparing, the restore is refused and nothing is overwritten.

If a test shows today's code doing something different from this list, keep the behaviour, test
what it does, and say so in the PR.

## 4. Step 2: Move the markup out

Move JSX into components beside `ProjectView.tsx`. State stays in `ProjectView`, except as noted.

- **`NovelSidebar.tsx`:** the `<aside>` with the title, progress, `ChapterList`, **Add chapter**,
  **Add act** and **Recently deleted**. `renamingTitle` and its ref move with it, as nothing else
  reads them. The sidebar and close-button refs are passed in.
- **`DeskBar.tsx`:** the `<header>` with the view buttons, the **View**, **Tools** and **More**
  menus, and the tool items. `phone`, `viewMenu` and `themeInMore` are passed in. It takes the
  three menu refs, since `setView` and `enterFocus` close the menus from outside.
- **`DeskStatus.tsx`:** the focus bar and the status line as two components, with `STATUS_TEXT`
  and `showConflict`.
- **`ScenePeek.tsx`:** the scene card. `peekScene` stays where it is.

Group related props into typed objects where that reads better than a long list, such as the save
state or today's words. The `ref={setDeskBar}` callback must still get the same element, because
`followDeskBar` positions the bar from it on a phone.

**Checks:** step 1's tests, `view-menu.spec.ts`, `phone.spec.ts`, `editor-options.spec.ts` and
`themes.spec.ts`.

## 5. Step 3: Panels, focus mode and the drawer

- **`useDeskPanel.ts`:** replace the five panel states with one value:

  ```ts
  type DeskPanel =
    | { kind: "history" } | { kind: "notes" } | { kind: "check" }
    | { kind: "link"; name: string } | { kind: "scene"; id: string }
    | null;
  ```

  It returns the panel with `open`, `toggle` and `close`, and closes **History**, **Notes** and the
  scene card when the chapter changes. This is the one change of shape in the spec, not only a
  move: it makes "one panel at a time" a fact rather than nine copies of a habit. Its chapter
  effect runs before `useNotesRequest`. `checkTab` stays separate, since it survives closing.
- **`useFocusMode.ts`:** `focus`, typewriter, dimming, full screen, `stirred`, `keepAwake`, and
  entering and leaving. `ProjectView` passes what entering must do first (change view, close menus
  and panels, open the chapter for editing). The focus and read-aloud shortcuts share one key
  handler today, and it moves whole.
- **`useQuietBar.ts`:** the top bar's fade while typing.
- **`useDrawer.ts`:** `drawerOpen`, the Tab trap, Escape, closing at desktop width, and returning
  focus. Keep `flushSync` in `closeDrawer`: the desk must stop being `inert` before it can take
  focus.
- **`useMediaQuery.ts`:** one hook for the phone, **View** menu and theme-picker breakpoints.
  Leave other files' `matchMedia` calls alone.

**Checks:** step 1's tests, plus `phone.spec.ts`, `read-aloud.spec.ts`, `lock.spec.ts`,
`pomodoro.spec.ts` and `writing.spec.ts`. Unit test `useDeskPanel` for each panel replacing each
other, what a chapter change closes, and **Notes** asked for from **Analytics**.

## 6. Step 4: Chapter and act changes

**`useNovelOutline.ts`** takes `projectId`, `detail`, `setDetail`, `load`, the selected chapter,
`wordsFor` and `select`. It owns `trash` and `renamingActId` and returns the actions: add, rename,
delete and restore a chapter; status and synopsis; `arrange` and `reorderFromBoard`; start, add,
rename, move and remove an act; rename the novel; and change its dialect.

Each action differs in what it does when a request fails, and those differences stay:

- `arrange`, `rename`, `setSynopsis`, `renameAct`, `renameProject` and `changeDialect` show the
  change at once, then on failure say why and reload.
- `addChapter`, `restoreChapter`, `remove`, `startAct` and `setChapterStatus` wait for the
  server, and on failure only say why.
- `removeAct` waits for the server, and on failure also reloads.
- `remove` and `setChapterStatus` also update the copy kept on this device.

`applyOutline` keeps this page's version of each chapter and takes only its position and act from
the server, so words typed since don't jump back.

**Checks:** step 1's tests, `tasks.spec.ts` and `novel-views.spec.ts`. Unit test the hook for
each failure rule above and for `applyOutline`.

## 7. Step 5: Milestones

- **`useMilestones.ts`:** the list, its error, `refreshMilestones`, the milestone being exported
  and the comparison. It keeps reloading the list on reconnecting.
- **`src/milestoneRestore.ts`:** the body of `onRestore`, as a function that takes the novel, the
  comparison, the editor controls and the map of chapters already created. It is the only code in
  `ProjectView` that writes chapter text, so move it without edits:
  - Offline, it refuses.
  - An open chapter saves first, is compared again, then restores through the editor.
  - Any other chapter sends its unsaved writing first, is compared again, then saves with
    `snapshot: "restore"` against the version just read, so the old text goes to **History**.
  - A deleted chapter is created once and remembered, so trying again fills that one instead of
    making another.
  - The kept copy is forgotten before and after, and the novel reloads whether or not it worked.
- **`MilestoneDialogs.tsx`:** the milestones dialog, the milestone export and the comparison.

**Checks:** step 1's tests, `save-session.spec.ts` and `writing.spec.ts`. Unit test
`milestoneRestore.ts` for each rule above, including a second try after the save fails.

## 8. Out of scope

- The view switch. It is a list of views and their props, and hiding it in another file would only
  move the props.
- `load`, `setDetail` and how the novel is fetched and kept offline.
- The scene, Story Guide, Search and Submissions hooks from the first split.
- Loading more code on demand. This is about reading and changing the file, not download size.
- Any fix or improvement to what the writer sees.

## 9. Completion

`ProjectView.tsx` should end at roughly 900 to 1,000 lines. That is an estimate, not a target: don't
split something further to reach it. After each step, record the file's size in the PR. When all
steps ship, mark this spec shipped with its PR links and move the roadmap item to shipped with the
measured result. The README does not change.
