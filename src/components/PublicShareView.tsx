import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import type { TextAnchor } from "../../shared/anchors";
import type { SharedProject, SharedQuestion } from "../../shared/types";
import { ReaderAnswers } from "../readerAnswers";
import { offsetAtHeight, ProgressReporter, readerKeyFor, type CaretDocument } from "../readerProgress";
import { passageFromSelection, textOffset, type PassageSelection } from "../readerSelection";
import { ReaderQuestions } from "./ReaderQuestions";

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

const sentPrivately = "Sent privately to the author. Thank you.";

function passageError(e: unknown): string {
  if (e instanceof ApiError && e.status === 423) return "The author is rearranging this chapter. Try again in a minute.";
  return e instanceof Error ? e.message : "Couldn't send feedback. Try again.";
}

interface Chosen {
  selection: Exclude<PassageSelection, null>;
  /** Where to show the button, relative to the manuscript. */
  top: number;
  left: number;
}

/** What a reader has typed about one chapter but not sent. */
interface ChapterDraft { comment: string; passageComment: string; stopNote: string }
const NO_DRAFT: ChapterDraft = { comment: "", passageComment: "", stopNote: "" };

interface Props {
  token: string;
}

export function PublicShareView({ token }: Props) {
  const [book, setBook] = useState<SharedProject | null>(null);
  const [chapterId, setChapterId] = useState("");
  const [content, setContent] = useState("");
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [error, setError] = useState("");
  const [questions, setQuestions] = useState<SharedQuestion[]>([]);
  // The key for answers and the one for progress are made apart and never sent together.
  const answers = useMemo(() => new ReaderAnswers(token, storage()), [token]);
  const [displayName, setDisplayName] = useState(() => answers.name());
  // What is typed but not sent stays with the chapter it was written about.
  const [drafts, setDrafts] = useState<Record<string, ChapterDraft>>({});
  const { comment, passageComment, stopNote } = drafts[chapterId] ?? NO_DRAFT;
  const draft = (id: string, change: (now: ChapterDraft) => Partial<ChapterDraft>) => setDrafts((current) => {
    const now = current[id] ?? NO_DRAFT;
    return { ...current, [id]: { ...now, ...change(now) } };
  });
  // The chapter on screen, for a send that ends after the reader has moved on.
  const showing = useRef(chapterId);
  useLayoutEffect(() => { showing.current = chapterId; }, [chapterId]);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ chapterId: string; text: string } | null>(null);
  const [stopping, setStopping] = useState<number | null>(null);
  const [stopStatus, setStopStatus] = useState("");
  const [sendingStop, setSendingStop] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const readerKey = useMemo(() => readerKeyFor(token, storage(), () => crypto.randomUUID()), [token]);
  const tracking = !!book?.track_progress;
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [passage, setPassage] = useState<TextAnchor | null>(null);
  const [passageStatus, setPassageStatus] = useState("");
  const [sendingPassage, setSendingPassage] = useState(false);
  const articleRef = useRef<HTMLElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const passageRef = useRef<HTMLTextAreaElement>(null);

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
    setQuestions([]);
    setStopping(null);
    setStopStatus("");
    setChosen(null);
    setPassage(null);
    setPassageStatus("");
    api.getSharedChapter(token, chapterId).then((chapter) => {
      if (!live) return;
      setContent(chapter.content);
      setQuestions(chapter.questions);
    }).catch(() => {
      if (live) setError("This chapter is no longer available.");
    }).finally(() => {
      if (live) setLoadingChapter(false);
    });
    return () => {
      live = false;
    };
  }, [token, chapterId]);

  // Only the words of the one question: the text stays as it is, so the reader keeps their place.
  const rereadQuestion = useCallback(async (from: string, questionId: string) => {
    const chapter = await api.getSharedChapter(token, from);
    const fresh = chapter.questions.find((question) => question.id === questionId) ?? null;
    if (fresh) setQuestions((current) => current.map((question) => question.id === questionId ? fresh : question));
    return fresh;
  }, [token]);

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
      draft(chapterId, (now) => now.stopNote === stopNote ? { stopNote: "" } : {});
      if (showing.current !== chapterId) return;
      setStopping(null);
      setStopStatus("Thanks. The author will see where you stopped.");
    } catch (e) {
      if (showing.current === chapterId) setStopStatus(e instanceof Error ? e.message : "Couldn't send that. Try again.");
    } finally {
      setSendingStop(false);
    }
  };

  // Follow the reader's selection inside the manuscript. Offsets count the text this link serves.
  useEffect(() => {
    const update = () => {
      const pre = preRef.current;
      const article = articleRef.current;
      const selection = document.getSelection();
      if (!pre || !article || !selection || selection.rangeCount === 0 || selection.isCollapsed) { setChosen(null); return; }
      const range = selection.getRangeAt(0);
      if (!pre.contains(range.startContainer) || !pre.contains(range.endContainer)) { setChosen(null); return; }
      const result = passageFromSelection(content,
        textOffset(pre, range.startContainer, range.startOffset),
        textOffset(pre, range.endContainer, range.endOffset));
      if (!result) { setChosen(null); return; }
      const box = article.getBoundingClientRect();
      const rects = range.getClientRects();
      const end = rects[rects.length - 1] ?? range.getBoundingClientRect();
      const touch = window.matchMedia?.("(pointer: coarse)").matches;
      setChosen({
        selection: result,
        top: (touch ? end.bottom + 8 : end.top - 40) - box.top,
        left: Math.max(0, Math.min(end.right - box.left, box.width - 200)),
      });
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [content]);

  const startPassage = () => {
    if (!chosen) return;
    if ("error" in chosen.selection) { setPassageStatus(chosen.selection.error); return; }
    setPassage(chosen.selection.anchor);
    setPassageStatus("");
  };

  // Take the reader to the comment box as the passage form appears. Done as the form is drawn,
  // not on a timer: a late focus would move typing already under way (their name, say) into it.
  useLayoutEffect(() => {
    if (!passage) return;
    passageRef.current?.scrollIntoView({ block: "center" });
    passageRef.current?.focus();
  }, [passage]);

  const sendPassage = async (event: FormEvent) => {
    event.preventDefault();
    const text = passageComment.trim();
    if (!chapterId || !passage || !text || sendingPassage) return;
    setSendingPassage(true);
    setPassageStatus("");
    try {
      await api.postPassageComment(token, { ...passage, chapterId, displayName: displayName.trim(), body: text });
      draft(chapterId, (now) => now.passageComment === passageComment ? { passageComment: "" } : {});
      if (showing.current !== chapterId) return;
      setPassage(null);
      setPassageStatus(sentPrivately);
    } catch (e) {
      if (showing.current === chapterId) setPassageStatus(passageError(e));
    } finally {
      setSendingPassage(false);
    }
  };

  const sendComment = async (event: FormEvent) => {
    event.preventDefault();
    const text = comment.trim();
    if (!chapterId || !text || sending) return;
    setSending(true);
    setFeedback(null);
    try {
      await api.postShareComment(token, chapterId, displayName.trim(), text);
      draft(chapterId, (now) => now.comment === comment ? { comment: "" } : {});
      setFeedback({ chapterId, text: sentPrivately });
    } catch (e) {
      setFeedback({ chapterId, text: e instanceof Error ? e.message : "Couldn't send feedback. Try again." });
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
          <article className="public-manuscript" ref={articleRef}>
            <h2>{book.chapters.find((chapter) => chapter.id === chapterId)?.title}</h2>
            {loadingChapter ? <p>Loading chapter…</p> : <pre ref={preRef}>{content}</pre>}
            {chosen && !loadingChapter && (
              <button type="button" className="btn public-passage-button" style={{ top: chosen.top, left: chosen.left }}
                onMouseDown={(event) => event.preventDefault()} onClick={startPassage}>
                Comment on this passage
              </button>
            )}
          </article>
          <ReaderQuestions token={token} chapterId={chapterId} questions={loadingChapter ? [] : questions} answers={answers}
            displayName={displayName} onDisplayName={setDisplayName} onReread={rereadQuestion} />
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
                    <textarea value={stopNote} onChange={(event) => draft(chapterId, () => ({ stopNote: event.target.value }))} maxLength={280} rows={2} autoFocus />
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
            {passage ? (
              <form onSubmit={(event) => void sendPassage(event)} className="public-passage-form">
                <h3>Comment on a passage</h3>
                <blockquote>{passage.quote}</blockquote>
                <label>
                  <span>Your name (optional)</span>
                  <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={80} />
                </label>
                <label>
                  <span>Comment</span>
                  <textarea ref={passageRef} value={passageComment} onChange={(event) => draft(chapterId, () => ({ passageComment: event.target.value }))} maxLength={5000} required rows={4} />
                </label>
                {passageStatus && <p className="public-feedback-status" role="status">{passageStatus}</p>}
                <div className="public-passage-actions">
                  <button className="btn btn-lamp" disabled={sendingPassage || !passageComment.trim()}>
                    {sendingPassage ? "Sending…" : "Send privately"}
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => setPassage(null)}>Cancel</button>
                </div>
              </form>
            ) : (
              <div className="public-passage-actions">
                <button type="button" className="btn" disabled={!chosen} onMouseDown={(event) => event.preventDefault()} onClick={startPassage}>
                  Comment on selected text
                </button>
                {passageStatus && <p className="public-feedback-status" role="status">{passageStatus}</p>}
              </div>
            )}
            <h3>Comment on the whole chapter</h3>
            <form onSubmit={(event) => void sendComment(event)}>
              <label>
                <span>Your name (optional)</span>
                <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={80} />
              </label>
              <label>
                <span>Comment</span>
                <textarea value={comment} onChange={(event) => draft(chapterId, () => ({ comment: event.target.value }))} maxLength={5000} required rows={5} />
              </label>
              {feedback?.chapterId === chapterId && <p className="public-feedback-status" role="status">{feedback.text}</p>}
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
