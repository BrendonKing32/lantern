# Read aloud, chapter after chapter: implementation spec

> **Status: Built** in [PR #429](https://github.com/BrendonKing32/lantern/pull/429). It hasn't been tried by
> ear: the tests use a fake voice.
>
> Differences from the spec:
>
> - Reading also waits for **Next chapter** when a note is being written, when the chapter list is open
>   over the page, and when the chapter has two versions to choose between or couldn't be saved. Moving
>   on would lose the note, or leave a problem the writer should see.
> - **Forward** past the last sentence counts as reaching the end, so it goes on to the next chapter.
> - Blank chapters are passed over without opening, by their word count and any writing kept on the
>   device. One with words that turn out to have nothing to say is opened, then left.
> - The player shows "Chapter 12 of 32" from the first chapter, whenever the setting is on and the
>   reading isn't of a selection.
> - The wish also remembers whether the keyboard was in the player, so it stays there in the next chapter.
> - **Pause** during the title says the title again on **Resume**. The first sentence is highlighted
>   while the title is spoken.

**Read aloud** stops at the end of the chapter. This lets it carry on, so you can listen to a whole
draft and add notes as you go. The reader and its limits are in [`read-aloud.md`](read-aloud.md).

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **It's a choice, off to begin with.** **Voice → Carry on to the next chapter**, kept on the device
   with the voice and speed.
2. **The page follows the voice.** The next chapter opens in **Write** as if you had chosen it, so the
   highlight, **Add note** and **Follow** work as now. It never reads a chapter you can't see.
3. **It doesn't interrupt writing.** If you have typed in the last 10 seconds, or a dialog is open,
   it stops at the end and offers **Next chapter** instead of moving.
4. **A selection still ends where the selection ends.**
5. **No text is sent anywhere new.** The voices, and the choice about online ones, don't change.

## 2. How it works

- `ReaderHost` gains `ended(): void`, called when reading reaches the end of the chapter, and not
  when it reaches the end of a selection, is stopped or fails.
- The reader belongs to the chapter's editor, which goes when the chapter does. So the novel page
  holds the wish to go on: `{ chapterId, rate, voice }` in a ref, set just before it opens the next
  chapter and used once, when that chapter's text has loaded into its editor.
- Opening goes through the page's usual chapter change, so unsaved writing is kept and saved. If the
  change is refused, reading ends.
- Chapters with nothing to say are skipped. The title is spoken first, unless the text opens with the
  same heading (`isChapterTitle`), then a pause as at a scene break.
- Anything else that opens a chapter, and **Stop**, clears the wish.
- A browser may refuse speech it thinks nobody asked for. If no speech starts within 3 seconds, show
  the player paused at the first sentence, with "Press **Resume** to go on."

## 3. In the app

- Between chapters the player says "Next: The ferry".
- The player shows which chapter it's in when carrying on: "Chapter 12 of 32".
- At the end of the book: "Finished the book."
- If the next chapter can't be loaded: "The next chapter couldn't be opened, so reading stopped." It
  works offline with chapters already on the device.
- **Back** at the first sentence of a chapter repeats it. It doesn't go to the chapter before.
- In another view of the novel, reading stops as it does now.

## 4. Steps

### Step 1: The whole thing

Unit tests for `ended`, with a fake `speechSynthesis`: a selection, an edit in the last sentence, a
blank chapter, and a failed voice. Browser test with the fake voice: read over the end of a chapter,
add a note in the second, stop, typing at the end, and the last chapter. Try it by ear in Chrome and
Safari, with the screen locked on a phone too, and say in the pull request which weren't tried. Guide:
extend **Read aloud**.

## 5. Out of scope

- Saving the reading as an audio file.
- A different voice for each character.
- Reading on with the page closed, or on another view.
- A sleep timer.
