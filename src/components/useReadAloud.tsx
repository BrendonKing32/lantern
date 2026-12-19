import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { ReadAloud, type ReaderHost, type ReaderState, type Synth } from "../readAloud";
import { Follower, readAloudShown, readingField } from "../readAloudEditor";
import {
  NO_LOCAL_VOICE, chooseVoice, clampRate, deviceVoices, onlineVoices, readVoiceSettings, saveVoiceSettings, usableVoices,
  type VoiceSettings,
} from "../readAloudSettings";
import { ReadAloudPlayer } from "./ReadAloudPlayer";
import type { Dialect } from "../../shared/types";

/** How long "Finished" stays in the player before it closes. */
const FINISHED_SHOWN = 3000;

interface Options {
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
  /** The reading highlight and the change mapping that keeps reading in place while the writer types. Built once. */
  extensions: Extension[];
  /** The player, while reading or showing an error. */
  player: ReactNode;
}

/**
 * Read aloud for the chapter editor: the reader, its voice and speed, the
 * player, and the editor parts that highlight and follow the sentence read.
 * Its effects run in this order: the voice store subscriptions, stopping when no
 * voice is left, and the unmount cleanup.
 */
export function useReadAloud({ view, dialect, readOnly, onAddNote }: Options): ReadAloudParts {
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
    extensions: [
      readingField,
      // Reading keeps its place while the writer types.
      EditorView.updateListener.of((update) => { if (update.docChanged) reader.current?.map(update.changes); }),
    ],
  }));

  const player = (readerState !== "idle" || readerError) && (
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
