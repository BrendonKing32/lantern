import { ChangeSet } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRESS_RESUME, ReadAloud, SCENE_PAUSE, START_WAIT, VOICE_FAILED, nextSentence, previousSentence, sentenceAt, spokenText, useFallbackSplitting,
  type ReaderState, type Sentence, type Utterance,
} from "./readAloud";

/** Every sentence from the start, as their spoken text. */
function all(doc: string, from = 0, end?: number): string[] {
  const out: string[] = [];
  let s = sentenceAt(doc, from, end);
  while (s) {
    out.push(s.spoken);
    s = nextSentence(doc, s.to, end);
  }
  return out;
}

afterEach(() => useFallbackSplitting(false));

describe("finding sentences", () => {
  it("splits a paragraph into sentences with offsets", () => {
    const doc = "She ran. He followed! Did they stop?";
    const first = sentenceAt(doc, 0)!;
    expect(first).toEqual({ from: 0, to: 8, spoken: "She ran.", pauseBefore: false });
    expect(all(doc)).toEqual(["She ran.", "He followed!", "Did they stop?"]);
  });

  it("keeps abbreviations and initials inside the sentence", () => {
    expect(all("Mr. Holt met Dr. Vane at St. Mary's. J. R. waited.")).toEqual([
      "Mr. Holt met Dr. Vane at St. Mary's.",
      "J. R. waited.",
    ]);
  });

  it("keeps closing quotes and ellipses with their sentence", () => {
    expect(all("“Go home.” She didn't… Then she did.")).toEqual(["“Go home.”", "She didn't…", "Then she did."]);
  });

  it("splits the same way without Intl.Segmenter", () => {
    useFallbackSplitting(true);
    expect(all("“Go home.” She didn't… Then Mr. Holt did. (Quietly.) Done")).toEqual([
      "“Go home.”", "She didn't…", "Then Mr. Holt did.", "(Quietly.)", "Done",
    ]);
  });

  it("never crosses a paragraph", () => {
    expect(all("No full stop here\n\nNext paragraph")).toEqual(["No full stop here", "Next paragraph"]);
    expect(all("Line one\nline two.")).toEqual(["Line one line two."]);
  });

  it("splits a long sentence at the last clause mark before 400 characters", () => {
    const clause = "and the rain kept on falling over the harbour wall ";
    const long = `${clause.repeat(6)}; ${clause.repeat(6)}end.`;
    const parts = all(long);
    expect(parts.length).toBe(2);
    expect(parts[0].endsWith(";")).toBe(true);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(400);
  });

  it("splits at a space when a long sentence has no clause marks", () => {
    const words = "word ".repeat(120) + "end.";
    const parts = all(words);
    expect(parts.length).toBe(2);
    expect(parts[0].length).toBeLessThanOrEqual(400);
    expect(parts.join(" ")).toBe(words.replace(/\s+/g, " ").trim());
  });

  it("skips scene breaks and pauses after them and after headings", () => {
    const doc = "# Part One\n\nIt began. Then more.\n\n***\n\nLater.\n\n---\n\n#\n\nMuch later.\n\n![map](map.png)\n\nAfter the map.";
    const out: Sentence[] = [];
    for (let s = sentenceAt(doc, 0); s; s = nextSentence(doc, s.to)) out.push(s);
    expect(out.map((s) => [s.spoken, s.pauseBefore])).toEqual([
      ["Part One", true],
      ["It began.", true],
      ["Then more.", false],
      ["Later.", true],
      ["Much later.", true],
      ["After the map.", false],
    ]);
  });

  it("finds the sentence around, between and after a position", () => {
    const doc = "One two. Three four.\n\nFive.";
    expect(sentenceAt(doc, 4)!.spoken).toBe("One two.");
    expect(sentenceAt(doc, 8)!.spoken).toBe("Three four.");
    expect(sentenceAt(doc, 21)!.spoken).toBe("Five.");
    expect(sentenceAt(doc, doc.length)).toBeNull();
    expect(sentenceAt("", 0)).toBeNull();
  });

  it("finds the previous sentence, across paragraphs, and none before the first", () => {
    const doc = "One. Two.\n\n***\n\nThree.";
    const three = sentenceAt(doc, doc.indexOf("Three"))!;
    expect(previousSentence(doc, three.from)!.spoken).toBe("Two.");
    expect(previousSentence(doc, doc.indexOf("Two"))!.spoken).toBe("One.");
    expect(previousSentence(doc, 0)).toBeNull();
  });

  it("reads only the selection when given a range end", () => {
    const doc = "One two three. Four five. Six.";
    const from = doc.indexOf("two");
    const to = doc.indexOf("five") + 4;
    expect(all(doc, from, to)).toEqual(["two three.", "Four five"]);
  });
});

