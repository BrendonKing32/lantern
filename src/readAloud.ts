import type { ChangeDesc } from "@codemirror/state";

export interface Sentence {
  from: number;
  to: number;
  spoken: string;
  pauseBefore: boolean;
}

export type ReaderState = "idle" | "speaking" | "paused";

export interface VoiceSettings {
  voiceURI: string | null;
  rate: number;
}

export interface ReaderHost {
  text: () => string;
  show: (sentence: Sentence | null) => void;
  changed: (state: ReaderState, error?: string, finished?: boolean) => void;
}

const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|St|Mt|Prof|Capt|Lt|Sgt|Rev|vs|etc|e\.g|i\.e)\.$/i;
const INITIAL = /\b[A-Z]\.$/;
const SPEECH_ERROR = "Reading stopped: the speech voice failed. Choose another voice or try again.";

function isHeading(line: string): boolean {
  return /^ {0,3}#{1,6}\s/.test(line);
}

function isSceneBreak(line: string): boolean {
  return /^\s*(?:\*\s*){3,}$/.test(line) || /^\s*(?:-\s*){3,}$/.test(line);
}

function isPauseBoundary(text: string): boolean {
  const trimmed = text.trim();
  return !trimmed || isHeading(trimmed) || isSceneBreak(trimmed) || !spokenText(trimmed);
}

/** Remove markdown syntax while leaving the words that should be spoken. */
export function spokenText(text: string): string {
  // Keep escaped punctuation intact while removing unescaped markdown marks.
  const escaped: string[] = [];
  let spoken = text.replace(/\\(.)/g, (_match, char: string) => {
    const token = `\uE000${escaped.length}\uE001`;
    escaped.push(char);
    return token;
  })
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[((?:\\.|[^\]])*)\]\([^)]*\)/g, "$1")
    .replace(/(^|\n)\s{0,3}#{1,6}\s*(?=\n|$)/g, "$1")
    .split("\n")
    .map((line) => {
      let clean = line;
      while (/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/.test(clean)) {
        clean = clean.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "");
      }
      return clean;
    })
    .join("\n")
    .replace(/\*\*|__|~~|\*/g, "")
    .replace(/(^|[^\w])_+|_+(?=$|[^\w])/g, "$1");
  for (let i = 0; i < escaped.length; i++) spoken = spoken.replace(`\uE000${i}\uE001`, escaped[i]);
  return spoken.trim();
}

interface Range {
  from: number;
  to: number;
}

function paragraphAt(doc: string, pos: number): Range | null {
  if (!doc.length) return null;
  const bounded = Math.max(0, Math.min(pos, doc.length));
  let lineStart = doc.lastIndexOf("\n", Math.max(0, bounded - 1)) + 1;
  let lineEnd = doc.indexOf("\n", bounded);
  if (lineEnd < 0) lineEnd = doc.length;

  if (!doc.slice(lineStart, lineEnd).trim()) {
    const next = firstParagraphAfter(doc, lineEnd + 1);
    if (next) return next;
    return lastParagraphBefore(doc, lineStart);
  }

  while (lineStart > 0) {
    const previousEnd = lineStart - 1;
    const previousStart = doc.lastIndexOf("\n", Math.max(0, previousEnd - 1)) + 1;
    if (!doc.slice(previousStart, previousEnd).trim()) break;
    lineStart = previousStart;
  }
  while (lineEnd < doc.length) {
    const nextStart = lineEnd + 1;
    const nextEndAt = doc.indexOf("\n", nextStart);
    const nextEnd = nextEndAt < 0 ? doc.length : nextEndAt;
    if (!doc.slice(nextStart, nextEnd).trim()) break;
    lineEnd = nextEnd;
  }
  return { from: lineStart, to: lineEnd };
}

function firstParagraphAfter(doc: string, pos: number): Range | null {
  let start = Math.max(0, pos);
  while (start < doc.length) {
    const newline = doc.indexOf("\n", start);
    const end = newline < 0 ? doc.length : newline;
    if (doc.slice(start, end).trim()) return paragraphAt(doc, start);
    if (newline < 0) return null;
    start = newline + 1;
  }
  return null;
}

