import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import {
  nextSentence, previousSentence, ReadAloud, sentenceAt, spokenText, type ReaderHost,
} from "./readAloud";

describe("spokenText", () => {
  it("removes markdown marks and links without changing the words", () => {
    expect(spokenText("# **Hello**, [[Ada|Dr. Ada]]!\n\n> - [Read this](https://example.test) ![art](image.png)"))
      .toBe("Hello, Dr. Ada!\n\nRead this");
  });

  it("keeps bare URLs and removes comments and escapes", () => {
    expect(spokenText("A \\*literal\\* https://example.test <!-- hidden --> word.")).toBe("A *literal* https://example.test  word.");
    expect(spokenText("snake_case and _emphasis_.")).toBe("snake_case and emphasis.");
  });
});

describe("sentenceAt", () => {
  it("keeps abbreviations, initials, quotes and brackets together", () => {
    const text = `Dr. Jones met J. R. Lee. "Really?" (Yes!) Then left.`;
    expect(sentenceAt(text, 0)?.spoken).toBe("Dr. Jones met J. R. Lee.");
    expect(sentenceAt(text, text.indexOf("Really"))?.spoken).toBe('"Really?"');
    expect(sentenceAt(text, text.indexOf("Yes"))?.spoken).toBe("(Yes!)");
  });

  it("does not cross paragraph boundaries, skips markup-only lines and marks headings and breaks", () => {
    const text = "First line.\ncontinued here.\n\n# A heading\n\n***\n\n![art](image.png)\n\nNext.";
    expect(sentenceAt(text, 0)?.spoken).toBe("First line.");
    expect(nextSentence(text, text.indexOf("continued") + 12)?.spoken).toBe("A heading");
    expect(sentenceAt(text, text.indexOf("Next"))).toMatchObject({ spoken: "Next.", pauseBefore: true });
  });

  it("keeps paragraphs separate even when the first one has no terminal punctuation", () => {
    const text = "A thought without an ending\n\nAnother thought.";
    expect(sentenceAt(text, 0)?.spoken).toBe("A thought without an ending");
    expect(nextSentence(text, 10)?.spoken).toBe("Another thought.");
    expect(sentenceAt("#", 0)).toBeNull();
  });

  it("bounds selection reads and splits long sentences at punctuation", () => {
    const bounded = sentenceAt("One full sentence. Another.", 0, 7);
    expect(bounded).toMatchObject({ spoken: "One ful", to: 7 });
    const long = `${"word ".repeat(81)}tail.`;
    expect(sentenceAt(long, 0)?.to).toBeLessThanOrEqual(400);
  });

  it("uses the sentence-boundary fallback when Intl.Segmenter is unavailable", () => {
    const segmenter = Intl.Segmenter;
    Object.defineProperty(Intl, "Segmenter", { configurable: true, value: undefined });
    try {
      const text = `Dr. Jones said, "Wait!" (Then left.) Next one?`;
      expect(sentenceAt(text, 0)?.spoken).toBe('Dr. Jones said, "Wait!"');
      expect(sentenceAt(text, text.indexOf("Then"))?.spoken).toBe("(Then left.)");
      expect(sentenceAt(text, text.indexOf("Next"))?.spoken).toBe("Next one?");
    } finally {
      Object.defineProperty(Intl, "Segmenter", { configurable: true, value: segmenter });
    }
  });

  it("finds adjacent sentences in both directions", () => {
    const text = "First. Second. Third.";
    const second = sentenceAt(text, 7)!;
    expect(nextSentence(text, sentenceAt(text, 0)!.to)?.spoken).toBe("Second.");
    expect(previousSentence(text, second.from)?.spoken).toBe("First.");
  });
});