describe("what is said", () => {
  it("removes markdown marks and keeps the words", () => {
    expect(spokenText("[[Mara]] met [[Old Tom|Tom]].")).toBe("Mara met Tom.");
    expect(spokenText("*She* was **very** _tired_ and __cold__, ~~not~~ sad.")).toBe("She was very tired and cold, not sad.");
    expect(spokenText("See [the map](http://x.test/m) ![alt](a.png)here.")).toBe("See the map here.");
    expect(spokenText("## Chapter Two")).toBe("Chapter Two");
    expect(spokenText("> > Quoted\n- item\n1. first")).toBe("Quoted item first");
    expect(spokenText("A \\*star\\* and a \\_line\\_ <!-- note to self --> end")).toBe("A *star* and a _line_ end");
  });

  it("leaves everything else as written", () => {
    expect(spokenText("snake_case at 3:15 cost £4 — https://x.test/a_b")).toBe("snake_case at 3:15 cost £4 — https://x.test/a_b");
    expect(spokenText("It's 1888, Mrs. Holt.")).toBe("It's 1888, Mrs. Holt.");
  });
});

class FakeSynth {
  spoken: Utterance[] = [];
  cancels = 0;
  speak(u: Utterance) { this.spoken.push(u); }
  cancel() { this.cancels++; }
  get last() { return this.spoken[this.spoken.length - 1] as Utterance & { text: string }; }
  start(u: Utterance = this.last) { u.onstart?.({}); }
  end(u: Utterance = this.last) { u.onend?.({}); }
}

function reader(initial: string, voice: SpeechSynthesisVoice | null = null, rate = 1) {
  let text = initial;
  const synth = new FakeSynth();
  const shown: (Sentence | null)[] = [];
  const states: [ReaderState, string | null][] = [];
  const ended = vi.fn();
  const r = new ReadAloud(
    { text: () => text, show: (s) => shown.push(s), changed: (s, e) => states.push([s, e]), ended },
    synth,
    () => ({ voice, rate }),
    (t) => ({ text: t, voice: null, lang: "", rate: 1, pitch: 1, onstart: null, onend: null, onerror: null }) as Utterance,
  );
  const said = () => synth.spoken.map((u) => (u as Utterance & { text: string }).text);
  return { r, synth, shown, states, ended, said, edit: (from: number, to: number, insert: string) => {
    const changes = ChangeSet.of({ from, to, insert }, text.length);
    text = text.slice(0, from) + insert + text.slice(to);
    r.map(changes);
  } };
}

