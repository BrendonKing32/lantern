import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { api, ApiError, describeError } from "../api";
import { DraftOwnershipError, drafts } from "../local";
import { isNetworkError, loadChapter, moveRetryDelay, openEditors, rememberSaved } from "../sync";
import { refreshChapter } from "../chapterRefresh";
import { chapterHistory, HistoryPanel } from "./HistoryPanel";
import { ClaudeDraftPanel, type DraftView } from "./ClaudeDraftPanel";
import { draftSplitRemembered, rememberDraftSplit, SPLIT_MEDIA } from "../draftSplit";
import { basicSetup, proseBehaviour, prosePresentation } from "../editorSetup";
import { entriesChanged, wikilinkCompletion, wikilinkMarks } from "../wikilinkEditor";
import { grammar, recheckGrammar } from "../grammar";
import { onGrammarListsChange } from "../grammarLists";
import { countWords } from "../../shared/wordcount";
import { replayDraft } from "../../shared/draftReplay";
import { splitScenes } from "../../shared/scenes";
import { createSceneLabelCache, sceneBreakKeymap, sceneLabels, type LabelSnapshot } from "../sceneLabels";
import { minimalChange } from "../minimalChange";
import { findAnchor, makeAnchor, type TextAnchor } from "../../shared/anchors";
import { noteExtensions, notesChanged } from "../noteDecorations";
import { followVisibleViewport, keyboardScrollMargin, plainTextPresentation } from "../phoneWriting";
import { NoteLoadGate } from "../noteLoad";
import { NotesPanel } from "./NotesPanel";
import { revisedWords } from "../revisedWords";
import { EditorWordCount } from "../editorWordCount";
import { waitForChapterActivity } from "../chapterActivity";
import { paragraphDimming, typewriterScrolling } from "../focusMode";
import { ReadAloud, type ReaderHost, type ReaderState, type Synth } from "../readAloud";
import { Follower, noteTarget, readAloudShown, readingField, readingRange } from "../readAloudEditor";
import {
  NO_LOCAL_VOICE, chooseVoice, clampRate, deviceVoices, onlineVoices, readVoiceSettings, saveVoiceSettings, usableVoices,
  type VoiceSettings,
} from "../readAloudSettings";
import { ReadAloudPlayer } from "./ReadAloudPlayer";
import type { GuideEntry, ChapterWithContent, Dialect, MarginNote, SaveResult, SceneMeta } from "../../shared/types";
import type { ClaudeDraft } from "../../shared/types";

export type SaveState =
  | "loading"
  | "saved"
  | "editing"
  | "saving"
  | "offline"
  | "conflict"
  | "signedout"
  | "error";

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
  onOpenNotes: () => void;
  onCloseNotes: () => void;
  offline: boolean;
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
  onCloseHistory: () => void;
  /** Filled in by the editor so other panels can read the text and point into it. */
  controls?: { current: EditorControls | null };
}

export interface EditorControls {
  /** The text on screen, unsaved writing included. */
  text: () => string;
  saveForMilestone?: () => Promise<void>;
  restore?: (content: string) => Promise<void>;
  /** Select and scroll to a quoted passage. False if it isn't in the chapter. */
  reveal: (quote: string) => boolean;
  revealScene: (index: number) => boolean;
  /** Where the writer is: the selection, to come back to later. */
  place: () => EditorPlace | null;
  /** Put the selection back where it was and bring it into view. False if the editor isn't ready. */
  returnTo: (place: EditorPlace) => boolean;
  addNote?: () => void;
  /** Read the chapter aloud from the caret, or just the selection. */
  readAloud?: () => void;
  /** The shortcut: start reading, or pause and resume while reading. */
  toggleReadAloud?: () => void;
}

/** How long "Finished" stays in the player before it closes. */
const FINISHED_SHOWN = 3000;

