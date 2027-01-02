import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { api, describeError } from "../api";
import { mayLeave } from "../leaveGuard";
import { useModalDialog } from "../modalDialog";
import { ShareQuestions, type QuestionChapter } from "./ShareQuestions";
import { useFound } from "./useFound";
import { migrateShareToken, shareTokenKey } from "../shareTokens";
import type { ChapterReading, Milestone, RevokedShareLink, ShareComment, ShareLink } from "../../shared/types";

interface Props {
  projectId: string;
  projectTitle: string;
  /** The novel's chapters in reading order, for links that show the current ones. */
  chapters: QuestionChapter[];
  /** Open this link's Reading when the dialog opens. */
  initialReading?: string | null;
  /** The feedback a search result opened. */
  foundComment?: string | null;
  /** Open a chapter at a reader's quoted passage. */
  onOpenPassage: (chapterId: string, quote: string) => void;
  onClose: () => void;
}

function ReadingTable({ chapters }: { chapters: ChapterReading[] }) {
  if (!chapters.some((chapter) => chapter.opened)) return <p className="share-note">No one has opened a chapter through this link yet.</p>;
  return (
    <table className="share-reading">
      <thead><tr><th scope="col">Chapter</th><th scope="col">Opened</th><th scope="col">Finished</th><th scope="col">How far readers got</th></tr></thead>
      <tbody>
        {chapters.map((chapter) => (
          <tr key={chapter.id} className={chapter.stops.length > 1 ? "is-hotspot" : undefined}>
            <th scope="row">
              {chapter.title}
              {chapter.stops.length > 0 && <ul className="share-reading-stops">
                {chapter.stops.map((stop) => (
                  <li key={stop.reader_no}>
                    Reader {stop.reader_no} stopped at {stop.percent}%{stop.excerpt && <>: <q>{stop.excerpt}</q></>}
                    {stop.note && <> ‘{stop.note}’</>}
                  </li>
                ))}
              </ul>}
            </th>
            <td>{chapter.opened}</td>
            <td>{chapter.finished}</td>
            <td>
              <div className="share-reading-bar" role="img"
                aria-label={chapter.readers.length ? chapter.readers.map((r) => `Reader ${r.reader_no} ${r.percent}%`).join(", ") : "No readers"}>
                {chapter.readers.map((reader) => <span key={reader.reader_no} style={{ left: `${reader.percent}%` }} />)}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function shareUrl(token: string): string {
  return new URL(`/share/${encodeURIComponent(token)}`, window.location.origin).toString();
}

export function ShareDialog({ projectId, projectTitle, chapters, initialReading = null, foundComment = null, onOpenPassage, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [comments, setComments] = useState<ShareComment[]>([]);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [label, setLabel] = useState("");
  const [milestoneId, setMilestoneId] = useState("");
  const [trackProgress, setTrackProgress] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [readingOpen, setReadingOpen] = useState<string | null>(initialReading);
  const [reading, setReading] = useState<Record<string, ChapterReading[]>>({});
  const [revoked, setRevoked] = useState<RevokedShareLink[]>([]);
  /** The link, active or revoked, whose questions are open. One at a time. */
  const [questionsOpen, setQuestionsOpen] = useState<string | null>(null);
  const readingRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!readingOpen || reading[readingOpen]) return;
    let live = true;
    api.shareProgress(readingOpen).then(
      (chapters) => { if (live) setReading((current) => ({ ...current, [readingOpen]: chapters })); },
      (e) => { if (live) setError(describeError(e)); },
    );
    return () => { live = false; };
  }, [readingOpen, reading]);
  useEffect(() => {
    if (links && initialReading) readingRef.current?.scrollIntoView({ block: "nearest" });
  }, [links, initialReading]);

  // A question being written is lost with the dialog, so closing asks first, however it is closed.
  const leaving = useRef(false);
  const close = () => {
    if (!mayLeave()) return;
    leaving.current = true;
    onClose();
  };
  const handleClose = useModalDialog(ref, () => {
    // A second Escape closes a dialog whatever `onCancel` says.
    if (leaving.current || mayLeave()) onClose();
    else ref.current?.showModal();
  });
  const toggleQuestions = (id: string) => {
    if (questionsOpen && !mayLeave()) return;
    setQuestionsOpen((open) => open === id ? null : id);
  };
  const countQuestions = useCallback((id: string, count: number) => {
    setLinks((current) => current?.map((link) => link.id === id ? { ...link, question_count: count } : link) ?? null);
  }, []);

  useEffect(() => {
    let live = true;
    void Promise.all([api.shares(projectId), api.shareComments(projectId), api.milestones(projectId), api.revokedShares(projectId)])
      .then(async ([shares, feedback, saved, old]) => {
        const found: Record<string, string> = {};
        try {
          const migration = await migrateShareToken(localStorage, projectId, shares.map((share) => share.id));
          if (live && migration === "deferred") setError("Couldn't check the saved review link. Open Share again when you're connected.");
          for (const share of shares) {
            const token = localStorage.getItem(shareTokenKey(share.id));
            if (token) found[share.id] = token;
          }
        } catch { /* Link management still works without local storage. */ }
        if (live) { setLinks(shares); setComments(feedback); setMilestones(saved); setTokens(found); setRevoked(old); }
      }).catch((e) => { if (live) setError(describeError(e)); });
    return () => { live = false; };
  }, [projectId]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try {
      if (!navigator.onLine) throw new Error("Review links need a connection. Go online and try again.");
      await action();
    } catch (e) { setError(describeError(e)); }
    finally { setBusy(false); }
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const result = await api.createShare(projectId, { label, milestoneId: milestoneId || undefined, trackProgress });
      setLinks((current) => [...(current ?? []), result]);
      setTokens((current) => ({ ...current, [result.id]: result.token }));
      try { localStorage.setItem(shareTokenKey(result.id), result.token); } catch { /* Copy remains available in this dialog. */ }
      setLabel("");
    });
  };

  const update = (id: string, patch: { label?: string; trackProgress?: boolean }) => void run(async () => {
    const updated = await api.updateShare(id, patch);
    setLinks((current) => current?.map((link) => link.id === id ? updated : link) ?? null);
    setComments((current) => current.map((comment) => comment.share_id === id ? { ...comment, share_label: updated.label } : comment));
  });

  const revoke = (id: string) => {
    if (questionsOpen === id && !mayLeave()) return;
    if (!confirm("Revoke this review link? Anyone using it will lose access.")) return;
    void run(async () => {
      await api.revokeShare(id);
      setLinks((current) => current?.filter((link) => link.id !== id) ?? null);
      setQuestionsOpen((open) => open === id ? null : open);
      setTokens((current) => { const next = { ...current }; delete next[id]; return next; });
      try { localStorage.removeItem(shareTokenKey(id)); } catch { /* The link is already revoked. */ }
      // It stays listed if it has answers.
      try { setRevoked(await api.revokedShares(projectId)); } catch { setError("The link is revoked. Open Share again to see any answers it has."); }
    });
  };

  const copy = async (id: string) => {
    try {
      await navigator.clipboard.writeText(shareUrl(tokens[id]));
      setCopied(id); window.setTimeout(() => setCopied(""), 1800);
    } catch { setError("Couldn't copy the link. Select and copy it manually."); }
  };

  const removeComment = (comment: ShareComment) => void run(async () => {
    if (comment.kind === "passage") await api.deleteNote(comment.id);
    else await api.deleteShareComment(projectId, comment.id);
    setComments((list) => list.filter((item) => item.id !== comment.id));
    setLinks((list) => list?.map((link) => link.id === comment.share_id ? { ...link, feedback_count: link.feedback_count - 1 } : link) ?? null);
  });
  const openPassage = (comment: ShareComment) => {
    if (!mayLeave()) return;
    // The questions go first, so changing view doesn't ask about them again.
    flushSync(() => setQuestionsOpen(null));
    leaving.current = true;
    onOpenPassage(comment.chapter_id, comment.quote!);
  };
  const foundItem = useFound<HTMLLIElement>(comments.some((comment) => comment.id === foundComment));
  const displayed = comments.filter((comment) => !filter || comment.share_id === filter);
  const feedbackLinks = Array.from(new Map(comments.map((comment) => [comment.share_id, comment.share_label])).entries());

  return (
    <dialog ref={ref} className="share-dialog" onClose={handleClose}
      onCancel={(event) => { if (mayLeave()) leaving.current = true; else event.preventDefault(); }} aria-labelledby="share-title">
      <div className="share-dialog-body">
        <header className="share-head">
          <div><h2 id="share-title">Share “{projectTitle}”</h2>
            <p>Anyone with an unlisted link can read the manuscript and send private feedback.</p></div>
          <button className="icon-btn" aria-label="Close sharing" onClick={close}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        {links === null && !error && <p className="share-note">Checking review links…</p>}
        {links?.length === 0 && <p className="share-note">No review links are active.</p>}
        {links?.map((link) => <div className="share-link-controls" key={link.id}>
          <strong>{link.label || "Review link"}</strong>
          <p className="share-note">{link.milestone_id ? `Milestone “${link.milestone_name}”` : "Current chapters"} · {new Date(link.created_at).toLocaleDateString()} · {link.feedback_count} feedback</p>
          {tokens[link.id] ? <div className="share-link-row">
            <input aria-label={`Review link for ${link.label || "Review link"}`} readOnly value={shareUrl(tokens[link.id])} onFocus={(e) => e.currentTarget.select()} />
            <button className="btn" onClick={() => void copy(link.id)}>{copied === link.id ? "Copied" : "Copy link"}</button>
          </div> : <p className="share-note">This device doesn't have a copy of this link. Create a new link to share from this device.</p>}
          <label className="share-check"><input type="checkbox" checked={!!link.track_progress} disabled={busy} onChange={(e) => update(link.id, { trackProgress: e.target.checked })} /> Show me how far readers get</label>
          <div className="share-actions">
            <button className="btn btn-quiet" disabled={busy} onClick={() => {
              const next = prompt("Rename this review link:", link.label);
              if (next !== null) update(link.id, { label: next });
            }}>Rename</button>
            <button className="btn btn-quiet" disabled={busy} onClick={() => revoke(link.id)}>Revoke</button>
            <button className="btn btn-quiet" aria-expanded={readingOpen === link.id}
              onClick={() => setReadingOpen((open) => open === link.id ? null : link.id)}>Reading</button>
            <button className="btn btn-quiet" aria-expanded={questionsOpen === link.id} onClick={() => toggleQuestions(link.id)}>Questions ({link.question_count})</button>
          </div>
          {readingOpen === link.id && <div ref={readingRef}>
            {!link.track_progress && <p className="share-note">This link isn't recording how far readers get. Stop markers readers send still appear.</p>}
            {reading[link.id] ? <ReadingTable chapters={reading[link.id]} /> : <p className="share-note">Loading reading…</p>}
          </div>}
          {questionsOpen === link.id && <ShareQuestions link={link} chapters={chapters} onCount={countQuestions}
            others={[...links, ...revoked].filter((other) => other.id !== link.id && other.question_count > 0)} />}
        </div>)}
        <form className="share-link-controls share-new" onSubmit={create}>
          <h3>New review link</h3>
          <div className="share-fields">
            <label className="share-field">Label
              <input required maxLength={80} value={label} placeholder="e.g. Beta readers" onChange={(e) => setLabel(e.target.value)} /></label>
            <label className="share-field">What to share
              <select value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)}>
                <option value="">Current chapters</option>
                {milestones.map((milestone) => <option key={milestone.id} value={milestone.id}>Milestone “{milestone.name}”</option>)}
              </select></label>
          </div>
          <div className="share-form-foot">
            <label className="share-check"><input type="checkbox" checked={trackProgress} onChange={(e) => setTrackProgress(e.target.checked)} /> Show me how far readers get</label>
            <button className="btn btn-lamp" disabled={busy || links === null || !label.trim()}>Create review link</button>
          </div>
        </form>
        {error && <p className="share-error" role="alert">{error}</p>}
        {revoked.length > 0 && <section className="share-revoked" aria-labelledby="share-revoked-title">
          <h3 id="share-revoked-title">Revoked links with answers</h3>
          <p>Nobody can open these links any more. What readers answered is kept here to read.</p>
          {revoked.map((link) => <div className="share-link-controls" key={link.id}>
            <strong>{link.label || "Review link"}</strong>
            <p className="share-note">Created {new Date(link.created_at).toLocaleDateString()} · Revoked {new Date(link.revoked_at).toLocaleDateString()}</p>
            <div className="share-actions">
              <button className="btn btn-quiet" aria-expanded={questionsOpen === link.id} onClick={() => toggleQuestions(link.id)}>Questions ({link.question_count})</button>
            </div>
            {questionsOpen === link.id && <ShareQuestions link={link} revoked />}
          </div>)}
        </section>}
        <section className="share-feedback" aria-label="Private reviewer feedback">
          <h3>Private feedback</h3>
          <p>Only you can see these comments. Reviewers can’t read or reply to them.</p>
          <label className="share-field share-filter">Filter by link <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All links</option>
            {feedbackLinks.map(([id, name]) => <option key={id} value={id}>{name || "Review link"}</option>)}
          </select></label>
          {displayed.length === 0 ? <p className="share-note">No feedback yet.</p> : <ol>
            {displayed.map((comment) => <li key={comment.id} className={`share-comment${comment.id === foundComment ? " is-found" : ""}`}
              {...(comment.id === foundComment && { ref: foundItem, tabIndex: -1 })}>
              <div className="share-comment-meta"><strong>{comment.display_name || "Anonymous"}</strong>
                <span>{comment.share_label || "Review link"} · {comment.chapter_title} · {new Date(comment.created_at).toLocaleString()}{comment.resolved_at ? " · Resolved" : ""}</span></div>
              {comment.quote !== null && <blockquote className="share-comment-quote">{comment.quote}</blockquote>}
              <p>{comment.body}</p>
              <div className="share-actions">
                {comment.quote !== null && <button className="btn btn-quiet" onClick={() => openPassage(comment)}>Open passage</button>}
                <button className="btn btn-quiet" onClick={() => removeComment(comment)}>Delete feedback</button>
              </div>
            </li>)}
          </ol>}
        </section>
        <footer className="share-footer"><button className="btn btn-quiet" onClick={close}>Close</button></footer>
      </div>
    </dialog>
  );
}
