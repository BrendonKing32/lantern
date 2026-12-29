import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import { EditorSelection, type StateEffect } from "@codemirror/state";
import { api, describeError } from "../api";
import { isNetworkError } from "../sync";
import { findAnchor, makeAnchor, type TextAnchor } from "../../shared/anchors";
import { notesChanged } from "../noteDecorations";
import { NoteLoadGate } from "../noteLoad";
import { noteTarget, readingRange } from "../readAloudEditor";
import type { ReadAloud } from "../readAloud";
import { NotesPanel } from "./NotesPanel";
import type { NoteMarkerHost } from "./useEditorConfig";
import type { MarginNote } from "../../shared/types";

interface Options {
  /** The chapter's editor, set by `ChapterEditor` when CodeMirror makes it. */
  view: RefObject<EditorView | null>;
  chapterId: string;
  projectId: string;
  title: string;
  offline: boolean;
  notesOpen: boolean;
  /** The note a search result opened. */
  foundNote?: string;
  onOpenNotes: () => void;
  onCloseNotes: () => void;
  onOpenReading: (shareId: string) => void;
  /** The reader, once started: a note added while listening pauses it on the sentence being read. */
  reader: RefObject<ReadAloud | null>;
  /** The latest reading-mode setting: when on, jumping to a note doesn't focus the text. */
  readOnly: RefObject<boolean>;
  /** Close the AI draft review: adding or opening a note does. */
  closeDraft: () => void;
}

interface NoteHost {
  notes: MarginNote[];
  /** Start a note on the selection, or on the sentence being read when `fromPlayer`. */
  add: (fromPlayer?: boolean) => void;
  open: (id: string) => void;
  changed: (text: string) => void;
}

export interface ChapterNotesParts {
  /** The latest notes and note actions. Read through the ref so callers built once stay current. */
  host: RefObject<NoteHost>;
  /** What the note markers show and what choosing one does, for the editor's configuration. */
  markers: NoteMarkerHost;
  /** Call when a new editor is made: the panel's copy of the text, and the effect that shows the notes in it. */
  forNewEditor: (v: EditorView) => StateEffect<readonly MarginNote[]>;
  /** The **Notes** panel, once the chapter has opened. */
  panel: ReactNode;
}

/**
 * Margin notes for the chapter editor: loading them, showing them in the
 * editor, adding and opening a note, and the **Notes** panel.
 * Its effects run in this order: notes to the editor, then note loading.
 */
export function useChapterNotes({
  view, chapterId, projectId, title, offline, notesOpen, foundNote, onOpenNotes, onCloseNotes, onOpenReading, reader, readOnly, closeDraft,
}: Options): ChapterNotesParts {
  const [notes, setNotes] = useState<MarginNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteSelectionError, setNoteSelectionError] = useState<string | null>(null);
  const [noteAnchor, setNoteAnchor] = useState<TextAnchor | null>(null);
  const [selectedNote, setSelectedNote] = useState<string | null>(foundNote ?? null);
  const [noteText, setNoteText] = useState("");
  const noteLoad = useRef(new NoteLoadGate());

  const noteHost = useRef<NoteHost>({
    notes,
    add: (_fromPlayer?: boolean) => {},
    open: (_id: string) => {},
    changed: (_text: string) => {},
  });
  noteHost.current = {
    notes,
    add: (fromPlayer = false) => {
      onOpenNotes();
      closeDraft();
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
      closeDraft();
      setNoteSelectionError(null);
      setNoteAnchor(null);
      setSelectedNote(id);
    },
    changed: setNoteText,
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

  const panel = (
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
        if (!readOnly.current) editor.focus();
      }} onClose={onCloseNotes} />
  );

  return {
    host: noteHost,
    markers: {
      notes: () => noteHost.current.notes,
      add: () => noteHost.current.add(),
      open: (id) => noteHost.current.open(id),
      changed: (content) => noteHost.current.changed(content),
    },
    forNewEditor: (v) => {
      setNoteText(v.state.doc.toString());
      return notesChanged.of(noteHost.current.notes);
    },
    panel,
  };
}
