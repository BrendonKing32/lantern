import { isolateHistory } from "@codemirror/commands";
import { StateEffect, StateField, type EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MAX_CUT_CHARS } from "../shared/cuts";
import type { Cut } from "../shared/types";
import { countWords } from "../shared/wordcount";
import { movedWords } from "./movedWords";

// Setting a passage aside and putting it back (docs/design/cuts.md). The cut is stored before the
// text is removed, so if anything fails in between the passage is in both places, never in neither.

interface Range {
  from: number;
  to: number;
}

const followPassage = StateEffect.define<Range | null>();

/** Where the passage being set aside is now, while its cut is saved. Typing at either edge stays outside it. */
export const passageBeingSetAside = StateField.define<Range | null>({
  create: () => null,
  update(range, tr) {
    for (const effect of tr.effects) if (effect.is(followPassage)) return effect.value;
    if (!range || !tr.docChanged) return range;
    const from = tr.changes.mapPos(range.from, 1);
    return { from, to: Math.max(from, tr.changes.mapPos(range.to, -1)) };
  },
});

export const NEEDS_CONNECTION = "Setting a passage aside needs a connection. Reconnect and try again.";

/** Why the selection can't be set aside, or null when it can. */
export function selectionProblem(state: EditorState, offline: boolean): string | null {
  const { from, to } = state.selection.main;
  if (!state.sliceDoc(from, to).trim()) return "Select a passage in the chapter, then choose Set aside.";
  if (to - from > MAX_CUT_CHARS) return `Select a passage of ${MAX_CUT_CHARS.toLocaleString("en-US")} characters or fewer.`;
  return offline ? NEEDS_CONNECTION : null;
}

/** One change that moves words without writing any, and that Undo takes back on its own. */
function move(state: EditorState, change: { from: number; to?: number; insert?: string }): TransactionSpec {
  const changes = state.changes(change);
  // The whole chapter's count, as words can join or part where the passage meets the text around it.
  const words = countWords(changes.apply(state.doc).toString()) - countWords(state.doc.toString());
  return { changes, effects: movedWords.of(words), annotations: isolateHistory.of("full") };
}

/** Take out exactly the characters in `range`. */
export const takeOut = (state: EditorState, range: Range): TransactionSpec => move(state, { from: range.from, to: range.to });

/** Put `body` in at the caret, or after the selection, leaving the caret after it. Nothing is replaced. */
export function putIn(state: EditorState, body: string): TransactionSpec {
  const from = state.selection.main.to;
  const spec = move(state, { from, insert: body });
  return { ...spec, selection: { anchor: from + state.toText(body).length }, scrollIntoView: true };
}

export type SetAsideResult =
  /** Stored, and taken out of the chapter. */
  | { kind: "done"; cut: Cut }
  /** Not stored; the chapter wasn't touched. */
  | { kind: "failed"; error: unknown }
  /** Changed while it was being stored, so nothing was taken out. `kept` is the cut, if it couldn't be deleted. */
  | { kind: "changed"; kept: Cut | null }
  /** The writer deleted it while it was being stored, so the cut is the copy that's left. */
  | { kind: "gone"; cut: Cut };

interface SetAside {
  editor: Pick<EditorView, "state" | "dispatch">;
  /** Whether this is still the open chapter's editor, showing the text the save session has. */
  isCurrent: () => boolean;
  /** The chapter's text as the save session has it, with the editor's line breaks. */
  text: () => string;
  store: (body: string) => Promise<Cut>;
  /** Delete the new cut. False if that failed and it's still in Cuts. */
  discard: (cut: Cut) => Promise<boolean>;
}

/** Store the selected passage as a cut, then take it out if it's still there exactly as sent. */
export async function setAside({ editor, isCurrent, text, store, discard }: SetAside): Promise<SetAsideResult> {
  const { from, to } = editor.state.selection.main;
  const body = editor.state.sliceDoc(from, to);
  editor.dispatch({ effects: followPassage.of({ from, to }) });
  let cut: Cut;
  try {
    cut = await store(body);
  } catch (error) {
    if (isCurrent()) editor.dispatch({ effects: followPassage.of(null) });
    return { kind: "failed", error };
  }
  const { state } = editor;
  const range = state.field(passageBeingSetAside, false);
  const current = isCurrent();
  if (current && range && cut.body === body && state.sliceDoc(range.from, range.to) === body) {
    const spec = takeOut(state, range);
    editor.dispatch({ ...spec, effects: [spec.effects as StateEffect<number>, followPassage.of(null)] });
    return { kind: "done", cut };
  }
  if (current) editor.dispatch({ effects: followPassage.of(null) });
  // Deleted meanwhile, by typing or by another version taking the chapter's place: don't delete the copy too.
  const now = text();
  const deleted = !range || range.from === range.to || now !== state.doc.toString();
  if (deleted && !now.includes(body)) return { kind: "gone", cut };
  return { kind: "changed", kept: (await discard(cut)) ? null : cut };
}
