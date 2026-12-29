import { useEffect, useRef, useState } from "react";
import type { ChapterMeta, PlanMatch, SaveResult } from "../../shared/types";
import { api, ApiError, describeError } from "../api";
import { drafts } from "../local";
import { rememberSaved } from "../sync";
import { findBookMatches, replaceBookText } from "../search";
import { mapConcurrent } from "../../shared/concurrency";
import { SearchGroups, SearchResults, searchStatus } from "./SearchResults";
import { CHAPTER_READ_CONCURRENCY, type BookSearch } from "./useBookSearch";

interface ReplaceItem {
  chapterId: string;
  chapterTitle: string;
  baseVersion: number;
  serverContent: string;
  oldContent: string;
  newContent: string;
  count: number;
  examples: string[];
  writtenAt?: number;
}

interface Props {
  /** The term and what it found, kept by the novel view. */
  search: BookSearch;
  chapters: ChapterMeta[];
  currentChapter?: { id: string; content: string; version: number } | null;
  /** Changes when chapters were split or joined, which leaves a preview out of date. */
  refresh?: number;
  onOpen: (chapterId: string, quote: string, occurrence: number) => void;
  /** Open something found outside the chapters. */
  onOpenResult: (result: PlanMatch, term: string) => void;
  onReplaced: (chapterId: string, result: SaveResult, content: string) => void;
}

function errorText(error: unknown): string {
  if (error instanceof ApiError || error instanceof TypeError) return describeError(error);
  return error instanceof Error ? error.message : describeError(error);
}

