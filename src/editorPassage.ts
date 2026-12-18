import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { splitScenes } from "../shared/scenes";
import type { EditorPlace } from "./components/editorControls";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a quote sits in the text: exactly, ignoring spacing and case, or by its opening words. */
export function locate(doc: string, quote: string): [number, number] | null {
  const q = quote.trim();
  if (!q) return null;
  const exact = doc.indexOf(q);
  if (exact >= 0) return [exact, exact + q.length];
  const words = q.split(/\s+/).map(escapeRe);
  const loose = new RegExp(words.join("\\s+"), "i").exec(doc);
  if (loose) return [loose.index, loose.index + loose[0].length];
  if (words.length <= 3) return null;
  const head = new RegExp(words.slice(0, 6).join("\\s+"), "i").exec(doc);
  return head ? [head.index, head.index + head[0].length] : null;
}

/** Select and scroll to a quoted passage. False if it isn't in the chapter. */
export function revealQuote(v: EditorView | null, quote: string, readOnly: boolean): boolean {
  const at = v && locate(v.state.doc.toString(), quote);
  if (!v || !at) return false;
  v.dispatch({
    selection: EditorSelection.range(at[0], at[1]),
    effects: EditorView.scrollIntoView(at[0], { y: "center" }),
  });
  if (!readOnly) v.focus();
  return true;
}

/** Put the caret at the start of a scene and scroll to it. False if there's no such scene. */
export function revealSceneAt(v: EditorView | null, index: number, readOnly: boolean): boolean {
  if (!v) return false;
  const passage = splitScenes(v.state.doc.toString())[index];
  if (!passage) return false;
  v.dispatch({
    selection: EditorSelection.cursor(passage.start),
    effects: EditorView.scrollIntoView(passage.start, { y: "center" }),
  });
  if (!readOnly) v.focus();
  return true;
}

/** Put the selection back where it was and bring it into view. False if the editor isn't ready. */
export function returnToPlace(v: EditorView | null, place: EditorPlace, readOnly: boolean): boolean {
  if (!v) return false;
  const end = v.state.doc.length;
  const anchor = Math.min(place.anchor, end);
  const head = Math.min(place.head, end);
  v.dispatch({
    selection: EditorSelection.range(anchor, head),
    effects: EditorView.scrollIntoView(head, { y: "center" }),
  });
  if (!readOnly) v.focus();
  return true;
}
