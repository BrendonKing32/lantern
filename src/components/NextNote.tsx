import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MAX_NEXT_NOTE_CHARS } from "../../shared/nextNote";
import type { ChapterMeta } from "../../shared/types";
import { leftAgo } from "../nextNote";
import type { useNextNote } from "./useNextNote";

type State = ReturnType<typeof useNextNote>;

interface Props {
  next: State;
  chapters: ChapterMeta[];
  /** The chapter open in Write. */
  selectedId: string | undefined;
  phone: boolean;
  onOpenChapter: (id: string) => void;
}

/** The note for next time: the strip above the page, or the box under the desk bar while it's being written. */
export function NextNote({ next, chapters, selectedId, phone, onOpenChapter }: Props) {
  if (next.draft) return <NoteBox next={next} draft={next.draft} />;
  if (next.hidden) return null;
  if (next.note) return <NoteStrip next={next} note={next.note} chapters={chapters} selectedId={selectedId} phone={phone} onOpenChapter={onOpenChapter} />;
  return next.done && <DoneStrip next={next} />;
}

function DoneStrip({ next }: { next: State }) {
  const undo = useRef<HTMLButtonElement>(null);
  // Done went with the note, so the keyboard continues from here.
  useEffect(() => {
    if (document.activeElement === document.body) undo.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="next-note" aria-label="Note for next time">
      <p className="next-note-text" role="status">You marked the note done.</p>
      {next.problem && <p className="next-note-problem" role="alert">{next.problem}</p>}
      <div className="next-note-actions">
        <button ref={undo} className="btn" disabled={next.busy} onClick={next.undo}>Undo</button>
        <button className="btn btn-quiet" onClick={next.hide}>Hide</button>
      </div>
    </section>
  );
}

function NoteStrip({ next, note, chapters, selectedId, phone, onOpenChapter }: Props & { note: NonNullable<State["note"]> }) {
  const text = useRef<HTMLParagraphElement>(null);
  const textId = useId();
  const [all, setAll] = useState(false);
  const [cutOff, setCutOff] = useState(false);
  // Only what doesn't fit in the strip on a phone goes behind More.
  useLayoutEffect(() => {
    const el = text.current;
    if (!phone || all || !el) return;
    const measure = () => setCutOff(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(el);
    return () => watching.disconnect();
  }, [phone, all, note.body]);
  // A chapter that's been deleted isn't in the list, so it isn't mentioned.
  const chapter = note.chapter_id === selectedId ? undefined : chapters.find((c) => c.id === note.chapter_id);
  return (
    <section className="next-note" aria-label="Note for next time">
      <p ref={text} id={textId} className={`next-note-text${phone && !all ? " is-short" : ""}`}>
        <span className="next-note-when">Last time you left a note, {leftAgo(note.updated_at)}:</span>{" "}
        {note.body}
      </p>
      {next.problem && <p className="next-note-problem" role="alert">{next.problem}</p>}
      <div className="next-note-actions">
        {phone && (cutOff || all) && (
          <button className="btn btn-quiet" aria-expanded={all} aria-controls={textId} onClick={() => setAll(!all)}>{all ? "Less" : "More"}</button>
        )}
        {chapter && <button className="btn btn-quiet next-note-chapter" onClick={() => onOpenChapter(chapter.id)}>Go to {chapter.title}</button>}
        <button className="btn" disabled={next.busy} onClick={next.markDone}>Done</button>
        <button className="btn btn-quiet" disabled={next.busy} onClick={next.edit}>Edit</button>
        <button className="btn btn-quiet" onClick={next.hide}>Hide</button>
      </div>
    </section>
  );
}

function NoteBox({ next, draft }: { next: State; draft: NonNullable<State["draft"]> }) {
  const { box } = next;
  const labelId = useId();
  useEffect(() => {
    const el = box.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [box]);
  const length = draft.text.trim().length;
  const over = length > MAX_NEXT_NOTE_CHARS;
  return (
    <form
      className="next-note-box"
      aria-labelledby={labelId}
      onSubmit={(e) => { e.preventDefault(); next.save(); }}
    >
      <label id={labelId} htmlFor={`${labelId}-text`}>Note for next time</label>
      <textarea
        ref={box}
        id={`${labelId}-text`}
        rows={2}
        value={draft.text}
        placeholder="What comes next?"
        onChange={(e) => next.change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          next.save();
        }}
      />
      {draft.newer !== undefined && (
        <div className="next-note-newer" role="alert">
          {draft.newer ? (
            <>
              <p>This note was changed on another device. It now says:</p>
              <blockquote>{draft.newer.body}</blockquote>
              <p>Save to replace it with yours, or Cancel to keep it.</p>
            </>
          ) : <p>This note was marked done on another device. Save to leave yours.</p>}
        </div>
      )}
      {next.problem && <p className="next-note-problem" role="alert">{next.problem}</p>}
      <div className="next-note-actions">
        {length > MAX_NEXT_NOTE_CHARS - 50 && (
          <span className={`next-note-count${over ? " is-over" : ""}`} role={over ? "alert" : undefined}>
            {length} of {MAX_NEXT_NOTE_CHARS} characters{over ? ". Shorten it to save." : ""}
          </span>
        )}
        <button type="button" className="btn btn-quiet" onClick={next.cancel}>Cancel</button>
        <button className="btn btn-lamp" disabled={next.busy || !length || over}>Save</button>
      </div>
    </form>
  );
}
