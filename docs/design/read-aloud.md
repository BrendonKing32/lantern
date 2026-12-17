# Read aloud: implementation spec

> **Status: Shipped** — Phase 3, item 4; [PR #181](https://github.com/BrendonKing32/lantern/pull/181), [PR #182](https://github.com/BrendonKing32/lantern/pull/182), and [PR #183](https://github.com/BrendonKing32/lantern/pull/183).
> This is the original build spec; its numbered steps
> are historical. Use the current code and README for shipped behavior.

Phase 3, item 4 (see [`docs/roadmap.md`](../roadmap.md)). Hearing prose is the fastest way to catch
clumsy rhythm and missing words. This item lets the chapter editor read the chapter to the writer:

1. **Read aloud:** the browser's own speech voices read the chapter a sentence at a time, from the
   caret or a selection. The sentence being read is highlighted and kept in view. Pause, resume,
   skip back or forward a sentence, and stop.
2. **Voice and speed per device:** chosen in the player and kept on this device only. Only voices
   that run on the device are offered, so the text never leaves it.
3. **Add note while listening:** one button (or ⌘/Ctrl+Alt+M) pauses and opens a new note on the
   sentence being read.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Margin notes are described in the README (**Using it → Notes**) and live in
`src/noteDecorations.ts` and `src/components/NotesPanel.tsx`.

---

## 1. Decisions (fixed; do not revisit)

1. **The browser speaks; Lantern sends nothing anywhere.** Read aloud uses the Web Speech API
   (`window.speechSynthesis`) and nothing else: no Worker route, no migration, no new dependency,
   no Claude. It works offline.
2. **Only voices that run on the device are offered, unless the writer opts in.** A
   `SpeechSynthesisVoice` with `localService === false` (Chrome's "Google …" voices, for example)
   sends the text to a server, so by default it is never listed or used, even if it is the
   browser's default. *(Revised after step 2: the player's **Voice** menu has an **Online voices**
   checkbox, off by default and kept per device in `lantern:readAloud:online`. When on, online
   voices are listed after local ones, labelled "· online", and a local voice is still preferred
   unless an online one was chosen. Lantern never speaks with no voice set, since the browser's
   default may be online. A browser with only online voices can open **Read aloud**; the player
   then explains and offers the checkbox.)
3. **One sentence is one utterance.** Lantern speaks a sentence, waits for it to end, then speaks the
   next. It never relies on `boundary` events (missing or inaccurate in several browsers) and never
   queues the whole chapter (Chrome stops long utterances part-way). The highlight is therefore
   always a whole sentence, never a word.
4. **Pause means stop at this sentence.** `speechSynthesis.pause()` is unreliable (on Android it
   cancels; on some desktops it never resumes), so **Pause** cancels speech and remembers the
   current sentence; **Resume** speaks that sentence again from its start.
5. **The chapter text is never changed.** The highlight is a CodeMirror decoration, like note
   highlights. Reading aloud doesn't save, doesn't touch History and doesn't count words.
6. **The writer can keep writing while listening.** Typing doesn't stop reading. The reader keeps
   its place by mapping positions through each change, and always finds the next sentence in the
   text as it is now, so an edit ahead of the reader is read as edited.
7. **Settings are per device**, in `localStorage`, like focus mode's. Nothing is stored on the
   server or synced. A missing or unavailable saved voice falls back silently to the default
   (section 4.5).
8. **No new colours.** The highlight uses `--lamp` in a way distinct from note highlights
   (section 4.4).
9. **Read aloud lives in the chapter editor only.** It works in reading mode (phones) as well as
   editing. It is not offered in review links, **History** or the AI draft panel.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Sentence** | A stretch of chapter text Lantern reads as one utterance (section 4.1). |
| **Spoken text** | What is said for a sentence: its text without markdown marks (section 4.2). |
| **Reading range** | Where reading stops: the end of the chapter, or the end of the selection it started from. |
| **Player** | The small bar of controls shown while reading. |
| **Local voice** | A speech voice with `localService === true`: it runs on the device. |

## 3. Migrations

None. No step changes the Worker, D1 or R2.

---

## 4. Step 1: Read aloud

### 4.1 Finding sentences (`src/readAloud.ts`)

A pure module with tests, no DOM:

```ts
export interface Sentence {
  from: number;      // offset in the chapter text
  to: number;        // end offset, trailing spaces excluded
  spoken: string;    // what to say; never empty
  pauseBefore: boolean; // a scene break or heading comes between this and the previous sentence
}

/** The sentence that contains `pos`, or the first one after it; null at the end of the range. */
export function sentenceAt(doc: string, pos: number, end?: number): Sentence | null;
/** The sentence after the one ending at `pos`. */
export function nextSentence(doc: string, pos: number, end?: number): Sentence | null;
/** The sentence before the one starting at `pos`; null before the first. */
export function previousSentence(doc: string, pos: number): Sentence | null;
```

- Work **one paragraph at a time** (text between blank lines, or a single line for headings and
  scene breaks), so a sentence never crosses a paragraph. Only the paragraph around `pos` is
  segmented, never the whole chapter.
- Split a paragraph with `Intl.Segmenter("en", { granularity: "sentence" })`. Where `Intl.Segmenter`
  is missing, split after `.`, `!`, `?` or `…`, optionally followed by closing quotes or brackets,
  then a space.
- Join a segment to the next one when it ends in a common abbreviation (`Mr.`, `Mrs.`, `Ms.`,
  `Dr.`, `St.`, `Mt.`, `Prof.`, `Capt.`, `Lt.`, `Sgt.`, `Rev.`, `vs.`, `etc.`, `e.g.`, `i.e.`) or a
  single capital initial (`J.`).
- Split a sentence over 400 characters at the last `;`, `:`, `—` or `,` before 400 characters (at a
  space if there is none), and treat each part as a sentence. This keeps every utterance short.
- Skip anything with nothing to say: scene breaks (`***`, `---`, a lone `#`), blank lines, and
  paragraphs that are only markdown marks or links to images. The next sentence after any of
  these, and after a heading, has `pauseBefore: true`.

### 4.2 What is said (`spokenText` in `src/readAloud.ts`)

The spoken text is the sentence with markdown removed, so the voice never says "asterisk":

- `[[Name]]` → `Name`; `[[Name|shown words]]` → `shown words`.
- `*`, `_`, `**`, `__`, `~~` emphasis marks → removed, keeping the words.
- `[words](url)` → `words`; `![alt](url)` → nothing; bare URLs → kept as written.
- Heading marks (`#`–`######` and a space at the start of a line) → removed; the heading is read.
- Block quote marks (`> `) and list marks (`- `, `* `, `1. `) at the start of a line → removed.
- Backslash escapes → the character alone. HTML comments → removed.
- Everything else is said exactly as written. Lantern doesn't expand numbers, abbreviations or
  symbols; the voice does what it does.

### 4.3 The reader (`src/readAloud.ts`, `ReadAloud` class)

The speaking loop, separate from React so it can be tested with a fake `speechSynthesis`:

```ts
export type ReaderState = "idle" | "speaking" | "paused";
export interface ReaderHost {
  text: () => string;                    // the chapter as it is now
  show: (s: Sentence | null) => void;    // highlight and bring into view, or clear
  changed: (state: ReaderState) => void; // for the player
}
export class ReadAloud {
  constructor(host: ReaderHost, synth: SpeechSynthesis, settings: () => VoiceSettings);
  start(from: number, to?: number): void; // to = end of a selection; omitted = end of chapter
  pause(): void;
  resume(): void;
  back(): void;     // previous sentence (or the start of this one if under 1.5 seconds in)
  forward(): void;  // next sentence
  stop(): void;
  map(changes: ChangeDesc): void;   // keep the current sentence and range end in step with edits
  readonly state: ReaderState;
  readonly current: Sentence | null;
}
```

- `start` cancels anything speaking, finds `sentenceAt(text, from, to)` and speaks it. Each
  utterance gets the chosen voice, `rate`, `lang` from the voice, and `pitch` 1.
- On an utterance's `end`, wait 600 ms if the next sentence has `pauseBefore`, otherwise 0, then
  speak `nextSentence(text(), current.to, end)`. When there is none, stop: clear the highlight and
  leave the caret where it was.
- An `error` event other than `interrupted` or `canceled` stops reading and shows "Reading stopped:
  the speech voice failed. Choose another voice or try again." in the player.
- Every utterance carries a serial number; events from a cancelled utterance are ignored, so
  **Back**, **Forward**, **Pause** and **Stop** never race with a late `end`.
- `map` maps `current.from`, `current.to` and the range end through the change (`mapPos` with
  association `-1` for `from`, `1` for the ends). If the current sentence was deleted entirely,
  reading carries on with the next sentence after its mapped position.
- Chrome needs `speechSynthesis.cancel()` before the first `speak()` on a page that has spoken
  before, and sometimes leaves `speaking` stuck after `cancel`; always cancel first, never read
  `speaking` to decide what to do.

### 4.4 In the editor (`src/readAloudEditor.ts`, `ChapterEditor.tsx`)

- A CodeMirror extension holding the highlighted range in a `StateField`, set by a
  `readAloudShown` effect and mapped through changes. It adds a mark decoration with class
  `cm-reading` over the sentence. It only decorates; it never dispatches changes.
- Style (`src/styles.css`), distinct from notes (`--lamp` 22% background) and reader comments
  (dotted underline):

  ```css
  .cm-editor .cm-reading {
    background: color-mix(in srgb, var(--lamp) 12%, transparent);
    text-decoration: underline 2px var(--lamp);
    text-underline-offset: 0.25em;
  }
  ```

  Where a note highlight and the reading highlight overlap, both apply. Paragraph dimming (focus
  mode) treats the line being read as the line being written, so it isn't dimmed.
- **Following the page:** when a sentence starts, scroll it into view
  (`EditorView.scrollIntoView(from, { y: "center" })`) only if it isn't already fully visible.
  If the writer has scrolled by hand (wheel, touch or scroll bar) in the last 5 seconds, don't
  scroll; the player shows **Follow** to bring the sentence back and resume following.
- `EditorControls` gains `readAloud: { start(): void; ... }` so the desk bar can drive it. The
  reader is created when the editor is, and stopped when the chapter changes, the editor is
  recreated (`editorKey`: restore, switching to the other version, accepting an AI draft), the view
  leaves **Write**, or the editor unmounts.
- Starting: from the caret (`sentenceAt` the cursor). With a selection, read from its start to its
  end and then stop. Starting doesn't move the caret or the selection, and doesn't take focus
  from the page, so the writer can carry on typing.

### 4.5 Voice and speed (`src/readAloudSettings.ts`)

```ts
export interface VoiceSettings { voiceURI: string | null; rate: number }
export function readVoiceSettings(): VoiceSettings;   // lantern:readAloud:voice, lantern:readAloud:rate
export function saveVoiceSettings(s: VoiceSettings): void;
export function localVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[];  // localService only, English first
export function chooseVoice(voices: SpeechSynthesisVoice[], s: VoiceSettings, dialect: Dialect): SpeechSynthesisVoice | null;
```

- `localStorage` reads and writes are wrapped in `try`, like `src/focusMode.ts`. Rate is clamped to
  0.5–2 in steps of 0.1; default 1.
- `chooseVoice`: the saved voice if it's still a local voice; else the browser's `default` voice
  if it's local; else the first local voice whose `lang` matches the novel's dialect (`en-US` for
  US English, `en-GB` for UK English); else the first local English voice; else the first local
  voice; else `null`.
- `getVoices()` is often empty at first. Listen for `voiceschanged` and re-read; treat the list as
  empty only after it has stayed empty for 2 seconds.
- Voices are listed English first, then by `lang`, then by name, and labelled with name and
  language ("Daniel · English (UK)", using `Intl.DisplayNames`).

### 4.6 The player (`src/components/ReadAloudPlayer.tsx`)

- **Read aloud** joins **More**, in the chapter group after **Add note**, enabled when a chapter is
  open. With no local voice it is disabled, titled "This browser has no speech voices on this
  device." Where `speechSynthesis` doesn't exist: "This browser can't read aloud."
- While reading or paused, a player bar sits at the bottom of the page, above the foot bar,
  `role="region"` with `aria-label="Read aloud"`:
  **Back** · **Pause**/**Resume** · **Forward** · **Stop**, then **Follow** (only when following
  has paused, 4.4), then a **Voice** button opening a small popover with the voice list and a
  **Speed** slider ("Speed 1.2×"). Changing voice or speed applies from the next sentence and is
  saved straight away.
- The current sentence is not announced to screen readers (the voice is already speaking it); the
  player's state is: "Reading", "Paused", "Finished".
- **Stop** clears the highlight and closes the player. Reaching the end of the reading range shows
  "Finished" for 3 seconds, then closes the player.
- Focus mode keeps the player visible, styled like the foot bar's calm state. On phones the
  player spans the width, with icon-sized buttons that keep their text labels for screen readers.

### 4.7 Tests

- Sentences: abbreviations and initials, quotes and brackets after the full stop, ellipses, the
  `Intl.Segmenter` fallback, the 400-character split, paragraph limits, scene breaks and headings
  setting `pauseBefore`, `sentenceAt` inside, between and after sentences, `previousSentence` at
  the start, and the reading range end.
- Spoken text: each rule in 4.2, and text that must be left alone.
- The reader, with a fake `speechSynthesis` that records utterances and fires `end` and `error`:
  speaks sentences in order with the chosen voice and rate; waits before `pauseBefore`; stops at the
  range end; **Pause**/**Resume** restart the current sentence; **Back** and **Forward**; a late
  `end` from a cancelled utterance is ignored; `map` keeps its place when text is inserted before,
  inside and after the current sentence, and moves on when the sentence is deleted; an `error`
  stops with the message.
- Settings: only local voices are listed; `chooseVoice` order; rate clamped; storage failures
  ignored.
- The editor: `cm-reading` decorates the shown sentence and moves with edits; the document is
  unchanged by reading.
- The player renders its controls and states, and **Read aloud** is disabled without voices.

### 4.8 README

Add a **Read aloud** bullet under **Using it**, after **Notes**: **More → Read aloud** reads from the
caret, or just the selection; the player's controls; voice and speed kept per device; only voices
on the device are used, so the text never leaves it; writing while listening is fine.

---

## 5. Step 2: Notes while listening, and shortcuts

### 5.1 Add note on the sentence being read

- The player gains **Add note**. It pauses reading, selects the current sentence in the editor
  and runs the existing add flow (`noteHost.add`), so the note is anchored to that sentence with
  the usual checks (offline: "Notes need a connection. Reconnect and try again.").
- ⌘/Ctrl+Alt+M and **More → Add note** do the same while the player is open and the selection is
  empty. With a selection, they note the selection, as they do today.
- Saving or cancelling the note leaves reading paused; **Resume** carries on from that sentence.

### 5.2 Keyboard

- ⌘/Ctrl+Alt+P starts reading from the caret, or pauses and resumes while the player is open. Match
  the physical key as `isFocusShortcut` does (⌥ changes `e.key` on a Mac). Show it in the **Read
  aloud** button's title: "Read the chapter from the caret (Ctrl+Alt+P)".
- While focus is in the player: Space pauses or resumes, ← and → go back and forward, Escape stops
  and returns focus to the page.
- Escape on the page keeps its current meanings (leaving focus mode, closing peeks); it does not
  stop reading.

### 5.3 README

Extend the **Read aloud** bullet with **Add note** on the sentence being read and the shortcuts.

### 5.4 Tests

- **Add note** in the player pauses, selects the current sentence and opens a new note anchored to
  it; offline shows the existing message; ⌘/Ctrl+Alt+M with an empty selection notes the sentence
  being read, and with a selection notes the selection.
- The shortcut starts, pauses and resumes, and matches ⌥P on a Mac layout; player keys work and
  Escape returns focus to the page.

---

## 6. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Read aloud | `main` |
| 2 | Notes while listening, and shortcuts | 1 |

Each PR body names its step and ends with `Fixes #<issue>`.