export interface EditorPlace {
  anchor: number;
  head: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a quote sits in the text: exactly, ignoring spacing and case, or by its opening words. */
function locate(doc: string, quote: string): [number, number] | null {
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

/** How often an open chapter checks for changes saved elsewhere (another device) and for an AI draft. */
const REFRESH_INTERVAL = 30_000;

const SAVE_DELAY = 1200;
const RETRY_DELAY = 5000;
const WORD_COUNT_DELAY = 150;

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
  onOpenNotes,
  onCloseNotes,
  offline,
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
  controls,
}: Props) {
  const [initialDoc, setInitialDoc] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [conflict, setConflict] = useState<ChapterWithContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [claudeDraft, setClaudeDraft] = useState<ClaudeDraft | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftView, setDraftView] = useState<DraftView>("original");
  const [draftSplit, setDraftSplit] = useState(draftSplitRemembered);
  const [splitFits, setSplitFits] = useState(() => window.matchMedia(SPLIT_MEDIA).matches);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [, refreshDraftReview] = useState(0);
  const [notes, setNotes] = useState<MarginNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteSelectionError, setNoteSelectionError] = useState<string | null>(null);
  const [noteAnchor, setNoteAnchor] = useState<TextAnchor | null>(null);
  const [selectedNote, setSelectedNote] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");
  const noteLoad = useRef(new NoteLoadGate());
  const [readerState, setReaderState] = useState<ReaderState>("idle");
  const [readerError, setReaderError] = useState<string | null>(null);
  const [followPaused, setFollowPaused] = useState(false);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(readVoiceSettings);
  const voiceList = useSyncExternalStore(deviceVoices.subscribe, deviceVoices.get, deviceVoices.get);
  const onlineOn = useSyncExternalStore(onlineVoices.subscribe, onlineVoices.get, onlineVoices.get);
  const voices = usableVoices(voiceList.voices, onlineOn);
  const hasOnlineVoices = voiceList.voices.some((v) => !v.localService);
  const voice = chooseVoice(voices, voiceSettings, dialect);
  const speakWith = useRef({ voice, rate: voiceSettings.rate });
  speakWith.current = { voice, rate: voiceSettings.rate };
  const reader = useRef<ReadAloud | null>(null);
  const follower = useRef(new Follower());
  const finishedTimer = useRef<number | undefined>(undefined);

  const text = useRef("");
  const version = useRef(0);
  const dirty = useRef(false);
  const pendingRevised = useRef(0);
  const revisionEpoch = useRef(0);
  const draftGeneration = useRef(crypto.randomUUID());
  const revisionToken = useRef<string | undefined>(undefined);
  const replacementBase = useRef<string | undefined>(undefined);
  const editSerial = useRef(0);
  const inFlight = useRef(false);
  const saveAgain = useRef(false);
  const draftStorageFailed = useRef(false);
  const blocked = useRef(false); // true while a conflict waits for a decision
  const timer = useRef<number | undefined>(undefined);
  const wordCountTimer = useRef<number | undefined>(undefined);
  const wordCount = useRef<EditorWordCount | null>(null);
  const alive = useRef(true);
  const applyingRemote = useRef(false); // set while text saved elsewhere is put on screen
  const refreshing = useRef(false);

  // [[links]]: the extension reads the latest entries and click handler from
  // refs, so it's built once and the editor never has to be recreated.
  const linkHost = useRef({ entries, onOpenLink });
  linkHost.current = { entries, onOpenLink };
  const view = useRef<EditorView | null>(null);
  const noteHost = useRef({
    notes,
    add: (_fromPlayer?: boolean) => {},
    open: (_id: string) => {},
    changed: (_text: string) => {},
  });
  noteHost.current = {
    notes,
    add: (fromPlayer = false) => {
      onOpenNotes();
      setDraftOpen(false);
      setSelectedNote(null);
      setNoteAnchor(null);
      setNoteSelectionError(null);
      const editor = view.current;
      // While listening, a note goes on the sentence being read: reading pauses there.
      const sentence = editor && noteTarget(editor.state.selection.main, readingRange(editor.state), fromPlayer);
      if (editor && sentence) {
        reader.current?.pause();
        editor.dispatch({ selection: EditorSelection.range(sentence.from, sentence.to) });
      }
      const selection = editor?.state.selection.main;
      if (!editor || !selection || selection.empty) {
        setNoteSelectionError("Select a passage in the chapter, then choose Add note.");
      } else if (selection.to - selection.from > 2000) {
        setNoteSelectionError("Select a passage of 2,000 characters or fewer.");
      } else if (offline) {
        setNoteSelectionError("Notes need a connection. Reconnect and try again.");
      } else {
        setNoteAnchor(makeAnchor(editor.state.doc.toString(), selection.from, selection.to));
      }
    },
    open: (id) => {
      onOpenNotes();
      setDraftOpen(false);
      setNoteSelectionError(null);
      setNoteAnchor(null);
      setSelectedNote(id);
    },
    changed: setNoteText,
  };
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
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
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
  const readerHost: ReaderHost = {
    text: () => view.current?.state.doc.toString() ?? "",
    show: (sentence) => {
      const v = view.current;
      if (!v) return;
      v.dispatch({ effects: readAloudShown.of(sentence && { from: sentence.from, to: sentence.to }) });
      if (sentence) setFollowPaused(!follower.current.show(v, sentence));
    },
    changed: (state, error) => {
      window.clearTimeout(finishedTimer.current);
      setReaderState(state);
      setReaderError(error);
      if (state !== "speaking" && state !== "paused") setFollowPaused(false);
      if (state === "finished") {
        finishedTimer.current = window.setTimeout(
          () => setReaderState((current) => (current === "finished" ? "idle" : current)),
          FINISHED_SHOWN,
        );
      }
    },
  };
  const startReading = () => {
    const v = view.current;
    if (!v || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    // Never fall back to the browser's default voice: it may be an online one.
    const chosen = voiceFor(onlineVoices.get());
    if (!chosen) {
      reader.current?.stop();
      setReaderError(NO_LOCAL_VOICE);
      return;
    }
    setReaderError(null);
    speakWith.current = { voice: chosen, rate: voiceSettings.rate };
    reader.current ??= new ReadAloud(readerHost, window.speechSynthesis as unknown as Synth, () => speakWith.current);
    follower.current.attach(v);
    const selection = v.state.selection.main;
    if (selection.empty) reader.current.start(selection.head);
    else reader.current.start(selection.from, selection.to);
  };
  const voiceFor = (online: boolean) => chooseVoice(usableVoices(voiceList.voices, online), voiceSettings, dialect);
  const changeOnline = (on: boolean) => {
    onlineVoices.set(on);
    if (on && readerError === NO_LOCAL_VOICE && readerState === "idle") startReading();
  };
  // Turning online voices off while one is reading, with no voice on the device to go on with.
  useEffect(() => {
    if (voice || (readerState !== "speaking" && readerState !== "paused")) return;
    reader.current?.stop();
    setReaderError(NO_LOCAL_VOICE);
  }, [voice, readerState]);
  const startReadingRef = useRef(startReading);
  startReadingRef.current = startReading;
  const changeVoice = (update: Partial<VoiceSettings>) => {
    setVoiceSettings((current) => {
      const next = { ...current, ...update, rate: clampRate(update.rate ?? current.rate) };
      saveVoiceSettings(next);
      return next;
    });
  };
  useEffect(() => () => {
    reader.current?.stop();
    follower.current.destroy();
    window.clearTimeout(finishedTimer.current);
  }, []);
  // How the text is shown: styled markdown, link marks and note markers, or (writing on a
  // phone) the plain characters. One set of extension objects, so switching keeps their state.
  const presentationSlot = useRef(new Compartment());
  const [presentationParts] = useState(() => {
    const notes = noteExtensions({
      notes: () => noteHost.current.notes,
      add: () => noteHost.current.add(),
      open: (id) => noteHost.current.open(id),
      changed: (content) => noteHost.current.changed(content),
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
    readingField,
    // Reading keeps its place while the writer types.
    EditorView.updateListener.of((update) => { if (update.docChanged) reader.current?.map(update.changes); }),
    ...proseBehaviour,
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
  ]);
  useEffect(() => {
    view.current?.dispatch({ effects: notesChanged.of(notes) });
  }, [notes]);
  useEffect(() => {
    if (offline) { setNotesLoading(false); return; }
    let active = true;
    const current = noteLoad.current.start();
    setNotesLoading(true);
    setNotesError(null);
    void Promise.all([api.notes(chapterId, false), api.notes(chapterId, true)]).then(
      ([open, resolved]) => { if (active && current()) setNotes([...open, ...resolved]); },
      (error) => { if (active && current()) setNotesError(isNetworkError(error) ? "Notes need a connection. Reconnect and try again." : describeError(error)); },
    ).finally(() => { if (active && current()) setNotesLoading(false); });
    return () => { active = false; };
  }, [chapterId, offline, notesOpen]);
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
    if (plainText) setDraftOpen(false); // nothing beside or over the text while writing on a phone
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

  useEffect(() => {
    if (!controls) return;
    controls.current = {
      text: () => text.current,
      saveForMilestone: async () => {
        await waitForChapterActivity(chapterId);
        await saveRef.current();
        await waitForChapterActivity(chapterId);
        if (dirty.current || blocked.current || inFlight.current) {
          throw new Error("Open this chapter and resolve its save before trying again.");
        }
      },
      restore: (content) => restore(content),
      reveal: (quote) => {
        const v = view.current;
        const at = v && locate(v.state.doc.toString(), quote);
        if (!v || !at) return false;
        v.dispatch({
          selection: EditorSelection.range(at[0], at[1]),
          effects: EditorView.scrollIntoView(at[0], { y: "center" }),
        });
        if (!readOnlyRef.current) v.focus();
        return true;
      },
      revealScene: (index) => {
        const v = view.current;
        if (!v) return false;
        const passage = splitScenes(v.state.doc.toString())[index];
        if (!passage) return false;
        v.dispatch({
          selection: EditorSelection.cursor(passage.start),
          effects: EditorView.scrollIntoView(passage.start, { y: "center" }),
        });
        if (!readOnlyRef.current) v.focus();
        return true;
      },
      place: () => {
        const sel = view.current?.state.selection.main;
        return sel ? { anchor: sel.anchor, head: sel.head } : null;
      },
      returnTo: (place) => {
        const v = view.current;
        if (!v) return false;
        const end = v.state.doc.length;
        const anchor = Math.min(place.anchor, end);
        const head = Math.min(place.head, end);
        v.dispatch({
          selection: EditorSelection.range(anchor, head),
          effects: EditorView.scrollIntoView(head, { y: "center" }),
        });
        if (!readOnlyRef.current) v.focus();
        return true;
      },
      addNote: () => noteHost.current.add(),
      readAloud: () => startReadingRef.current(),
      toggleReadAloud: () => {
        const r = reader.current;
        if (r?.state === "speaking") r.pause();
        else if (r?.state === "paused") r.resume();
        else startReadingRef.current();
      },
    };
    return () => {
      controls.current = null;
    };
  }, [controls]);
  // Set when the next save replaces text the writer may want back.
  const keepCopy = useRef<"restore" | "conflict" | undefined>(undefined);

  // Keep the latest callbacks without re-running effects.
  const cb = useRef({ onWords, onSaved, onStatus });
  cb.current = { onWords, onSaved, onStatus };
  const flushWordCount = () => {
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = undefined;
    cb.current.onWords(chapterId, wordCount.current?.count() ?? countWords(text.current), false);
  };
  const scheduleWordCount = () => {
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = window.setTimeout(() => {
      wordCountTimer.current = undefined;
      cb.current.onWords(chapterId, wordCount.current?.count() ?? countWords(text.current), false);
    }, WORD_COUNT_DELAY);
  };
  const status = (s: SaveState, detail?: string) => {
    if (alive.current) {
      cb.current.onStatus(s, detail);
      refreshDraftReview((n) => n + 1);
    }
  };

  const saveRef = useRef<() => Promise<void>>(async () => {});
  const schedule = useCallback((ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void saveRef.current(), ms);
  }, []);

  const persistDraft = (content: string, baseVersion: number) => {
    void drafts.write(chapterId, content, baseVersion, pendingRevised.current, keepCopy.current, draftGeneration.current, replacementBase.current, revisionToken.current).then(
      () => {
        draftStorageFailed.current = false;
      },
      (error) => {
        draftStorageFailed.current = true;
        if (error instanceof DraftOwnershipError) {
          blocked.current = true;
          status("error", `${error.message} Keep this page open to protect your unsaved writing.`);
          return;
        }
        status(
          "error",
          "This draft isn't saved on this device. Keep this page open while Lantern retries the server save.",
        );
        void saveRef.current();
      },
    );
  };

  saveRef.current = async () => {
    if (!dirty.current || blocked.current) return;
    if (inFlight.current) {
      saveAgain.current = true;
      return;
    }
    inFlight.current = true;
    await waitForChapterActivity(chapterId);
    if (blocked.current) {
      inFlight.current = false;
      return;
    }
    status("saving");
    const replaced = !!keepCopy.current;
    const content = replaced ? (replacementBase.current ?? text.current) : text.current;
    const sentRevised = replaced ? 0 : pendingRevised.current;
    const sentSerial = editSerial.current;
    const sentEpoch = revisionEpoch.current;
    const sentReason = keepCopy.current;
    const sentGeneration = draftGeneration.current;
    const sentToken = revisionToken.current;
    const baseVersion = version.current;
    try {
      const res = await api.saveChapter(chapterId, content, baseVersion, { snapshot: sentReason, revised: sentRevised, keepalive: !alive.current });
      if (revisionEpoch.current === sentEpoch) {
        keepCopy.current = undefined;
        replacementBase.current = undefined;
      }
      version.current = res.version;
      if (revisionEpoch.current === sentEpoch) pendingRevised.current = Math.max(0, pendingRevised.current - sentRevised);
      draftStorageFailed.current = false;
      cb.current.onSaved(chapterId, res, replaced);
      void rememberSaved(chapterId, content, res);
      if (revisionEpoch.current === sentEpoch) void drafts.acknowledge({ chapterId, content, baseVersion, revised: sentRevised, savedAt: 0, generation: sentGeneration, revisionToken: sentToken }, res.version);
      if (editSerial.current === sentSerial && revisionEpoch.current === sentEpoch && keepCopy.current === undefined &&
        text.current === content && pendingRevised.current === 0) {
        dirty.current = false;
        status("saved");
      } else {
        persistDraft(text.current, version.current);
        saveAgain.current = true;
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        blocked.current = true;
        status("conflict");
        try {
          const server = await api.getChapter(chapterId);
          if (alive.current) setConflict(server);
        } catch {
          blocked.current = false;
          status("offline");
          schedule(RETRY_DELAY);
        }
      } else if (e instanceof ApiError && e.status === 423) {
        saveAgain.current = false;
        status(draftStorageFailed.current ? "error" : "saving",
          draftStorageFailed.current ? "This draft isn't saved on this device. Keep this page open while Lantern retries." : undefined);
        schedule(moveRetryDelay(e));
      } else if (e instanceof ApiError && e.status === 401) {
        if (draftStorageFailed.current) {
          status("error", `This draft isn't saved on this device. ${describeError(e)}`);
        } else {
          status("signedout");
        }
      } else if (e instanceof ApiError && e.status < 500) {
        status(
          "error",
          draftStorageFailed.current
            ? `This draft isn't saved on this device. ${describeError(e)}`
            : describeError(e),
        );
      } else {
        status(
          draftStorageFailed.current ? "error" : "offline",
          draftStorageFailed.current
            ? `This draft isn't saved on this device. ${describeError(e)}`
            : undefined,
        );
        schedule(RETRY_DELAY);
      }
    } finally {
      inFlight.current = false;
      if (saveAgain.current && !blocked.current) {
        saveAgain.current = false;
        if (alive.current) schedule(400);
        else void saveRef.current();
      }
    }
  };

  // Load the chapter, recovering any unsaved local draft. Offline, the copy on
  // this device stands in for the server's.
  useEffect(() => {
    alive.current = true;
    openEditors.add(chapterId);
    let cancelled = false;
    status("loading");

    void (async () => {
      let draft: Awaited<ReturnType<typeof drafts.read>>;
      try {
        await waitForChapterActivity(chapterId);
        if (cancelled) return;
        draft = await drafts.read(chapterId);
        if (draft) {
          if (!await drafts.adopt(draft, draftGeneration.current)) {
            if (!cancelled) {
              setLoadError("This draft changed in another tab. Close that tab, then reload this chapter.");
              status("error", "This draft changed in another tab.");
            }
            return;
          }
          draft = { ...draft, generation: draftGeneration.current };
        }
      } catch {
        if (!cancelled) {
          setLoadError("Lantern couldn't read local drafts on this device. Enable site storage and reload to protect unsaved writing.");
          status("error", "Local draft storage is unavailable.");
        }
        return;
      }
      let ch: ChapterWithContent;
      let offline: boolean;
      try {
        ({ data: ch, offline } = await loadChapter(chapterId, knownVersion));
      } catch (e) {
        if (cancelled) return;
        if (draft && isNetworkError(e)) {
          // Offline with nothing cached but a draft: write on from the draft.
          version.current = draft.baseVersion;
          text.current = draft.content;
          wordCount.current = null;
          pendingRevised.current = draft.revised ?? 0;
          keepCopy.current = draft.snapshot;
          replacementBase.current = draft.replacementBase;
          revisionToken.current = draft.revisionToken;
          dirty.current = true;
          refreshDraftReview((n) => n + 1);
          setInitialDoc(draft.content);
          cb.current.onWords(chapterId, countWords(draft.content), true);
          status("offline");
          schedule(RETRY_DELAY);
        } else {
          setLoadError(describeError(e));
          status("error", describeError(e));
        }
        return;
      }
      if (cancelled) return;

      if (!offline && ch.version > knownVersion) {
        cb.current.onSaved(chapterId, {
          version: ch.version, word_count: ch.word_count, updated_at: ch.updated_at,
        }, true);
      }
      version.current = ch.version;
      let content = ch.content;
      if (draft && (draft.content !== ch.content || (draft.revised ?? 0) > 0 || draft.snapshot)) {
        content = draft.content;
        pendingRevised.current = draft.revised ?? 0;
        keepCopy.current = draft.snapshot;
        replacementBase.current = draft.replacementBase;
        revisionToken.current = draft.revisionToken;
        dirty.current = true;
        // Saved elsewhere since this draft was written. Offline we can't be
        // sure, so keep writing; the server will flag it on the next save.
        if (draft.baseVersion !== ch.version && !offline) {
          blocked.current = true;
          setConflict(ch);
        } else {
          version.current = draft.baseVersion;
        }
      } else if (draft) {
        void drafts.clearOwned(chapterId, draftGeneration.current);
      }
      text.current = content;
      wordCount.current = null;
      setInitialDoc(content);
      cb.current.onWords(chapterId, countWords(ch.content), true);
      if (content !== ch.content) cb.current.onWords(chapterId, countWords(content), false);
      if (blocked.current) status("conflict");
      else if (offline) {
        status("offline");
        if (dirty.current) schedule(RETRY_DELAY);
      } else if (dirty.current) {
        status("editing");
        schedule(300);
      } else status("saved");
    })();

    const warn = (ev: BeforeUnloadEvent) => {
      if (dirty.current) ev.preventDefault();
    };
    window.addEventListener("beforeunload", warn);

    return () => {
      cancelled = true;
      alive.current = false;
      openEditors.delete(chapterId);
      window.clearTimeout(timer.current);
      if (wordCountTimer.current !== undefined) flushWordCount();
      window.removeEventListener("beforeunload", warn);
      // Best-effort flush when switching chapters; the local draft covers failure.
      if (dirty.current && !blocked.current && !inFlight.current) void saveRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, schedule]);

  // The AI draft of this chapter, if the connector has made one. It sits
  // beside the chapter and never changes the text on screen by itself.
  const refreshDraft = async () => {
    try {
      const d = await api.claudeDraft(chapterId);
      if (!alive.current) return;
      setClaudeDraft((old) => (old?.version === d?.version && old?.updated_at === d?.updated_at && old?.base_text === d?.base_text ? old : d));
      if (!d) setDraftOpen(false);
    } catch {
      // Offline or signed out: the next check tries again.
    }
  };

  // Pick up changes saved elsewhere, such as on another device, while nothing
  // on this screen is unsaved. With unsaved writing the next save meets the
  // newer version and asks which to keep, as before.
  const loaded = initialDoc !== null;
  useEffect(() => {
    if (!loaded) return;
    void refreshDraft();
    const quiet = () => !dirty.current && !inFlight.current && !blocked.current;
    const applyRemote = (server: ChapterWithContent) => {
      version.current = server.version;
      if (server.content !== text.current) {
        const v = view.current;
        if (v && v.state.doc.toString() === text.current) {
          // Replace only what changed, so the cursor and scroll stay put;
          // undo takes the change back out like any other edit.
          applyingRemote.current = true;
          try {
            v.dispatch({ changes: minimalChange(text.current, server.content) });
          } finally {
            applyingRemote.current = false;
          }
        } else {
          setInitialDoc(server.content);
          setEditorKey((k) => k + 1);
        }
        text.current = server.content;
        wordCount.current = null;
        flushWordCount();
      }
      const info = { version: server.version, word_count: server.word_count, updated_at: server.updated_at };
      cb.current.onSaved(chapterId, info, true);
      void rememberSaved(chapterId, server.content, info);
    };
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      void refreshDraft();
      if (refreshing.current || !quiet()) return;
      refreshing.current = true;
      try {
        await refreshChapter(chapterId, {
          quiet: () => alive.current && quiet(),
          version: () => version.current,
          apply: applyRemote,
          signedOut: () => { if (alive.current) status("signedout"); },
        });
      } finally {
        refreshing.current = false;
      }
    };
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const poll = window.setInterval(onVisible, REFRESH_INTERVAL);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, loaded]);

  const handleChange = useCallback(
    (value: string, update: ViewUpdate) => {
      if (applyingRemote.current) return; // already saved; not the writer's typing
      pendingRevised.current += revisedWords(update.changes, update.startState.doc);
      editSerial.current++;
      text.current = value;
      if (wordCount.current?.doc === update.startState.doc) {
        wordCount.current.update(update.changes, update.state.doc);
      } else {
        wordCount.current = new EditorWordCount(update.state.doc);
      }
      dirty.current = true;
      persistDraft(value, version.current);
      scheduleWordCount();
      if (!blocked.current) {
        cb.current.onStatus("editing");
        schedule(SAVE_DELAY);
      }
    },
    [chapterId, schedule],
  );

  const keepMine = () => {
    if (!conflict) return;
    version.current = conflict.version;
    blocked.current = false;
    dirty.current = true;
    keepCopy.current = "conflict"; // the other device's text goes into history
    replacementBase.current = text.current;
    pendingRevised.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    persistDraft(text.current, version.current);
    setConflict(null);
    void saveRef.current();
  };

  const useTheirs = () => {
    if (!conflict) return;
    const previousGeneration = draftGeneration.current;
    version.current = conflict.version;
    text.current = conflict.content;
    wordCount.current = null;
    dirty.current = false;
    pendingRevised.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    keepCopy.current = undefined;
    replacementBase.current = undefined;
    blocked.current = false;
    void drafts.clearOwned(chapterId, previousGeneration);
    setInitialDoc(conflict.content);
    setEditorKey((k) => k + 1);
    flushWordCount();
    cb.current.onSaved(chapterId, {
      version: conflict.version,
      word_count: conflict.word_count,
      updated_at: conflict.updated_at,
    }, true);
    setConflict(null);
    status("saved");
  };

  // Put an earlier version back. The text it replaces is kept in history, so a
  // restore can itself be undone.
  const restore = async (content: string) => {
    if (blocked.current) return;
    text.current = content;
    wordCount.current = null;
    dirty.current = true;
    pendingRevised.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    keepCopy.current = "restore";
    replacementBase.current = content;
    persistDraft(content, version.current);
    setInitialDoc(content);
    setEditorKey((k) => k + 1);
    flushWordCount();
    onCloseHistory();
    window.clearTimeout(timer.current);
    await saveRef.current();
  };

  useEffect(() => {
    if (historyOpen) setDraftOpen(false);
  }, [historyOpen]);

  useEffect(() => {
    const media = window.matchMedia(SPLIT_MEDIA);
    const onChange = () => setSplitFits(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const openDraft = () => {
    onCloseHistory();
    onCloseNotes();
    setDraftError(null);
    setDraftView("original");
    setDraftOpen(true);
    if (dirty.current) void saveRef.current();
  };

  const draftFailed = (e: unknown, action: string) => {
    if (isNetworkError(e)) setDraftError(`${action} the AI draft needs a connection. Your chapter hasn't changed.`);
    else setDraftError(describeError(e));
    if (e instanceof ApiError && (e.status === 404 || e.data?.code === "draft_changed")) void refreshDraft();
  };

  // Put the AI draft in the chapter. Unsaved writing is saved first, so the
  // server can keep it in History before the draft replaces it.
  const acceptDraft = async (mode: "as-drafted" | "replayed", expectedText: string) => {
    const d = claudeDraft;
    if (!d || blocked.current || draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      window.clearTimeout(timer.current);
      if (dirty.current) await saveRef.current();
      if (dirty.current || inFlight.current || blocked.current) {
        setDraftError("Your latest writing isn't saved yet. Accept the draft once it says Saved.");
        return;
      }
      const before = text.current;
      const beforeSerial = editSerial.current;
      const currentMode = d.base_version === version.current ? "as-drafted" : "replayed";
      if (mode !== currentMode || (mode === "replayed" && replayDraft(before, d.ops).text !== expectedText)) {
        setDraftError("The chapter changed while you were reviewing. Look it over again.");
        return;
      }
      blocked.current = true; // no saves while the chapter is being replaced
      let res: ChapterWithContent;
      try {
        res = await api.acceptClaudeDraft(chapterId, version.current, d.version, mode, expectedText);
      } catch (e) {
        blocked.current = false;
        if (dirty.current) schedule(SAVE_DELAY);
        draftFailed(e, "Accepting");
        return;
      }
      const info = { version: res.version, word_count: res.word_count, updated_at: res.updated_at };
      version.current = res.version;
      cb.current.onSaved(chapterId, info);
      void rememberSaved(chapterId, res.content, info);
      setClaudeDraft(null);
      setDraftOpen(false);
      if (!alive.current) return;
      if (editSerial.current !== beforeSerial) {
        // Typed while the draft went in: ask which to keep, as for another device.
        status("conflict");
        setConflict(res);
        return;
      }
      blocked.current = false;
      text.current = res.content;
      wordCount.current = null;
      dirty.current = false;
      void drafts.clearOwned(chapterId, draftGeneration.current);
      setInitialDoc(res.content);
      setEditorKey((k) => k + 1);
      // AI words aren't this session's writing.
      window.clearTimeout(wordCountTimer.current);
      wordCountTimer.current = undefined;
      const words = countWords(res.content);
      cb.current.onWords(chapterId, words, false, words - countWords(before));
      status("saved");
    } finally {
      if (alive.current) setDraftBusy(false);
    }
  };

  const discardDraft = async () => {
    if (draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      await api.discardClaudeDraft(chapterId);
      if (!alive.current) return;
      setClaudeDraft(null);
      setDraftOpen(false);
    } catch (e) {
      draftFailed(e, "Discarding");
    } finally {
      if (alive.current) setDraftBusy(false);
    }
  };

  const draftShown = draftOpen && claudeDraft !== null && initialDoc !== null;
  const splitView = draftShown && draftSplit && splitFits;
  const draftPanel = draftShown && (
    <ClaudeDraftPanel
      title={title}
      draft={claudeDraft}
      chapterText={text.current}
      chapterChanged={claudeDraft.base_version !== version.current || dirty.current}
      blockedBy={conflict ? "Choose a version in the notice first." : dirty.current || inFlight.current
        ? "Your latest writing must be saved before accepting." : null}
      busy={draftBusy}
      error={draftError}
      onAccept={(mode, expectedText) => void acceptDraft(mode, expectedText)}
      onDiscard={() => void discardDraft()}
      onClose={() => setDraftOpen(false)}
      view={draftView}
      onViewChange={setDraftView}
      split={splitView}
      onSplit={splitFits ? (on) => {
        setDraftSplit(on);
        rememberDraftSplit(on);
      } : undefined}
    />
  );

  if (loadError) {
    return (
      <div className="editor-message" role="alert">
        <p>This chapter didn't open.</p>
        <p className="editor-message-detail">{loadError}</p>
        <button className="btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }

  return (
    <>
    {historyOpen && initialDoc !== null && (
      <HistoryPanel
        source={chapterHistory(chapterId)}
        title={title}
        currentText={() => text.current}
        canRestore={!conflict}
        onRestore={restore}
        onClose={onCloseHistory}
      />
    )}
    {initialDoc !== null && (
      <NotesPanel projectId={projectId} chapterId={chapterId} title={title} open={notesOpen} text={noteText} notes={notes} onNotes={(update) => {
        noteLoad.current.invalidate();
        setNotesLoading(false);
        setNotes(update);
      }}
        offline={offline} loading={notesLoading} loadError={noteSelectionError ?? notesError} anchor={noteAnchor} selected={selectedNote}
        onCancelAdd={() => setNoteAnchor(null)} onSelect={setSelectedNote}
        onReply={(note) => setNoteAnchor({ quote: note.quote, prefix: note.prefix, suffix: note.suffix })}
        onOpenReading={onOpenReading}
        onJump={(note) => {
          const editor = view.current;
          const range = editor && findAnchor(editor.state.doc.toString(), note);
          if (!editor || !range) return;
          editor.dispatch({ selection: EditorSelection.range(range.from, range.to), effects: EditorView.scrollIntoView(range.from, { y: "center" }) });
          if (!readOnlyRef.current) editor.focus();
        }} onClose={onCloseNotes} />
    )}
    {!splitView && draftPanel}
    {/* Always here, so switching to side by side doesn't remount the editor; it lays out as nothing until then. */}
    <div className={`chapter-pane${splitView ? " is-split" : ""}`}>
    <article className={`page${readOnly ? " page-reading" : ""}${plainText ? " page-writing" : ""}`}>
      {conflict && (
        <div className="conflict" role="alert">
          <p>
            <strong>This chapter was saved somewhere else</strong> (on another device, or through an AI connection) while
            you were writing here.
            The other version has {countWords(conflict.content).toLocaleString()} words.
          </p>
          <div className="conflict-actions">
            <button className="btn btn-lamp" onClick={keepMine}>
              Keep what's on this screen
            </button>
            <button className="btn" onClick={useTheirs}>
              Switch to the other version
            </button>
          </div>
        </div>
      )}
      {claudeDraft && !draftOpen && (
        <div className="claude-draft-notice" role="status">
          <p>
            <strong>AI draft</strong> of this chapter is waiting
            ({claudeDraft.word_count.toLocaleString()} words). It isn't part of your chapter until you accept it.
          </p>
          <button className="btn" onClick={openDraft}>
            Review draft
          </button>
        </div>
      )}
      <h1 className="page-title">{title}</h1>
      {initialDoc === null ? (
        <p className="page-loading">Opening chapter…</p>
      ) : (
        <CodeMirror
          key={editorKey}
          value={initialDoc}
          onChange={handleChange}
          extensions={extensions}
          onCreateEditor={(v) => {
            // A new editor (restore, the other version, an accepted draft) ends any reading.
            if (view.current !== v) reader.current?.stop();
            view.current = v;
            setNoteText(v.state.doc.toString());
            v.dispatch({ effects: [
              notesChanged.of(noteHost.current.notes),
              grammarSlot.current.reconfigure(proofing(grammarOnRef.current)),
              readingSlot.current.reconfigure(readingMode(readOnlyRef.current)),
              presentationSlot.current.reconfigure(presentation(plainTextRef.current)),
              sceneSlot.current.reconfigure(labelExtensions()),
              typewriterSlot.current.reconfigure(typewriterExt(typewriterRef.current)),
              dimSlot.current.reconfigure(dimExt(dimmingRef.current)),
            ] });
          }}
          basicSetup={basicSetup}
          theme="none"
          placeholder="Begin here."
        />
      )}
    </article>
    {splitView && draftPanel}
    </div>
    {(readerState !== "idle" || readerError) && (
      <ReadAloudPlayer
        state={readerState}
        error={readerError}
        followPaused={followPaused}
        voices={voices}
        voice={voice}
        rate={voiceSettings.rate}
        online={onlineOn}
        hasOnline={hasOnlineVoices}
        onBack={() => reader.current?.back()}
        onPause={() => reader.current?.pause()}
        onResume={() => reader.current?.resume()}
        onForward={() => reader.current?.forward()}
        onStop={() => {
          reader.current?.stop();
          setReaderError(null);
        }}
        onFollow={() => {
          const v = view.current;
          const current = reader.current?.current;
          if (v && current) follower.current.show(v, current, true);
          setFollowPaused(false);
        }}
        onAddNote={() => noteHost.current.add(true)}
        onLeave={() => {
          const v = view.current;
          if (v && !readOnlyRef.current) v.focus();
          else (document.activeElement as HTMLElement | null)?.blur();
        }}
        onVoice={(voiceURI) => changeVoice({ voiceURI })}
        onRate={(rate) => changeVoice({ rate })}
        onOnline={changeOnline}
      />
    )}
    </>
  );
}