export function SearchPanel({ search, chapters, currentChapter, refresh, onOpen, onOpenResult, onReplaced }: Props) {
  const { query, setQuery, caseSensitive, setCaseSensitive } = search;
  // Back from a result, the writer goes on from it.
  const section = useRef<HTMLElement>(null);
  const cameBackTo = useRef(search.opened);
  useEffect(() => {
    const results = section.current?.querySelectorAll<HTMLElement>("[data-result]") ?? [];
    const last = [...results].find((el) => el.dataset.result === cameBackTo.current);
    last?.scrollIntoView({ block: "center" });
    last?.focus({ preventScroll: true });
  }, []);
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const [replaceStatus, setReplaceStatus] = useState("");
  const [plan, setPlan] = useState<ReplaceItem[] | null>(null);
  const [searchedAt, setSearchedAt] = useState(refresh);
  if (searchedAt !== refresh) {
    setSearchedAt(refresh);
    setPlan(null);
    setReplaceStatus("");
  }

  const previewReplace = async () => {
    const term = query.trim();
    if (!term) {
      setPlan(null);
      setReplaceStatus("Enter a word or phrase to find.");
      return;
    }
    setBusy(true);
    setPlan(null);
    setReplaceStatus("Checking saved chapters and local drafts…");
    try {
      const inspected = await mapConcurrent(chapters, CHAPTER_READ_CONCURRENCY, async (chapter) => {
        const [server, draft] = await Promise.all([
          api.getChapter(chapter.id),
          drafts.read(chapter.id),
        ]);
        return { chapter, server, draft };
      });
      const items: ReplaceItem[] = [];
      let total = 0;
      for (const { chapter, server, draft } of inspected) {
        if (!server) throw new Error(`Couldn't load “${chapter.title}”.`);
        const oldContent = chapter.id === currentChapter?.id
          ? currentChapter.content
          : draft?.content ?? server.content;
        const result = replaceBookText(oldContent, term, replacement, caseSensitive);
        if (!result.count) continue;
        if (draft && draft.baseVersion !== server.version) {
          throw new Error(`“${chapter.title}” has a draft that conflicts with the saved version. Resolve it before replacing text.`);
        }
        if (chapter.id === currentChapter?.id && currentChapter.version !== server.version) {
          throw new Error(`“${chapter.title}” changed elsewhere. Reload it before replacing text.`);
        }
        if (new TextEncoder().encode(result.content).length > 5 * 1024 * 1024) {
          throw new Error(`Replacing text would make “${chapter.title}” larger than Lantern's 5 MB chapter limit.`);
        }
        items.push({
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          baseVersion: server.version,
          serverContent: server.content,
          oldContent,
          newContent: result.content,
          count: result.count,
          examples: findBookMatches(
            [chapter],
            new Map([[chapter.id, oldContent]]),
            term,
            caseSensitive,
            3,
          ).map((match) => replaceBookText(match.excerpt, term, replacement, caseSensitive).content),
          writtenAt: draft?.savedAt,
        });
        total += result.count;
      }
      setPlan(items);
      setReplaceStatus(total
        ? `Preview: ${total.toLocaleString()} ${total === 1 ? "replacement" : "replacements"} in ${items.length} ${items.length === 1 ? "chapter" : "chapters"}.`
        : "No matches to replace.");
    } catch (error) {
      setReplaceStatus(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const applyReplace = async () => {
    if (!plan?.length) return;
    setBusy(true);
    let replaced = 0;
    try {
      for (const item of plan) {
        const [server, draft] = await Promise.all([
          api.getChapter(item.chapterId),
          drafts.read(item.chapterId),
        ]);
        if (server.version !== item.baseVersion) {
          throw new Error(`“${item.chapterTitle}” changed elsewhere. ${replaced ? `${replaced} earlier chapters were already updated. ` : ""}Preview again before retrying.`);
        }
        const latest = item.chapterId === currentChapter?.id
          ? currentChapter.content
          : draft?.content ?? server.content;
        if (latest !== item.oldContent) {
          throw new Error(`“${item.chapterTitle}” has newer unsaved writing. ${replaced ? `${replaced} earlier chapters were already updated. ` : ""}Preview again before retrying.`);
        }
      }

      for (const item of plan) {
        const result = await api.saveChapter(item.chapterId, item.newContent, item.baseVersion, {
          snapshot: "replace",
          snapshotContent: item.oldContent && item.oldContent !== item.serverContent ? item.oldContent : undefined,
          writtenAt: item.writtenAt,
        });
        await drafts.clearIf(item.chapterId, item.oldContent);
        await rememberSaved(item.chapterId, item.newContent, result);
        onReplaced(item.chapterId, result, item.newContent);
        replaced++;
      }
      const count = plan.reduce((sum, item) => sum + item.count, 0);
      search.textReplaced();
      setReplaceStatus(`Replaced ${count.toLocaleString()} ${count === 1 ? "match" : "matches"} in ${replaced} ${replaced === 1 ? "chapter" : "chapters"}. Earlier versions are in History.`);
      setPlan(null);
    } catch (error) {
      const message = errorText(error);
      setReplaceStatus(replaced ? `${replaced} ${replaced === 1 ? "chapter was" : "chapters were"} already replaced. ${message}` : message);
      setPlan(null);
    } finally {
      setBusy(false);
    }
  };

  const totalReplacements = plan?.reduce((sum, item) => sum + item.count, 0) ?? 0;

  return (
    <section className="book-search" ref={section} aria-label="Search and replace across the whole book">
      <h2>Search and replace</h2>
      <form className="book-search-form" onSubmit={(e) => { e.preventDefault(); void search.search(); }}>
        <label className="book-search-query">
          <span>Find a word or phrase</span>
          <input value={query} onChange={(e) => { setQuery(e.target.value); setPlan(null); }} autoFocus={!search.opened} disabled={busy} />
        </label>
        <label className="search-case">
          <input type="checkbox" checked={caseSensitive} onChange={(e) => { setCaseSensitive(e.target.checked); setPlan(null); }} disabled={busy} />
          Match case
        </label>
        <button className="btn btn-lamp" disabled={busy}>{busy ? "Working…" : "Search"}</button>
      </form>
      <SearchGroups groups={search.groups} onGroups={search.setGroups} disabled={busy} />
      <p className="search-status" aria-live="polite">{searchStatus(search)}</p>
      <SearchResults search={search} chapters={chapters}
        onOpenMatch={(match) => onOpen(match.chapterId, match.quote, match.occurrence)} onOpenResult={onOpenResult} />

      <div className="book-replace">
        <h3>Replace across the book</h3>
        <form className="replace-form" onSubmit={(e) => { e.preventDefault(); void previewReplace(); }}>
          <label className="book-search-query">
            <span>Replace with</span>
            <input value={replacement} onChange={(e) => { setReplacement(e.target.value); setPlan(null); }} disabled={busy} />
          </label>
          <button className="btn" disabled={busy}>{busy ? "Checking…" : "Preview replacement"}</button>
        </form>
        <p className="search-status" aria-live="polite">{replaceStatus || "Replaces in chapters only. Literal replacements include this device’s unsaved drafts. Each changed chapter is saved to History first."}</p>
        {plan && plan.length > 0 && (
          <div className="replace-preview">
            <p>
              Replace {totalReplacements.toLocaleString()} {totalReplacements === 1 ? "match" : "matches"} across {plan.length} {plan.length === 1 ? "chapter" : "chapters"}?
            </p>
            <ul>
              {plan.map((item) => (
                <li key={item.chapterId}>
                  <strong>{item.chapterTitle}: {item.count.toLocaleString()}</strong>
                  <ul className="replace-examples">
                    {item.examples.map((example, i) => <li key={i}>{example}</li>)}
                  </ul>
                </li>
              ))}
            </ul>
            <div className="replace-actions">
              <button className="btn btn-quiet" onClick={() => setPlan(null)} disabled={busy}>Cancel</button>
              <button className="btn btn-lamp" onClick={() => void applyReplace()} disabled={busy}>
                {busy ? "Replacing…" : "Replace all"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