function lastParagraphBefore(doc: string, pos: number): Range | null {
  let end = Math.min(pos, doc.length);
  while (end > 0) {
    const lineStart = doc.lastIndexOf("\n", end - 1) + 1;
    const line = doc.slice(lineStart, end).trim();
    if (line) return paragraphAt(doc, end - 1);
    end = lineStart - 1;
  }
  return null;
}

function pieces(doc: string, paragraph: Range): Range[] {
  const lines: Range[] = [];
  let start = paragraph.from;
  while (start <= paragraph.to) {
    const newline = doc.indexOf("\n", start);
    const end = newline < 0 || newline > paragraph.to ? paragraph.to : newline;
    lines.push({ from: start, to: end });
    if (end >= paragraph.to) break;
    start = end + 1;
  }

  const result: Range[] = [];
  let runStart: number | null = null;
  for (const line of lines) {
    const content = doc.slice(line.from, line.to);
    if (isHeading(content) || isSceneBreak(content)) {
      if (runStart !== null) result.push({ from: runStart, to: line.from - 1 });
      result.push(line);
      runStart = null;
    } else if (runStart === null) {
      runStart = line.from;
    }
  }
  if (runStart !== null) result.push({ from: runStart, to: paragraph.to });
  return result;
}

function pieceAt(doc: string, pos: number): { range: Range; paragraph: Range } | null {
  const paragraph = paragraphAt(doc, pos);
  if (!paragraph) return null;
  for (const range of pieces(doc, paragraph)) {
    if (range.to >= pos || range.from >= pos) return { range, paragraph };
  }
  return { range: pieces(doc, paragraph).at(-1)!, paragraph };
}

function nextPiece(doc: string, piece: Range, paragraph: Range): { range: Range; paragraph: Range } | null {
  const list = pieces(doc, paragraph);
  const index = list.findIndex((part) => part.from === piece.from && part.to === piece.to);
  if (index >= 0 && index + 1 < list.length) return { range: list[index + 1], paragraph };
  const next = firstParagraphAfter(doc, paragraph.to + 1);
  if (!next) return null;
  return { range: pieces(doc, next)[0], paragraph: next };
}

function previousPiece(doc: string, piece: Range, paragraph: Range): { range: Range; paragraph: Range } | null {
  const list = pieces(doc, paragraph);
  const index = list.findIndex((part) => part.from === piece.from && part.to === piece.to);
  if (index > 0) return { range: list[index - 1], paragraph };
  const previous = lastParagraphBefore(doc, paragraph.from);
  if (!previous) return null;
  const before = pieces(doc, previous);
  return before.length ? { range: before[before.length - 1], paragraph: previous } : null;
}

