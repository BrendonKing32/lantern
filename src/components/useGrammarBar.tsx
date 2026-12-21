import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { setDiagnosticsEffect, type Action, type Diagnostic } from "@codemirror/lint";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
  checkerStatus, currentIndex, currentProblem, problemsIn, showProblem, stepProblem, type CheckerStatus, type Problem,
} from "../grammarBar";
import { reviewBarScrollMargin } from "../phoneWriting";
import { ReviewBar } from "./ReviewBar";

/** Why the bar is open: on a problem, after the last one was dealt with, or asked for with nothing to show. */
type Open = "problem" | "done" | "asked" | null;

/** A pointer that moves further than this between press and click was selecting text. */
const DRAG = 4;

const EMPTY: Record<CheckerStatus, string> = {
  checking: "Checking…",
  ready: "No problems in this chapter.",
  failed: "Grammar checking didn't start. Check your connection, then reopen the chapter.",
};

/** Harper puts the words it quotes in backticks. */
const quoted = (message: string) => message.replace(/`([^`]*)`/g, "“$1”");

interface Options {
  view: RefObject<EditorView | null>;
  grammarOn: boolean;
  /** Reading: the chapter can't be changed, so fixes aren't offered. */
  readOnly: boolean;
}

export interface GrammarBarParts {
  /** Built once. */
  extensions: Extension[];
  /** Open the first problem after the caret, or say why there's none. */
  start: () => void;
  /** Call before `view` is set to a newly made editor. */
  closeForNewEditor: (v: EditorView) => void;
  bar: ReactNode;
}

/** Grammar problems, one at a time, in the bar at the foot of the page. */
export function useGrammarBar({ view, grammarOn, readOnly }: Options): GrammarBarParts {
  const [open, setOpen] = useState<Open>(null);
  const openRef = useRef<Open>(null);
  const [, redraw] = useState(0);
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Move focus into the bar once it has drawn the next problem. */
  const takeFocus = useRef(false);
  const latest = useRef({ grammarOn, readOnly });
  latest.current = { grammarOn, readOnly };

  const [bar] = useState(() => {
    /** Fixed, ignored or added to the dictionary, but perhaps still marked until the next check. */
    const dealtWith = new WeakSet<Diagnostic>();
    const problems = (v: EditorView) => problemsIn(v.state).filter((p) => !dealtWith.has(p.diagnostic));

    const become = (next: Open) => {
      openRef.current = next;
      setOpen(next);
      redraw((n) => n + 1);
    };
    const show = (v: EditorView, p: Problem, reveal: boolean) => {
      become("problem");
      v.dispatch({
        effects: [
          showProblem.of({ from: p.from, to: p.to, message: p.diagnostic.message }),
          ...(reveal ? [EditorView.scrollIntoView(p.from, { y: "center" })] : []),
        ],
        ...(reveal ? { selection: EditorSelection.range(p.from, p.to) } : {}),
      });
    };
    const clear = (v: EditorView | null, next: Open) => {
      become(next);
      if (v?.state.field(currentProblem, false)) v.dispatch({ effects: showProblem.of(null) });
    };
    const step = (by: 1 | -1) => {
      const v = view.current;
      if (!v || !latest.current.grammarOn) return;
      const all = problems(v);
      const main = v.state.selection.main;
      const next = stepProblem(all, currentIndex(all, v.state.field(currentProblem)), by === 1 ? main.to : main.from, by);
      if (next) show(v, next, true);
      else clear(v, "asked");
    };
    /** Do something about the current problem, then go to the next. */
    const act = (p: Problem, action: Action) => {
      const v = view.current;
      if (!v) return;
      dealtWith.add(p.diagnostic);
      // A word added to the dictionary is right wherever it appears.
      if (action.name === "Add to dictionary") {
        const word = v.state.sliceDoc(p.from, p.to);
        for (const other of problems(v)) if (v.state.sliceDoc(other.from, other.to) === word) dealtWith.add(other.diagnostic);
      }
      // Set first: the fix takes the current problem away, which would otherwise close the bar.
      openRef.current = "done";
      action.apply(v, p.from, p.to);
      takeFocus.current = true;
      const next = stepProblem(problems(v), -1, p.from, 1);
      if (next) show(v, next, true);
      else clear(v, "done");
    };
    const close = () => {
      const v = view.current;
      clear(v, null);
      if (v && !latest.current.readOnly) v.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    };
    const start = () => {
      const v = view.current;
      if (!v || !latest.current.grammarOn) return;
      takeFocus.current = true;
      const next = stepProblem(problems(v), -1, v.state.selection.main.from, 1);
      if (next) show(v, next, true);
      else clear(v, "asked");
    };

    let pressed = { x: 0, y: 0 };
    const extensions: Extension[] = [
      currentProblem,
      checkerStatus,
      reviewBarScrollMargin,
      keymap.of([
        { key: "F8", run: () => { step(1); return latest.current.grammarOn; }, shift: () => { step(-1); return latest.current.grammarOn; } },
        { key: "Escape", run: () => { if (!openRef.current) return false; close(); return true; } },
      ]),
      EditorView.domEventHandlers({
        pointerdown(e) {
          pressed = { x: e.clientX, y: e.clientY };
          return false;
        },
        click(e, v) {
          if (e.button !== 0 || e.shiftKey || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > DRAG) return false;
          if (!(e.target instanceof Element) || !e.target.closest(".cm-lintRange") || e.target.closest(".cm-wikilink")) return false;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          const hit = pos === null ? undefined : problems(v).find((p) => p.from <= pos && pos <= p.to);
          if (hit) {
            show(v, hit, false);
            // The bar may have opened over a word low on the page.
            requestAnimationFrame(() => {
              const now = v.state.field(currentProblem, false);
              if (now) v.dispatch({ effects: EditorView.scrollIntoView(now.from) });
            });
          }
          return false; // the caret still lands where the writer clicked
        },
      }),
      EditorView.updateListener.of((u) => {
        if (!openRef.current) return;
        const now = u.state.field(currentProblem, false);
        // The writer fixed it in the text, or a check no longer finds it.
        if (openRef.current === "problem" && !now && u.startState.field(currentProblem, false)) become(null);
        else if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)))
          || u.state.field(checkerStatus, false) !== u.startState.field(checkerStatus, false)) redraw((n) => n + 1);
      }),
    ];
    return { problems, step, act, close, clear, start, extensions };
  });

  useEffect(() => {
    if (!grammarOn && openRef.current) bar.clear(view.current, null);
  }, [grammarOn]);

  useEffect(() => {
    if (!takeFocus.current || !open) return;
    takeFocus.current = false;
    const el = barRef.current;
    (el?.querySelector<HTMLElement>(".review-bar-actions .btn") ?? el?.querySelector<HTMLElement>(".review-bar-close"))
      ?.focus({ preventScroll: true });
  });

  const v = view.current;
  let shown: ReactNode = null;
  if (open && v) {
    const all = bar.problems(v);
    const index = currentIndex(all, v.state.field(currentProblem, false) ?? null);
    const problem = all[index];
    const actions = (problem?.diagnostic.actions ?? []).filter((a) => !readOnly || a.markClass);
    shown = (
      <ReviewBar
        bar={barRef}
        label="Grammar"
        current={problem ? index : null}
        count={all.length}
        empty={open === "done" ? "No problems left." : EMPTY[v.state.field(checkerStatus, false) ?? "checking"]}
        actions={actions.map((a) => ({ name: a.name, quiet: Boolean(a.markClass), run: () => bar.act(problem, a) }))}
        onPrevious={() => bar.step(-1)}
        onNext={() => bar.step(1)}
        onClose={bar.close}
      >
        {problem && `${problem.diagnostic.source}: ${quoted(problem.diagnostic.message)}`}
      </ReviewBar>
    );
  }

  return {
    extensions: bar.extensions,
    start: bar.start,
    closeForNewEditor: (next) => {
      if (view.current !== next && openRef.current) bar.clear(null, null);
    },
    bar: shown,
  };
}
