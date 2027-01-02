import { Facet, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { dialogueRanges } from "../shared/dialogue";
import { findLinks } from "../shared/wikilinks";
import { readableText } from "./proseLens/readable";
import type { Finding, Lens, LensOptions } from "./proseLens/types";

/**
 * A prose lens's marks in the editor. Decorations only: a lens never changes the chapter.
 */

export interface LensConfig {
  lens: Lens;
  options: LensOptions;
  names: Set<string>;
  /** Lowercased words the writer told this lens to leave alone. */
  ignored: Set<string>;
  /** The writer's own list, for the lens that marks it. */
  own?: string[];
}

export interface LensState {
  findings: Finding[];
  /** The finding the bar is on. */
  current: Finding | null;
}

/** How long after the last change the chapter is read again. Until then the marks move with the text. */
export const LOOK_DELAY = 300;

const lensConfig = Facet.define<LensConfig, LensConfig | null>({ combine: (values) => values[0] ?? null });

/** Read the chapter again now. */
export const lookAgain = StateEffect.define<null>();
export const showFinding = StateEffect.define<Finding | null>();

/** What the lens finds in a chapter. */
export function look(text: string, { lens, options, names, ignored, own = [] }: LensConfig): Finding[] {
  return lens.find({
    text, options, names, ignored, own, readable: readableText(text), dialogue: dialogueRanges(text), links: findLinks(text),
  });
}

/** Move findings through a change. Text typed against either end isn't part of one, and a deleted one goes. */
function mapped({ findings, current }: LensState, changes: ChangeDesc): LensState {
  let now: Finding | null = null;
  const next: Finding[] = [];
  for (const f of findings) {
    const from = changes.mapPos(f.from, 1);
    const to = changes.mapPos(f.to, -1);
    if (to <= from) continue;
    const moved = from === f.from && to === f.to ? f : { ...f, from, to };
    if (f === current) now = moved;
    next.push(moved);
  }
  return { findings: next, current: now };
}

const NOTHING: LensState = { findings: [], current: null };
const lookAt = (state: EditorState): LensState => {
  const config = state.facet(lensConfig);
  return config ? { findings: look(state.doc.toString(), config), current: null } : NOTHING;
};

/** Reads the chapter as it is in this state, so a result can never belong to an older text. */
export const lensField = StateField.define<LensState>({
  create: lookAt,
  update(value, tr) {
    if (tr.docChanged) value = mapped(value, tr.changes);
    const before = tr.startState.facet(lensConfig);
    const after = tr.state.facet(lensConfig);
    if (before !== after || tr.effects.some((e) => e.is(lookAgain))) {
      const at = before?.lens === after?.lens ? value.current?.from : undefined;
      value = lookAt(tr.state);
      const same = at === undefined ? undefined : value.findings.find((f) => f.stop && f.from === at);
      if (same) value = { ...value, current: same };
    }
    for (const effect of tr.effects) if (effect.is(showFinding)) value = { ...value, current: effect.value };
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, ({ findings, current }): DecorationSet =>
      Decoration.set(
        findings.map((f) => Decoration.mark({ class: `cm-lens cm-lens-${f.mark}${f === current ? " cm-lens-current" : ""}` }).range(f.from, f.to)),
        true,
      ),
    ),
});

const lookWhenPaused = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;
    constructor(private readonly view: EditorView) {}
    update(update: ViewUpdate) {
      if (!update.docChanged) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.view.dispatch({ effects: lookAgain.of(null) }), LOOK_DELAY);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

/** The stop at `pos`, or null. */
export const stopAt = (findings: Finding[], pos: number): Finding | null =>
  findings.find((f) => f.stop && f.from <= pos && pos <= f.to) ?? null;

/** A click on a mark makes it current, unless it's also a grammar problem, which opens instead. */
const clicks = EditorView.domEventHandlers({
  click(event, view) {
    if (event.button !== 0 || event.shiftKey || !(event.target instanceof Element)) return false;
    if (!event.target.closest(".cm-lens") || event.target.closest(".cm-lintRange")) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    const state = view.state.field(lensField, false);
    const hit = pos === null || !state ? null : stopAt(state.findings, pos);
    if (hit) view.dispatch({ effects: showFinding.of(hit) });
    return false; // the caret still lands where the writer clicked, and links still open
  },
});

export const lensExtensions = (config: LensConfig | null): Extension =>
  config ? [lensConfig.of(config), lensField, lookWhenPaused, clicks] : [];

/**
 * The stop to go to: the first after the selection, or the last before it, wrapping. It passes
 * over the current one, which the caret may be touching. Null when there are none.
 */
export function stepFinding({ findings, current }: LensState, selection: { from: number; to: number }, by: 1 | -1): Finding | null {
  const stops = findings.filter((f) => f.stop);
  const others = stops.filter((f) => f !== current);
  if (!others.length) return stops[0] ?? null;
  return by === 1
    ? others.find((f) => f.from >= selection.to) ?? others[0]
    : others.filter((f) => f.from < selection.from).at(-1) ?? others[others.length - 1];
}
