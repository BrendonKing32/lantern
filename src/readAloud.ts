import type { ChangeDesc } from "@codemirror/state";
import { isChapterTitle } from "../shared/scenes";

/**
 * Read aloud: the chapter read a sentence at a time by the browser's own
 * speech voices. This module finds sentences and what to say for them, and
 * runs the speaking loop. It has no DOM of its own, so it can be tested with
 * a fake speechSynthesis. See docs/design/read-aloud.md.
 */

export interface Sentence {
  /** Offset in the chapter text. */
  from: number;
  /** End offset, trailing spaces excluded. */
  to: number;
  /** What to say; never empty. */
  spoken: string;
  /** A scene break or heading comes between this and the previous sentence. */
  pauseBefore: boolean;
}

/** A sentence longer than this is split at a clause, so every utterance stays short. */
const LONG = 400;

type BlockKind = "text" | "heading" | "break";
interface Block { from: number; to: number; kind: BlockKind }

const BREAK = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|#+)\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s+\S/;

const lineStart = (doc: string, pos: number) => doc.lastIndexOf("\n", pos - 1) + 1;
const lineEnd = (doc: string, pos: number) => {
  const end = doc.indexOf("\n", pos);
  return end < 0 ? doc.length : end;
};
const lineKind = (line: string): BlockKind | null =>
  line.trim() === "" ? null : BREAK.test(line) ? "break" : HEADING.test(line) ? "heading" : "text";

/** The block (paragraph, heading or scene break) on the line starting at `start`, or null for a blank line. */
function blockFrom(doc: string, start: number): Block | null {
  let to = lineEnd(doc, start);
  const kind = lineKind(doc.slice(start, to));
  if (kind !== "text") return kind ? { from: start, to, kind } : null;
  while (to < doc.length) {
    const next = to + 1;
    const nextEnd = lineEnd(doc, next);
    if (lineKind(doc.slice(next, nextEnd)) !== "text") break;
    to = nextEnd;
  }
  return { from: start, to, kind };
}

/** The block containing `pos`, or null on a blank line. */
function blockAt(doc: string, pos: number): Block | null {
  let start = lineStart(doc, pos);
  const kind = lineKind(doc.slice(start, lineEnd(doc, start)));
  if (kind === null) return null;
  if (kind === "text") {
    while (start > 0) {
      const prev = lineStart(doc, start - 1);
      if (lineKind(doc.slice(prev, start - 1)) !== "text") break;
      start = prev;
    }
  }
  return blockFrom(doc, start);
}

/** Blocks from the one containing `pos` (or the next after a blank line) to the end. */
function* blocksFrom(doc: string, pos: number): Generator<Block> {
  let block = blockAt(doc, pos);
  let at = block ? block.from : lineStart(doc, pos);
  while (at <= doc.length) {
    block ??= blockFrom(doc, at);
    if (block) {
      yield block;
      at = block.to + 1;
    } else {
      at = lineEnd(doc, at) + 1;
    }
    block = null;
    if (at > doc.length) return;
  }
}

/** Blocks from the one containing `pos` (or the previous before a blank line) back to the start. */
function* blocksBefore(doc: string, pos: number): Generator<Block> {
  let at = Math.min(pos, doc.length);
  for (;;) {
    const block = blockAt(doc, at);
    if (block) yield block;
    const start = block ? block.from : lineStart(doc, at);
    if (start === 0) return;
    at = start - 1;
  }
}

/** The kind of the nearest block before `start`, skipping blank lines. */
function previousKind(doc: string, start: number): BlockKind | null {
  if (start === 0) return null;
  for (const block of blocksBefore(doc, start - 1)) return block.kind;
  return null;
}

const ABBREVIATION = /(?:^|[\s("'“‘])(?:Mr|Mrs|Ms|Dr|St|Mt|Prof|Capt|Lt|Sgt|Rev|vs|etc|e\.g|i\.e)\.$|(?:^|[\s("'“‘])[A-Z]\.$/;
const FALLBACK_END = /[.!?…]+["'”’)\]]*\s+/g;

let segmenter: { segment: (text: string) => Iterable<{ index: number; segment: string }> } | null | undefined;
function sentenceSegmenter() {
  if (segmenter === undefined) {
    const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: "sentence" }) => typeof segmenter })
      .Segmenter;
    segmenter = Segmenter ? new Segmenter("en", { granularity: "sentence" }) : null;
  }
  return segmenter;
}

/** For tests: split as if Intl.Segmenter were missing. */
export function useFallbackSplitting(on: boolean): void {
  segmenter = on ? null : undefined;
}

