import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { cache } from "../local";
import { deleteRound, doneInRound, finishRound, openRound, roundProblem, startRound, type PendingRound, type RoundAim } from "../revisionRounds";
import type { ChapterMeta, RevisionRound } from "../../shared/types";

/** How long each chapter was when a round began, from its milestone. */
export interface RoundStart {
  milestoneId: string;
  words: Record<string, number>;
}

/**
 * The novel's revision rounds, for **Revision pass**, **Tools** and the chapter list. They load when
 * the novel opens, on entering or leaving Revision pass, after reconnecting, and when `refresh` changes.
 */
export function useRevisionRounds({ projectId, chapters, offline, shown, refresh, onMilestones }: {
  projectId: string;
  chapters: ChapterMeta[];
  offline: boolean;
  /** Whether Revision pass is showing. */
  shown: boolean;
  refresh: number;
  /** Fetch the milestones again, as starting a round saves one. */
  onMilestones: () => Promise<void>;
}) {
  const [rounds, setRounds] = useState<RevisionRound[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState<RoundStart | null>(null);
  /** Changes are sent one at a time, so two ticks of one chapter can't arrive out of order. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const sent = useRef(0);

  const change = useCallback((update: (list: RevisionRound[]) => RevisionRound[]) => {
    setRounds((list) => {
      const next = update(list ?? []);
      void cache.setRounds(projectId, next);
      return next;
    });
  }, [projectId]);
  const send = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    sent.current++;
    const result = queue.current.then(work);
    queue.current = result.catch(() => {});
    return result;
  }, []);

  const load = useCallback(async () => {
    try {
      for (;;) {
        await queue.current;
        const before = sent.current;
        const list = await api.rounds(projectId);
        // A change sent meanwhile may not be in this list.
        if (sent.current !== before) continue;
        change(() => list);
        setError(null);
        return;
      }
    } catch (e) {
      setError(roundProblem(e));
    }
  }, [projectId, change]);

  useEffect(() => {
    void cache.rounds(projectId).then((kept) => {
      if (kept) setRounds((list) => list ?? kept);
    });
  }, [projectId]);
  useEffect(() => {
    if (!offline) void load();
  }, [load, offline, shown, refresh]);

  const open = openRound(rounds);
  const milestoneId = open?.milestone_id ?? null;
  useEffect(() => {
    if (!shown || !milestoneId) return;
    let live = true;
    const use = (next: RoundStart | null) => { if (live && next?.milestoneId === milestoneId) setStart(next); };
    void cache.roundStart(projectId).then(async (kept) => {
      // A milestone's copy never changes, so once kept it needn't be fetched again.
      if (kept?.milestoneId === milestoneId) return use(kept);
      if (offline) return;
      const copies = await api.milestoneChapters(milestoneId);
      const next = { milestoneId, words: Object.fromEntries(copies.map((copy) => [copy.chapter_id, copy.word_count])) };
      void cache.setRoundStart(projectId, next);
      use(next);
    }).catch(() => {}); // the chapters are still listed, without how they've changed
    return () => { live = false; };
  }, [projectId, milestoneId, shown, offline]);

  const replace = (round: RevisionRound) => change((list) =>
    list.some((r) => r.id === round.id) ? list.map((r) => (r.id === round.id ? round : r)) : [round, ...list]);

  /** Tick a chapter in the open round, or take its tick off. Throws a message to show. */
  const tick = async (chapterId: string, done: boolean) => {
    if (!open) return;
    const { id } = open;
    const mark = (on: boolean) => change((list) => list.map((round) => {
      if (round.id !== id) return round;
      const others = round.done_chapter_ids.filter((ticked) => ticked !== chapterId);
      return { ...round, done_chapter_ids: on ? [...others, chapterId] : others };
    }));
    mark(done);
    try {
      await send(() => api.tickRoundChapter(id, chapterId, done));
      mark(done);
    } catch (e) {
      mark(!done);
      // It may have been finished, or the chapter deleted, on another device.
      void load();
      throw new Error(`The tick wasn't saved. ${roundProblem(e)}`);
    }
  };
  /** True if a round from another device was open already, and is shown instead. */
  const begin = async (aim: RoundAim, pending: { current: PendingRound | null }): Promise<boolean> => {
    const hadMilestone = pending.current?.milestoneId;
    try {
      const { round, already } = await send(() => startRound(projectId, aim, pending));
      replace(round);
      return already;
    } catch (e) {
      void load();
      throw new Error(roundProblem(e));
    } finally {
      if (pending.current?.milestoneId !== hadMilestone) void onMilestones().catch(() => {});
    }
  };
  const finish = async () => {
    if (!open) return;
    try {
      replace(await send(() => finishRound(open)));
    } catch (e) {
      void load();
      throw new Error(`The round isn't finished. ${roundProblem(e)}`);
    }
  };

  /** Open a finished round again. The server refuses while another is open. */
  const reopen = async (id: string) => {
    try {
      replace(await send(() => api.updateRound(id, { finished: false })));
    } catch (e) {
      void load();
      throw new Error(`The round isn't open again. ${roundProblem(e)}`);
    }
  };
  const remove = async (id: string) => {
    try {
      await send(() => deleteRound(id));
      change((list) => list.filter((round) => round.id !== id));
    } catch (e) {
      void load();
      throw new Error(`The round wasn't deleted. ${roundProblem(e)}`);
    }
  };

  const done = useMemo(() => (open ? doneInRound(open, chapters) : null), [open, chapters]);
  return {
    rounds,
    error,
    open,
    /** The chapters ticked in the open round, or null when none is open. */
    done,
    start: start && start.milestoneId === milestoneId ? start : null,
    load, tick, begin, finish, reopen, remove,
  };
}

export type RevisionRounds = ReturnType<typeof useRevisionRounds>;
