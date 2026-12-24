import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { sceneParser } from "./sceneParser";
import { nthIndexOf } from "../shared/searchQuote";
import type { EditorPlace } from "./components/editorControls";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where a quote sits in the text: exactly, ignoring spacing and case, or by its opening words.
 * `occurrence` picks which exact copy, counted from 0, for a quote that appears more than once;
 * if there are fewer copies, the first. The looser tries only run once the text has changed,
 * when a count made from the old text can't be trusted, so they take the first hit.
 */
export function locate(doc: string, quote: string, occurrence = 0): [number, number] | null {
  const q = quote.trim();
  if (!q) return null;
  const nth = occurrence > 0 ? nthIndexOf(doc, q, occurrence) : -1;
  const exact = nth >= 0 ? nth : doc.indexOf(q);
  if (exact >= 0) return [exact, exact + q.length];
  const words = q.split(/\s+/).map(escapeRe);
  const loose = new RegExp(words.join("\\s+"), "i").exec(doc);
  if (loose) return [loose.index, loose.index + loose[0].length];
  if (words.length <= 3) return null;
  const head = new RegExp(words.slice(0, 6).join("\\s+"), "i").exec(doc);
  return head ? [head.index, head.index + head[0].length] : null;
}

/** Select and scroll to a quoted passage. False if it isn't in the chapter. */
export function revealQuote(v: EditorView | null, quote: string, readOnly: boolean, occurrence = 0): boolean {
  const at = v && locate(v.state.doc.toString(), quote, occurrence);
  if (!v || !at) return false;
  v.dispatch({
    selection: EditorSelection.range(at[0], at[1]),
    effects: EditorView.scrollIntoView(at[0], { y: "center" }),
  });
  if (!readOnly) v.focus();
  return true;
}

/**
 * Put the caret at the start of a scene and scroll to it. False if there's no such scene, or the
 * scene parser is still loading (it starts loading here); callers try again shortly.
 */
export function revealSceneAt(v: EditorView | null, index: number, readOnly: boolean): boolean {
  const parser = sceneParser();
  if (!v || !parser) return false;
  const passage = parser.splitScenes(v.state.doc.toString())[index];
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
