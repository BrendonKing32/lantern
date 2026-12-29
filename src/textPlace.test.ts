import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorView } from "@codemirror/view";
import { caretIn, holdInMiddle, readPlace, showPlace, type TextFrame } from "./textPlace";

const LINE = 20;
const TOP = 100;

/**
 * An editor whose text is `lines` lines of `width` characters, 20 pixels high, in a window 200
 * pixels high: what these functions ask of a real one.
 */
function editor({ width, lines, scroll = 0, room = 0, caret = 0, guessedOut = 0 }: { width: number; lines: number; scroll?: number; room?: number; caret?: number; guessedOut?: number }) {
  const scroller = { scrollTop: scroll, clientHeight: 200, scrollHeight: lines * LINE + room, getBoundingClientRect: () => ({ top: TOP }) };
  const lineAt = (pos: number) => Math.min(lines - 1, Math.floor(pos / width));
  const view = {
    defaultLineHeight: LINE,
    get documentTop() { return TOP - scroller.scrollTop; },
    contentDOM: { getBoundingClientRect: () => ({ left: 0 }) },
    state: { doc: { length: width * lines }, selection: { main: { anchor: caret, head: caret } } },
    coordsAtPos(pos: number) {
      const top = TOP - scroller.scrollTop + lineAt(pos) * LINE;
      if (Math.abs(top - TOP) > 1000) return null; // only the text near the screen is drawn
      return { top, bottom: top + LINE };
    },
    posAtCoords: ({ y }: { y: number }) => Math.floor((y - TOP + scroller.scrollTop) / LINE) * width,
    // A guess that's a few lines out, for text that isn't drawn yet.
    lineBlockAt: (pos: number) => ({ top: lineAt(pos) * LINE + guessedOut }),
    requestMeasure: () => undefined,
    dispatch: vi.fn(),
  };
  const frame = { scroller, top: TOP, bottom: TOP + 200 } as unknown as TextFrame;
  return { view: view as unknown as EditorView, frame, scroller };
}

describe("reading a place", () => {
  it("is the beginning until something is scrolled past", () => {
    const { view, frame } = editor({ width: 50, lines: 100 });
    expect(readPlace(view, frame, undefined, true)).toEqual({ top: null, caret: { anchor: 0, head: 0 } });
  });

  it("is the text at the top, and gives a chapter with no caret one there", () => {
    const { view, frame } = editor({ width: 50, lines: 100, scroll: 400 });
    expect(readPlace(view, frame, undefined, false)).toEqual({ top: 1000, caret: { anchor: 1000, head: 1000 } });
  });

  it("keeps the place it was given while its line is at the top, so swapping never creeps", () => {
    // 1,000 is the start of a line of 50, but inside one of 70 that starts at 980.
    const { view, frame } = editor({ width: 70, lines: 100, scroll: 280, caret: 1100 });
    expect(readPlace(view, frame, undefined, true).top).toBe(980);
    expect(readPlace(view, frame, 1000, true).top).toBe(1000);
  });

  it("keeps the place it was given when the end of the chapter stops it reaching the top", () => {
    const { view, frame } = editor({ width: 50, lines: 100, scroll: 1800 });
    expect(readPlace(view, frame, 4750, true).top).toBe(4750);
    const scrolledUp = editor({ width: 50, lines: 100, scroll: 1700 });
    expect(readPlace(scrolledUp.view, scrolledUp.frame, 4750, true).top).toBe(4250);
  });

  it("keeps a caret out of sight in the page, but in the pane only until it's scrolled", () => {
    const { view, frame } = editor({ width: 50, lines: 100, scroll: 400, caret: 4000 });
    expect(readPlace(view, frame, undefined, false).caret.head).toBe(4000);
    expect(readPlace(view, frame, 1000, true).caret.head).toBe(4000);
    expect(readPlace(view, frame, 3000, true).caret.head).toBe(1000);
  });

  it("fits a caret to a text that's become shorter", () => {
    expect(caretIn(10, { anchor: 4, head: 90 }).main).toMatchObject({ anchor: 4, head: 10 });
  });
});

describe("showing a place", () => {
  let frames: (() => void)[];
  const listeners = new Map<string, () => void>();
  const run = (n: number) => { for (let i = 0; i < n; i++) for (const next of frames.splice(0)) next(); };

  beforeEach(() => {
    frames = [];
    listeners.clear();
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
    vi.stubGlobal("window", {
      addEventListener: (name: string, f: () => void) => listeners.set(name, f),
      removeEventListener: (name: string) => listeners.delete(name),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("puts the text back when it shifts before settling, then lets go", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 100 });
    const place = { top: 1000, caret: { anchor: 1200, head: 1200 } };
    const held = showPlace(view, () => frame, place);
    expect(scroller.scrollTop).toBe(400);
    run(2);
    scroller.scrollTop = 900;
    run(1);
    expect(scroller.scrollTop).toBe(400);
    expect(held.current()).toBe(place);
    run(20);
    expect(held.current()).toBeNull();
    expect(listeners.size).toBe(0);
    scroller.scrollTop = 900;
    run(1);
    expect(scroller.scrollTop).toBe(900);
  });

  it("goes by a guess until the text is drawn, then exactly, before the next frame", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 500, guessedOut: 130 });
    showPlace(view, () => frame, { top: 20_000, caret: { anchor: 0, head: 0 } });
    expect(scroller.scrollTop).toBe(8000);
  });

  it("lets go as soon as the writer scrolls", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 100 });
    const held = showPlace(view, () => frame, { top: 1000, caret: { anchor: 0, head: 0 } });
    listeners.get("wheel")!();
    scroller.scrollTop = 900;
    run(5);
    expect(scroller.scrollTop).toBe(900);
    expect(held.current()).toBeNull();
  });

  it("shows the beginning, title and all", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 100, scroll: 500 });
    showPlace(view, () => frame, { top: null, caret: { anchor: 0, head: 0 } });
    expect(scroller.scrollTop).toBe(0);
  });

  it("brings a passage to the middle and keeps it there while the text above settles", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 500, guessedOut: 130 });
    const held = holdInMiddle(view, () => frame, () => 20_000);
    // Line 400, with the middle of its 20 pixels at the middle of 200.
    expect(scroller.scrollTop).toBe(7910);
    scroller.scrollTop = 3000;
    run(1);
    expect(scroller.scrollTop).toBe(7910);
    // It isn't a place for Swap to carry over.
    expect(held.current()).toBeNull();
    run(20);
    expect(listeners.size).toBe(0);
  });

  it("lets go of a passage as soon as the writer scrolls, and settles for the end of the chapter", () => {
    const { view, frame, scroller } = editor({ width: 50, lines: 100, scroll: 1800 });
    holdInMiddle(view, () => frame, () => 4950);
    expect(scroller.scrollTop).toBe(1800);
    listeners.get("wheel")!();
    scroller.scrollTop = 900;
    run(5);
    expect(scroller.scrollTop).toBe(900);
  });
});
