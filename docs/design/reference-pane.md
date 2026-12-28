# Reference pane: implementation spec

> **Status: Shipped** — [PR #390](https://github.com/BrendonKing32/lantern/pull/390) and [PR #392](https://github.com/BrendonKing32/lantern/pull/392) implement the two steps.
> This is the original spec; use the current code and README for shipped behavior.

A writer often needs to look at one thing while writing another: how chapter 3 described the house,
or what the **Story Guide** says about Mara. Today that means leaving the chapter, or a small link
peek that covers part of the page. **Reference** keeps a second chapter or a guide entry open,
read-only, beside the one being written.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Read-only.** The save session, drafts and conflict handling all assume one open editor per
   page. Keeping the second pane read-only leaves them alone, and no change to it can lose writing.
2. **Wide windows only:** 1,025 pixels and up, the width at which **Side by side** is offered for AI
   drafts (`SPLIT_MEDIA`). Two columns of prose don't fit below that. In a narrower window the menu
   item is disabled and says "Reference needs a wider window", and on phones it isn't shown.
3. **One thing beside the chapter at a time.** An AI draft shown side by side takes the space, and
   the reference comes back when the draft closes. The panels that slide over the page (**History**,
   **Notes**, **Check**) open over the reference as they open over the page now.
4. **It shows what this device knows.** A chapter with unsaved writing on this device shows that
   writing, not the older server copy. The chapter being written is the exception (section 3).
5. **It stays put.** The reference stays as the writer moves between chapters, and after a reload in
   the same tab (`sessionStorage`, for each novel). A new tab starts without one.
6. **Hidden in Focus mode,** and back afterwards.
7. **No storage, no API and no migration.** Nothing here changes chapter text, History or words.

## 2. The pieces

| File | Holds |
|---|---|
| `src/reference.ts` | What is open, as `{ kind: "chapter" \| "entry"; id }`, and its `sessionStorage` |
| `src/components/useReference.ts` | The hook: the current reference, and whether there is room |
| `src/components/ReferencePane.tsx` | The pane |
| `src/splitPane.ts` | The sticky height, moved out of `ClaudeDraftPanel` so both panes use it |

- `.chapter-pane.is-split` is already a two-column grid, always in the page so that switching
  doesn't remount the editor. The pane goes where the side-by-side draft goes: `ChapterEditor` takes
  `beside?: ReactNode`, drawn when `draftReview.splitView` is false, and is split when either is
  there.
- The draft's rules in `side-panels.css` are under `.draft-split`. Give the shared ones a class both
  use rather than copying them.
- `ProjectView` owns the hook and makes the pane. Typing must not draw it again: memoize it on the
  reference, the chapter's version and the entries.

## 3. Reading a chapter

- Get the text with `loadChapter`, which falls back to the copy on this device when offline. If
  `drafts.read` has unsaved writing for the chapter, show that and say "Includes writing not saved
  yet."
- Load again when the chapter's `version` in the novel's chapter list changes, keeping the scroll
  position. That covers a save on another device and one finishing in the background.
- Show it in a second CodeMirror with `prosePresentation`, `wikilinkMarks`, `readOnly` and
  `editable: false`. It looks like the page, and find and selection work. Don't use
  `useEditorConfig`: notes, grammar, lenses, scene labels, read aloud and saving belong to the
  chapter being written.
- A link in the pane opens that entry in the pane.
- If the chapter won't load: "This chapter didn't open. Check your connection, then try again." with
  **Try again**.
- Opening in **Write** the chapter that is in the pane leaves the pane as it is, with "You're
  writing in this chapter. This is the last saved copy." It doesn't use the draft, which changes
  with every keystroke.

## 4. In the app

**Opening it**

- **Tools → Reference** opens the pane, or closes it.
- **Keep open beside the page** in the link peek moves that entry to the pane and closes the peek.

**The pane**

- Its heading is a picker, labelled "Reference": the novel's chapters by act, then its **Story
  Guide** entries by kind, then the series' entries. It starts on "Choose a chapter or entry…", or
  on the last one used in this tab.
- Buttons: **Open in Write** for a chapter, **Edit in the Story Guide** for an entry (**Edit in the
  series guide** for a series entry), and **Close**.
- An entry shows its names, notes, pictures and PDFs as the peek does. Move the inside of `LinkPeek`
  to `EntryPeekBody` and use it for both.
- It is an `aside` named "Reference: Chapter 3, The house". Opening it moves focus to the picker;
  closing it returns focus to the page. Escape in the pane closes it, but Escape in the page
  doesn't.
- If the chapter or entry is deleted: "This chapter was deleted. Choose something else."

**Swap** (step 2) puts the chapter in the pane into **Write** and the one being written into the
pane, each at the place it was. It changes the open chapter as clicking it in the list does, so
unsaved writing is saved the usual way.

## 5. Steps

### Step 1: Keep a chapter or entry open beside the page

Everything but **Swap**. Unit tests cover the saved reference, a deleted one, and choosing between a
draft and the server's text. New `e2e/reference.spec.ts` covers:

- opening a chapter, writing beside it, and the save reaching the server;
- moving to another chapter and reloading with the pane kept;
- an entry from the peek, and a link inside the pane;
- an AI draft side by side taking the space and giving it back;
- offline, narrowing the window, Focus mode, and the keyboard.

Also check that the open editor isn't remounted when the pane opens: Undo must still work across it.
README: a **Reference** entry after **Write**.

### Step 2: Swap

Browser tests cover swapping with unsaved writing and returning to both places.

## 6. Out of scope

- Editing in the second pane.
- Several references at once, or scrolling two chapters together.
- Milestones, letters or attachments as references.
- A tray for narrower windows. The link peek covers entries there.