describe("the reader", () => {
  afterEach(() => vi.useRealTimers());

  it("speaks sentences in order with the chosen voice and rate, then finishes", () => {
    const voice = { lang: "en-GB", name: "Daniel" } as SpeechSynthesisVoice;
    const t = reader("One. Two.", voice, 1.4);
    t.r.start(0);
    expect(t.synth.last.voice).toBe(voice);
    expect(t.synth.last.lang).toBe("en-GB");
    expect(t.synth.last.rate).toBe(1.4);
    expect(t.synth.last.pitch).toBe(1);
    t.synth.end();
    t.synth.end();
    expect(t.said()).toEqual(["One.", "Two."]);
    expect(t.r.state).toBe("finished");
    expect(t.shown[t.shown.length - 1]).toBeNull();
    expect(t.states[t.states.length - 1]).toEqual(["finished", null]);
  });

  it("waits before a sentence after a scene break", () => {
    vi.useFakeTimers();
    const t = reader("One.\n\n***\n\nTwo.");
    t.r.start(0);
    t.synth.end();
    expect(t.said()).toEqual(["One."]);
    vi.advanceTimersByTime(SCENE_PAUSE);
    expect(t.said()).toEqual(["One.", "Two."]);
  });

  it("stops at the end of the selection", () => {
    const t = reader("One. Two. Three.");
    t.r.start(0, 9);
    t.synth.end();
    t.synth.end();
    expect(t.said()).toEqual(["One.", "Two."]);
    expect(t.r.state).toBe("finished");
  });

  it("pauses by cancelling and resumes from the start of the sentence", () => {
    const t = reader("One. Two.");
    t.r.start(0);
    const first = t.synth.last;
    t.r.pause();
    expect(t.r.state).toBe("paused");
    first.onerror?.({ error: "interrupted" });
    first.onend?.({}); // a late end from the cancelled utterance
    expect(t.said()).toEqual(["One."]);
    t.r.resume();
    expect(t.said()).toEqual(["One.", "One."]);
    expect(t.r.state).toBe("speaking");
  });

  it("goes back and forward a sentence", () => {
    const t = reader("One. Two. Three.");
    t.r.start(5);
    t.r.forward();
    t.r.back();
    t.r.back();
    t.r.back(); // at the first, this one again
    expect(t.said()).toEqual(["Two.", "Three.", "Two.", "One.", "One."]);
    t.r.forward();
    t.r.forward();
    t.r.forward();
    expect(t.r.state).toBe("finished");
  });

  it("ignores events from an utterance that was replaced", () => {
    const t = reader("One. Two. Three.");
    t.r.start(0);
    const first = t.synth.last;
    t.r.forward();
    first.onend?.({});
    expect(t.said()).toEqual(["One.", "Two."]);
  });

  it("keeps its place through edits before, inside and after the sentence", () => {
    const t = reader("One. Two. Three.");
    t.r.start(5);
    t.edit(0, 0, "Zero. ");
    expect(t.r.current).toMatchObject({ from: 11, to: 15 });
    t.edit(12, 12, "w");
    expect(t.r.current).toMatchObject({ from: 11, to: 16 });
    t.edit(17, 17, "Two and a half. ");
    t.synth.end();
    expect(t.said()).toEqual(["Two.", "Two and a half."]);
  });

  it("moves on when the sentence being read is deleted", () => {
    const t = reader("One. Two. Three.");
    t.r.start(5);
    t.r.pause();
    t.edit(5, 10, "");
    t.r.resume();
    expect(t.said()).toEqual(["Two.", "Three."]);
  });

  it("stops with a message when the voice fails", () => {
    const t = reader("One. Two.");
    t.r.start(0);
    t.synth.last.onerror?.({ error: "synthesis-failed" });
    expect(t.r.state).toBe("idle");
    expect(t.states[t.states.length - 1]).toEqual(["idle", VOICE_FAILED]);
    expect(t.shown[t.shown.length - 1]).toBeNull();
  });

  it("stops and clears the highlight", () => {
    const t = reader("One. Two.");
    t.r.start(0);
    t.r.stop();
    expect(t.r.state).toBe("idle");
    expect(t.r.current).toBeNull();
    expect(t.synth.cancels).toBeGreaterThan(0);
    t.synth.end(t.synth.spoken[0]);
    expect(t.said()).toEqual(["One."]);
  });

  it("finishes straight away when nothing is left to read", () => {
    const t = reader("One.");
    t.r.start(4);
    expect(t.said()).toEqual([]);
    expect(t.r.state).toBe("finished");
  });
});

