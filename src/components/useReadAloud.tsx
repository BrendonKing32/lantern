import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import { Transaction, type Extension } from "@codemirror/state";
import { ReadAloud, type ReaderHost, type ReaderState, type Synth } from "../readAloud";
import { Follower, readAloudShown, readingField } from "../readAloudEditor";
import {
  NO_LOCAL_VOICE, carryOn, chooseVoice, clampRate, deviceVoices, onlineVoices, readVoiceSettings, saveVoiceSettings, usableVoices,
  type VoiceSettings,
} from "../readAloudSettings";
import { CHANGE_WAIT, NEXT_NOT_OPENED } from "../readOn";
import { ReadAloudPlayer } from "./ReadAloudPlayer";
import type { ReadOn } from "./useReadOn";
import type { Dialect } from "../../shared/types";

/** How long "Finished" stays in the player before it closes. */
const FINISHED_SHOWN = 3000;

/** The chapter reading goes on to: opening now, or waiting for **Next chapter**. */
interface Ahead {
  title: string;
  /** Set when reading waits for the writer. */
  waiting?: { chapterId: string };
}

interface Options {
  chapterId: string;
  title: string;
  /** The novel page, which holds the wish to go on while the next chapter opens. */
  readOn: ReadOn;
  /** The chapter's editor, set by `ChapterEditor` when CodeMirror makes it. */
  view: RefObject<EditorView | null>;
  dialect: Dialect;
  /** The latest reading-mode setting: when on, leaving the player doesn't focus the text. */
  readOnly: RefObject<boolean>;
  /** The player's **Add note**: pause and open a note on the sentence being read. */
  onAddNote: () => void;
}

export interface ReadAloudParts {
  /** The reader, once started. Notes pause it and read its range. */
  reader: RefObject<ReadAloud | null>;
  /** Read from the caret, or just the selection. Always calls the latest render's version. */
  start: () => void;
  /** Pause, resume, or start reading. */
  toggle: () => void;
  /** Call before `view` is set to a newly made editor: a new editor ends any reading. */
  stopForNewEditor: (v: EditorView) => void;
  /** Call once a new editor is set up: reads on if the last chapter's reading led here. */
  carryOnHere: () => void;
  /** Call when the chapter couldn't be opened. */
  notOpened: () => void;
  /** The reading highlight and the change mapping that keeps reading in place while the writer types. Built once. */
  extensions: Extension[];
  /** The player, while reading or showing an error. */
  player: ReactNode;
}

/**
 * Read aloud for the chapter editor: the reader, its voice and speed, the
 * player, and the editor parts that highlight and follow the sentence read.
 * Its effects run in this order: the voice store subscriptions, stopping when no
 * voice is left, the unmount cleanup, and focus in a player that carries on from another chapter.
 */
