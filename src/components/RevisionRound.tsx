import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_ROUND_NAME_CHARS, MAX_ROUND_NOTE_CHARS } from "../../shared/revisionRounds";
import type { ChapterMeta } from "../../shared/types";
import type { PendingRound } from "../revisionRounds";
import type { RevisionRounds } from "./useRevisionRounds";

interface Props {
  rounds: RevisionRounds;
  chapters: ChapterMeta[];
  /** A chapter's length now, unsaved writing included. */
  wordsFor: (chapter: ChapterMeta) => number;
  offline: boolean;
  onOpenChapter: (chapterId: string) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How a chapter's length has changed, or that it's new. `before` is undefined for a chapter the milestone doesn't have. */
function lengthChange(before: number | undefined, now: number): string {
  if (before === undefined) return `New, ${now.toLocaleString()} ${now === 1 ? "word" : "words"}`;
  const change = now - before;
  if (!change) return "Same length";
  const size = Math.abs(change);
  return `${change > 0 ? "+" : "−"}${size.toLocaleString()} ${size === 1 ? "word" : "words"}`;
}

/** The open revision round above the items in **Revision pass**, or the way to start one. */
export function RevisionRound(props: Props) {
  const { rounds, offline } = props;
  const [notice, setNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  /** Starting and finishing take away the button that was used, so the keyboard goes to what replaced it. */
  const moveFocus = useRef(false);
  const openId = rounds.open?.id;
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (headingRef.current ?? startRef.current)?.focus();
  }, [openId]);

  return (
    <>
      {notice && <p className="round-notice" role="status">{notice}</p>}
      {rounds.error && !offline && <p className="history-note history-error" role="alert">Your rounds didn't load. {rounds.error}</p>}
      {rounds.open
        ? <OpenRound key={openId} {...props} headingRef={headingRef} onFinish={async () => {
            setNotice(null);
            moveFocus.current = true;
            try { await rounds.finish(); } catch (e) { moveFocus.current = false; throw e; }
          }} />
        : rounds.rounds && !offline && (
          <StartRound startRef={startRef} onStart={async (name, note, pending) => {
            setNotice(null);
            moveFocus.current = true;
            try {
              if (await rounds.begin(name, note, pending)) setNotice("This round was already open, so a new one wasn't started. Finish it first.");
            } catch (e) { moveFocus.current = false; throw e; }
          }} />
        )}
    </>
  );
}

function StartRound({ startRef, onStart }: {
  startRef: React.RefObject<HTMLButtonElement | null>;
  onStart: (name: string, note: string, pending: { current: PendingRound | null }) => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingRound | null>(null);
  const hint = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onStart(name.trim(), note.trim(), pending);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  if (!asking) {
    return (
      <p className="round-invite">
        Going through the book with one thing in mind?{" "}
        <button ref={startRef} className="btn btn-quiet" onClick={() => setAsking(true)}>Start a round</button>
      </p>
    );
  }
  return (
    <form className="round round-form" aria-label="Start a round" onSubmit={(e) => void submit(e)}>
      <label>Aim
        <input required autoFocus maxLength={MAX_ROUND_NAME_CHARS} placeholder="Dialogue only" value={name} disabled={busy}
          aria-describedby={hint} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>Note (optional)
        <textarea rows={2} maxLength={MAX_ROUND_NOTE_CHARS} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
      </label>
      <p className="round-hint" id={hint}>This saves a milestone first, so you can see what the round changes.</p>
      {error && <p className="history-note history-error" role="alert">{error}</p>}
      <div className="round-actions">
        <button className="btn btn-lamp" disabled={busy || !name.trim()}>{busy ? "Starting…" : "Start the round"}</button>
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => {
          setAsking(false);
          requestAnimationFrame(() => startRef.current?.focus());
        }}>Cancel</button>
      </div>
    </form>
  );
}

function OpenRound({ rounds, chapters, wordsFor, offline, onOpenChapter, headingRef, onFinish }: Props & {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onFinish: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = useId();
  const round = rounds.open!;
  const done = rounds.done!;
  const next = chapters.find((chapter) => !done.has(chapter.id));
  const left = chapters.length - done.size;

  const run = async (work: () => Promise<void>) => {
    setError(null);
    try { await work(); } catch (e) { setError(message(e)); }
  };
  const finish = () => {
    if (left && !confirm(`${left === 1 ? "1 chapter isn't" : `${left.toLocaleString()} chapters aren't`} ticked. Finish anyway?`)) return;
    setBusy(true);
    void run(onFinish).finally(() => setBusy(false));
  };

  return (
    <section className="round" aria-labelledby={title}>
      <h3 id={title} ref={headingRef} tabIndex={-1}><span className="round-kicker">Round </span>{round.name}</h3>
      {round.note && <p className="round-note">{round.note}</p>}
      <p className="round-progress" role="status">
        {done.size.toLocaleString()} of {chapters.length.toLocaleString()} {chapters.length === 1 ? "chapter" : "chapters"} done
      </p>
      <div className="round-actions">
        {next && <button className="btn" onClick={() => onOpenChapter(next.id)}>Next chapter</button>}
        <button className="btn btn-quiet" disabled={busy || offline} title={offline ? "Finishing a round needs a connection" : undefined} onClick={finish}>
          {busy ? "Finishing…" : "Finish"}
        </button>
      </div>
      {error && <p className="history-note history-error" role="alert">{error}</p>}
      <ol className="round-chapters" aria-label="Chapters in this round">
        {chapters.map((chapter) => (
          <li key={chapter.id}>
            <label className="round-tick" title={offline ? "Ticking a chapter needs a connection" : undefined}>
              <input type="checkbox" checked={done.has(chapter.id)} disabled={busy || offline} aria-label={`${chapter.title}: done in this round`}
                onChange={(e) => void run(() => rounds.tick(chapter.id, e.target.checked))} />
            </label>
            <button className="btn btn-quiet" onClick={() => onOpenChapter(chapter.id)}>{chapter.title}</button>
            {rounds.start && <span className="round-change">{lengthChange(rounds.start.words[chapter.id], wordsFor(chapter))}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