describe("ReadAloud", () => {
  const utterances: SpeechSynthesisUtterance[] = [];
  const localVoice = { voiceURI: "local", lang: "en-US", localService: true, default: false } as SpeechSynthesisVoice;
  const remoteVoice = { voiceURI: "remote", lang: "en-US", localService: false, default: true } as SpeechSynthesisVoice;
  const synth = {
    cancel: vi.fn(),
    speak: vi.fn((utterance: SpeechSynthesisUtterance) => utterances.push(utterance)),
    getVoices: vi.fn(() => [remoteVoice, localVoice]),
  } as unknown as SpeechSynthesis;
  let host: ReaderHost;
  let text: string;
  let reader: ReadAloud;

  beforeEach(() => {
    vi.useFakeTimers();
    utterances.length = 0;
    synth.cancel = vi.fn();
    synth.speak = vi.fn((utterance: SpeechSynthesisUtterance) => utterances.push(utterance));
    synth.getVoices = vi.fn(() => [remoteVoice, localVoice]);
    text = "First. Second. Third.";
    host = { text: () => text, show: vi.fn(), changed: vi.fn() };
    vi.stubGlobal("SpeechSynthesisUtterance", class {
      voice: SpeechSynthesisVoice | null = null;
      rate = 1;
      lang = "";
      pitch = 1;
      onend: (() => void) | null = null;
      onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null;
      constructor(readonly text: string) {}
    });
    reader = new ReadAloud(host, synth, () => ({ voiceURI: null, rate: 1.2 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("speaks in order, applies settings, and ignores a cancelled utterance", () => {
    reader.start(0);
    expect(utterances[0].text).toBe("First.");
    expect(utterances[0].rate).toBe(1.2);
    expect(utterances[0].voice).toBe(localVoice);
    const canceled = utterances[0];
    reader.forward();
    canceled.onend?.(new Event("end") as SpeechSynthesisEvent);
    expect(utterances).toHaveLength(2);
    expect(utterances[1].text).toBe("Second.");
  });

  it("pauses and resumes from the current sentence and stops at the range end", () => {
    reader.start(0, 7);
    reader.pause();
    reader.resume();
    expect(utterances.map((utterance) => utterance.text)).toEqual(["First.", "First."]);
    utterances[1].onend?.(new Event("end") as SpeechSynthesisEvent);
    expect(reader.state).toBe("idle");
  });

  it("waits before reading the sentence after a heading or scene break", () => {
    text = "# Heading\n\nNext.";
    reader.start(0);
    utterances[0].onend?.(new Event("end") as SpeechSynthesisEvent);
    expect(utterances).toHaveLength(1);
    vi.advanceTimersByTime(599);
    expect(utterances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(utterances[1].text).toBe("Next.");
  });

  it("uses a local voice only and reports when none remains available", () => {
    synth.getVoices = vi.fn(() => [remoteVoice]);
    reader.start(0);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(host.changed).toHaveBeenLastCalledWith("idle", expect.stringContaining("speech voice failed"), false);
  });

  it("shows Finished when Forward reaches the end", () => {
    text = "Only sentence.";
    reader.start(0);
    reader.forward();
    expect(reader.state).toBe("idle");
    expect(host.changed).toHaveBeenLastCalledWith("idle", undefined, true);
  });

  it("maps the current position through edits and advances when its sentence is deleted", () => {
    text = "Intro. First. Second. Third.";
    reader.start(7);
    const state = EditorState.create({ doc: text });
    const insertion = state.update({ changes: { from: 0, insert: "Before. " } }).changes;
    text = "Before. Intro. First. Second. Third.";
    reader.map(insertion);
    expect(reader.current?.from).toBe(15);
    const deletion = EditorState.create({ doc: text }).update({ changes: { from: 15, to: 22 } }).changes;
    text = "Before. Intro. Second. Third.";
    reader.map(deletion);
    expect(reader.current?.spoken).toBe("Second.");
  });

  it("stops and reports speech errors", () => {
    reader.start(0);
    utterances[0].onerror?.({ error: "synthesis-failed" } as SpeechSynthesisErrorEvent);
    expect(reader.state).toBe("idle");
    expect(host.changed).toHaveBeenLastCalledWith("idle", expect.stringContaining("speech voice failed"), false);
  });
});