export function useReadAloud({ chapterId, title, readOn, view, dialect, readOnly, onAddNote }: Options): ReadAloudParts {
  const [readerState, setReaderState] = useState<ReaderState>("idle");
  const [readerError, setReaderError] = useState<string | null>(null);
  const [followPaused, setFollowPaused] = useState(false);
  // The wish to go on that opened this chapter, if one did: it says which voice and speed.
  const [arriving] = useState(() => (readOn.wish.current?.chapterId === chapterId ? readOn.wish.current : null));
  const [ahead, setAhead] = useState<Ahead | null>(arriving && { title });
  const [bookFinished, setBookFinished] = useState(false);
  /** Reading a selection, which ends where the selection does. */
  const [selectionOnly, setSelectionOnly] = useState(false);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(
    () => (arriving ? { voiceURI: arriving.voice, rate: arriving.rate } : readVoiceSettings()),
  );
  const carryingOn = useSyncExternalStore(carryOn.subscribe, carryOn.get, carryOn.get);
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
  const changeTimer = useRef<number | undefined>(undefined);
  const turn = useRef(0); // goes up whenever the reader's state changes, so a late answer is dropped
  const playerRef = useRef<HTMLDivElement>(null);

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
      turn.current++;
      setAhead(null);
      setBookFinished(false);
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
    ended: () => void endedRef.current(),
  };
  /** Open the next chapter and go on there. */
  const goOn = (next: { chapterId: string; title: string }) => {
    setAhead({ title: next.title });
    readOn.open({
      chapterId: next.chapterId, voice: voiceSettings.voiceURI, rate: voiceSettings.rate,
      focus: playerRef.current?.contains(document.activeElement) ?? false,
    });
    // This editor goes as the next chapter opens. Still here: the page refused, and reading ends.
    window.clearTimeout(changeTimer.current);
    changeTimer.current = window.setTimeout(dropWish, CHANGE_WAIT);
  };
  const dropWish = () => {
    window.clearTimeout(changeTimer.current);
    readOn.wish.current = null;
    setAhead(null);
  };
  const ended = async () => {
    if (!carryOn.get()) return;
    const now = turn.current;
    const next = await readOn.next(chapterId);
    if (now !== turn.current) return;
    if (!next) return setBookFinished(true);
    if (readOn.busy()) setAhead({ title: next.title, waiting: { chapterId: next.id } });
    else goOn({ chapterId: next.id, title: next.title });
  };
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const startReading = () => {
    const v = view.current;
    if (!v) return;
    const selection = v.state.selection.main;
    setSelectionOnly(!selection.empty);
    begin((r) => (selection.empty ? r.start(selection.head) : r.start(selection.from, selection.to)));
  };
  const begin = (read: (reader: ReadAloud) => void) => {
    dropWish();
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
    read(reader.current);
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
  const carryOnHere = () => {
    if (readOn.wish.current?.chapterId !== chapterId) return;
    begin((r) => r.open(title));
  };
  const notOpened = () => {
    if (readOn.wish.current?.chapterId !== chapterId) return;
    dropWish();
    setReaderError(NEXT_NOT_OPENED);
  };
  const latest = useRef({ carryOnHere, notOpened, typed: readOn.typed });
  latest.current = { carryOnHere, notOpened, typed: readOn.typed };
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
    window.clearTimeout(changeTimer.current);
    turn.current++;
  }, []);
  useEffect(() => { if (arriving?.focus) playerRef.current?.focus(); }, [arriving]);

  const [fixed] = useState(() => ({
    start: () => startReadingRef.current(),
    toggle: () => {
      const r = reader.current;
      if (r?.state === "speaking") r.pause();
      else if (r?.state === "paused") r.resume();
      else startReadingRef.current();
    },
    stopForNewEditor: (v: EditorView) => {
      if (view.current !== v) reader.current?.stop();
    },
    carryOnHere: () => latest.current.carryOnHere(),
    notOpened: () => latest.current.notOpened(),
    extensions: [
      readingField,
      // Reading keeps its place while the writer types.
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        reader.current?.map(update.changes);
        // Text put in from elsewhere, such as another device's save, has no user event.
        if (update.transactions.some((t) => t.docChanged && t.annotation(Transaction.userEvent))) latest.current.typed();
      }),
    ],
  }));

  const place = readOn.place(chapterId);
  const reading = readerState === "speaking" || readerState === "paused";
  const player = (readerState !== "idle" || readerError || ahead) && (
    <ReadAloudPlayer
      ref={playerRef}
      state={readerState}
      error={readerState === "paused" ? null : readerError}
      status={
        ahead ? `Next: ${ahead.title}`
        : bookFinished ? "Finished the book."
        : readerState === "paused" && readerError ? `Paused. ${readerError}`
        : null
      }
      place={carryingOn && !selectionOnly && reading ? `Chapter ${place.number} of ${place.total}` : null}
      onNext={ahead?.waiting ? () => goOn({ chapterId: ahead.waiting!.chapterId, title: ahead.title }) : null}
      carryOn={carryingOn}
      onCarryOn={carryOn.set}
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
        dropWish();
        reader.current?.stop();
        setReaderError(null);
      }}
      onFollow={() => {
        const v = view.current;
        const current = reader.current?.current;
        if (v && current) follower.current.show(v, current, true);
        setFollowPaused(false);
      }}
      onAddNote={onAddNote}
      onLeave={() => {
        const v = view.current;
        if (v && !readOnly.current) v.focus();
        else (document.activeElement as HTMLElement | null)?.blur();
      }}
      onVoice={(voiceURI) => changeVoice({ voiceURI })}
      onRate={(rate) => changeVoice({ rate })}
      onOnline={changeOnline}
    />
  );

  return { reader, ...fixed, player };
}
