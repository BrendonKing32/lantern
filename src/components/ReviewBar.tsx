import type { KeyboardEvent, ReactNode, RefObject } from "react";

export interface ReviewAction {
  name: string;
  /** Not a fix: shown plainly. */
  quiet?: boolean;
  run: () => void;
}

export interface ReviewBarProps {
  /** What is being gone through, such as "Grammar". */
  label: string;
  /** Counted from 0, or null when none is current yet. */
  current: number | null;
  count: number;
  /** Shown while none is current. "14 marked" if absent. */
  tally?: string;
  /** Shown instead of the count when there is nothing to step through. */
  empty: string;
  /** What the current mark is about. */
  children?: ReactNode;
  /** Why the last action didn't happen. */
  error?: string;
  /** Buttons for the current mark. */
  actions?: ReviewAction[];
  /** The Options menu's content, if there is one. */
  options?: ReactNode;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  bar?: RefObject<HTMLDivElement | null>;
}

/** What a key does while focus is in the bar: F8 and Shift+F8 step, Escape closes it (or first the Options menu). */
export function reviewKey(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
  optionsOpen = false,
): "next" | "previous" | "close" | "close-options" | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === "Escape") return optionsOpen ? "close-options" : "close";
  if (e.key === "F8") return e.shiftKey ? "previous" : "next";
  return null;
}

/** A bar at the foot of the page for going through marks in the text one at a time. It only draws. */
export function ReviewBar({
  label, current, count, tally, empty, children, error, actions = [], options, onPrevious, onNext, onClose, bar,
}: ReviewBarProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const menu = e.currentTarget.querySelector<HTMLDetailsElement>(".review-bar-options");
    const key = reviewKey(e, Boolean(menu?.open));
    if (!key) return;
    // Handled here, so Escape doesn't also leave focus mode.
    e.preventDefault();
    if (key === "close-options") {
      menu!.open = false;
      menu!.querySelector("summary")?.focus();
    } else if (key === "close") onClose();
    else if (key === "next") onNext();
    else onPrevious();
  };
  return (
    <div ref={bar} className="review-bar" role="region" aria-label={label} onKeyDown={onKeyDown}>
      <strong>{label}</strong>
      <span className="review-bar-count" aria-live="polite">
        {count === 0 ? "" : current === null ? tally ?? `${count} marked` : `${current + 1} of ${count}`}
      </span>
      <div className="review-bar-steps">
        <button className="btn btn-quiet" disabled={count === 0} onClick={onPrevious}>Previous</button>
        <button className="btn btn-quiet review-bar-next" disabled={count === 0} onClick={onNext}>Next</button>
        {options && (
          <details className="review-bar-options">
            <summary className="btn btn-quiet">Options</summary>
            <div className="review-bar-options-menu">{options}</div>
          </details>
        )}
        <button className="btn btn-quiet review-bar-close" onClick={onClose}>Close</button>
      </div>
      <p className="review-bar-message" aria-live="polite">{count === 0 ? empty : children}</p>
      {error && <p className="review-bar-error" role="alert">{error}</p>}
      {actions.length > 0 && (
        <div className="review-bar-actions">
          {actions.map((action, i) => (
            <button key={i} className={`btn btn-quiet${action.quiet ? "" : " review-bar-fix"}`} onClick={action.run}>
              {action.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
