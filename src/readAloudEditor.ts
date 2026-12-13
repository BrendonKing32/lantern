import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/**
 * The sentence being read aloud, highlighted in the editor. A decoration only:
 * reading never changes the chapter.
 */

export interface ReadingRange { from: number; to: number }

export const readAloudShown = StateEffect.define<ReadingRange | null>();

const mark = Decoration.mark({ class: "cm-reading" });

export const readingField = StateField.define<ReadingRange | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(readAloudShown)) return effect.value;
    if (!value || !tr.docChanged) return value;
    const from = tr.changes.mapPos(value.from, -1);
    const to = tr.changes.mapPos(value.to, 1);
    return to > from ? { from, to } : null;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (range): DecorationSet =>
      range && range.to > range.from ? Decoration.set([mark.range(range.from, range.to)]) : Decoration.none,
    ),
});

/** The range being read, for other extensions (paragraph dimming keeps it lit). */
export function readingRange(state: EditorState): ReadingRange | null {
  return state.field(readingField, false) ?? null;
}

/** The element the page scrolls in: the desk, or the document. */
function scroller(view: EditorView): HTMLElement {
  return view.dom.closest<HTMLElement>(".desk") ?? (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Room taken by the sticky bars at the top and bottom of the desk. */
const TOP_ROOM = 64;
const BOTTOM_ROOM = 120;

/** Whether the whole range is on screen, clear of the desk's bars. */
export function fullyVisible(view: EditorView, range: ReadingRange): boolean {
  const start = view.coordsAtPos(range.from);
  const end = view.coordsAtPos(range.to, -1);
  if (!start || !end) return false;
  const box = scroller(view).getBoundingClientRect();
  const top = Math.max(box.top, 0) + TOP_ROOM;
  const bottom = Math.min(box.bottom, window.innerHeight) - BOTTOM_ROOM;
  return start.top >= top && end.bottom <= bottom;
}

/** How long after the writer scrolls by hand the page stops following the reading. */
export const HAND_SCROLL_HOLD = 5000;

/**
 * Keeps the sentence being read in view, unless the writer has scrolled by
 * hand in the last few seconds. Wheel, touch and pressing on the scroll bar
 * count as scrolling by hand; Lantern's own scrolling doesn't.
 */
export class Follower {
  private handAt = -Infinity;
  private detach: (() => void) | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  attach(view: EditorView): void {
    this.detach?.();
    const el = scroller(view);
    const target: HTMLElement | Window = el === document.scrollingElement ? window : el;
    const hand = (event: Event) => {
      // A press on the scroll container itself is on its scroll bar.
      if (event.type === "pointerdown" && event.target !== el) return;
      this.handAt = this.now();
    };
    const opts = { passive: true, capture: true } as const;
    for (const type of ["wheel", "touchmove", "pointerdown"]) target.addEventListener(type, hand, opts);
    this.detach = () => {
      for (const type of ["wheel", "touchmove", "pointerdown"]) target.removeEventListener(type, hand, opts);
    };
  }

  /** True when the page should follow now. */
  following(): boolean {
    return this.now() - this.handAt >= HAND_SCROLL_HOLD;
  }

  /** Follow again straight away (the player's **Follow**). */
  resume(): void {
    this.handAt = -Infinity;
  }

  /**
   * Bring the range into view if it isn't. Returns false when it was left
   * off screen because the writer is scrolling by hand.
   */
  show(view: EditorView, range: ReadingRange, force = false): boolean {
    if (force) this.resume();
    if (fullyVisible(view, range)) return true;
    if (!this.following()) return false;
    view.dispatch({ effects: EditorView.scrollIntoView(range.from, { y: "center" }) });
    return true;
  }

  destroy(): void {
    this.detach?.();
    this.detach = null;
  }
}

/** Ctrl+Alt+P (⌘⌥P on a Mac): start reading, or pause and resume. */
export function isReadAloudShortcut(e: Pick<KeyboardEvent, "code" | "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey">): boolean {
  // On a Mac, Option changes e.key (⌥P types “π”), so match the physical key too.
  const isP = e.code === "KeyP" || e.key.toLowerCase() === "p";
  return isP && e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey);
}

/**
 * Where **Add note** should anchor while reading aloud: the sentence being
 * read when the player asks, or when nothing is selected; otherwise null,
 * so the selection is noted as usual.
 */
export function noteTarget(
  selection: { empty: boolean },
  reading: { from: number; to: number } | null,
  fromPlayer: boolean,
): { from: number; to: number } | null {
  if (!reading || reading.to <= reading.from) return null;
  return fromPlayer || selection.empty ? reading : null;
}
