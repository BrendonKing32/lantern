import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { EditorView } from "@codemirror/view";
import { Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { proseBehaviour, prosePresentation } from "../editorSetup";
import { entriesChanged, wikilinkCompletion, wikilinkMarks } from "../wikilinkEditor";
import { grammar, recheckGrammar } from "../grammar";
import { onGrammarListsChange } from "../grammarLists";
import { createSceneLabelCache, sceneBreakKeymap, sceneLabels, type LabelSnapshot } from "../sceneLabels";
import { noteExtensions } from "../noteDecorations";
import { followVisibleViewport, keyboardScrollMargin, plainTextPresentation } from "../phoneWriting";
import { paragraphDimming, typewriterScrolling } from "../focusMode";
import { lensExtensions, type LensConfig } from "../proseLensEditor";
import { movedWordsHistory } from "../movedWords";
import type { GuideEntry, Dialect, MarginNote, SceneMeta } from "../../shared/types";

/** The margin notes the note markers show, and what choosing one does. Read when needed. */
export interface NoteMarkerHost {
  notes: () => MarginNote[];
  add: () => void;
  open: (id: string) => void;
  changed: (text: string) => void;
}

interface Options {
  view: MutableRefObject<EditorView | null>;
  chapterId: string;
  /** Story guide entries links can reach: the novel's own, then its series' (marked by series_id). */
  entries: GuideEntry[];
  onOpenLink: (name: string) => void;
  labelSnapshot: LabelSnapshot | null;
  sceneLabelsOn: boolean;
  onOpenScene: (scene: SceneMeta) => void;
  grammarOn: boolean;
  dialect: Dialect;
  projectId: string;
  readOnly: boolean;
  /** The latest `readOnly`, kept by the editor, which also reads it outside this hook. */
  readOnlyRef: { readonly current: boolean };
  plainText: boolean;
  typewriter: boolean;
  dimming: boolean;
  /** The prose lens to mark the text with, or null. */
  lens: LensConfig | null;
  /** Extensions that go first in the list (read aloud's reading field and change mapping). */
  leading: readonly Extension[];
  notes: NoteMarkerHost;
  /** Plain text turned on: close the AI draft, so nothing sits beside or over the text. */
  onPlainText: () => void;
}

/**
 * How the chapter editor is set up: the extension hosts, the compartments that switch options
 * without recreating the editor, the one `extensions` array, and the effects that reconfigure
 * the editor when an option changes. `configure` sets every compartment on a new editor.
 */
export function useEditorConfig({
  view,
  chapterId,
  entries,
  onOpenLink,
  labelSnapshot,
  sceneLabelsOn,
  onOpenScene,
  grammarOn,
  dialect,
  projectId,
  readOnly,
  readOnlyRef,
  plainText,
  typewriter,
  dimming,
  lens,
  leading,
  notes: noteFns,
  onPlainText,
}: Options) {
  // [[links]]: the extension reads the latest entries and click handler from
  // refs, so it's built once and the editor never has to be recreated.
  const linkHost = useRef({ entries, onOpenLink });
  linkHost.current = { entries, onOpenLink };
  const sceneHost = useRef({ labelSnapshot, onOpenScene });
  sceneHost.current = { labelSnapshot, onOpenScene };
  const sceneSlot = useRef(new Compartment());
  // One per editor, kept across reconfigures so refreshes of the same snapshot don't split it again.
  const sceneCache = useRef(createSceneLabelCache());
  const plainTextRef = useRef(plainText);
  plainTextRef.current = plainText;
  const labelExtensions = () =>
    sceneLabelsOn && !plainTextRef.current && sceneHost.current.labelSnapshot?.chapterId === chapterId
      ? sceneLabels({
          snapshot: () => {
            const snapshot = sceneHost.current.labelSnapshot!;
            return {
              chapterId: snapshot.chapterId,
              baselineVersion: snapshot.version,
              baselineText: snapshot.baseline,
              // The title the baseline was read with; a rename refreshes the snapshot.
              chapterTitle: snapshot.title,
              cards: snapshot.scenes.filter((scene) => scene.chapter_id === snapshot.chapterId),
            };
          },
          open: (scene) => sceneHost.current.onOpenScene(scene),
          cache: sceneCache.current,
        })
      : [];
  const readingSlot = useRef(new Compartment());
  const readingMode = (on: boolean) => [
    EditorState.readOnly.of(on),
    EditorView.editable.of(!on),
    EditorView.contentAttributes.of({ "aria-readonly": String(on) }),
  ];
  // Grammar checking sits in a compartment so it can be switched without
  // recreating the editor. The latest setting is read when an editor is made.
  const grammarSlot = useRef(new Compartment());
  const dialectRef = useRef(dialect);
  dialectRef.current = dialect;
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const grammarExt = useRef(
    grammar({ projectId: () => projectRef.current, entries: () => linkHost.current.entries, dialect: () => dialectRef.current }),
  );
  const grammarOnRef = useRef(grammarOn);
  grammarOnRef.current = grammarOn;
  const proofing = (on: boolean) =>
    on
      ? [grammarExt.current, EditorView.contentAttributes.of({ spellcheck: "false" })]
      : EditorView.contentAttributes.of({ spellcheck: "true" });
  const typewriterSlot = useRef(new Compartment());
  const typewriterRef = useRef(typewriter);
  typewriterRef.current = typewriter;
  const typewriterExt = (on: boolean) => (on ? typewriterScrolling() : []);
  const dimSlot = useRef(new Compartment());
  const dimmingRef = useRef(dimming);
  dimmingRef.current = dimming;
  const dimExt = (on: boolean) => (on ? paragraphDimming() : []);
  const lensSlot = useRef(new Compartment());
  const lensRef = useRef(lens);
  lensRef.current = lens;
  // How the text is shown: styled markdown, link marks and note markers, or (writing on a
  // phone) the plain characters. One set of extension objects, so switching keeps their state.
  const presentationSlot = useRef(new Compartment());
  const [presentationParts] = useState(() => {
    const notes = noteExtensions({
      notes: () => noteFns.notes(),
      add: () => noteFns.add(),
      open: (id) => noteFns.open(id),
      changed: (content) => noteFns.changed(content),
    });
    const linkHostFns = { entries: () => linkHost.current.entries, open: (n: string) => linkHost.current.onOpenLink(n) };
    return {
      notes: notes.core,
      links: wikilinkCompletion(linkHostFns),
      styled: [...prosePresentation, wikilinkMarks(linkHostFns), notes.marks],
    };
  });
  const presentation = (plain: boolean) => (plain ? plainTextPresentation : presentationParts.styled);
  const [extensions] = useState(() => [
    ...leading,
    ...proseBehaviour,
    movedWordsHistory,
    presentationParts.links,
    sceneBreakKeymap,
    presentationParts.notes,
    keyboardScrollMargin,
    presentationSlot.current.of(presentation(plainTextRef.current)),
    sceneSlot.current.of([]),
    grammarSlot.current.of(proofing(grammarOnRef.current)),
    readingSlot.current.of(readingMode(readOnlyRef.current)),
    typewriterSlot.current.of(typewriterExt(typewriterRef.current)),
    dimSlot.current.of(dimExt(dimmingRef.current)),
    lensSlot.current.of(lensExtensions(lensRef.current)),
  ]);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({ effects: readingSlot.current.reconfigure(readingMode(readOnly)) });
    // Edit doesn't focus the text: on a phone that would bring up the keyboard before the
    // writer has chosen where to write. Tapping the text places the caret.
    if (readOnly && editor.hasFocus) editor.contentDOM.blur();
  }, [readOnly]);
  useEffect(() => {
    const editor = view.current;
    if (plainText) onPlainText(); // nothing beside or over the text while writing on a phone
    if (!editor) return;
    // Only the presentation changes: the document, selection and undo history stay as they are.
    editor.dispatch({ effects: [
      presentationSlot.current.reconfigure(presentation(plainText)),
      sceneSlot.current.reconfigure(labelExtensions()),
    ] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plainText]);
  // Keep the caret in sight when the on-screen keyboard opens, closes or resizes.
  useEffect(() => followVisibleViewport(() => {
    const editor = view.current;
    if (!editor?.hasFocus) return;
    requestAnimationFrame(() => {
      if (editor.hasFocus) editor.dispatch({ effects: EditorView.scrollIntoView(editor.state.selection.main.head) });
    });
  }), []);
  useEffect(() => {
    if (!view.current) return;
    view.current.dispatch({ effects: entriesChanged.of(null) });
    recheckGrammar(view.current); // story guide names aren't misspellings
  }, [entries]);
  useEffect(() => {
    view.current?.dispatch({ effects: sceneSlot.current.reconfigure(labelExtensions()) });
  }, [labelSnapshot, sceneLabelsOn]);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({ effects: [
      typewriterSlot.current.reconfigure(typewriterExt(typewriter)),
      // Bring the cursor to the middle straight away rather than on the next keystroke.
      ...(typewriter ? [EditorView.scrollIntoView(editor.state.selection.main.head, { y: "center" })] : []),
    ] });
  }, [typewriter]);
  useEffect(() => {
    view.current?.dispatch({ effects: dimSlot.current.reconfigure(dimExt(dimming)) });
  }, [dimming]);
  useEffect(() => {
    view.current?.dispatch({ effects: lensSlot.current.reconfigure(lensExtensions(lens)) });
  }, [lens]);
  useEffect(() => {
    view.current?.dispatch({ effects: grammarSlot.current.reconfigure(proofing(grammarOn)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grammarOn]);
  const firstDialect = useRef(dialect);
  useEffect(() => {
    if (dialect === firstDialect.current) return;
    firstDialect.current = dialect;
    if (view.current) recheckGrammar(view.current); // check again in the new dialect
  }, [dialect]);
  // Words added and problems ignored, here or on another device, apply straight away.
  useEffect(
    () =>
      onGrammarListsChange((changed) => {
        if (changed === projectRef.current && view.current && grammarOnRef.current) recheckGrammar(view.current);
      }),
    [],
  );

  /**
   * Set every compartment on a new editor from the latest options, in one transaction after
   * `first` (the editor's own effects for it, such as its notes).
   */
  const configure = (editor: EditorView, ...first: StateEffect<unknown>[]) => {
    editor.dispatch({ effects: [
      ...first,
      grammarSlot.current.reconfigure(proofing(grammarOnRef.current)),
      readingSlot.current.reconfigure(readingMode(readOnlyRef.current)),
      presentationSlot.current.reconfigure(presentation(plainTextRef.current)),
      sceneSlot.current.reconfigure(labelExtensions()),
      typewriterSlot.current.reconfigure(typewriterExt(typewriterRef.current)),
      dimSlot.current.reconfigure(dimExt(dimmingRef.current)),
      lensSlot.current.reconfigure(lensExtensions(lensRef.current)),
    ] });
  };

  return { extensions, configure };
}
