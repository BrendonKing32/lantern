import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChapterMeta, RevisionPassItem } from "../../shared/types";
import { api, ApiError, describeError } from "../api";
import { RevisionRound } from "./RevisionRound";
import type { RevisionRounds } from "./useRevisionRounds";

interface Props {
  projectId: string;
  offline: boolean;
  rounds: RevisionRounds;
  /** The book's chapters in order, and each one's length now, for the round. */
  chapters: ChapterMeta[];
  wordsFor: (chapter: ChapterMeta) => number;
  onOpenChapter: (chapterId: string) => void;
  /** Compare a round's milestone with the text now. */
  onCompare: (milestoneId: string) => Promise<void>;
  onOpenQuote: (chapterId: string, quote: string) => Promise<boolean>;
}

function itemLabel(item: RevisionPassItem): string {
  switch (item.kind) {
    case "note":
      return item.author === "claude" ? "Claude note" : "Margin note";
    case "feedback":
    case "answer":
      return `${item.reader_name || "Reader"} · ${item.share_label}`;
    case "finding":
      return item.finding_kind.replaceAll("_", " ");
    case "draft":
      return "AI draft";
  }
}

function itemText(item: RevisionPassItem): string {
  switch (item.kind) {
    case "note":
    case "feedback":
    case "answer":
      return item.body;
    case "finding":
      return item.detail;
    case "draft":
      return `Version ${item.version} · ${item.word_count.toLocaleString()} words`;
  }
}

function itemDate(item: RevisionPassItem): string {
  const changed = item.kind === "answer" && item.updated_at !== item.created_at;
  const day = new Date(changed ? item.updated_at : item.created_at)
    .toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return changed ? `Changed ${day}` : day;
}

/** The group for questions at the end of the book, which have no chapter. A chapter id is never empty. */
const END = "";

function quoteOf(item: RevisionPassItem): string | null {
  return item.kind === "note" || item.kind === "finding" || item.kind === "feedback" ? item.quote : null;
}

function keyOf(item: RevisionPassItem): string {
  if (item.kind === "finding") return `${item.check_id}:${item.finding_index}`;
  if (item.kind === "answer") return `answer:${item.question_id}:${item.answer_key}`;
  return `${item.kind}:${item.id}`;
}

