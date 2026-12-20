import { useEffect, useState } from "react";
import type { Series, SeriesBook, SeriesSearchMatch } from "../../shared/types";
import { api, ApiError, describeError } from "../api";
import { chapterFindHash, seriesSearchHash, type SeriesSearchRoute } from "../router";
import { loadSeries } from "../sync";
import { SeriesNav } from "./SeriesNav";

// Search series: literal matches in the saved chapter text of every novel in a series, in book
// and reading order. The Worker reads the chapters a page at a time, so nothing is downloaded
// here but the matches. Opening one goes into its novel with the passage selected.

/** Matches to gather before showing a page; empty pages are followed on without asking. */
const PAGE = 50;

const NEEDS_CONNECTION = "Searching a series needs a connection. Go online and try again.";

interface Results {
  books: SeriesBook[];
  archivedLeftOut: number;
  chapters: number;
  searched: number;
  matches: SeriesSearchMatch[];
  next: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function summary(results: Results): string {
  const novels = plural(results.books.length, "novel");
  if (!results.matches.length && !results.next) return `No matches in the saved chapters of ${novels}.`;
  const found = plural(results.matches.length, "match", "matches");
  return results.next
    ? `${found} so far. Searched ${results.searched.toLocaleString()} of ${plural(results.chapters, "chapter")} in ${novels}.`
    : `${found} in ${novels}.`;
}

export function SeriesSearchView({ seriesId, query = "", matchCase = false, archived = false }: SeriesSearchRoute) {
  const [series, setSeries] = useState<Series | null | undefined>(undefined);
  const [text, setText] = useState(query);
  const [caseOn, setCaseOn] = useState(matchCase);
  const [archivedOn, setArchivedOn] = useState(archived);
  const [results, setResults] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadSeries()
      .then(({ data }) => { if (live) setSeries(data.find((s) => s.id === seriesId) ?? null); })
      .catch(() => { if (live) setSeries(null); });
    return () => { live = false; };
  }, [seriesId]);

  // Read pages until there's a page's worth of matches or the series is searched through.
  const gather = async (start: Results | null, cursor: string | null): Promise<Results> => {
    let current = start;
    let next = cursor;
    let added = 0;
    do {
      const page = await api.searchSeries(seriesId, { query, matchCase, archived, cursor: next ?? undefined });
      added += page.matches.length;
      current = {
        books: page.books,
        archivedLeftOut: page.archived_left_out,
        chapters: page.chapters,
        searched: page.searched,
        matches: [...(current?.matches ?? []), ...page.matches],
        next: page.next_cursor,
      };
      next = page.next_cursor;
    } while (next && added < PAGE);
    return current;
  };

  const run = async (more: boolean) => {
    if (!navigator.onLine) {
      setError(NEEDS_CONNECTION);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResults(await gather(more ? results : null, more ? results?.next ?? null : null));
    } catch (e) {
      setError(e instanceof ApiError ? describeError(e) : NEEDS_CONNECTION);
      if (!more) setResults(null);
    } finally {
      setBusy(false);
    }
  };

  // The search in the address runs when the page opens or the address changes.
  useEffect(() => {
    setText(query);
    setCaseOn(matchCase);
    setArchivedOn(archived);
    setResults(null);
    setError(null);
    if (query.trim()) void run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesId, query, matchCase, archived]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = text.trim();
    if (!term) {
      setResults(null);
      setError("Enter a word or phrase to search.");
      return;
    }
    const hash = seriesSearchHash({ seriesId, query: term, matchCase: caseOn, archived: archivedOn });
    if (window.location.hash === hash) void run(false);
    else window.location.hash = hash;
  };

  const books = new Map(results?.books.map((b) => [b.id, b]));
  const groups: { book: SeriesBook; matches: { match: SeriesSearchMatch; n: number }[] }[] = [];
  results?.matches.forEach((match, i) => {
    const last = groups.at(-1);
    if (last?.book.id === match.project_id) last.matches.push({ match, n: i + 1 });
    else {
      const book = books.get(match.project_id);
      if (book) groups.push({ book, matches: [{ match, n: i + 1 }] });
    }
  });

  return (
    <div className="series-guide-page">
      <SeriesNav seriesId={seriesId} current="search" />
      {series === null ? (
        <div className="screen-message" role="alert">
          <p>The series search didn't open.</p>
          <p className="screen-message-detail">
            {navigator.onLine ? "This series isn't on the shelf any more. It may have been removed." : NEEDS_CONNECTION}
          </p>
        </div>
      ) : (
        <section className="series-view" aria-label="Search series">
          <div className="series-guide-intro">
          <h1>{series ? `${series.title}: Search series` : "Search series"}</h1>
          <p>
            Searches the saved chapter text of every novel in the series, in book order. Notes, letters, reader
            comments, front and back matter, deleted chapters and changes not yet saved from this device aren't
            searched. Nothing here changes your text.
          </p>
          </div>
          <form className="book-search-form series-search-form" onSubmit={submit}>
            <label className="book-search-query">
              <span>Find a word or phrase</span>
              <input type="search" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} autoFocus={!query} disabled={busy} />
            </label>
            <label className="search-case">
              <input type="checkbox" checked={caseOn} onChange={(e) => setCaseOn(e.target.checked)} disabled={busy} />
              Match case
            </label>
            <label className="search-case">
              <input type="checkbox" checked={archivedOn} onChange={(e) => setArchivedOn(e.target.checked)} disabled={busy} />
              Include archived novels
            </label>
            <button className="btn btn-lamp" disabled={busy}>{busy ? "Searching…" : "Search"}</button>
          </form>
          {error && <p className="search-status bible-error" role="alert">{error}</p>}
          <p className="search-status" aria-live="polite">
            {busy && !results ? "Searching the series…" : results ? summary(results) : ""}
            {results && results.archivedLeftOut > 0 &&
              ` ${plural(results.archivedLeftOut, "archived novel")} left out.`}
          </p>
          {results && results.books.length === 0 && (
            <p className="series-empty">
              {results.archivedLeftOut ? "Every novel in this series is archived. Tick Include archived novels to search them." :
                "This series has no novels yet. Add one from the shelf."}
            </p>
          )}
          {groups.map(({ book, matches }, g) => (
            <section className="series-results" key={`${book.id}:${g}`} aria-label={`Book ${book.book}: ${book.title}`}>
              <h2 className="series-book-head">
                <span className="series-book-number">Book {book.book}</span> {book.title}
                {book.archived && <span className="series-book-archived"> (archived)</span>}
              </h2>
              <ol className="search-results">
                {matches.map(({ match, n }) => (
                  <li key={`${match.chapter_id}:${n}`}>
                    <a className="search-result" href={chapterFindHash(match.project_id, match.chapter_id, match.quote, match.occurrence)}>
                      <strong>Chapter {match.chapter}: {match.chapter_title}</strong>
                      <span>{match.excerpt}</span>
                      <small>Match {n} · line {match.line}</small>
                    </a>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {results?.next && (
            <button className="btn" onClick={() => void run(true)} disabled={busy}>
              {busy ? "Searching…" : "Show more matches"}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
