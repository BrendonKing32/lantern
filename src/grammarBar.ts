import { forEachDiagnostic, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/**
 * Which grammar problem the bar is showing, and whether the checker is running. The problems
 * themselves are CodeMirror's diagnostics, made in grammar.ts. See docs/design/grammar-bar.md.
 */

export interface Problem {
  /** Where the problem is now; the diagnostic keeps where it was found. */
  from: number;
  to: number;
  diagnostic: Diagnostic;
}

/** The problems marked in the chapter, in reading order. */
export function problemsIn(state: EditorState): Problem[] {
  const out: Problem[] = [];
  forEachDiagnostic(state, (diagnostic, from, to) => out.push({ from, to, diagnostic }));
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

export interface CurrentProblem { from: number; to: number; message: string }

export const showProblem = StateEffect.define<CurrentProblem | null>();

const outline = Decoration.mark({ class: "cm-current-problem" });

/** The problem the bar is on. It follows edits, and goes when a check no longer finds it. */
export const currentProblem = StateField.define<CurrentProblem | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged) {
      // Text typed against either end isn't part of the problem.
      const from = tr.changes.mapPos(value.from, 1);
      const to = tr.changes.mapPos(value.to, -1);
      value = to > from ? { ...value, from, to } : null;
    }
    for (const effect of tr.effects) {
      if (effect.is(showProblem)) value = effect.value;
      else if (effect.is(setDiagnosticsEffect) && value) {
        const { from, message } = value;
        const found = effect.value.find((d) => d.from === from && d.message === message);
        value = found ? { from, to: found.to, message } : null;
      }
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (p): DecorationSet =>
      p && p.to > p.from ? Decoration.set([outline.range(p.from, p.to)]) : Decoration.none,
    ),
});

/** The current problem among `problems`, or -1. */
export function currentIndex(problems: Problem[], current: CurrentProblem | null): number {
  return current ? problems.findIndex((p) => p.from === current.from && p.diagnostic.message === current.message) : -1;
}

/**
 * The problem to go to: the one after (or before) the current one, or after (or before) the
 * caret when none is current. Wraps at either end; null when there are no problems.
 */
export function stepProblem(problems: Problem[], current: number, caret: number, by: 1 | -1): Problem | null {
  const n = problems.length;
  if (!n) return null;
  if (current >= 0) return problems[(current + by + n) % n];
  if (by === 1) return problems.find((p) => p.from >= caret) ?? problems[0];
  return problems.filter((p) => p.from < caret).at(-1) ?? problems[n - 1];
}

/** `checking` until a check finishes; `failed` when Harper couldn't start. */
export type CheckerStatus = "checking" | "ready" | "failed";

/** Sent by the checker: whether Harper started. */
export const checkerStarted = StateEffect.define<boolean>();

export const checkerStatus = StateField.define<CheckerStatus>({
  create: () => "checking",
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(checkerStarted)) value = effect.value ? (value === "failed" ? "checking" : value) : "failed";
      // A failed start also reports no problems, which mustn't read as a clean chapter.
      else if (effect.is(setDiagnosticsEffect) && value === "checking") value = "ready";
    }
    return value;
  },
});
