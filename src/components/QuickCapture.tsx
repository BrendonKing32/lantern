import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { openItem } from "../router";
import { CAPTURE_LIMITS, captureProblem, captureTitle } from "../../shared/captures";
import type { CaptureKind, ProjectSummary } from "../../shared/types";
import {
  captureFailure, captureReducer, closeWarning, emptyCapture, OFFLINE_MESSAGE, refreshAfterCapture, UNCERTAIN_MESSAGE,
  type CaptureAction, type CaptureFields, type CaptureState, type SentCapture,
} from "../quickCapture";

// Quick capture from the shelf (docs/design/phone-writing.md, Step 2): a Story Guide
// note or an unassigned scene card in a novel the writer chooses. It needs a
// connection and is never queued on the device.

interface Props {
  /** Novels on the shelf: not archived or deleted. */
  novels: ProjectSummary[];
  offline: boolean;
  onClose: () => void;
  /** A capture was confirmed, so the shelf can refresh its order. */
  onSaved?: () => void;
}

export function QuickCapture({ novels, offline, onClose, onSaved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<CaptureState>(emptyCapture);
  const current = useRef(state);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Opening in an effect without closing in its cleanup keeps the dialog open under StrictMode.
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);

  const dispatch = (action: CaptureAction): CaptureState => {
    const next = captureReducer(current.current, action);
    current.current = next;
    setState(next);
    return next;
  };

  const send = async (sent: SentCapture) => {
    let result;
    try {
      result = await api.capture(sent.projectId, { captureId: sent.captureId, kind: sent.kind, title: sent.title, text: sent.text });
    } catch (e) {
      if (mounted.current) dispatch({ type: "failed", failure: captureFailure(e) });
      return;
    }
    if (mounted.current) dispatch({ type: "saved", result });
    onSaved?.();
    // Even if the form has closed, the saved list on this device must not stay behind.
    const check = await refreshAfterCapture(sent.projectId, result);
    if (mounted.current) dispatch({ type: "checked", check });
  };

  const submit = () => {
    if (offline) return;
    const next = dispatch({ type: "send", captureId: crypto.randomUUID() });
    if (next.phase === "saving") void send(next.sent);
  };
  const retry = () => {
    if (offline) return;
    const next = dispatch({ type: "retry" });
    if (next.phase === "saving") void send(next.sent);
  };

  const warning = closeWarning(state);
  useEffect(() => {
    if (!warning) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [warning]);

  const requestClose = () => {
    const ask = closeWarning(current.current);
    if (ask && !confirm(ask)) return;
    ref.current?.close();
  };

  return (
    <dialog
      ref={ref}
      className="share-dialog capture-dialog"
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      aria-labelledby="capture-title"
    >
      <CaptureForm
        state={state}
        novels={novels}
        offline={offline}
        onEdit={(patch) => dispatch({ type: "edit", patch })}
        onSubmit={submit}
        onRetry={retry}
        onAnother={() => dispatch({ type: "another" })}
        onOpen={(projectId, kind, id) => {
          ref.current?.close();
          openItem(projectId, { view: kind === "note" ? "bible" : "scenes", id });
        }}
        onClose={requestClose}
      />
    </dialog>
  );
}

interface FormProps {
  state: CaptureState;
  novels: ProjectSummary[];
  offline: boolean;
  onEdit: (patch: Partial<CaptureFields>) => void;
  onSubmit: () => void;
  onRetry: () => void;
  onAnother: () => void;
  onOpen: (projectId: string, kind: CaptureKind, id: string) => void;
  onClose: () => void;
}

const placeName = (kind: CaptureKind) => (kind === "note" ? "Story Guide" : "Scenes");

/** The form for each step of a capture; QuickCapture holds the state and sends it. */
export function CaptureForm({ state, novels, offline, onEdit, onSubmit, onRetry, onAnother, onOpen, onClose }: FormProps) {
  const { fields, phase } = state;
  const editing = phase === "editing";
  const limits = CAPTURE_LIMITS[fields.kind];
  const titleLength = captureTitle(fields.kind, fields.title).length;
  // Over-limit text is shown as it's typed; an empty title only once the writer tries to save.
  const overLimit = editing && (titleLength > limits.title || fields.text.length > limits.text)
    ? captureProblem(fields.kind, fields.title, fields.text)
    : null;
  const error = editing ? state.error ?? null : null;
  const errorField = editing ? state.field : undefined;
  const novel = novels.find((n) => n.id === fields.projectId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (editing && !overLimit) onSubmit();
  };

  return (
    <form className="share-dialog-body capture-form" onSubmit={submit} noValidate>
      <header className="share-head">
        <div>
          <h2 id="capture-title">Quick capture</h2>
          <p>
            Save an idea in a novel as a <strong>Story Guide</strong> note or a <strong>Scenes</strong> card.
            It doesn't change your chapters or count toward your daily words.
          </p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close quick capture" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>

      {novels.length === 0 ? (
        <>
          <p className="share-note">Quick capture saves into a novel on your shelf. Start a novel first, then capture ideas into it.</p>
          <footer className="share-footer">
            <button type="button" className="btn btn-quiet" onClick={onClose}>Close</button>
          </footer>
        </>
      ) : (
        <>
          <label className="import-field">Novel
            <select
              aria-label="Novel"
              value={fields.projectId}
              disabled={!editing}
              aria-invalid={errorField === "project" || undefined}
              onChange={(e) => onEdit({ projectId: e.target.value })}
            >
              <option value="">Choose a novel</option>
              {novels.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
          </label>

          <fieldset className="capture-kinds" disabled={!editing}>
            <legend>Save as</legend>
            <label className="import-check">
              <input type="radio" name="capture-kind" value="note" checked={fields.kind === "note"} onChange={() => onEdit({ kind: "note" })} />
              <span><strong>Note</strong> in the novel's Story Guide</span>
            </label>
            <label className="import-check">
              <input type="radio" name="capture-kind" value="scene" checked={fields.kind === "scene"} onChange={() => onEdit({ kind: "scene" })} />
              <span><strong>Scene card</strong>, planned, under Unassigned in Scenes</span>
            </label>
          </fieldset>

          <label className="import-field">Title
            <input
              aria-label="Title"
              value={fields.title}
              readOnly={!editing}
              aria-invalid={errorField === "title" || overLimit?.field === "title" || undefined}
              aria-describedby="capture-title-count"
              onChange={(e) => onEdit({ title: e.target.value })}
            />
            <span id="capture-title-count" className={`capture-count${titleLength > limits.title ? " capture-over" : ""}`}>
              {titleLength.toLocaleString()} / {limits.title.toLocaleString()} characters
            </span>
          </label>

          <label className="import-field">{fields.kind === "note" ? "Text (optional)" : "Summary (optional)"}
            <textarea
              className="capture-text"
              aria-label={fields.kind === "note" ? "Text (optional)" : "Summary (optional)"}
              value={fields.text}
              readOnly={!editing}
              rows={6}
              aria-invalid={errorField === "text" || overLimit?.field === "text" || undefined}
              aria-describedby="capture-text-count"
              onChange={(e) => onEdit({ text: e.target.value })}
            />
            <span id="capture-text-count" className={`capture-count${fields.text.length > limits.text ? " capture-over" : ""}`}>
              {fields.text.length.toLocaleString()} / {limits.text.toLocaleString()} characters
            </span>
          </label>

          {overLimit && <p className="share-error" role="alert">{overLimit.message}</p>}
          {!overLimit && error && <p className="share-error" role="alert">{error}</p>}
          {phase === "uncertain" && <p className="share-error" role="alert">{UNCERTAIN_MESSAGE}</p>}
          {offline && phase !== "saved" && <p className="share-note" role="status">{OFFLINE_MESSAGE}</p>}
          {phase === "saving" && <p className="share-note" role="status">Saving…</p>}
          {state.phase === "saved" && (
            <p className="share-note capture-saved" role="status">
              <strong>Saved.</strong>{" "}
              {state.check === "missing"
                ? `It was saved, but has since been deleted from ${placeName(state.result.kind)}, so it isn't there any more. Lantern won't make it again.`
                : state.result.kind === "note"
                  ? `It's a note in the Story Guide of ${novel ? `“${novel.title}”` : "the novel"}.`
                  : `It's a card under Unassigned in Scenes of ${novel ? `“${novel.title}”` : "the novel"}.`}
              {state.check === "unchecked" && ` The ${placeName(state.result.kind)} list on this device will update when you next open the novel online.`}
            </p>
          )}

          <footer className="share-footer capture-footer">
            {state.phase === "saved" ? (
              <>
                <button type="button" className="btn btn-quiet" onClick={onClose}>Close</button>
                <button type="button" className="btn" onClick={() => onOpen(state.sent.projectId, state.result.kind, state.result.id)}>
                  Open in {placeName(state.result.kind)}
                </button>
                <button type="button" className="btn btn-lamp" onClick={onAnother}>Capture another</button>
              </>
            ) : phase === "uncertain" ? (
              <>
                <button type="button" className="btn btn-quiet" onClick={onClose}>Close</button>
                <button type="button" className="btn btn-lamp" disabled={offline} onClick={onRetry}>Try again</button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn btn-lamp" disabled={offline || phase === "saving" || !!overLimit}>
                  {phase === "saving" ? "Saving…" : fields.kind === "note" ? "Save note" : "Save scene card"}
                </button>
              </>
            )}
          </footer>
        </>
      )}
    </form>
  );
}