describe("reaching the end of the chapter", () => {
  afterEach(() => vi.useRealTimers());

  it("says so once, after the last sentence", () => {
    const t = reader("One. Two.");
    t.r.start(0);
    t.synth.end();
    expect(t.ended).not.toHaveBeenCalled();
    t.synth.end();
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(t.r.state).toBe("finished");
  });

  it("says so when Forward goes past the last sentence", () => {
    const t = reader("One.");
    t.r.start(0);
    t.r.forward();
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it("doesn't at the end of a selection, even one that ends with the chapter", () => {
    const t = reader("One. Two.");
    t.r.start(0, 4);
    t.synth.end();
    t.r.start(5, 9);
    t.synth.end();
    expect(t.r.state).toBe("finished");
    expect(t.ended).not.toHaveBeenCalled();
  });

  it("says so once when the last sentence is edited, after any sentence written below it", () => {
    const t = reader("One. Two.\n");
    t.r.start(5);
    t.edit(8, 8, " more");
    t.synth.end();
    expect(t.said()).toEqual(["Two."]);
    expect(t.ended).toHaveBeenCalledTimes(1);

    t.r.start(5);
    t.edit(15, 15, "Three.");
    t.synth.end();
    expect(t.said()).toEqual(["Two.", "Two more.", "Three."]);
    expect(t.ended).toHaveBeenCalledTimes(1);
    t.synth.end();
    expect(t.ended).toHaveBeenCalledTimes(2);
  });

  it("says so when the last sentence is deleted as it's read", () => {
    const t = reader("One. Two.");
    t.r.start(5);
    t.edit(4, 9, "");
    t.synth.end();
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  it("says so for a blank chapter, without speaking its title", () => {
    for (const blank of ["", "\n\n***\n\n"]) {
      const t = reader(blank);
      t.r.open("The ferry");
      expect(t.said()).toEqual([]);
      expect(t.ended).toHaveBeenCalledTimes(1);
    }
  });

  it("doesn't when the voice fails or reading is stopped", () => {
    const t = reader("One.");
    t.r.start(0);
    t.synth.last.onerror?.({ error: "synthesis-failed" });
    t.r.start(0);
    t.r.stop();
    expect(t.ended).not.toHaveBeenCalled();
  });
});

describe("reading a chapter that has just opened", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says the title, pauses as at a scene break, then reads from the top", () => {
    const t = reader("One. Two.");
    t.r.open("The ferry");
    t.synth.start();
    t.synth.end();
    expect(t.said()).toEqual(["The ferry"]);
    vi.advanceTimersByTime(SCENE_PAUSE);
    t.synth.end();
    expect(t.said()).toEqual(["The ferry", "One.", "Two."]);
  });

  it("leaves the title out when the text opens with it as a heading", () => {
    const t = reader("# The *Ferry*\n\nOne.");
    t.r.open("The ferry");
    expect(t.said()).toEqual(["The Ferry"]);
    const other = reader("# Part two\n\nOne.");
    other.r.open("The ferry");
    expect(other.said()).toEqual(["The ferry"]);
    const prose = reader("The ferry\n\nOne.");
    prose.r.open("The ferry");
    prose.synth.end();
    vi.advanceTimersByTime(SCENE_PAUSE);
    expect(prose.said()).toEqual(["The ferry", "The ferry"]);
  });

  it("goes from the title to the first sentence with Forward, and repeats the title after a pause", () => {
    const t = reader("One. Two.");
    t.r.open("The ferry");
    t.r.pause();
    t.r.resume();
    t.r.forward();
    t.r.back();
    expect(t.said()).toEqual(["The ferry", "The ferry", "One.", "One."]);
  });

  it("starts with the text as it is once the title has been said", () => {
    const t = reader("One. Two.");
    t.r.open("The ferry");
    t.synth.end();
    t.edit(0, 5, "");
    vi.advanceTimersByTime(SCENE_PAUSE);
    expect(t.said()).toEqual(["The ferry", "Two."]);
  });

  it("waits, paused, when no speech starts", () => {
    const t = reader("One.");
    t.r.open("The ferry");
    vi.advanceTimersByTime(START_WAIT - 1);
    expect(t.r.state).toBe("speaking");
    vi.advanceTimersByTime(1);
    expect(t.states[t.states.length - 1]).toEqual(["paused", PRESS_RESUME]);
    expect(t.r.current?.spoken).toBe("One.");
    t.r.resume();
    vi.advanceTimersByTime(START_WAIT);
    expect(t.r.state).toBe("speaking");
    expect(t.states[t.states.length - 1]).toEqual(["speaking", null]);
  });

  it("waits, paused, when the browser says it won't speak", () => {
    const t = reader("One.");
    t.r.open("The ferry");
    t.synth.last.onerror?.({ error: "not-allowed" });
    expect(t.states[t.states.length - 1]).toEqual(["paused", PRESS_RESUME]);
  });

  it("doesn't wait once speech has started, however long the title takes", () => {
    const t = reader("One.");
    t.r.open("The ferry");
    t.synth.start();
    vi.advanceTimersByTime(START_WAIT * 2);
    expect(t.r.state).toBe("speaking");
  });
});
