import { memo, useEffect, useMemo, useRef, useState } from "react";
import { MAX_CUT_NOTE_CHARS } from "../../shared/cuts";
import type { Cut } from "../../shared/types";
import { useFound } from "./useFound";

interface Actions {
  setNote: (id: string, note: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  putBack: (id: string) => Promise<void>;
}

interface Props {
  cuts: Cut[] | null;
  loading: boolean;
  error: string | null;
  offline: boolean;
  /** Why nothing can be put back now, or null when it can. */
  blocked: string | null;
  /** What a search found: the words to look for, and the cut that was opened. */
  find?: { term: string; id: string };
  /** Put a passage in the open chapter. False if it can't go in. */
  onInsert: (body: string) => boolean;
  actions: Actions;
  /** `returnFocus` when the focus was in the panel and needs somewhere to go. */
  onClose: (returnFocus: boolean) => void;
}

const PREVIEW_LINES = 4;
const PREVIEW_CHARS = 280;

/** The first lines of a cut, or all of it when it's short. */
export function preview(body: string): string {
  const lines = body.split("\n", PREVIEW_LINES).join("\n").slice(0, PREVIEW_CHARS);
  // Don't end on half of a character stored as a pair.
  return lines.length < body.length ? lines.replace(/[\uD800-\uDBFF]$/, "").trimEnd() : body;
}

/** The cuts whose text, note or chapter title has `query` in it. */
export function findCuts(cuts: readonly Cut[], query: string): Cut[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [...cuts];
  return cuts.filter((c) => [c.body, c.note, c.chapter_title].some((text) => text.toLowerCase().includes(wanted)));
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The novel's **Cuts** beside the page: passages set aside, to read, copy, put back or delete. */
export const CutsPanel = memo(function CutsPanel({ cuts, loading, error, offline, blocked, find, onInsert, actions, onClose }: Props) {
  const [query, setQuery] = useState(find?.term ?? "");
  const panel = useRef<HTMLElement>(null);
  const close = useRef(() => {});
  close.current = () => onClose(document.activeElement === document.body || !!panel.current?.contains(document.activeElement));

  // Opened from a menu that has closed, so the keyboard starts here.
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const found = useMemo(() => findCuts(cuts ?? [], query), [cuts, query]);
  const aside = found.filter((c) => !c.put_back_at);
  const back = found.filter((c) => c.put_back_at);
  const list = (items: Cut[]) => (
    <ul className="cuts-list">
      {items.map((cut) => (
        <CutItem key={cut.id} cut={cut} found={cut.id === find?.id} offline={offline} blocked={blocked} onInsert={onInsert} actions={actions}
          onDeleted={() => panel.current?.focus({ preventScroll: true })} />
      ))}
    </ul>
  );

  return (
    <aside ref={panel} className="history cuts" aria-label="Cuts" tabIndex={-1}>
      <header className="history-head">
        <h2 className="history-title">Cuts</h2>
        <span className="desk-spacer" />
        <button className="icon-btn" aria-label="Close cuts" title="Close (Esc)" onClick={() => close.current()}>×</button>
      </header>
      <div className="history-body">
        {offline && <p className="history-note">Cuts need a connection. Reconnect to load or change them.</p>}
        {error && !offline && <p className="history-note history-error" role="alert">{error}</p>}
        {loading && !cuts && <p className="history-note">Opening cuts…</p>}
        {cuts && !cuts.length && (
          <p className="history-note">
            Nothing set aside yet. Select a passage and choose <strong>Set aside</strong> to take it out of the
            chapter and keep it here.
          </p>
        )}
        {cuts && cuts.length > 0 && (
          <>
            <label className="cuts-find">Find in cuts
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            {blocked && !offline && <p className="history-note">{blocked}</p>}
            {!found.length && <p className="history-note">No cut has “{query.trim()}” in its text, note or chapter title.</p>}
            {aside.length > 0 && list(aside)}
            {back.length > 0 && (
              <details className="cuts-back" open={query.trim() !== ""}>
                <summary>Put back ({back.length.toLocaleString()})</summary>
                {list(back)}
              </details>
            )}
          </>
        )}
      </div>
    </aside>
  );
});

interface ItemProps extends Pick<Props, "offline" | "blocked" | "onInsert" | "actions"> {
  cut: Cut;
  /** Opened from a search, so all of it shows. */
  found: boolean;
  onDeleted: () => void;
}

function CutItem({ cut, found, offline, blocked, onInsert, actions, onDeleted }: ItemProps) {
  const [all, setAll] = useState(found);
  const item = useFound<HTMLLIElement>(found);
  const [note, setNote] = useState(cut.note);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  const start = preview(cut.body);
  const from = `cut from ${cut.chapter_title}`;

  // A note saved here or elsewhere, unless the writer has typed more since.
  const savedNote = useRef(cut.note);
  useEffect(() => {
    const before = savedNote.current;
    savedNote.current = cut.note;
    setNote((now) => (now === before ? cut.note : now));
  }, [cut.note]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  /** One change at a time, so a second press can't put the passage in twice. */
  const run = async (action: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const saveNote = () => {
    if (note === cut.note || offline) return;
    setError(null);
    // Not through run(): leaving the note for a button here must not make that button's press count for nothing.
    actions.setNote(cut.id, note).catch((e: Error) => setError(e.message));
  };
  const copy = () => {
    setError(null);
    Promise.resolve().then(() => navigator.clipboard.writeText(cut.body)).then(
      () => setCopied(true),
      () => { setAll(true); setError("The browser didn't allow copying. Select the text here and copy it."); },
    );
  };
  const insert = () => void run(async () => {
    if (!onInsert(cut.body)) throw new Error("The chapter isn't ready for changes. Wait until it's open for writing and try again.");
    await actions.putBack(cut.id);
  });
  const remove = () => {
    if (!confirm("Delete this cut for good? It can't be brought back from Lantern.")) return;
    void run(async () => {
      await actions.remove(cut.id);
      onDeleted();
    });
  };

  return (
    <li className={`cut${found ? " is-found" : ""}`} ref={item} tabIndex={found ? -1 : undefined}>
      <p className="history-meta">
        {cut.chapter_title} · {day(cut.created_at)} · {cut.word_count.toLocaleString()} {cut.word_count === 1 ? "word" : "words"}
        {cut.put_back_at && <> · Put back {day(cut.put_back_at)}</>}
      </p>
      <p className="cut-text">{all ? cut.body : start}{!all && start !== cut.body && "…"}</p>
      {start !== cut.body && (
        <button className="btn btn-quiet cut-all" aria-expanded={all} aria-label={`${all ? "Show less" : "Show all"} of the ${from}`} onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </button>
      )}
      <input
        className="cut-note"
        aria-label={`Note on the ${from}`}
        placeholder="Add a note"
        value={note}
        maxLength={MAX_CUT_NOTE_CHARS}
        readOnly={offline}
        onChange={(e) => setNote(e.target.value)}
        onBlur={saveNote}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) saveNote();
          if (e.key !== "Escape" || note === cut.note) return;
          e.stopPropagation(); // back to the saved note; Escape again closes the panel
          setNote(cut.note);
        }}
      />
      {error && <p className="history-note history-error" role="alert">{error}</p>}
      <div className="margin-note-actions">
        <button className="btn btn-quiet" disabled={offline || busy || blocked !== null} title={blocked ?? "Insert it at the caret, or after the selection"} onClick={insert}>
          Put back here
        </button>
        <button className="btn btn-quiet" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
        <button className="btn btn-quiet" disabled={offline || busy} onClick={remove}>Delete</button>
      </div>
    </li>
  );
}
