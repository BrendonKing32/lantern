import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import type { SharedProject } from "../../shared/types";
import { offsetAtHeight, ProgressReporter, readerKeyFor, type CaretDocument } from "../readerProgress";

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

interface Props {
  token: string;
}

export function PublicShareView({ token }: Props) {
  const [book, setBook] = useState<SharedProject | null>(null);
  const [chapterId, setChapterId] = useState("");
  const [content, setContent] = useState("");
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [error, setError] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [stopping, setStopping] = useState<number | null>(null);
  const [stopNote, setStopNote] = useState("");
  const [stopStatus, setStopStatus] = useState("");
  const [sendingStop, setSendingStop] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const readerKey = useMemo(() => readerKeyFor(token, storage(), () => crypto.randomUUID()), [token]);
  const tracking = !!book?.track_progress;

  useEffect(() => {
    let live = true;
    api.getSharedProject(token).then((data) => {
      if (!live) return;
      setBook(data);
      setChapterId(data.chapters[0]?.id ?? "");
      if (!data.chapters.length) setError("This novel has no chapters to review.");
    }).catch(() => {
      if (live) setError("This review link is invalid or has been revoked.");
    });
    return () => {
      live = false;
    };
  }, [token]);

  useEffect(() => {
    if (!chapterId) return;
    let live = true;
    setLoadingChapter(true);
    setError("");
    setContent("");
    setFeedback("");
    setStopping(null);
    setStopStatus("");
    api.getSharedChapter(token, chapterId).then((chapter) => {
      if (live) setContent(chapter.content);
    }).catch(() => {
      if (live) setError("This chapter is no longer available.");
    }).finally(() => {
      if (live) setLoadingChapter(false);
    });
    return () => {
      live = false;
    };
  }, [token, chapterId]);

  /** The manuscript's character offset at a height on screen. */
  const offsetAt = (y: number): number => {
    const pre = preRef.current;
    if (!pre) return 0;
    const rect = pre.getBoundingClientRect();
    return offsetAtHeight(document as unknown as CaretDocument, { rect, textNode: pre.firstChild, length: content.length }, y);
  };

  // While the link tracks progress, send the furthest point this reader has had on screen.
  useEffect(() => {
    if (!tracking || !chapterId || !content) return;
    const reporter = new ProgressReporter((furthest, keepalive) => {
      void api.postReaderProgress(token, { readerKey, chapterId, furthest }, keepalive).catch(() => { /* progress is best effort */ });
    });
    const look = () => reporter.seen(offsetAt(window.innerHeight));
    const hidden = () => { if (document.visibilityState === "hidden") reporter.flush(true); };
    const scroller = mainRef.current; // the reader page scrolls inside <main>, not the window
    look();
    scroller?.addEventListener("scroll", look, { passive: true });
    window.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", look);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      reporter.flush(true);
      reporter.stop();
      scroller?.removeEventListener("scroll", look);
      window.removeEventListener("scroll", look);
      window.removeEventListener("resize", look);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [tracking, token, readerKey, chapterId, content]);

  const sendStop = async (event: FormEvent) => {
    event.preventDefault();
    if (stopping === null || sendingStop) return;
    setSendingStop(true);
    try {
      await api.postReaderStop(token, { readerKey, chapterId, offset: stopping, note: stopNote.trim() || undefined });
      setStopping(null);
      setStopNote("");
      setStopStatus("Thanks. The author will see where you stopped.");
    } catch (e) {
      setStopStatus(e instanceof Error ? e.message : "Couldn't send that. Try again.");
    } finally {
      setSendingStop(false);
    }
  };

  const sendComment = async (event: FormEvent) => {
    event.preventDefault();
    const text = comment.trim();
    if (!chapterId || !text || sending) return;
    setSending(true);
    setFeedback("");
    try {
      await api.postShareComment(token, chapterId, displayName.trim(), text);
      setComment("");
      setFeedback("Sent privately to the author. Thank you.");
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Couldn't send feedback. Try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="public-share" ref={mainRef}>
      <header className="public-share-head">
        <p className="public-share-brand">Lantern · Manuscript review</p>
        <h1>{book?.project.title ?? "Shared manuscript"}</h1>
      </header>
      {error && <p className="public-share-error" role="alert">{error}</p>}
      {book && book.chapters.length > 0 && (
        <>
          <label className="public-chapter-select">
            <span>Chapter</span>
            <select value={chapterId} onChange={(event) => setChapterId(event.target.value)}>
              {book.chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
              ))}
            </select>
          </label>
          {tracking && <p className="public-progress-note">The author can see how far readers get in each chapter, but not who they are.</p>}
          <article className="public-manuscript">
            <h2>{book.chapters.find((chapter) => chapter.id === chapterId)?.title}</h2>
            {loadingChapter ? <p>Loading chapter…</p> : <pre ref={preRef}>{content}</pre>}
          </article>
          {content && !loadingChapter && (
            <div className="public-stop">
              {stopping === null ? (
                <>
                  {stopStatus && <span role="status">{stopStatus}</span>}
                  <button type="button" className="btn btn-quiet" onClick={() => { setStopStatus(""); setStopping(offsetAt(0)); }}>I stopped here</button>
                </>
              ) : (
                <form onSubmit={(event) => void sendStop(event)}>
                  <label>
                    <span>Why? (optional)</span>
                    <textarea value={stopNote} onChange={(event) => setStopNote(event.target.value)} maxLength={280} rows={2} autoFocus />
                  </label>
                  {stopStatus && <span role="status">{stopStatus}</span>}
                  <div className="public-stop-actions">
                    <button className="btn" disabled={sendingStop}>{sendingStop ? "Sending…" : "Send"}</button>
                    <button type="button" className="btn btn-quiet" onClick={() => setStopping(null)}>Cancel</button>
                  </div>
                </form>
              )}
            </div>
          )}
          <section className="public-feedback">
            <h2>Send private feedback</h2>
            <p>Your comment goes only to the author. Other reviewers cannot see it.</p>
            <form onSubmit={(event) => void sendComment(event)}>
              <label>
                <span>Your name (optional)</span>
                <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={80} />
              </label>
              <label>
                <span>Comment</span>
                <textarea value={comment} onChange={(event) => setComment(event.target.value)} maxLength={5000} required rows={5} />
              </label>
              {feedback && <p className="public-feedback-status" role="status">{feedback}</p>}
              <button className="btn btn-lamp" disabled={sending || !comment.trim()}>
                {sending ? "Sending…" : "Send privately"}
              </button>
            </form>
          </section>
        </>
      )}
    </main>
  );
}
