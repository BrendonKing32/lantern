import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { cache } from "../local";
import { loadRelationships, loadSeriesRelationships } from "../sync";
import type { EntryRelationship } from "../../shared/types";

/** Left out for a series' relationships, which always hold. */
interface Chapters { fromChapterId?: string | null; untilChapterId?: string | null }
interface NewRelationship extends Chapters { from: string; to: string; label: string; backLabel: string }
interface RelationshipPatch extends Chapters { label?: string; backLabel?: string }

/** Changes to a guide's relationships. Each rejects with the reason when it can't. */
export interface RelationshipActions {
  add: (input: NewRelationship) => Promise<EntryRelationship>;
  edit: (id: string, patch: RelationshipPatch) => Promise<void>;
  /** One that's already gone counts as removed. */
  remove: (id: string) => Promise<void>;
}

/** Where each kind of guide's relationships are read, kept and changed. */
const GUIDES = {
  novel: {
    load: (id: string) => loadRelationships(id),
    keep: (id: string, list: EntryRelationship[]) => cache.setRelationships(id, list),
    create: (id: string, input: NewRelationship) => api.createRelationship(id, input),
    update: (id: string, patch: RelationshipPatch) => api.updateRelationship(id, patch),
    remove: (id: string) => api.deleteRelationship(id),
  },
  series: {
    load: (id: string) => loadSeriesRelationships(id),
    keep: (id: string, list: EntryRelationship[]) => cache.setSeriesRelationships(id, list),
    create: (id: string, input: NewRelationship) => api.createSeriesRelationship(id, input),
    update: (id: string, patch: RelationshipPatch) => api.updateSeriesRelationship(id, patch),
    remove: (id: string) => api.deleteSeriesRelationship(id),
  },
};

const same = (a: EntryRelationship[], b: EntryRelationship[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * How the entries of a novel's or a series' Story Guide relate, kept for offline. The same list
 * object until something changes. `loaded` is null until it's known whether the list could be read.
 */
export function useRelationships(owner: EntryRelationship["owner"], guideId: string) {
  const guide = GUIDES[owner];
  const [relationships, setRelationships] = useState<EntryRelationship[]>([]);
  const [loaded, setLoaded] = useState<boolean | null>(null);
  const current = useRef(guideId);
  current.current = guideId;
  // Counts changes made here, so a list asked for before one of them isn't taken for the latest.
  const changes = useRef(0);

  const refresh = useCallback(async () => {
    for (;;) {
      const before = changes.current;
      const { data } = await guide.load(guideId);
      if (current.current !== guideId) return;
      if (changes.current !== before) continue;
      setLoaded(true);
      return setRelationships((now) => (same(now, data) ? now : data));
    }
  }, [guide, guideId]);
  useEffect(() => {
    setRelationships([]);
    setLoaded(null);
    refresh().catch(() => { if (current.current === guideId) setLoaded(false); });
  }, [refresh, guideId]);

  const actions = useMemo((): RelationshipActions => {
    const change = (update: (list: EntryRelationship[]) => EntryRelationship[]) => {
      if (current.current !== guideId) return;
      changes.current++;
      setRelationships((list) => {
        const next = update(list);
        void guide.keep(guideId, next);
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
        const made = await guide.create(guideId, input);
        change((list) => [...list.filter((r) => r.id !== made.id), made]);
        return made;
      }),
      edit: (id, patch) => attempt(async () => {
        const saved = await guide.update(id, patch);
        change((list) => list.map((r) => (r.id === id ? saved : r)));
      }),
      remove: (id) => attempt(async () => {
        try {
          await guide.remove(id);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
        change((list) => list.filter((r) => r.id !== id));
      }),
    };
  }, [guide, guideId, refresh]);

  return { relationships, loaded, actions, refresh };
}
