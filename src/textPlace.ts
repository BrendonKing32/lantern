// Where a chapter is on screen, as a position in its text, so Swap can carry the place between the
// page and the reference pane. They have different widths, so a scroll offset would mean nothing.

import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { EditorPlace } from "./components/editorControls";

export interface TextPlace {
  /** The text at the top of what's on screen. Null at the beginning, with nothing scrolled past. */
  top: number | null;
  caret: EditorPlace;
}

/** What scrolls the text, and the part of the window it can be read in. */
export interface TextFrame {
  scroller: HTMLElement;
  top: number;
  bottom: number;
}

/** The page scrolls with the desk, under the desk bar and above the word count. */
export function pageFrame(v: EditorView): TextFrame | null {
  const desk = v.dom.closest<HTMLElement>(".desk");
  if (!desk) return null;
  const box = desk.getBoundingClientRect();
  return {
    scroller: desk,
    top: desk.querySelector(".desk-bar")?.getBoundingClientRect().bottom ?? box.top,
    bottom: desk.querySelector(".desk-status")?.getBoundingClientRect().top ?? box.bottom,
  };
}

/** The pane scrolls by itself. */
export function paneFrame(v: EditorView): TextFrame {
  const { top, bottom } = v.scrollDOM.getBoundingClientRect();
  return { scroller: v.scrollDOM, top, bottom };
}

/** Whether the text is scrolled as far as it goes. */
const atEnd = (scroller: HTMLElement) => scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;

/**
 * The text at the top of the screen, and whether it has moved since Swap put `kept` there.
 *
 * `kept` wins while its line is still at the top, or is as near as the end of the chapter lets it
 * come. Lines break differently at each width, so measuring afresh every time would slip back a
 * line with each swap.
 */
function topOf(v: EditorView, { scroller, top, bottom }: TextFrame, kept?: number | null): { top: number | null; moved: boolean } {
  const half = v.defaultLineHeight / 2;
  if (typeof kept === "number" && kept <= v.state.doc.length) {
    const line = v.coordsAtPos(kept, 1);
    if (line && (Math.abs(line.top - top) < half || (atEnd(scroller) && line.top > top && line.bottom <= bottom))) return { top: kept, moved: false };
  }
  if (v.documentTop >= top - 1) return { top: null, moved: kept !== null };
  return { top: v.posAtCoords({ x: v.contentDOM.getBoundingClientRect().left + 1, y: top + half }, false), moved: true };
}

/**
 * Where the text is on screen, and its caret. `scrolledAway`: scrolling moves the place, so a caret
 * left out of sight is given up for the text being read. A caret that was never placed always is.
 */
export function readPlace(v: EditorView, frame: TextFrame, kept: number | null | undefined, scrolledAway: boolean): TextPlace {
  const { top, moved } = topOf(v, frame, kept);
  const { anchor, head } = v.state.selection.main;
  const at = v.coordsAtPos(head);
  const inSight = at !== null && at.bottom > frame.top && at.top < frame.bottom;
  const never = anchor === 0 && head === 0;
  if (!inSight && (never || (scrolledAway && moved))) return { top, caret: { anchor: top ?? 0, head: top ?? 0 } };
  return { top, caret: { anchor, head } };
}

/** A caret or selection, in a text that may have become shorter. */
export const caretIn = (length: number, { anchor, head }: EditorPlace) =>
  EditorSelection.single(Math.min(anchor, length), Math.min(head, length));

const STEADY_FRAMES = 10;
const HOLD_AT_MOST = 2000;
const TRIES_A_FRAME = 8;
const TAKES_OVER = ["wheel", "pointerdown", "touchstart", "keydown"] as const;

export interface HeldPlace {
  /** The place, until it has settled or the writer has scrolled, clicked or typed. Null if it isn't one Swap keeps. */
  current: () => TextPlace | null;
  stop: () => void;
}

/**
 * Put the text at a place, and hold it there while it settles. A chapter that has just opened only
 * guesses at the height of the text above, and corrects itself over the next few frames, which
 * would leave another part of it on screen.
 */
export function showPlace(v: EditorView, frame: () => TextFrame | null, place: TextPlace): HeldPlace {
  const { length } = v.state.doc;
  const top = place.top === null ? null : Math.min(place.top, length);
  v.dispatch({ selection: caretIn(length, place.caret) });

  /** Move the text if it isn't there. True if it was. */
  const settle = () => {
    const at = frame();
    if (!at) return false;
    const { scroller } = at;
    if (top === null) {
      const there = scroller.scrollTop === 0;
      if (!there) scroller.scrollTop = 0;
      return there;
    }
    const line = v.coordsAtPos(top, 1);
    if (line && (Math.abs(line.top - at.top) <= 1.5 || (line.top > at.top && atEnd(scroller)))) return true;
    // Until its line is drawn, go by the editor's own guess at where that is.
    scroller.scrollTop += (line ? line.top : v.documentTop + v.lineBlockAt(top).top) - at.top;
    v.requestMeasure();
    return false;
  };
  const { held, stop } = holdWhileSettling(settle);
  return { current: () => (held() ? place : null), stop };
}

/**
 * Bring a position to the middle of the screen, and hold it there while the text settles. Asking
 * the editor to scroll there once isn't enough: in a chapter that has just opened, it goes by its
 * guess at the height of the text above, which can be out by many screens.
 */
export function holdInMiddle(v: EditorView, frame: () => TextFrame | null, position: () => number): HeldPlace {
  const settle = () => {
    const at = frame();
    if (!at) return false;
    const { scroller } = at;
    const pos = position();
    const line = v.coordsAtPos(pos, 1);
    // Until its line is drawn, go by the editor's own guess at where that is.
    const middle = line ? (line.top + line.bottom) / 2 : v.documentTop + v.lineBlockAt(pos).top;
    const off = middle - (at.top + at.bottom) / 2;
    // Near either end of the chapter, it can't come as far as the middle.
    if (line && (Math.abs(off) <= 1.5 || (off > 0 && atEnd(scroller)) || (off < 0 && scroller.scrollTop <= 0))) return true;
    scroller.scrollTop += off;
    v.requestMeasure();
    return false;
  };
  return { current: () => null, stop: holdWhileSettling(settle).stop };
}

/** Call `settle`, which returns whether the text is where it should be, until it stays there or the writer takes over. */
function holdWhileSettling(settle: () => boolean): { held: () => boolean; stop: () => void } {
  const started = Date.now();
  let steady = 0;
  let next = 0;
  let held = true;
  const stop = () => {
    held = false;
    cancelAnimationFrame(next);
    for (const event of TAKES_OVER) window.removeEventListener(event, stop, true);
  };
  const again = () => {
    // Asking where a line is makes the editor measure what it has just drawn, so a few tries
    // usually get there before anything is painted.
    let there = settle();
    steady = there ? steady + 1 : 0;
    for (let tries = 1; !there && tries < TRIES_A_FRAME; tries++) there = settle();
    if (steady >= STEADY_FRAMES || Date.now() - started > HOLD_AT_MOST) stop();
    else next = requestAnimationFrame(again);
  };
  for (const event of TAKES_OVER) window.addEventListener(event, stop, { capture: true, passive: true });
  again();
  return { held: () => held, stop };
}