export function RevisionPass({ projectId, offline, rounds, chapters, wordsFor, onOpenChapter, onCompare, onOpenQuote }: Props) {
  const [items, setItems] = useState<RevisionPassItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const result = await api.revisionPass(projectId);
      setItems(result.items);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoaded(true);
    }
  }, [projectId]);

  useEffect(() => {
    if (!offline) void load();
  }, [load, offline]);

  const groups = useMemo(() => {
    const grouped = new Map<string, { title: string; items: RevisionPassItem[] }>();
    for (const item of items) {
      const place = item.chapter_id ?? END;
      const group = grouped.get(place) ?? { title: item.chapter_title ?? "The end of the book", items: [] };
      group.items.push(item);
      grouped.set(place, group);
    }
    return [...grouped.entries()];
  }, [items]);

  const open = async (item: RevisionPassItem, chapterId: string) => {
    const quote = quoteOf(item);
    if (quote) {
      if (!(await onOpenQuote(chapterId, quote))) onOpenChapter(chapterId);
    } else {
      onOpenChapter(chapterId);
    }
  };

  const markDone = async (item: Exclude<RevisionPassItem, { kind: "draft" }>) => {
    const key = keyOf(item);
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      if (item.kind === "note" || (item.kind === "feedback" && item.feedback_kind === "passage")) {
        await api.updateNote(item.id, { resolved: true });
      } else if (item.kind === "feedback") {
        await api.resolveShareComment(projectId, item.id, true);
      } else if (item.kind === "answer") {
        await api.resolveShareAnswer(item.question_id, item.answer_key, item.body, true);
      } else {
        await api.updateRevisionFinding(projectId, item.check_id, item.finding_index, true);
      }
      setItems((current) => current.filter((entry) => keyOf(entry) !== key));
    } catch (e) {
      // The reader changed the answer while it was on screen: show the new words with the reason.
      if (e instanceof ApiError && e.data?.code === "changed") await load();
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const round = <RevisionRound rounds={rounds} chapters={chapters} wordsFor={wordsFor} offline={offline} onOpenChapter={onOpenChapter} onCompare={onCompare} />;
  // Rounds can still be read offline, from this device's copy.
  if (offline && rounds.rounds?.length) {
    return (
      <section className="revision-pass view-page" aria-labelledby="revision-pass-title">
        <header className="view-head"><h2 className="view-title" id="revision-pass-title">Revision pass</h2></header>
        {round}
        <p className="revision-pass-intro">Notes, feedback, findings and drafts need a connection. Reconnect to see them.</p>
      </section>
    );
  }
  if (offline) return <div className="screen-message">Revision pass needs a connection. Reconnect and try again.</div>;
  if (!loaded && !error) return <div className="screen-message">Loading revision items…</div>;

  return (
    <section className="revision-pass view-page" aria-labelledby="revision-pass-title">
      <header className="view-head">
        <h2 className="view-title" id="revision-pass-title">Revision pass</h2>
        <button className="btn btn-quiet" onClick={() => { void load(); void rounds.load(); }} disabled={!!busy}>Refresh</button>
      </header>
      {round}
      <p className="revision-pass-intro">Open notes, reader feedback, check findings and AI drafts, gathered by chapter.</p>
      {error && <p className="history-note history-error" role="alert">Revision items didn't load or update. {error}</p>}
      {loaded && !error && items.length === 0 && (
        <div className="revision-pass-empty">
          <p>Nothing is waiting for revision.</p>
          <p>
            Your margin notes, comments and answers from review links, findings from the chapter and whole-book checks, and AI drafts
            appear here until you deal with them.
          </p>
        </div>
      )}
      <div className="revision-pass-chapters">
        {groups.map(([chapterId, group]) => (
          <section className="revision-pass-chapter" key={chapterId} aria-labelledby={`revision-chapter-${chapterId}`}>
            <header>
              {chapterId === END ? <h3 id={`revision-chapter-${chapterId}`}>{group.title}</h3> : (
                <button className="btn btn-quiet" id={`revision-chapter-${chapterId}`} onClick={() => onOpenChapter(chapterId)}>
                  {group.title}
                </button>
              )}
              <span>{group.items.length} {group.items.length === 1 ? "item" : "items"}</span>
            </header>
            <ul className="revision-pass-items">
              {group.items.map((item) => {
                const key = keyOf(item);
                return (
                  <li className="revision-pass-item" key={key}>
                    <div className="revision-pass-item-copy">
                      <p className="revision-pass-item-kind">{itemLabel(item)} <span>· {itemDate(item)}</span></p>
                      {item.kind === "feedback" && item.feedback_kind === "chapter" && <p className="revision-pass-item-context">Whole-chapter comment</p>}
                      {item.kind === "finding" && item.quote && <p className="revision-pass-item-quote">“{item.quote}”</p>}
                      {item.kind === "note" && item.quote && <p className="revision-pass-item-quote">“{item.quote}”</p>}
                      {item.kind === "feedback" && item.quote && <p className="revision-pass-item-quote">“{item.quote}”</p>}
                      {item.kind === "answer" && <>
                        <p className="revision-pass-item-context">Answer to your question</p>
                        <p className="revision-pass-item-question">{item.question}</p>
                      </>}
                      <p className="revision-pass-item-detail">{itemText(item)}</p>
                      {item.kind === "finding" && item.suggestion && <p className="revision-pass-item-suggestion">{item.suggestion}</p>}
                    </div>
                    <div className="revision-pass-item-actions">
                      {item.chapter_id !== null && (
                        <button className="btn btn-quiet" onClick={() => void open(item, chapterId)}>
                          {item.kind === "draft" ? "Review draft" : quoteOf(item) ? "Open passage" : "Open chapter"}
                        </button>
                      )}
                      {item.kind !== "draft" && (
                        <button className="btn btn-quiet" onClick={() => void markDone(item)} disabled={!!busy}>
                          {busy === key ? "Saving…" : "Mark done"}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
