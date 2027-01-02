# Go to anything: implementation spec

> **Status: Built** in [PR #435](https://github.com/BrendonKing32/lantern/pull/435) (step 1) and [PR #446](https://github.com/BrendonKing32/lantern/pull/446) (step 2).
> The shortcut has only been tried in Chromium on Linux, not in Firefox, in Safari or on a Mac.
>
> Differences from the spec:
>
> - Scene cards, threads and the list of other novels aren't always on the page, so the box reads them
>   as it opens, this device's copy first. Offline, it says when cards or threads aren't on the device.
> - CodeMirror had its own **Go to line** on the same keys. **Go to** replaces it.
> - A chapter opens at its last place only if it was open on this visit. Otherwise it opens as a click
>   in the chapter list would.
> - **Tools** is only in **Write**, so elsewhere in a novel on a computer there is only the shortcut.
> - **Search** is found as a view, though it has its own button and isn't in the menu.
> - A thread opens in the **Threads** list in **By thread**, not at its row in the grid.
> - In full screen, the browser can take Escape to leave full screen, which ends Focus mode before the
>   box closes.
> - The shelf has a **Go to…** button too, beside **Quick capture**, as a phone has no shortcut.
> - When this novel has enough results to fill the list, up to three of the 12 are still kept for other
>   novels. Otherwise a novel called "Mara" couldn't be found from one with a dozen scenes about Mara.
> - The shelf and each novel keep their own last five places.
> - **Search the book for “…”** isn't offered on the shelf, where no book is open, or when only
>   another novel's title matches.

A novel has chapters, scene cards, a Story Guide and a dozen views, and nearly all of them are reached
through a menu. **Go to** is one box: type part of a name and press Enter.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One shortcut, Ctrl+Alt+G (⌘⌥G on a Mac).** Ctrl/⌘+K, the usual key for this, already inserts a
   link. The other free letters that browsers leave alone are few, and G is for *go*.
2. **It finds names, not text.** **Search** finds words in the book. When nothing matches, the box
   offers **Search the book for “…”**.
3. **It only goes places.** It doesn't run tools, change settings or delete anything, so a wrong
   Enter does no harm.
4. **It uses what is already on the page:** the chapter list, scene cards, the Story Guide, the
   series' entries and threads. No route is added, and it works offline with what this device has.
5. **Nothing is logged or stored** but the last five places chosen, kept for the tab.

## 2. What it finds

`src/goTo.ts` is pure: it takes the lists and the typed words, and returns at most 12 results.

| Kind | Matched by | Goes to |
|---|---|---|
| Chapter | Title, or its number (`12`) | The chapter in **Write**, at its last place |
| Scene | Card title | The card in **Scenes** |
| Story Guide entry | Name and other names | The entry. A series entry opens in the series guide |
| Thread | Name | Its row in **By thread** |
| View | Its name as shown in the menu | The view |

- Case and accents are ignored: "zoe" finds "Zoë". Each typed word must match, in any order.
- Order: the whole name, then its start, then the start of a word, then anywhere. Ties go by the
  table above, then book or list order.
- Untitled scene cards, and novel entries that hide a series entry, behave as they do elsewhere.
- A novel entry's other name is shown when that is what matched: "Mara Hale, also Mouse".

## 3. In the app

- A dialog near the top of the page with one field and the results below, using `useModalDialog`.
  **Go to…** is also the first item under **Tools**, with its shortcut, and a button in the phone's
  **More**.
- Empty, it lists the last five places, newest first, without the place already open.
- Each result has its name, and its kind and chapter in `--text-soft`. Arrow keys move, Enter goes,
  Escape closes and puts the cursor back where it was in the text.
- It's a combobox with a listbox, so a screen reader hears each result and the number found.
- It goes through the same calls as a click (`setView`, `openEntry`, `setSelectedScene`), so unsaved
  edits still ask before they're dropped. If the writer stays, the box closes and nothing moves.
- It doesn't open over another dialog or the lock screen. In Focus mode, choosing a chapter stays in
  Focus mode; anything else leaves it.

## 4. Steps

### Step 1: Inside a novel

Everything above. Unit tests for matching and order: accents, two words, numbers, other names, ties,
and 500 chapters with 2,000 cards in under 20 ms a keystroke. New `e2e/go-to.spec.ts`: each kind, the
keyboard alone, unsaved scene edits, offline, and a phone width. Check the shortcut in Chrome, Firefox
and Safari, and say in the pull request which weren't tried. Guide: a section in **Getting around**.

### Step 2: On the shelf

The same box finds novels and series' pages from the shelf, and from inside a novel finds other
novels under the results for this one. Archived novels are left out. Extend the tests and the guide.

## 5. Out of scope

- Running commands, such as "start the timer" or "turn on Echoes".
- Searching notes, cuts, letters or to-do items by name. **Search** covers them.
- Entries, chapters or scenes of a novel that isn't open.