const ELLIPSIS_END = /…["'”’)\]]*\s+(?=[\p{Lu}“"‘'(])/gu;

/**
 * The text as the splitter should see it, the same length: line breaks inside a
 * paragraph are spaces, and full stops in links, images, comments and URLs aren't
 * sentence ends.
 */
const forSplitting = (text: string) =>
  text
    .replace(/\n/g, " ")
    .replace(/!?\[[^\]]*\]\([^)]*\)|\[\[[^\]]*\]\]|<!--[\s\S]*?-->|https?:\/\/\S+/g, (m) => m.replace(/[.!?…]/g, "x"));

/** Start offsets of the sentences in a stretch of text. */
function rawStarts(original: string): number[] {
  const text = forSplitting(original);
  const seg = sentenceSegmenter();
  const starts = new Set<number>(seg ? [...seg.segment(text)].map((s) => s.index) : [0]);
  // ICU doesn't end a sentence at an ellipsis; a capital after one starts a new sentence.
  for (const match of seg ? text.matchAll(ELLIPSIS_END) : text.matchAll(FALLBACK_END)) {
    const end = match.index + match[0].length;
    if (end < text.length) starts.add(end);
  }
  return [...starts].sort((a, b) => a - b);
}

/** Split a sentence over LONG characters at the last clause mark (or space) before the limit. */
function splitLong(from: number, to: number, text: string, base: number): [number, number][] {
  const parts: [number, number][] = [];
  let start = from;
  while (to - start > LONG) {
    const window = text.slice(start - base, start - base + LONG);
    let cut = Math.max(window.lastIndexOf(";"), window.lastIndexOf(":"), window.lastIndexOf("—"), window.lastIndexOf(","));
    cut = cut > 0 ? cut + 1 : window.lastIndexOf(" ");
    if (cut <= 0) cut = LONG;
    let end = start + cut;
    while (end > start && /\s/.test(text[end - 1 - base])) end--;
    parts.push([start, end]);
    start += cut;
    while (start < to && /\s/.test(text[start - base])) start++;
  }
  if (to > start) parts.push([start, to]);
  return parts;
}

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** The sentences of one block, in order. Breaks have none. `whole` keeps long sentences in one piece. */
function blockSentences(doc: string, block: Block, whole = false): Sentence[] {
  if (block.kind === "break") return [];
  const text = doc.slice(block.from, block.to);
  const starts = rawStarts(text);
  const ranges: [number, number][] = [];
  for (let i = 0; i < starts.length; i++) {
    let from = starts[i];
    let to = i + 1 < starts.length ? starts[i + 1] : text.length;
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    if (to <= from) continue;
    const last = ranges[ranges.length - 1];
    if (last && ABBREVIATION.test(text.slice(last[0], last[1]))) last[1] = to;
    else ranges.push([from, to]);
  }
  const lead = block.kind === "heading" || previousKind(doc, block.from) === "heading" || previousKind(doc, block.from) === "break";
  const sentences: Sentence[] = [];
  for (const [from, to] of ranges) {
    const span: [number, number] = [block.from + from, block.from + to];
    for (const [a, b] of whole ? [span] : splitLong(...span, text, block.from)) {
      const spoken = spokenText(doc.slice(a, b));
      if (!hasWords(spoken)) continue;
      sentences.push({ from: a, to: b, spoken, pauseBefore: lead && sentences.length === 0 });
    }
  }
  return sentences;
}

export interface ChapterSentence {
  from: number;
  to: number;
  /** Where its paragraph starts, so two sentences with the same one are in the same paragraph. */
  paragraph: number;
}

/** Every sentence in the chapter, headings left out, with long ones in one piece. For prose lenses. */
export function chapterSentences(doc: string): ChapterSentence[] {
  const out: ChapterSentence[] = [];
  for (const block of blocksFrom(doc, 0)) {
    if (block.kind === "text") for (const { from, to } of blockSentences(doc, block, true)) out.push({ from, to, paragraph: block.from });
  }
  return out;
}

function clip(doc: string, s: Sentence, from: number, to: number): Sentence | null {
  if (from <= s.from && to >= s.to) return s;
  let a = Math.max(s.from, from);
  let b = Math.min(s.to, to);
  while (a < b && /\s/.test(doc[a])) a++;
  while (b > a && /\s/.test(doc[b - 1])) b--;
  const spoken = spokenText(doc.slice(a, b));
  return b > a && hasWords(spoken) ? { from: a, to: b, spoken, pauseBefore: s.pauseBefore } : null;
}

/**
 * The sentence that contains `pos`, or the first one after it; null at the end of the range.
 * With an `end` (reading a selection), the sentence is cut to start at `pos` and stop at `end`.
 */
