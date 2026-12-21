# Grammar problems in a bar: implementation spec

> **Status: Shipped.** This is the original build spec; use the current code and README for
> shipped behavior.

Grammar and spelling problems open in a popup when the pointer rests on an underline. The popup
covers the text around the word, opens when the writer didn't ask, closes when the pointer slips
off it, and can't be reached by touch. This spec replaces it with a bar at the foot of the page
that opens when the writer chooses a problem, and steps from one problem to the next.

The bar is shared: [`prose-lens.md`](prose-lens.md) uses the same one. Build this first.

Do it as **one pull request**. `npm test`, `npm run typecheck`, `npx vite build` and the browser
tests must pass. If the code no longer matches this spec, say so in the pull request rather than
redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Nothing opens on hover.** Give `linter()` in `src/grammar.ts` a `tooltipFilter` that returns
   nothing. (An empty list still opens an empty popup.) The underlines stay as they are.
2. **The writer opens a problem** by clicking or tapping an underlined word, pressing F8, or
   choosing **Tools → Grammar problems** (**More** on phones). Until then there is no bar, so
   nothing new is on the page while drafting.
3. **A click is still a click.** It puts the caret where it landed and keeps focus in the text. A
   click that drags out a selection, or that opens a `[[link]]`, doesn't open a problem.
4. **Harper and the checks don't change.** The same rules, dictionary, ignored problems and
   dialogue handling apply. The bar reads what `src/grammar.ts` already produces, with
   `forEachDiagnostic`, and runs its actions with their current positions.
5. **One undo step per fix.** Undo takes back the last fix and nothing else.
6. **No new colours or dependencies.** The bar looks like the read aloud player.

## 2. The shared bar

`src/components/ReviewBar.tsx` only draws. It knows nothing about grammar or lenses:

```ts
interface ReviewBarProps {
  label: string;                 // "Grammar", or a lens name
  /** 0-based, or null when none is current yet. */
  current: number | null;
  count: number;
  /** Shown instead of the count when there is nothing to step through. */
  empty: string;
  /** What the current mark is about. */
  children?: ReactNode;
  /** Buttons for the current mark: fixes, Add to dictionary, Ignore. */
  actions?: { name: string; quiet?: boolean; run: () => void }[];
  /** The Options menu's content, if there is one. */
  options?: ReactNode;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}
```

- It's a `role="region"` named by `label`. The current problem is announced politely when it
  changes, not on every check.
- **Previous** and **Next** wrap, and are disabled when `count` is 0.
- Escape in the bar closes it and returns focus to the text. It is marked as handled, so it
  doesn't also leave Focus mode.
- Long messages wrap. The bar grows upwards and never scrolls sideways.
- On phones, controls are at least 44px tall.

**Where it sits.** Put the bar and the read aloud player in one sticky container at the foot of
the page, so they stack instead of covering each other. Move the player's positioning rules
(`bottom`, Focus mode, side panels) from `.read-aloud` to the container. With the on-screen
keyboard open, the container sits above it, using `--keyboard-inset`.

## 3. Grammar in the bar

> **Grammar** · 3 of 14 · Spelling: Did you mean to spell "recieved" this way?
> **received** **relieved** **Add to dictionary** **Ignore** · **Previous** **Next** **Close**

`src/components/useGrammarBar.tsx` holds the current problem and gives `ReviewBar` its props.

- **Which is current.** Remember the problem's position, mapped through edits, and its message.
  After a check, the problem at that position with that message is still current. If there isn't
  one, the writer has fixed it: close the bar rather than jump to another problem.
- **The current problem is outlined** in the text, so it isn't shown by underline alone.
- **Previous** and **Next** go by the current problem, or by the caret if there is none. They
  select the problem and scroll it to the middle, as `revealQuote` does. Focus stays on the button.
- **A fix** is applied, then the next problem becomes current, with focus still in the bar. After
  the last one the bar reads "No problems left." until it's closed.
- **Add to dictionary** and **Ignore** also move on to the next problem.
- **F8** goes to the next problem and **Shift+F8** to the previous one, from the text or the bar.
  Turn off `lintKeymap` in `basicSetup`: its F8 would clash, and its Ctrl+Shift+M opens
  CodeMirror's own problem list, which Lantern doesn't style.
- **Tools → Grammar problems** opens the first problem after the caret. With none, the bar reads
  "No problems in this chapter." It's disabled when grammar is off or no chapter is open.
- **Before the first check finishes,** the bar reads "Checking…". If Harper couldn't start, it
  reads "Grammar checking didn't start. Check your connection, then reopen the chapter."
  `src/grammar.ts` returns no problems in both cases today, so it needs to report which it is.
- **The word being typed.** Grammar doesn't mark a misspelling that ends at the caret
  (`stillTyping`). That mustn't apply to the current problem, or clicking just after a misspelled
  word would clear it at the next check.
- **Reading mode.** The chapter can't be edited, so leave out the fixes. The message, **Add to
  dictionary** and **Ignore** stay.
- **Focus mode.** The bar works, above the focus bar.
- **Turning grammar off, changing chapter or restoring a version** closes the bar.

Remove the popup's rules from `src/styles/shared/grammar.css`.

### With a prose lens

Only one `ReviewBar` shows at a time. While a lens is on, choosing a grammar problem swaps the bar
to grammar, and closing that brings the lens's bar back. A click on a word with both marks opens
the grammar problem, since that is more likely to need fixing.

## 4. Tests

- `ReviewBar.test.tsx`: count, empty text, wrapping, disabled buttons, Escape handled, actions.
- `useGrammarBar.test.tsx`: the current problem survives an edit before it and a new check; the bar
  closes when the writer fixes it by hand; a fix, **Ignore** and **Add to dictionary** each move
  on; no fixes in reading mode.
- Browser, `e2e/grammar-bar.spec.ts`, with Harper running:
  - Resting the pointer on an underline opens nothing.
  - Clicking a misspelling opens the bar and leaves the caret where it was clicked, also at the
    end of the word after another check.
  - Fix three problems in a row without leaving the bar. One undo brings back only the last. The
    saved text is what's expected.
  - F8 and Shift+F8 step and wrap. Escape closes the bar and, in Focus mode, stays in Focus mode.
  - At phone width, tap a misspelling and apply a fix.
  - With read aloud playing, both bars can be seen and used.
- The read aloud browser tests pass unchanged.
- By hand, on an iPhone and an Android phone: the bar sits above the keyboard. Playwright can't
  show a real one.

## 5. README

In **Using it → Grammar and spelling**, replace the sentence about hovering: click or tap an
underlined word to see the problem and its fixes at the foot of the page, use **Previous** and
**Next** (F8 and Shift+F8) to go through them, or open **Tools → Grammar problems**. Add
**Grammar problems** to the list of what **Tools** holds.

## Not in this spec

- **LanguageTool or another checker.** The bar takes its problems from CodeMirror's diagnostics, so
  a second checker could use it. Sending chapter text off the device would need its own decision.
- **Fixing every problem at once,** or going through problems across the whole book.
