import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { UNTITLED, type JoinPlan, type SplitPlan } from "../splitJoin";
import { useModalDialog } from "../modalDialog";

/** Where a request has got to. */
export interface Progress {
  busy: boolean;
  /** No answer came, so the only safe request is the same one again: what was sent can't change. */
  locked: boolean;
  error: string | null;
}

interface ShellProps {
  heading: string;
  progress: Progress;
  action: string;
  working: string;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}

function Shell({ heading, progress, action, working, onSubmit, onCancel, children }: ShellProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const { busy, error } = progress;
  const onClose = useModalDialog(ref, () => {
    // A second Escape closes a dialog whatever `onCancel` says. Until the answer comes it stays.
    if (busy) ref.current?.showModal();
    else onCancel();
  });
  // Closed before it leaves the page, so the browser gives focus back to what had it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => dialog?.close();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) onSubmit();
  };
  return (
    <dialog
      ref={ref}
      className="share-dialog split-join"
      aria-labelledby={headingId}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClose={onClose}
    >
      <form className="share-dialog-body" onSubmit={submit}>
        <div className="share-head"><h2 id={headingId}>{heading}</h2></div>
        {children}
        {error && <p className="share-error" role="alert">{error}</p>}
        {/* The buttons aren't disabled while waiting, or keyboard focus would be lost. */}
        <div className="share-footer">
          <button type="button" className="btn btn-quiet" aria-disabled={busy} onClick={() => { if (!busy) ref.current?.close(); }}>Cancel</button>
          <button type="submit" className="btn btn-lamp" aria-disabled={busy}>{busy ? working : action}</button>
        </div>
      </form>
    </dialog>
  );
}

interface SplitProps {
  title: string;
  plan: SplitPlan;
  progress: Progress;
  onSplit: (title: string) => void;
  onCancel: () => void;
}

export function SplitChapterDialog({ title, plan, progress, onSplit, onCancel }: SplitProps) {
  const [newTitle, setNewTitle] = useState("");
  return (
    <Shell heading={`Split “${title}” here?`} progress={progress} action="Split" working="Splitting…" onSubmit={() => onSplit(newTitle)} onCancel={onCancel}>
      <dl className="split-preview">
        <div><dt>This chapter ends</dt><dd>{plan.before}</dd></div>
        <div><dt>The new chapter begins</dt><dd>{plan.after}</dd></div>
      </dl>
      <label className="import-field">
        New chapter's title
        <input value={newTitle} maxLength={200} placeholder={UNTITLED} autoComplete="off"
          readOnly={progress.busy || progress.locked} onChange={(e) => setNewTitle(e.target.value)} />
      </label>
    </Shell>
  );
}

interface JoinProps {
  first: string;
  next: string;
  plan: JoinPlan;
  progress: Progress;
  onJoin: (separator: "break" | "blank") => void;
  onCancel: () => void;
}

export function JoinChaptersDialog({ first, next, plan, progress, onJoin, onCancel }: JoinProps) {
  const [sceneBreak, setSceneBreak] = useState(true);
  const fixed = progress.busy || progress.locked;
  return (
    <Shell heading={`Join “${first}” to “${next}”?`} progress={progress} action="Join" working="Joining…"
      onSubmit={() => onJoin(sceneBreak ? "break" : "blank")} onCancel={onCancel}>
      <p>“{next}” goes to <strong>Recently deleted</strong>, and its text, scene cards and notes go to the end of “{first}”.</p>
      {plan.heading !== null && <p>“{next}” starts with its own heading, “{plan.heading}”. It stays in the text.</p>}
      {plan.hasBoth && (
        <label className="import-check">
          <input type="checkbox" checked={sceneBreak} aria-disabled={fixed} onChange={(e) => { if (!fixed) setSceneBreak(e.target.checked); }} />
          Scene break between them
        </label>
      )}
      {plan.merging && !sceneBreak && (
        <p role="status">
          Without a break, the last scene of “{first}” and the first of “{next}” become one, and it keeps the card “{plan.merging.kept}”.
          The card “{plan.merging.dropped}” stays in <strong>Scenes</strong>, but no longer goes with a passage.
        </p>
      )}
    </Shell>
  );
}