export function sentenceAt(doc: string, pos: number, end?: number): Sentence | null {
  for (const block of blocksFrom(doc, pos)) {
    if (end !== undefined && block.from >= end) return null;
    for (const s of blockSentences(doc, block)) {
      if (s.to <= pos) continue;
      if (end !== undefined && s.from >= end) return null;
      if (end === undefined) return s;
      const cut = clip(doc, s, pos, end);
      if (cut) return cut;
    }
  }
  return null;
}

/** The sentence after the one ending at `pos`. */
export function nextSentence(doc: string, pos: number, end?: number): Sentence | null {
  for (const block of blocksFrom(doc, pos)) {
    if (end !== undefined && block.from >= end) return null;
    for (const s of blockSentences(doc, block)) {
      if (s.from < pos) continue;
      if (end !== undefined && s.from >= end) return null;
      if (end === undefined) return s;
      const cut = clip(doc, s, pos, end);
      if (cut) return cut;
    }
  }
  return null;
}

/** The sentence before the one starting at `pos`; null before the first. */
export function previousSentence(doc: string, pos: number): Sentence | null {
  for (const block of blocksBefore(doc, pos)) {
    const before = blockSentences(doc, block).filter((s) => s.from < pos);
    if (before.length) return before[before.length - 1];
  }
  return null;
}

/** Whether the chapter's text opens with its title as a heading. */
function opensWithTitle(doc: string, first: Sentence, title: string): boolean {
  const block = blockAt(doc, first.from);
  return block?.kind === "heading" && isChapterTitle(spokenText(doc.slice(block.from, block.to)), title);
}

/** What is said for a stretch of chapter text: the words, without markdown marks. */
export function spokenText(text: string): string {
  const escaped: string[] = [];
  let s = text.replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => `${escaped.push(c) - 1}`);
  s = s
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^(?:\s{0,3}>\s?)+/gm, "")
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*+/g, "")
    .replace(/~~/g, "")
    .replace(/(^|[^\p{L}\p{N}_])_+(?=\S)/gu, "$1")
    .replace(/(\S)_+(?=[^\p{L}\p{N}_]|$)/gu, "$1");
  s = s.replace(/(\d+)/g, (_, i: string) => escaped[Number(i)]);
  return s.replace(/\s+/g, " ").trim();
}

// ---------- the speaking loop ----------

export type ReaderState = "idle" | "speaking" | "paused" | "finished";

export interface ReaderHost {
  /** The chapter as it is now. */
  text: () => string;
  /** Highlight and bring into view, or clear. */
  show: (s: Sentence | null) => void;
  /** For the player. The message is why reading stopped, or what to do when it's paused. */
  changed: (state: ReaderState, message: string | null) => void;
  /** Reading reached the end of the chapter: not of a selection, and not by stopping or failing. */
  ended: () => void;
}

export interface SpeakWith {
  voice: SpeechSynthesisVoice | null;
  rate: number;
}

/** The parts of an utterance the reader uses, so tests can supply their own. */
export interface Utterance {
  voice: SpeechSynthesisVoice | null;
  lang: string;
  rate: number;
  pitch: number;
  onstart: ((event: unknown) => void) | null;
  onend: ((event: unknown) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}
export interface Synth {
  speak(u: Utterance): void;
  cancel(): void;
}

/** A pause between scenes, and after headings. */
export const SCENE_PAUSE = 600;
/** How long a chapter opened by reading on has to start speaking: a browser may refuse speech nobody asked for. */
export const START_WAIT = 3000;
export const PRESS_RESUME = "Press Resume to go on.";
export const VOICE_FAILED = "Reading stopped: the speech voice failed. Choose another voice or try again.";

export class ReadAloud {
  private serial = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private startWait: ReturnType<typeof setTimeout> | undefined;
  /** The chapter's title, while it is what's being said before the current sentence. */
  private title: string | null = null;
  private end: number | undefined;
  private _state: ReaderState = "idle";
  private _current: Sentence | null = null;

  constructor(
    private readonly host: ReaderHost,
    private readonly synth: Synth,
    private readonly settings: () => SpeakWith,
    private readonly make: (text: string) => Utterance = (text) => new SpeechSynthesisUtterance(text) as unknown as Utterance,
  ) {}

  get state(): ReaderState { return this._state; }
  get current(): Sentence | null { return this._current; }

  /** Read from `from`; `to` is the end of a selection, or omitted for the end of the chapter. */
  start(from: number, to?: number): void {
    this.halt();
    this.end = to !== undefined && to > from ? to : undefined;
    const s = sentenceAt(this.host.text(), from, this.end);
    if (s) this.speak(s);
    else this.finish();
  }

  /** Read a chapter that has just opened, from the top: its title, a pause, then the text. */
  open(title: string): void {
    this.halt();
    this.end = undefined;
    const doc = this.host.text();
    const first = sentenceAt(doc, 0);
    if (!first) return this.finish();
    this.speak(first, hasWords(title) && !opensWithTitle(doc, first, title) ? title : null);
    this.startWait = setTimeout(() => this.refused(), START_WAIT);
  }

