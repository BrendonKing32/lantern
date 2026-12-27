import { useEffect, useRef, useState } from "react";
import { api, describeError } from "../api";
import { changesByDay } from "../claudeChanges";
import { useModalDialog } from "../modalDialog";
import { localDay } from "../when";
import type { ClaudeChange } from "../../shared/types";

interface Props {
  projectId: string;
  /** Chapters and story guide entries that still exist, so links to removed ones are disabled. */
  chapterIds: Set<string>;
  entryIds: Set<string>;
  onOpenChapter: (chapterId: string, withHistory: boolean) => void;
  onOpenEntry: (entryId: string) => void;
  onOpenScenes: () => void;
  /** Called with the newest change once the list has been shown. */
  onSeen: (newest: string | null) => void;
  onClose: () => void;
}

const TEXT_EDITS = new Set(["edit_chapter", "append_to_chapter"]);

function dayHeading(iso: string): string {
  const day = localDay(new Date(iso));
  if (day === localDay()) return "Today";
  if (day === localDay(Date.now() - 86_400_000)) return "Yesterday";
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const time = (iso: string) => clock.format(new Date(iso));
/** "8:23 – 8:37 PM", or one time when both fall in the same minute. */
const timeRange = (from: string, to: string) => clock.formatRange(new Date(from), new Date(to));

/** When a change was made and what it touched. */
const when = (c: ClaudeChange) => `${time(c.created_at)}${c.detail ? ` · ${c.detail}` : ""}`;

export function ClaudeChangesDialog({
  projectId,
  chapterIds,
  entryIds,
  onOpenChapter,
  onOpenEntry,
  onOpenScenes,
  onSeen,
  onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [changes, setChanges] = useState<ClaudeChange[] | null>(null);
  const [error, setError] = useState("");
  const seen = useRef(onSeen);
  seen.current = onSeen;

  const handleClose = useModalDialog(ref, onClose);

  useEffect(() => {
    let live = true;
    api
      .claudeChanges(projectId)
      .then((list) => {
        if (!live) return;
        setChanges(list);
        seen.current(list[0]?.created_at ?? null);
      })
      .catch((e) => {
        if (live) setError(describeError(e));
      });
    return () => {
      live = false;
    };
  }, [projectId]);

  const actions = (c: ClaudeChange) => {
    if (c.target_kind === "entry") {
      const there = entryIds.has(c.target_id);
      return (
        <button className="btn btn-quiet" disabled={!there} title={there ? undefined : "This entry is no longer in the story guide"} onClick={() => onOpenEntry(c.target_id)}>
          Open entry
        </button>
      );
    }
    // Acts have no page of their own; the chapter list shows them.
    if (c.target_kind === "act") return null;
    if (c.target_kind === "scene") {
      return (
        <button className="btn btn-quiet" onClick={onOpenScenes}>
          Open scenes
        </button>
      );
    }
    const there = chapterIds.has(c.target_id);
    const gone = there ? undefined : "This chapter is no longer in the book";
    return (
      <>
        <button className="btn btn-quiet" disabled={!there} title={gone} onClick={() => onOpenChapter(c.target_id, false)}>
          Open chapter
        </button>
        {TEXT_EDITS.has(c.action) && (
          <button className="btn btn-quiet" disabled={!there} title={gone ?? "The text from before an accepted draft is kept here"} onClick={() => onOpenChapter(c.target_id, true)}>
            History
          </button>
        )}
      </>
    );
  };

  return (
    <dialog ref={ref} className="share-dialog claude-changes" onClose={handleClose} aria-labelledby="claude-changes-title">
      <div className="share-dialog-body">
        <header className="share-head">
          <div>
            <h2 id="claude-changes-title">AI changes</h2>
            <p>
              What AI clients changed in this novel through the connector. Changes to a chapter's text wait in
              an AI draft of that chapter until you accept them; open the chapter to review it. When you accept
              a draft, the previous text is kept in the chapter's History, where you can restore it.
            </p>
          </div>
          <button className="icon-btn" aria-label="Close AI changes" onClick={onClose}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>

        {error && <p className="share-error" role="alert">{error}</p>}
        {!error && changes === null && <p className="share-note">Loading…</p>}
        {changes?.length === 0 && (
          <p className="share-note">
            No AI client has changed this novel yet. To let one, connect Lantern in your MCP client and choose
            Read and edit.
          </p>
        )}
        {changesByDay(changes ?? []).map(({ day, rows }) => {
          const heading = dayHeading(rows[0][0].created_at);
          return (
            <section key={day} className="claude-changes-day" aria-label={heading}>
              <h3>{heading}</h3>
              <ol>
                {rows.map((row) => {
                  const newest = row[0];
                  return (
                    <li key={newest.id} className="claude-change">
                      <div className="claude-change-text">
                        <strong>{newest.summary}</strong>
                        {row.length === 1 ? (
                          <span>{when(newest)}</span>
                        ) : (
                          <details>
                            <summary>
                              {row.length} times, {timeRange(row.at(-1)!.created_at, newest.created_at)}
                            </summary>
                            <ol>
                              {row.map((c) => <li key={c.id}>{when(c)}</li>)}
                            </ol>
                          </details>
                        )}
                      </div>
                      <div className="claude-change-actions">{actions(newest)}</div>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
    </dialog>
  );
}
