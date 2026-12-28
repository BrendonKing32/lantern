import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, describeError } from "../api";
import { NEEDS_CONNECTION, type SetAsideResult } from "../cuts";
import { isNetworkError } from "../sync";
import type { Cut } from "../../shared/types";

/** What the chapter editor needs from the novel's cuts. The same object for as long as the novel is open. */
export interface CutsHost {
  /** Show a message, such as why nothing was set aside. A passing one goes by itself. */
  say: (message: ReactNode, passing?: boolean) => void;
  /** Start setting a passage aside. False while another is still being saved. */
  begin: () => boolean;
  store: (chapterId: string, body: string) => Promise<Cut>;
  /** Delete a cut that was just stored. False if it's still in Cuts. */
  discard: (cut: Cut) => Promise<boolean>;
  finish: (result: SetAsideResult, undo: () => void) => void;
  /** The chapter changed after a passage was set aside; `undone` if that was Undo. */
  changedSince: (undone: boolean) => void;
}

export interface CutNotice {
  message: ReactNode;
  undo?: () => void;
  /** Goes by itself after a few seconds. */
  passing?: boolean;
}

export const CUTS_NEED_CONNECTION = "Cuts need a connection. Reconnect and try again.";
const problem = (e: unknown) => (isNetworkError(e) ? CUTS_NEED_CONNECTION : describeError(e));
const PASSING = 6000;

/** The novel's **Cuts**: the list while its panel is open, changes to it, and the message about the last one. */
export function useCuts(projectId: string, open: boolean, offline: boolean) {
  const [cuts, setCuts] = useState<Cut[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<CutNotice | null>(null);
  const [reload, setReload] = useState(0);
  const fetching = useRef(false);
  const saving = useRef(false);
  /** A passage whose request may have landed though its answer didn't arrive: sent again, it keeps its id. */
  const unanswered = useRef<{ id: string; projectId: string; chapterId: string; body: string } | null>(null);
  const project = useRef(projectId);
  project.current = projectId;

  useEffect(() => { setCuts(null); setError(null); setNotice(null); }, [projectId]);
  useEffect(() => {
    if (!open || offline) return;
    let live = true;
    fetching.current = true;
    setLoading(true);
    setError(null);
    api.cuts(projectId).then(
      (list) => { if (live) setCuts(list); },
      (e) => { if (live) setError(problem(e)); },
    ).finally(() => {
      if (!live) return;
      fetching.current = false;
      setLoading(false);
    });
    return () => { live = false; fetching.current = false; setLoading(false); };
  }, [projectId, open, offline, reload]);
  useEffect(() => {
    if (!notice?.passing) return;
    const timer = window.setTimeout(() => setNotice(null), PASSING);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /** Change the list here, or fetch it again if one is on its way that may not have the change. */
  const change = useCallback((update: (list: Cut[]) => Cut[]) => {
    setCuts((list) => list && update(list));
    if (fetching.current) setReload((n) => n + 1);
  }, []);
  const forget = (id: string) => { if (unanswered.current?.id === id) unanswered.current = null; };
  const add = (cut: Cut) => {
    if (cut.project_id === project.current) change((list) => [cut, ...list.filter((c) => c.id !== cut.id)]);
  };

  /** Delete a cut; one that's already gone counts. */
  const deleteForGood = async (id: string) => {
    forget(id);
    try {
      await api.deleteCut(id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    change((list) => list.filter((c) => c.id !== id));
  };

  const [host] = useState<CutsHost>(() => ({
    say: (message, passing) => setNotice({ message, passing }),
    begin: () => {
      if (saving.current) return false;
      saving.current = true;
      setNotice({ message: "Setting the passage aside…" });
      return true;
    },
    store: async (chapterId, body) => {
      const last = unanswered.current;
      const again = last && last.projectId === project.current && last.chapterId === chapterId && last.body === body;
      const sent = again ? last : { id: crypto.randomUUID(), projectId: project.current, chapterId, body };
      unanswered.current = sent;
      try {
        const cut = await api.createCut(sent.projectId, { id: sent.id, chapterId, body });
        forget(sent.id);
        return cut;
      } catch (e) {
        // Refused, so nothing was stored under this id.
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) forget(sent.id);
        throw e;
      }
    },
    discard: (cut) => deleteForGood(cut.id).then(() => true, () => false),
    finish: (result, undo) => {
      saving.current = false;
      switch (result.kind) {
        case "done":
          add(result.cut);
          return setNotice({ message: <>Set aside. It's in <strong>Cuts</strong>.</>, undo });
        case "gone":
          add(result.cut);
          return setNotice({ message: <>The passage was deleted while it was being set aside. There's a copy in <strong>Cuts</strong>.</> });
        case "changed":
          if (result.kept) add(result.kept);
          return setNotice({ message: <>
            The passage changed while it was being set aside, so it's still in the chapter. Try again.
            {result.kept && <> There's also a copy in <strong>Cuts</strong>.</>}
          </> });
        case "failed":
          return setNotice({ message: isNetworkError(result.error) ? NEEDS_CONNECTION : describeError(result.error) });
      }
    },
    changedSince: (undone) => setNotice((now) => {
      if (!now?.undo) return now;
      return undone
        ? { message: <>The passage is back in the chapter. There's still a copy in <strong>Cuts</strong>.</>, passing: true }
        : { message: now.message, passing: true };
    }),
  }));

  // Only the fields each change was about, as answers can arrive out of order.
  const patch = (id: string, fields: Partial<Cut>) => change((list) => list.map((c) => (c.id === id ? { ...c, ...fields } : c)));
  /** What the panel's buttons do. Each throws a message to show there. */
  const [actions] = useState(() => {
    const tell = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (e) {
        throw new Error(problem(e));
      }
    };
    return {
      setNote: (id: string, note: string) => tell(async () => patch(id, { note: (await api.updateCut(id, { note })).note })),
      remove: (id: string) => tell(() => deleteForGood(id)),
      /** Record that a cut was put back; its text is already in the chapter. */
      putBack: async (id: string) => {
        forget(id);
        try {
          patch(id, { put_back_at: (await api.updateCut(id, { putBack: true })).put_back_at });
          setNotice({ message: <>Put back in the chapter. The cut is still in <strong>Cuts</strong>, under <strong>Put back</strong>.</>, passing: true });
        } catch (e) {
          setNotice({ message: <>
            Put back in the chapter, but the cut couldn't be moved to <strong>Put back</strong>. {problem(e)}
          </> });
        }
      },
    };
  });

  return { cuts, loading, error, notice, dismiss: useCallback(() => setNotice(null), []), host, actions };
}

/** The message about the last passage set aside or put back. Always here, so screen readers hear it change. */
export function CutsNotice({ notice, canUndo, onDismiss }: { notice: CutNotice | null; canUndo: boolean; onDismiss: () => void }) {
  return (
    <div className="cuts-notice" role="status">
      {notice && (
        <div className="cuts-notice-box">
          <p>{notice.message}</p>
          {notice.undo && canUndo && <button className="btn btn-quiet" onClick={notice.undo}>Undo</button>}
          <button className="icon-btn" aria-label="Dismiss" onClick={onDismiss}>×</button>
        </div>
      )}
    </div>
  );
}
