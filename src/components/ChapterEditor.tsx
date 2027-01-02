import { useEffect, useRef, useState, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import { chapterHistory, HistoryPanel } from "./HistoryPanel";
import { basicSetup } from "../editorSetup";
import type { LabelSnapshot } from "../sceneLabels";
import { useReadAloud } from "./useReadAloud";
import type { ReadOn } from "./useReadOn";
import { useGrammarBar } from "./useGrammarBar";
import { useProseLens } from "./useProseLens";
import type { LensId } from "../proseLens";
import { useSetAside } from "./useSetAside";
import type { CutsHost } from "./useCuts";
import { useChapterNotes } from "./useChapterNotes";
import { useEditorConfig } from "./useEditorConfig";
import { useChapterSave } from "./useChapterSave";
import { useClaudeDraftReview } from "./useClaudeDraftReview";
import { ConflictNotice } from "./ConflictNotice";
import { revealQuote, revealSceneAt, returnToPlace } from "../editorPassage";
import { holdInMiddle, pageFrame, readPlace, showPlace, type HeldPlace } from "../textPlace";
import type { GuideEntry, Dialect, SaveResult, SceneMeta } from "../../shared/types";
import type { EditorControls, SaveState } from "./editorControls";

export type { EditorControls, EditorPlace, SaveState } from "./editorControls";

interface Props {
  /** Open Share at a review link's Reading. */
  onOpenReading: (shareId: string) => void;
  chapterId: string;
  title: string;
  knownVersion: number;
  /**
   * Word count changes. `initial` marks the count as of opening the chapter;
   * `notWritten` is how many of the words changed without the writer typing them.
   */
  onWords: (chapterId: string, words: number, initial: boolean, notWritten?: number) => void;
  onSaved: (chapterId: string, info: SaveResult, replaced?: boolean) => void;
  onStatus: (state: SaveState, detail?: string) => void;
  historyOpen: boolean;
  notesOpen: boolean;
  /** The note a search result opened. */
  foundNote?: string;
  onOpenNotes: () => void;
  onCloseNotes: () => void;
  offline: boolean;
  /** For reading aloud from chapter to chapter. */
  readOn: ReadOn;
  /** The novel's cuts, for setting a passage aside. */
  cuts: CutsHost;
  /** Story guide entries links can reach: the novel's own, then its series' (marked by series_id). */
  entries: GuideEntry[];
  onOpenLink: (name: string) => void;
  /** This chapter's scene-label snapshot, or null until it loads. */
  labelSnapshot: LabelSnapshot | null;
  sceneLabelsOn: boolean;
  onOpenScene: (scene: SceneMeta) => void;
  /** Check grammar and spelling with Harper (otherwise the browser's spellcheck is used). */
  grammarOn: boolean;
  /** The English the novel is written in. */
  dialect: Dialect;
  /** The novel the chapter belongs to, whose grammar dictionary applies. */
  projectId: string;
  readOnly: boolean;
  /**
   * Writing on a phone: show the markdown as the literal characters, with no styling,
   * link marks, scene labels or note markers over the text. The text itself is untouched.
   */
  plainText?: boolean;
  /** Keep the line being written at the middle of the screen (focus mode). */
  typewriter?: boolean;
  /** Dim every paragraph but the one being written (focus mode). */
  dimming?: boolean;
  /** The prose lens to show, or null. */
  lens?: LensId | null;
  /** The lens's bar was closed: turn the lens off. */
  onLensOff?: () => void;
  onCloseHistory: () => void;
  /** What to keep open beside the page. An AI draft shown side by side takes its place. */
  beside?: ReactNode;
  /** Filled in by the editor so other panels can read the text and point into it. */
  controls?: { current: EditorControls | null };
}

export function ChapterEditor({
  onOpenReading,
  chapterId,
  title,
  knownVersion,
  onWords,
  onSaved,
  onStatus,
  historyOpen,
  notesOpen,
  foundNote,
  onOpenNotes,
  onCloseNotes,
  offline,
  readOn,
  cuts,
  onCloseHistory,
  entries,
  onOpenLink,
  labelSnapshot,
  sceneLabelsOn,
  onOpenScene,
  grammarOn,
  dialect,
  projectId,
  readOnly,
  plainText = false,
  typewriter = false,
  dimming = false,
  lens = null,
  onLensOff = () => {},
  beside,
  controls,
}: Props) {
  const view = useRef<EditorView | null>(null);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  // Read aloud. Its effects (voice subscriptions, stopping when no voice is left, the unmount
  // cleanup) are the first in this component, as they were before it moved into the hook.
  const readAloud = useReadAloud({ chapterId, title, readOn, view, dialect, readOnly: readOnlyRef, onAddNote: () => chapterNotes.host.current.add(true) });
  const grammarBar = useGrammarBar({ view, grammarOn, readOnly });
  const proseLens = useProseLens({ view, lens, entries, onOff: onLensOff, readOnly, projectId, offline });
  const setAside = useSetAside({ view, chapterId, offline, readOnly: readOnlyRef, cuts, session: () => session });
  const [leading] = useState(() => [...readAloud.extensions, ...grammarBar.extensions, ...proseLens.extensions, ...setAside.extensions]);
  // One review bar at a time: a grammar problem has it until it's closed.
  const reviewBar = grammarBar.bar || proseLens.bar;
  // Margin notes. Their effects (notes to the editor, then note loading) come after read aloud's
  // and before the editor configuration's, where they were before they moved into the hook.
  const chapterNotes = useChapterNotes({
    view,
    chapterId,
    projectId,
    title,
    offline,
    notesOpen,
    foundNote,
    onOpenNotes,
    onCloseNotes,
    onOpenReading,
    reader: readAloud.reader,
    readOnly: readOnlyRef,
    closeDraft: () => draftReview.close(),
  });
  // The editor's extensions, and the effects that switch its options, come after the notes
  // effects and before `controls`, where they were before they moved into the hook.
  const config = useEditorConfig({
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
    lens: proseLens.config,
    leading,
    notes: chapterNotes.markers,
    onPlainText: () => draftReview.close(),
  });

  // Set once per `controls`, so `restore` here is the first render's, as it was before the save
  // session moved into its hook.
  useEffect(() => {
    if (!controls) return;
    let held: HeldPlace | null = null;
    const frameOf = (v: EditorView) => () => (view.current === v ? pageFrame(v) : null);
    /** Keep what was just selected at the middle of the screen while the chapter settles. */
    const middle = (shown: boolean, end: "from" | "head") => {
      const v = view.current;
      if (!shown || !v) return shown;
      held?.stop();
      held = holdInMiddle(v, frameOf(v), () => v.state.selection.main[end]);
      return true;
    };
    controls.current = {
      text: session.text,
      saveForMilestone: session.saveForMilestone,
      showing: () => (view.current ? chapterId : null),
      hold: session.hold,
      restore: (content) => session.restore(content),
      reveal: (quote, occurrence) => middle(revealQuote(view.current, quote, readOnlyRef.current, occurrence), "from"),
      revealScene: (index) => middle(revealSceneAt(view.current, index, readOnlyRef.current), "head"),
      place: () => {
        const sel = view.current?.state.selection.main;
        return sel ? { anchor: sel.anchor, head: sel.head } : null;
      },
      returnTo: (place) => middle(returnToPlace(view.current, place, readOnlyRef.current), "head"),
      onScreen: (kept) => {
        const frame = view.current && pageFrame(view.current);
        return held?.current() ?? (view.current && frame ? readPlace(view.current, frame, kept, false) : null);
      },
      showAt: (place) => {
        const v = view.current;
        if (!v) return false;
        held?.stop();
        held = showPlace(v, frameOf(v), place);
        return true;
      },
      focus: () => view.current?.focus(),
      addNote: () => chapterNotes.host.current.add(),
      setAside: setAside.actions.setAside,
      putBack: setAside.actions.putBack,
      readAloud: readAloud.start,
      toggleReadAloud: readAloud.toggle,
      grammarProblems: grammarBar.start,
    };
    return () => {
      held?.stop();
      controls.current = null;
    };
  }, [controls]);
  // The save session. Its effects (load with the unmount flush, then the check for changes saved
  // elsewhere) come after `controls`, where they were before they moved into the hook. Called here,
  // in the component its `status()` re-renders, so the AI draft panel reads the session fresh.
  const session = useChapterSave({
    chapterId,
    knownVersion,
    onWords,
    onSaved,
    onStatus,
    onCloseHistory,
    view,
    refreshDraft: () => draftReview.refresh(),
  });

  // The AI draft review. Its effects (close on History, then whether side by side fits) come
  // after the remote check, where they were before they moved into the hook. It is called
  // here, in the component `status()` re-renders, so the panel reads the save session fresh.
  const draftReview = useClaudeDraftReview({
    chapterId,
    title,
    loaded: session.initialDoc !== null,
    historyOpen,
    onCloseHistory,
    onCloseNotes,
    alive: session.alive,
    text: session.text,
    version: session.version,
    dirty: session.dirty,
    inFlight: session.inFlight,
    blocked: session.blocked,
    conflict: session.conflict !== null,
    save: session.save,
    accept: session.accept,
  });

  const { initialDoc, editorKey, conflict, loadError, keepMine, useTheirs, restore, handleChange } = session;

  useEffect(() => { if (loadError) readAloud.notOpened(); }, [loadError, readAloud.notOpened]);

  if (loadError) {
    return (
      <>
      <div className="editor-message" role="alert">
        <p>This chapter didn't open.</p>
        <p className="editor-message-detail">{loadError}</p>
        <button className="btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
      {readAloud.player && <div className="page-foot">{readAloud.player}</div>}
      </>
    );
  }

  return (
    <>
    {historyOpen && initialDoc !== null && (
      <HistoryPanel
        source={chapterHistory(chapterId)}
        title={title}
        currentText={session.text}
        canRestore={!conflict}
        onRestore={restore}
        onClose={onCloseHistory}
      />
    )}
    {initialDoc !== null && chapterNotes.panel}
    {!draftReview.splitView && draftReview.panel}
    {/* Always here, so switching to side by side doesn't remount the editor; it lays out as nothing until then. */}
    <div className={`chapter-pane${draftReview.splitView || beside ? " is-split" : ""}`}>
    <article className={`page${readOnly ? " page-reading" : ""}${plainText ? " page-writing" : ""}`}>
      {conflict && <ConflictNotice conflict={conflict} onKeepMine={keepMine} onUseTheirs={useTheirs} />}
      {draftReview.notice}
      <h1 className="page-title">{title}</h1>
      {initialDoc === null ? (
        <p className="page-loading">Opening chapter…</p>
      ) : (
        <CodeMirror
          key={editorKey}
          value={initialDoc}
          onChange={handleChange}
          extensions={config.extensions}
          onCreateEditor={(v) => {
            // A new editor (restore, the other version, an accepted draft) ends any reading.
            readAloud.stopForNewEditor(v);
            grammarBar.closeForNewEditor(v);
            view.current = v;
            config.configure(v, chapterNotes.forNewEditor(v));
            readAloud.carryOnHere();
          }}
          basicSetup={basicSetup}
          theme="none"
          placeholder="Begin here."
        />
      )}
    </article>
    {draftReview.splitView ? draftReview.panel : beside}
    </div>
    {(reviewBar || readAloud.player) && (
      <div className="page-foot">
        {reviewBar}
        {readAloud.player}
      </div>
    )}
    </>
  );
}
