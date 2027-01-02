import { useEffect, useRef, useState } from "react";
import { MAX_NEXT_NOTE_CHARS } from "../../shared/nextNote";
import type { NextNote } from "../../shared/types";
import { api, describeError } from "../api";
import { cache } from "../local";
import { keepNote, keptNote, newerNote, NOTE_NEEDS_CONNECTION, type NoteDraft } from "../nextNote";
import { isNetworkError } from "../sync";

interface Options {
  projectId: string;
  /** The note that came with the novel. */
  loaded: NextNote | null | undefined;
  /** The chapter open in Write. */
  chapterId: string | undefined;
  disconnected: boolean;
  /** Show a passing message. */
  say: (message: string) => void;
  /** The box closed, so the focus needs somewhere to go. */
  onClosed: () => void;
}

/** The novel's note for next time: the strip that shows it, and the box it's written in. */
export function useNextNote({ projectId, loaded, chapterId, disconnected, say, onClosed }: Options) {
  // What this page last did or learned wins over the novel's details, which may have been read before it.
  const [known, setKnown] = useState<NextNote | null>();
  const note = (known === undefined ? loaded : known) ?? null;
  const [hidden, setHiddenState] = useState(() => keptNote(projectId).hidden);
  const [draft, setDraftState] = useState(() => keptNote(projectId).draft);
  /** The note just marked done, for Undo. */
  const [done, setDone] = useState<NextNote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const setHidden = (value: boolean) => { keepNote(projectId, { hidden: value }); setHiddenState(value); };
  const setDraft = (value: NoteDraft | null) => { keepNote(projectId, { draft: value }); setDraftState(value); };
  const learn = (value: NextNote | null) => {
    setKnown(value);
    void cache.setNextNote(projectId, value);
  };

  // The box keeps its text while the page is open; closing the page would lose it.
  const unsaved = draft !== null && draft.text.trim() !== (note?.body ?? "");
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  /** Send a change, one at a time. `changed` gets the note as another device left it. */
  const send = async (work: () => Promise<void>, changed: (newer: NextNote | null) => void) => {
    if (working.current) return;
    if (disconnected) return setProblem(NOTE_NEEDS_CONNECTION);
    working.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      const newer = newerNote(e);
      if (newer !== undefined) {
        learn(newer);
        changed(newer);
      } else {
        setProblem(isNetworkError(e) ? NOTE_NEEDS_CONNECTION : describeError(e));
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const open = (chapter: string | undefined) => {
    setProblem(null);
    if (draft) return box.current?.focus();
    setDraft({ text: note?.body ?? "", was: note?.updated_at ?? null, chapterId: chapter });
  };
  const close = () => {
    // A save can finish after the writer has gone back to the page, which keeps the focus.
    const focused = document.activeElement;
    if (!focused || focused === document.body || box.current?.form?.contains(focused)) onClosed();
    setDraft(null);
    setProblem(null);
  };

  return {
    note, done, hidden, draft, problem, busy, box,
    /** From **Tools**: the note is about where the writer is now. */
    write: () => open(chapterId),
    /** From the strip: a correction keeps the chapter the note was written in. */
    edit: () => (disconnected ? setProblem(NOTE_NEEDS_CONNECTION) : open(undefined)),
    change: (text: string) => draft && setDraft({ ...draft, text }),
    cancel: close,
    save: () => {
      const body = draft?.text.trim();
      if (!draft || !body || body.length > MAX_NEXT_NOTE_CHARS) return;
      void send(async () => {
        learn(await api.saveNextNote(projectId, { body, chapterId: draft.chapterId, was: draft.was }));
        setDone(null);
        setHidden(true); // the writer knows what it says
        close();
        say("Saved for next time.");
      }, (newer) => {
        // Typing goes on while a save is on its way, so keep what's in the box now.
        const text = box.current?.value ?? draft.text;
        setDraft({ ...draft, text, was: newer?.updated_at ?? null, newer });
      });
    },
    markDone: () => note && void send(async () => {
      await api.deleteNextNote(projectId, note.updated_at);
      learn(null);
      setDone(note);
    }, () => setProblem("This note was changed on another device.")),
    undo: () => done && void send(async () => {
      learn(await api.saveNextNote(projectId, {
        body: done.body, chapterId: done.chapter_id ?? undefined, was: null, leftAt: done.updated_at,
      }));
      setDone(null);
    }, (newer) => {
      setDone(null);
      setDraft({ text: done.body, chapterId: done.chapter_id ?? undefined, was: newer?.updated_at ?? null, newer });
    }),
    hide: () => {
      setProblem(null);
      setDone(null);
      setHidden(true);
    },
  };
}
