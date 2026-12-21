import { useEffect, useRef, useState } from "react";
import type { SeriesBook, SeriesEntry, SeriesEntryMentions as Page } from "../../shared/types";
import { mentionSummary } from "../../shared/mentions";
import { api, ApiError, describeError } from "../api";

// A series entry's **Mentioned in**: the chapters across the series' novels that link to it or
// name it. The Worker counts them from saved chapter text a page at a time, the same way a novel
// entry's list counts, so nothing is downloaded or cached here. It shows on the series guide page
// and, with `current`, under a series entry opened from a novel's Story Guide.

/** Chapters to gather before showing a page; empty pages are followed on without asking. */
const PAGE = 50;

const NEEDS_CONNECTION = "Finding mentions across the series needs a connection.";

type Results = Omit<Page, "next_cursor"> & { next: string | null };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** The novel the list is opened from, when it is shown inside one. */
export interface CurrentNovel {
  projectId: string;
  /** An archived novel's own chapters would be left out, so archived novels start included. */
  archived: boolean;
  /** Opens one of this novel's chapters in Write; a plain address change would keep the guide open. */
  onOpenChapter: (chapterId: string) => void;
}

export function SeriesEntryMentions({ entry, offline, current }: { entry: SeriesEntry; offline: boolean; current?: CurrentNovel }) {
  const [archived, setArchived] = useState(current?.archived ?? false);
  const [results, setResults] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const key = [entry.name, ...entry.aliases].join("\n");

  // Read pages until there are a page's worth of chapters or the series is looked through.
  const gather = async (start: Results | null, archivedOn: boolean): Promise<Results> => {
    let current = start;
    let next = start?.next ?? null;
    let added = 0;
    do {
      const page = await api.seriesEntryMentions(entry.id, { archived: archivedOn, cursor: next ?? undefined });
      added += page.mentions.length;
      const { next_cursor, ...rest } = page;
      current = { ...rest, mentions: [...(current?.mentions ?? []), ...page.mentions], next: next_cursor };
      next = next_cursor;
    } while (next && added < PAGE);
    return current;
  };

  const load = async (more: boolean, archivedOn = archived) => {
    const id = ++run.current;
    if (offline || !navigator.onLine) {
      setResults(null);
      setError(NEEDS_CONNECTION);
      return;
    }
    setBusy(true);
    setError(null);
    if (!more) setResults(null);
    try {
      const found = await gather(more ? results : null, archivedOn);
      if (id === run.current) setResults(found);
    } catch (e) {
      if (id === run.current) setError(e instanceof ApiError ? describeError(e) : NEEDS_CONNECTION);
    } finally {
      if (id === run.current) setBusy(false);
    }
  };

  // The list follows the entry's names as saved, the tick box and the connection.
  useEffect(() => {
    void load(false);
    return () => { run.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id, key, archived, offline]);

  const books = new Map(results?.books.map((b) => [b.id, b]));
  const groups: { book: SeriesBook; mentions: Page["mentions"] }[] = [];
  for (const m of results?.mentions ?? []) {
    const last = groups.at(-1);
    if (last?.book.id === m.project_id) last.mentions.push(m);
    else {
      const book = books.get(m.project_id);
      if (book) groups.push({ book, mentions: [m] });
    }
  }

  return (
    <section className="mentions series-mentions" aria-label="Mentioned in">
      <h3>Mentioned in</h3>
      <label className="search-case">
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} disabled={busy} />
        Include archived novels
      </label>
      <p className="bible-note">Counts saved chapters only.</p>
      {error && <p className="bible-note bible-error" role="alert">{error}</p>}
      {busy && !results && <p className="bible-note">Looking through the series…</p>}
      {results?.hidden.map((h) => {
        const book = books.get(h.project_id);
        // Inside a novel, the entry's card already says which names that novel's entries take over.
        if (!book || h.project_id === current?.projectId) return null;
        return (
          <p className="bible-note" key={h.project_id}>
            In Book {book.book}: <em>{book.title}</em>,{" "}
            {h.names.map((n, i) => (
              <span key={n.name}>
                {i > 0 ? " and " : ""}
                <code>[[{n.name}]]</code> links to that novel's own entry “{n.by}”
              </span>
            ))}
            , so those mentions aren't counted.
          </p>
        );
      })}
      {results && results.mentions.length === 0 && !results.next && (
        <p className="bible-note">
          {results.books.length === 0
            ? results.archived_left_out
              ? "Every novel in this series is archived. Tick Include archived novels to look through them."
              : "This series has no novels yet."
            : `No saved chapter in the series mentions ${entry.name} yet.`}
        </p>
      )}
      {groups.map(({ book, mentions }, g) => (
        <div key={`${book.id}:${g}`} role="group" aria-label={`Book ${book.book}: ${book.title}`}>
          <h4 className="series-mentions-book">
            <span className="series-book-number">Book {book.book}</span> {book.title}
            {book.archived && <span className="series-book-archived"> (archived)</span>}
            {book.id === current?.projectId && <span className="series-book-current"> (this novel)</span>}
          </h4>
          <ul>
            {mentions.map((m) => {
              const label = (
                <>
                  <span className="mention-title">Chapter {m.chapter}: {m.chapter_title}</span>
                  <span className="mention-count">{mentionSummary(m)}</span>
                </>
              );
              return (
                <li key={m.chapter_id}>
                  {current && m.project_id === current.projectId ? (
                    <button className="mention" onClick={() => current.onOpenChapter(m.chapter_id)}>{label}</button>
                  ) : (
                    <a className="mention" href={`#/p/${m.project_id}/${m.chapter_id}`}>{label}</a>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {results && (results.next || results.archived_left_out > 0) && (
        <p className="bible-note">
          {results.next && `Looked through ${results.searched.toLocaleString()} of ${plural(results.chapters, "chapter")}.`}
          {results.next && results.archived_left_out > 0 && " "}
          {results.archived_left_out > 0 && `${plural(results.archived_left_out, "archived novel")} left out.`}
        </p>
      )}
      {results?.next && (
        <button className="btn" onClick={() => void load(true)} disabled={busy}>
          {busy ? "Looking…" : "Show more chapters"}
        </button>
      )}
    </section>
  );
}
