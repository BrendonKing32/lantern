import { useCallback, useEffect, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { api, ApiError, describeError } from "../api";
import { DraftOwnershipError, drafts } from "../local";
import { isNetworkError, loadChapter, moveRetryDelay, openEditors, rememberSaved } from "../sync";
import { HistoryPanel } from "./HistoryPanel";
import { ClaudeDraftPanel } from "./ClaudeDraftPanel";
import { basicSetup, proseExtensions } from "../editorSetup";
import { entriesChanged, wikilinks } from "../wikilinkEditor";
import { grammar, recheckGrammar } from "../grammar";
import { onGrammarListsChange } from "../grammarLists";
import { countWords } from "../../shared/wordcount";
import { replayDraft } from "../../shared/draftReplay";
import { splitScenes } from "../../shared/scenes";
import { sceneBreakKeymap, sceneLabels } from "../sceneLabels";
import { minimalChange } from "../minimalChange";
import { findAnchor, makeAnchor, type TextAnchor } from "../../shared/anchors";
import { noteDecorations, notesChanged } from "../noteDecorations";
import { NoteLoadGate } from "../noteLoad";
import { NotesPanel } from "./NotesPanel";
import { revisedWords } from "../revisedWords";
import { waitForChapterActivity } from "../chapterActivity";
import { paragraphDimming, typewriterScrolling } from "../focusMode";
import { ReadAloud, type ReaderState, type VoiceSettings } from "../readAloud";
import { chooseVoice, clampRate, localVoices, readVoiceSettings, saveVoiceSettings } from "../readAloudSettings";
import { readAloudDecorations, readAloudShown } from "../readAloudEditor";
import { ReadAloudPlayer } from "./ReadAloudPlayer";
import type { BibleEntry, ChapterWithContent, Dialect, MarginNote, SaveResult, SceneMeta } from "../../shared/types";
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
  /** Story guide entries, for [[links]]. */
  entries: BibleEntry[];
  onOpenLink: (name: string) => void;
  scenes: SceneMeta[] | null;
  sceneBaseline: string | null;
  sceneLabelsOn: boolean;
  onOpenScene: (scene: SceneMeta) => void;
  /** Check grammar and spelling with Harper (otherwise the browser's spellcheck is used). */
  grammarOn: boolean;
  /** The English the novel is written in. */
  dialect: Dialect;
  /** The novel the chapter belongs to, whose grammar dictionary applies. */
  projectId: string;
  readOnly: boolean;
  /** Keep the line being written at the middle of the screen (focus mode). */
  typewriter?: boolean;
  /** Dim every paragraph but the one being written (focus mode). */
  dimming?: boolean;
  onReadAloudAvailability: (available: boolean, supported: boolean) => void;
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
  readAloud?: {
    start: () => void;
    startFromCaret: () => void;
    pause: () => void;
    resume: () => void;
    back: () => void;
    forward: () => void;
    stop: () => void;
    state: () => ReaderState;
    available: () => boolean;
  };
}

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
  scenes,
  sceneBaseline,
  sceneLabelsOn,
  onOpenScene,
  grammarOn,
  dialect,
  projectId,
  readOnly,
  typewriter = false,
  dimming = false,
  onReadAloudAvailability,
  controls,
}: Props) {
  const [initialDoc, setInitialDoc] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [conflict, setConflict] = useState<ChapterWithContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [claudeDraft, setClaudeDraft] = useState<ClaudeDraft | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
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
  const [readError, setReadError] = useState<string | null>(null);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [playerFinished, setPlayerFinished] = useState(false);
  const [followPaused, setFollowPaused] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceSettings, setVoiceSettings] = useState(readVoiceSettings);
  const [speechAvailable, setSpeechAvailable] = useState(false);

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
  const alive = useRef(true);
  const applyingRemote = useRef(false); // set while text saved elsewhere is put on screen
  const refreshing = useRef(false);

  // [[links]]: the extension reads the latest entries and click handler from
  // refs, so it's built once and the editor never has to be recreated.
  const linkHost = useRef({ entries, onOpenLink });
  linkHost.current = { entries, onOpenLink };
  const view = useRef<EditorView | null>(null);
  const readAloudRef = useRef<ReadAloud | null>(null);
  const voiceSettingsRef = useRef(voiceSettings);
  voiceSettingsRef.current = voiceSettings;
  const dialectRef = useRef(dialect);
  dialectRef.current = dialect;
  const availabilityCallback = useRef(onReadAloudAvailability);
  availabilityCallback.current = onReadAloudAvailability;
  const speechAvailableRef = useRef(speechAvailable);
  speechAvailableRef.current = speechAvailable;
  const manualScrollAt = useRef(0);
  const playerTimer = useRef<number | undefined>(undefined);
  const noteHost = useRef({
    notes,
    add: () => {},
    open: (_id: string) => {},
    changed: (_text: string) => {},
  });
  noteHost.current = {
    notes,
    add: () => {
      onOpenNotes();
      setDraftOpen(false);
      setSelectedNote(null);
      setNoteAnchor(null);
      setNoteSelectionError(null);
      const editor = view.current;
      let selection = editor?.state.selection.main;
      const reader = readAloudRef.current;
      const current = reader?.current;
      if (reader?.state === "speaking") reader.pause();
      if (editor && selection?.empty && current && reader?.state !== "idle") {
        editor.dispatch({
          selection: EditorSelection.range(current.from, current.to),
          effects: EditorView.scrollIntoView(current.from, { y: "center" }),
        });
        selection = editor.state.selection.main;
      }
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
  const sceneHost = useRef({ scenes, sceneBaseline, title, onOpenScene });
  sceneHost.current = { scenes, sceneBaseline, title, onOpenScene };
  const sceneSlot = useRef(new Compartment());
  const labelExtensions = () =>
    sceneLabelsOn && sceneHost.current.scenes && sceneHost.current.sceneBaseline !== null
      ? sceneLabels({
          snapshot: () => ({
            baselineText: sceneHost.current.sceneBaseline!,
            chapterTitle: sceneHost.current.title,
            cards: (sceneHost.current.scenes ?? []).filter((scene) => scene.chapter_id === chapterId),
          }),
          open: (scene) => sceneHost.current.onOpenScene(scene),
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
  const dimExt = (on: boolean) => (on ? paragraphDimming(() => readAloudRef.current?.current ?? null) : []);
  const [extensions] = useState(() => [
    ...proseExtensions,
    wikilinks({ entries: () => linkHost.current.entries, open: (n) => linkHost.current.onOpenLink(n) }),
    sceneBreakKeymap,
    noteDecorations({
      notes: () => noteHost.current.notes,
      add: () => noteHost.current.add(),
      open: (id) => noteHost.current.open(id),
      changed: (content) => noteHost.current.changed(content),
    }),
    readAloudDecorations({
      map: (changes) => readAloudRef.current?.map(changes),
      manualScroll: () => { manualScrollAt.current = Date.now(); },
    }),
    sceneSlot.current.of([]),
    grammarSlot.current.of(proofing(grammarOnRef.current)),
    readingSlot.current.of(readingMode(readOnlyRef.current)),
    typewriterSlot.current.of(typewriterExt(typewriterRef.current)),
    dimSlot.current.of(dimExt(dimmingRef.current)),
  ]);
  const voicesRef = useRef(voices);
  voicesRef.current = voices;

  useEffect(() => {
    const supported = typeof window !== "undefined" && "speechSynthesis" in window
      && typeof SpeechSynthesisUtterance !== "undefined";
    if (!supported || initialDoc === null || !view.current) {
      setSpeechAvailable(false);
      availabilityCallback.current(false, supported);
      return;
    }

    const synth = window.speechSynthesis;
    let active = true;
    let emptyTimer: number | undefined;
    const updateVoices = () => {
      if (!active) return;
      const current = localVoices(synth);
      voicesRef.current = current;
      setVoices(current);
      setSpeechAvailable(current.length > 0);
      availabilityCallback.current(current.length > 0, true);
      if (current.length) window.clearTimeout(emptyTimer);
    };
    updateVoices();
    emptyTimer = window.setTimeout(() => {
      if (voicesRef.current.length === 0) {
        setSpeechAvailable(false);
        availabilityCallback.current(false, true);
      }
    }, 2000);
    synth.addEventListener("voiceschanged", updateVoices);

    let instance: ReadAloud;
    instance = new ReadAloud({
      text: () => view.current?.state.doc.toString() ?? text.current,
      show: (sentence) => {
        if (readAloudRef.current !== instance) return;
        view.current?.dispatch({ effects: readAloudShown.of(sentence) });
      },
      changed: (state, error, finished) => {
        if (readAloudRef.current !== instance) return;
        setReaderState(state);
        setReadError(error ?? null);
        if (state === "speaking") {
          window.clearTimeout(playerTimer.current);
          playerTimer.current = undefined;
          setPlayerOpen(true);
          setPlayerFinished(false);
          const sentence = instance.current;
          const editor = view.current;
          if (sentence && editor) {
            const fromCoords = editor.coordsAtPos(sentence.from);
            const toCoords = editor.coordsAtPos(sentence.to);
            const rect = editor.scrollDOM.getBoundingClientRect();
            if (fromCoords && toCoords && (fromCoords.top < rect.top || toCoords.bottom > rect.bottom)) {
              if (Date.now() - manualScrollAt.current < 5000) {
                setFollowPaused(true);
              } else {
                setFollowPaused(false);
                editor.dispatch({ effects: EditorView.scrollIntoView(sentence.from, { y: "center" }) });
              }
            }
          }
        } else if (error) {
          window.clearTimeout(playerTimer.current);
          playerTimer.current = undefined;
          setPlayerOpen(true);
          setPlayerFinished(false);
        } else if (finished) {
          setPlayerOpen(true);
          setPlayerFinished(true);
          window.clearTimeout(playerTimer.current);
          playerTimer.current = window.setTimeout(() => {
            setPlayerOpen(false);
            setPlayerFinished(false);
          }, 3000);
        } else if (state === "idle") {
          window.clearTimeout(playerTimer.current);
          playerTimer.current = undefined;
          setPlayerOpen(false);
          setPlayerFinished(false);
          setFollowPaused(false);
        }
      },
    }, synth, () => {
      const chosen = chooseVoice(voicesRef.current, voiceSettingsRef.current, dialectRef.current);
      return {
        ...voiceSettingsRef.current,
        voiceURI: chosen?.voiceURI ?? null,
      };
    });
    readAloudRef.current = instance;
    return () => {
      active = false;
      synth.removeEventListener("voiceschanged", updateVoices);
      window.clearTimeout(emptyTimer);
      window.clearTimeout(playerTimer.current);
      playerTimer.current = undefined;
      readAloudRef.current = null;
      instance.stop();
      setReaderState("idle");
      setReadError(null);
      setPlayerOpen(false);
      setPlayerFinished(false);
      setFollowPaused(false);
    };
  }, [chapterId, editorKey, initialDoc !== null]);

  const updateVoiceSettings = (settings: VoiceSettings) => {
    const next = { ...settings, rate: clampRate(settings.rate) };
    voiceSettingsRef.current = next;
    setVoiceSettings(next);
    saveVoiceSettings(next);
  };
  const scrollToReading = () => {
    const sentence = readAloudRef.current?.current;
    const editor = view.current;
    if (!sentence || !editor) return;
    manualScrollAt.current = 0;
    setFollowPaused(false);
    editor.dispatch({ effects: EditorView.scrollIntoView(sentence.from, { y: "center" }) });
  };
  const addNoteOnReading = () => {
    const sentence = readAloudRef.current?.current;
    const editor = view.current;
    if (!sentence || !editor) return;
    readAloudRef.current?.pause();
    editor.dispatch({
      selection: EditorSelection.range(sentence.from, sentence.to),
      effects: EditorView.scrollIntoView(sentence.from, { y: "center" }),
    });
    noteHost.current.add();
  };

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
    if (readOnly) {
      if (editor.hasFocus) editor.contentDOM.blur();
    } else {
      editor.focus();
    }
  }, [readOnly]);
  useEffect(() => {
    if (!view.current) return;
    view.current.dispatch({ effects: entriesChanged.of(null) });
    recheckGrammar(view.current); // story guide names aren't misspellings
  }, [entries]);
  useEffect(() => {
    view.current?.dispatch({ effects: sceneSlot.current.reconfigure(labelExtensions()) });
  }, [scenes, sceneBaseline, sceneLabelsOn, title]);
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
      readAloud: {
        start: () => {
          const editor = view.current;
          if (!editor || !speechAvailableRef.current) return;
          const selection = editor.state.selection.main;
          readAloudRef.current?.start(selection.empty ? selection.head : selection.from, selection.empty ? undefined : selection.to);
        },
        startFromCaret: () => {
          const editor = view.current;
          if (!editor || !speechAvailableRef.current) return;
          readAloudRef.current?.start(editor.state.selection.main.head);
        },
        pause: () => readAloudRef.current?.pause(),
        resume: () => readAloudRef.current?.resume(),
        back: () => readAloudRef.current?.back(),
        forward: () => readAloudRef.current?.forward(),
        stop: () => readAloudRef.current?.stop(),
        state: () => readAloudRef.current?.state ?? "idle",
        available: () => speechAvailableRef.current,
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
    cb.current.onWords(chapterId, countWords(text.current), false);
  };
  const scheduleWordCount = () => {
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = window.setTimeout(() => {
      wordCountTimer.current = undefined;
      cb.current.onWords(chapterId, countWords(text.current), false);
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
        ({ data: ch, offline } = await loadChapter(chapterId));
      } catch (e) {
        if (cancelled) return;
        if (draft && isNetworkError(e)) {
          // Offline with nothing cached but a draft: write on from the draft.
          version.current = draft.baseVersion;
          text.current = draft.content;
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
      setClaudeDraft((old) => (old?.version === d?.version && old?.updated_at === d?.updated_at ? old : d));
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
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      void refreshDraft();
      if (refreshing.current || !quiet()) return;
      refreshing.current = true;
      try {
        const server = await api.getChapter(chapterId);
        if (!alive.current || !quiet() || server.version <= version.current) return;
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
          flushWordCount();
        }
        const info = { version: server.version, word_count: server.word_count, updated_at: server.updated_at };
        cb.current.onSaved(chapterId, info, true);
        void rememberSaved(chapterId, server.content, info);
      } catch {
        // Offline or signed out: the next check tries again.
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

  const openDraft = () => {
    onCloseHistory();
    onCloseNotes();
    setDraftError(null);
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
        chapterId={chapterId}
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
    {draftOpen && claudeDraft && initialDoc !== null && (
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
      />
    )}
    <article className={`page${readOnly ? " page-reading" : ""}`}>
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
            view.current = v;
            setNoteText(v.state.doc.toString());
            v.dispatch({ effects: [
              notesChanged.of(noteHost.current.notes),
              grammarSlot.current.reconfigure(proofing(grammarOnRef.current)),
              readingSlot.current.reconfigure(readingMode(readOnlyRef.current)),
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
    {playerOpen && (
      <ReadAloudPlayer
        state={readerState}
        error={readError}
        finished={playerFinished}
        followPaused={followPaused}
        voices={voices}
        settings={voiceSettings}
        selectedVoiceURI={chooseVoice(voices, voiceSettings, dialect)?.voiceURI ?? null}
        onBack={() => readAloudRef.current?.back()}
        onPause={() => readAloudRef.current?.pause()}
        onResume={() => readAloudRef.current?.resume()}
        onForward={() => readAloudRef.current?.forward()}
        onStop={() => readAloudRef.current?.stop()}
        onFollow={scrollToReading}
        onSettings={updateVoiceSettings}
        onAddNote={addNoteOnReading}
        editor={() => view.current?.focus()}
      />
    )}
    </>
  );
}
