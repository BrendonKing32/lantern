import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { cache } from "../local";
import { loadRelationships } from "../sync";
import type { EntryRelationship } from "../../shared/types";

/** Changes to a guide's relationships. Each rejects with the reason when it can't. */
export interface RelationshipActions {
  add: (input: { from: string; to: string; label: string; backLabel: string }) => Promise<EntryRelationship>;
  edit: (id: string, patch: { label?: string; backLabel?: string }) => Promise<void>;
  /** One that's already gone counts as removed. */
  remove: (id: string) => Promise<void>;
}

const same = (a: EntryRelationship[], b: EntryRelationship[]) => JSON.stringify(a) === JSON.stringify(b);

/** How the novel's Story Guide entries relate, kept for offline. The same list object until something changes. */
export function useRelationships(projectId: string) {
  const [relationships, setRelationships] = useState<EntryRelationship[]>([]);
  const project = useRef(projectId);
  project.current = projectId;
  // Counts changes made here, so a list asked for before one of them isn't taken for the latest.
  const changes = useRef(0);

  const refresh = useCallback(async () => {
    for (;;) {
      const before = changes.current;
      const { data } = await loadRelationships(projectId);
      if (project.current !== projectId) return;
      if (changes.current !== before) continue;
      return setRelationships((now) => (same(now, data) ? now : data));
    }
  }, [projectId]);
  useEffect(() => {
    setRelationships([]);
    refresh().catch(() => {});
  }, [refresh]);

  const actions = useMemo((): RelationshipActions => {
    const change = (update: (list: EntryRelationship[]) => EntryRelationship[]) => {
      if (project.current !== projectId) return;
      changes.current++;
      setRelationships((list) => {
        const next = update(list);
        void cache.setRelationships(projectId, next);
        return next;
      });
    };
    /** After a refusal or a lost answer, the list here may not be what's stored. */
    const attempt = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (e) {
        refresh().catch(() => {});
        throw e;
      }
    };
    return {
      add: (input) => attempt(async () => {
        const made = await api.createRelationship(projectId, input);
        change((list) => [...list.filter((r) => r.id !== made.id), made]);
        return made;
      }),
      edit: (id, patch) => attempt(async () => {
        const saved = await api.updateRelationship(id, patch);
        change((list) => list.map((r) => (r.id === id ? saved : r)));
      }),
      remove: (id) => attempt(async () => {
        try {
          await api.deleteRelationship(id);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
        change((list) => list.filter((r) => r.id !== id));
      }),
    };
  }, [projectId, refresh]);

  return { relationships, actions, refresh };
}