function sentenceRanges(text: string): Range[] {
  const raw: Range[] = [];
  const Segmenter = Intl.Segmenter;
  if (typeof Segmenter === "function") {
    const segmenter = new Segmenter("en", { granularity: "sentence" });
    for (const segment of segmenter.segment(text)) {
      raw.push({ from: segment.index, to: segment.index + segment.segment.length });
    }
  } else {
    const boundary = /[.!?…]+(?:(?:"|'|’|”|»|\)|\]|\}))*\s+|[.!?…]+(?:(?:"|'|’|”|»|\)|\]|\}))*$/g;
    let start = 0;
    for (const match of text.matchAll(boundary)) {
      const end = (match.index ?? 0) + match[0].length;
      raw.push({ from: start, to: end });
      start = end;
    }
    if (start < text.length) raw.push({ from: start, to: text.length });
  }

  const joined: Range[] = [];
  for (const range of raw) {
    const previous = joined.at(-1);
    const priorText = previous && text.slice(previous.from, previous.to).trimEnd();
    const endsAbbreviation = priorText && (ABBREVIATION.test(priorText) || INITIAL.test(priorText));
    if (endsAbbreviation) previous.to = range.to;
    else joined.push({ ...range });
  }
  return joined.map(({ from, to }) => ({
    from: from + (text.slice(from, to).length - text.slice(from, to).trimStart().length),
    to: from + text.slice(from, to).trimEnd().length,
  })).filter((range) => range.from < range.to);
}

function splitLong(text: string, range: Range): Range[] {
  const result: Range[] = [];
  let start = range.from;
  while (range.to - start > 400) {
    const limit = start + 400;
    const before = text.slice(start, limit);
    let split = Math.max(
      before.lastIndexOf(";"),
      before.lastIndexOf(":"),
      before.lastIndexOf("—"),
      before.lastIndexOf(","),
    );
    if (split >= 0) split = start + split + 1;
    else {
      split = before.lastIndexOf(" ");
      split = split > 0 ? start + split : limit;
    }
    while (split < range.to && /\s/.test(text[split] ?? "")) split++;
    const to = text.slice(start, split).trimEnd().length + start;
    if (to <= start) break;
    result.push({ from: start, to });
    start = split;
  }
  if (start < range.to) result.push({ from: start, to: range.to });
  return result;
}

function sentencesInPiece(doc: string, piece: Range, pauseBefore: boolean): Sentence[] {
  const source = doc.slice(piece.from, piece.to);
  const ranges = sentenceRanges(source).flatMap((range) => splitLong(source, range));
  const result: Sentence[] = [];
  for (const range of ranges) {
    const from = piece.from + range.from;
    const to = piece.from + range.to;
    const spoken = spokenText(doc.slice(from, to));
    if (spoken) {
      result.push({
        from,
        to,
        spoken,
        pauseBefore: result.length === 0 && pauseBefore,
      });
    }
  }
  return result;
}

function beforePauseBoundary(doc: string, piece: Range, paragraph: Range): boolean {
  let previous = previousPiece(doc, piece, paragraph);
  let crossedSkipped = false;
  while (previous) {
    const text = doc.slice(previous.range.from, previous.range.to);
    if (isPauseBoundary(text)) {
      crossedSkipped = true;
      previous = previousPiece(doc, previous.range, previous.paragraph);
      continue;
    }
    return crossedSkipped || isHeading(text) || isSceneBreak(text);
  }
  return crossedSkipped;
}

function candidates(doc: string, pos: number, end?: number): Sentence[] {
  let found = pieceAt(doc, pos);
  while (found) {
    const all = sentencesInPiece(doc, found.range, beforePauseBoundary(doc, found.range, found.paragraph));
    const applicable = all.filter((sentence) => sentence.to > pos || sentence.from >= pos);
    const bounded = end === undefined ? applicable : applicable.filter((sentence) => sentence.from < end)
      .map((sentence) => sentence.to > end
        ? { ...sentence, to: end, spoken: spokenText(doc.slice(sentence.from, end)) }
        : sentence)
      .filter((sentence) => sentence.spoken);
    if (bounded.length) return bounded;
    found = nextPiece(doc, found.range, found.paragraph);
    if (found) pos = found.range.from;
  }
  return [];
}

/** The sentence containing `pos`, or the first one after it; null at the end of the range. */
export function sentenceAt(doc: string, pos: number, end?: number): Sentence | null {
  return candidates(doc, Math.max(0, pos), end)[0] ?? null;
}

/** The sentence after the one ending at `pos`. */
export function nextSentence(doc: string, pos: number, end?: number): Sentence | null {
  const found = candidates(doc, Math.max(0, pos), end);
  const candidate = found.find((sentence) => sentence.from >= pos);
  if (candidate) return candidate;
  const last = found.at(-1);
  return last ? candidates(doc, last.to + 1, end)[0] ?? null : null;
}

/** The sentence before the one starting at `pos`; null before the first. */
export function previousSentence(doc: string, pos: number): Sentence | null {
  let found = pieceAt(doc, Math.max(0, pos - 1));
  while (found) {
    const all = sentencesInPiece(doc, found.range, beforePauseBoundary(doc, found.range, found.paragraph));
    const previous = all.filter((sentence) => sentence.from < pos).at(-1);
    if (previous) return previous;
    found = previousPiece(doc, found.range, found.paragraph);
    if (found) pos = found.range.to;
  }
  return null;
}

export class ReadAloud {
  private currentSentence: Sentence | null = null;
  private stateValue: ReaderState = "idle";
  private rangeEnd: number | undefined;
  private serial = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private startedAt = 0;

  constructor(
    private readonly host: ReaderHost,
    private readonly synth: SpeechSynthesis,
    private readonly settings: () => VoiceSettings,
  ) {}

  get state(): ReaderState {
    return this.stateValue;
  }

  get current(): Sentence | null {
    return this.currentSentence;
  }

  start(from: number, to?: number): void {
    this.rangeEnd = to;
    this.cancel();
    this.speak(sentenceAt(this.host.text(), from, to));
  }

  pause(): void {
    if (this.stateValue !== "speaking") return;
    this.cancel();
    this.setState("paused");
  }

  resume(): void {
    if (this.stateValue !== "paused" || !this.currentSentence) return;
    this.speak(this.currentSentence);
  }

  back(): void {
    if (!this.currentSentence) return;
    const sentence = Date.now() - this.startedAt < 1500
      ? this.currentSentence
      : previousSentence(this.host.text(), this.currentSentence.from) ?? this.currentSentence;
    this.speak(sentence);
  }

  forward(): void {
    if (!this.currentSentence) return;
    const next = nextSentence(this.host.text(), this.currentSentence.to, this.rangeEnd);
    if (next) this.speak(next);
    else this.finish();
  }

  stop(): void {
    this.cancel();
    this.currentSentence = null;
    this.rangeEnd = undefined;
    this.host.show(null);
    this.setState("idle");
  }

  map(changes: ChangeDesc): void {
    if (!this.currentSentence) return;
    const old = this.currentSentence;
    const from = changes.mapPos(old.from, -1);
    const to = changes.mapPos(old.to, 1);
    if (this.rangeEnd !== undefined) this.rangeEnd = changes.mapPos(this.rangeEnd, 1);
    const deleted = to <= from;
    const next = sentenceAt(this.host.text(), from, this.rangeEnd);
    if (deleted) {
      if (!next) {
        this.stop();
        return;
      }
      if (this.stateValue === "speaking") this.speak(next);
      else {
        this.currentSentence = next;
        this.host.show(next);
      }
      return;
    }
    if (next) {
      this.currentSentence = next;
      this.host.show(next);
    } else if (this.stateValue === "speaking") {
      this.speak(null);
    } else {
      this.currentSentence = null;
      this.host.show(null);
    }
  }

  private cancel(): void {
    this.serial++;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.synth.cancel();
  }

  private setState(state: ReaderState, error?: string, finished = false): void {
    this.stateValue = state;
    this.host.changed(state, error, finished);
  }

  private finish(): void {
    this.cancel();
    this.currentSentence = null;
    this.rangeEnd = undefined;
    this.host.show(null);
    this.setState("idle", undefined, true);
  }

  private speak(sentence: Sentence | null): void {
    this.cancel();
    this.currentSentence = sentence;
    this.host.show(sentence);
    if (!sentence) {
      this.rangeEnd = undefined;
      this.setState("idle");
      return;
    }
    const serial = ++this.serial;
    const settings = this.settings();
    const voices = this.synth.getVoices().filter((voice) => voice.localService);
    const voice = voices.find((candidate) => candidate.voiceURI === settings.voiceURI)
      ?? voices.find((candidate) => candidate.default)
      ?? voices[0];
    if (!voice) {
      this.currentSentence = null;
      this.host.show(null);
      this.rangeEnd = undefined;
      this.setState("idle", SPEECH_ERROR);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(sentence.spoken);
    utterance.voice = voice;
    utterance.rate = settings.rate;
    utterance.lang = voice.lang;
    utterance.pitch = 1;
    utterance.onend = () => {
      if (serial !== this.serial) return;
      const next = nextSentence(this.host.text(), this.currentSentence?.to ?? sentence.to, this.rangeEnd);
      if (!next) {
        this.finish();
        return;
      }
      this.timer = setTimeout(() => this.speak(next), next.pauseBefore ? 600 : 0);
    };
    utterance.onerror = (event) => {
      if (serial !== this.serial || event.error === "interrupted" || event.error === "canceled") return;
      this.currentSentence = null;
      this.rangeEnd = undefined;
      this.host.show(null);
      this.setState("idle", SPEECH_ERROR);
    };
    this.startedAt = Date.now();
    this.setState("speaking");
    this.synth.speak(utterance);
  }
}
