import { useLayoutEffect } from "react";

// Edits that are dropped when their form closes, such as a scene card's. Anything about to close the
// form asks mayLeave() first: a change of view, a link out of the novel, or a button beside it.
const questions = new Map<symbol, string>();

/** While `question` is set, leaving asks it first, and so does closing the page (in the browser's own words). */
export function useLeaveGuard(question: string | null) {
  // A layout effect, so the question goes at the same moment as the form. A plain effect is cleaned up
  // a little later, and leaving in between would ask about edits already saved.
  useLayoutEffect(() => {
    if (!question) return;
    const key = Symbol();
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    questions.set(key, question);
    window.addEventListener("beforeunload", warn);
    return () => {
      questions.delete(key);
      window.removeEventListener("beforeunload", warn);
    };
  }, [question]);
}

/** Whether to go ahead: nothing would be lost, or the writer said so. */
export function mayLeave(): boolean {
  return [...questions.values()].every((question) => window.confirm(question));
}