  pause(): void {
    if (this._state !== "speaking") return;
    this.halt();
    this.set("paused");
  }

  /** Speak the current sentence again from its start, or the title before it. */
  resume(): void {
    if (this._state !== "paused" || !this._current) return;
    const s = this.again(this._current);
    if (s) this.speak(s, this.title);
    else this.skip();
  }

  /** The previous sentence; at the first one, this one again. */
  back(): void {
    const current = this._current;
    if (!current) return;
    const s = previousSentence(this.host.text(), current.from) ?? this.again(current);
    if (s) this.speak(s);
  }

  forward(): void {
    if (this.title !== null) this.afterTitle();
    else this.skip();
  }

  private skip(): void {
    const current = this._current;
    if (!current) return;
    const s = nextSentence(this.host.text(), current.to, this.end);
    if (s) this.speak(s);
    else this.finish();
  }

  stop(): void {
    this.halt();
    this._current = null;
    this.end = undefined;
    this.host.show(null);
    this.set("idle");
  }

  /** Keep the current sentence and the range end in step with edits. */
  map(changes: ChangeDesc): void {
    const current = this._current;
    if (current) {
      const from = changes.mapPos(current.from, -1);
      const to = changes.mapPos(current.to, 1);
      // Deleted entirely: carry on from where it was.
      this._current = { ...current, from: Math.min(from, to), to: Math.max(from, to) };
    }
    if (this.end !== undefined) this.end = changes.mapPos(this.end, 1);
  }

  /** The current sentence as the text now reads. */
  private again(current: Sentence): Sentence | null {
    if (current.to <= current.from) return null;
    const s = sentenceAt(this.host.text(), current.from, this.end);
    return s && s.from < current.to ? s : null;
  }

  /** From the title to the first sentence, as the text now reads. */
  private afterTitle(): void {
    const s = this._current && this.again(this._current);
    if (s) this.speak(s);
    else this.skip();
  }

  private speak(s: Sentence, title: string | null = null): void {
    this.halt();
    this._current = s;
    this.title = title;
    const id = this.serial;
    const { voice, rate } = this.settings();
    const u = this.make(title ?? s.spoken);
    u.voice = voice;
    if (voice) u.lang = voice.lang;
    u.rate = rate;
    u.pitch = 1;
    u.onstart = () => { if (id === this.serial) this.heard(); };
    u.onend = () => { if (id === this.serial) this.advance(); };
    u.onerror = (event) => {
      if (id !== this.serial || event.error === "interrupted" || event.error === "canceled") return;
      if (event.error === "not-allowed" && this.startWait !== undefined) return this.refused();
      this.fail();
    };
    this.host.show(s);
    this.set("speaking");
    this.synth.speak(u);
  }

  private advance(): void {
    const current = this._current;
    if (!current) return;
    this.heard();
    if (this.title !== null) {
      this.timer = setTimeout(() => this.afterTitle(), SCENE_PAUSE);
      return;
    }
    const peek = nextSentence(this.host.text(), current.to, this.end);
    if (!peek) return this.finish();
    if (!peek.pauseBefore) return this.speak(peek);
    const id = this.serial;
    this.timer = setTimeout(() => {
      if (id !== this.serial || !this._current) return;
      // The text may have changed during the pause.
      const next = nextSentence(this.host.text(), this._current.to, this.end);
      if (next) this.speak(next);
      else this.finish();
    }, SCENE_PAUSE);
  }

  private finish(): void {
    const wholeChapter = this.end === undefined;
    this.halt();
    this._current = null;
    this.end = undefined;
    this.host.show(null);
    this.set("finished");
    if (wholeChapter) this.host.ended();
  }

  /** The browser didn't speak when reading carried on by itself: wait for the writer to ask. */
  private refused(): void {
    this.halt();
    this._state = "paused";
    this.host.changed("paused", PRESS_RESUME);
  }

  private fail(): void {
    this.halt();
    this._current = null;
    this.end = undefined;
    this.host.show(null);
    this._state = "idle";
    this.host.changed("idle", VOICE_FAILED);
  }

  /** Speech has started, or is no longer waited for. */
  private heard(): void {
    clearTimeout(this.startWait);
    this.startWait = undefined;
  }

  /** Cancel speech and any pending step; late events from earlier utterances are ignored. */
  private halt(): void {
    this.serial++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.heard();
    // Always cancel first: Chrome can leave `speaking` stuck, so it's never read.
    this.synth.cancel();
  }

  private set(state: ReaderState): void {
    this._state = state;
    this.host.changed(state, null);
  }
}
