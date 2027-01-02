import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, describeError } from "../api";
import { cache } from "../local";
import { isNetworkError, loadStyleSheet } from "../sync";
import { NO_STYLE_SHEET, type StyleSheet } from "../../shared/styleSheet";

const SAVE_AFTER = 700;

type Choices = Pick<StyleSheet, "rules" | "hidden">;
const same = (a: Choices, b: Choices) => a.rules === b.rules && JSON.stringify(a.hidden) === JSON.stringify(b.hidden);
/** Where the writer's rules and ticks came from: "none" means neither the server nor this device had them. */
type Source = "server" | "device" | "none";

/**
 * A novel's style rules and the names left out of its sheet, saved as they change. Changes need a
 * connection and the server's copy; a sheet can still be made from the copy this device kept.
 */
export function useStyleSheet(projectId: string, online: boolean) {
  const [choices, setChoices] = useState<Choices>(NO_STYLE_SHEET);
  const [source, setSource] = useState<Source | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<Choices>(NO_STYLE_SHEET);
  const saved = useRef<Choices>(NO_STYLE_SHEET);
  const version = useRef(0);
  const stale = useRef(false);
  /** What was last sent without an answer. It may have been saved all the same. */
  const unanswered = useRef<Choices | null>(null);
  const running = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    if (source === "server") return;
    let live = true;
    const take = (sheet: StyleSheet, from: Source) => {
      if (!live) return;
      latest.current = saved.current = { rules: sheet.rules, hidden: sheet.hidden };
      version.current = sheet.version;
      setChoices(latest.current);
      setSource(from);
    };
    loadStyleSheet(projectId).then(
      ({ data, offline }) => { take(data, offline ? "device" : "server"); if (live) setLoadError(null); },
      async (e: unknown) => {
        // The server answered with an error: what this device kept still says which names to leave out.
        const kept = isNetworkError(e) ? null : await cache.styleSheet(projectId).catch(() => null);
        take(kept ?? NO_STYLE_SHEET, kept ? "device" : "none");
        if (live) setLoadError(isNetworkError(e) ? null : describeError(e));
      },
    );
    return () => { live = false; };
    // Once the server's copy is here, only the writer changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, online, attempt]);

  const dirty = () => !same(latest.current, saved.current);

  /** Send what hasn't been saved. False if it couldn't be. */
  const flush = useCallback((): Promise<boolean> => {
    if (running.current) return running.current;
    if (!dirty()) return Promise.resolve(true);
    if (stale.current) return Promise.resolve(false);
    const send = async () => {
      setSaving(true);
      try {
        while (dirty()) {
          const sent = latest.current;
          const result = await api.saveStyleSheet(projectId, { ...sent, version: version.current }).catch(async (e: unknown) => {
            if (isNetworkError(e)) unanswered.current = sent;
            if (!unanswered.current || !(e instanceof ApiError && e.status === 409)) throw e;
            // The version moved on. If it holds what this page sent, no other device changed it.
            const now = await api.styleSheet(projectId);
            if (!same(now, unanswered.current)) throw e;
            return now;
          });
          unanswered.current = null;
          saved.current = { rules: result.rules, hidden: result.hidden };
          version.current = result.version;
          void cache.setStyleSheet(projectId, result).catch(() => {});
        }
        setSaveError(null);
        return true;
      } catch (e) {
        stale.current = e instanceof ApiError && e.status === 409;
        setSaveError(isNetworkError(e) ? "The last change isn't saved. Lantern will save it when you reconnect." : describeError(e));
        return false;
      } finally {
        setSaving(false);
        running.current = null;
      }
    };
    running.current = send();
    return running.current;
  }, [projectId]);

  useEffect(() => {
    if (!online || !dirty()) return;
    const timer = window.setTimeout(() => void flush(), SAVE_AFTER);
    return () => window.clearTimeout(timer);
  }, [choices, online, flush]);
  // Leaving the novel some other way still sends the last change.
  useEffect(() => () => { void flush(); }, [flush]);

  const change = (next: Partial<Choices>) => {
    latest.current = { ...latest.current, ...next };
    setChoices(latest.current);
  };

  return {
    ...choices, source, loadError, saveError, saving,
    editable: online && source === "server",
    change, flush,
    retry: () => setAttempt((n) => n + 1),
  };
}
