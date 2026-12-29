import { useEffect, useRef, useState, type RefObject } from "react";
import { undo } from "@codemirror/commands";
import { Prec, type Extension } from "@codemirror/state";
import { ViewPlugin, keymap, type EditorView, type ViewUpdate } from "@codemirror/view";
import { passageBeingSetAside, putIn, selectionProblem, setAside } from "../cuts";
import type { CutsHost } from "./useCuts";

interface Options {
  view: RefObject<EditorView | null>;
  chapterId: string;
  offline: boolean;
  readOnly: RefObject<boolean>;
  cuts: CutsHost;
  /** The save session: its text, and whether saving waits for something, such as a version choice. */
  session: () => { text: () => string; blocked: () => boolean };
}

/**
 * **Set aside** and **Put back here** in the chapter editor. Both are ordinary edits, saved by the
 * chapter's autosave; the novel's cuts and the messages are in `useCuts`, which outlives the chapter.
 */
export function useSetAside(options: Options) {
  const host = useRef(options);
  host.current = options;
  const open = useRef(true);
  /** The editor whose last change was setting a passage aside, for the message's Undo. */
  const undoable = useRef<EditorView | null>(null);

  /** The session's text with line breaks as the editor has them: a chapter saved with Windows ones keeps them until it's edited. */
  const sessionText = () => host.current.session().text().replace(/\r\n?/g, "\n");
  const isCurrent = (editor: EditorView) =>
    open.current && host.current.view.current === editor && sessionText() === editor.state.doc.toString();

  const start = async () => {
    const { view, chapterId, offline, readOnly, cuts } = host.current;
    const editor = view.current;
    if (!editor || readOnly.current) return;
    const problem = selectionProblem(editor.state, offline);
    if (problem) return cuts.say(problem);
    if (!cuts.begin()) return;
    const result = await setAside({
      editor,
      isCurrent: () => isCurrent(editor),
      text: sessionText,
      store: (body) => cuts.store(chapterId, body),
      discard: cuts.discard,
    });
    if (result.kind === "done") {
      undoable.current = editor;
      // From the menu, nothing has the focus once it closes.
      if (document.activeElement === document.body && !readOnly.current) editor.focus();
    }
    cuts.finish(result, () => {
      if (undoable.current !== editor || !isCurrent(editor) || !undo(editor)) return;
      editor.focus();
    });
  };

  const actions = useRef({
    setAside: () => void start(),
    /** Put a cut in at the caret. False if there's no chapter open for writing. */
    putBack: (body: string): boolean => {
      const editor = host.current.view.current;
      if (!editor || !isCurrent(editor) || host.current.readOnly.current || host.current.session().blocked()) return false;
      editor.dispatch(putIn(editor.state, body));
      editor.focus();
      return true;
    },
  });

  const [extensions] = useState<readonly Extension[]>(() => [
    passageBeingSetAside,
    // Not Mod-Alt-x: Firefox opens its AI chatbot with that.
    Prec.high(keymap.of([{ key: "Mod-Alt-a", preventDefault: true, run: () => { actions.current.setAside(); return true; } }])),
    ViewPlugin.define((editor) => {
      // Any other change, or this editor closing, ends the message's Undo.
      const end = (undone: boolean) => {
        if (undoable.current !== editor) return;
        undoable.current = null;
        host.current.cuts.changedSince(undone);
      };
      return {
        update: (update: ViewUpdate) => { if (update.docChanged) end(update.transactions.some((tr) => tr.isUserEvent("undo"))); },
        destroy: () => end(false),
      };
    }),
  ]);

  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  return { extensions, actions: actions.current };
}
