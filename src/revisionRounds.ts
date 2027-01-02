// Starting and finishing a revision round (docs/design/revision-rounds.md). A round is compared with the
// milestone saved as it begins, so the milestone is made first and the round after.
import { api, ApiError, describeError } from "./api";
import { createMilestone, saveMilestoneChapters } from "./milestones";
import type { ChapterMeta, RevisionRound } from "../shared/types";

/** A round whose milestone is saved but which may not have started. Trying again sends the same one. */
export interface PendingRound {
  id: string;
  milestoneId: string;
  /** The milestone's name, which is the aim it was saved under. */
  name: string;
}

/** What a round is for, from its form. */
export interface RoundAim {
  name: string;
  note: string;
  /** How much of the book to cut, or null when the aim isn't length. */
  cutPercent: number | null;
}

export const openRound = (rounds: RevisionRound[] | null) => rounds?.find((round) => round.finished_at === null) ?? null;

/** The chapters in the book that are ticked. A ticked chapter can be in Recently deleted. */
export function doneInRound(round: RevisionRound, chapters: ChapterMeta[]): Set<string> {
  const ticked = new Set(round.done_chapter_ids);
  return new Set(chapters.flatMap((chapter) => ticked.has(chapter.id) ? [chapter.id] : []));
}

const inWords = (n: number) => `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;

/** The length a round is cutting the book to, or null when its aim isn't length. */
export const cutTarget = (round: RevisionRound) =>
  round.cut_percent === null ? null : Math.round(round.start_words * (100 - round.cut_percent) / 100);

/** How far a round has got towards its length, given the book's length now. Null when its aim isn't length. */
export function cutProgress(round: RevisionRound, now: number): string | null {
  const target = cutTarget(round);
  if (target === null) return null;
  const left = now - target;
  const so = left > 0 ? `${left.toLocaleString()} to go to ${target.toLocaleString()}.`
    : left < 0 ? `${(-left).toLocaleString()} under ${target.toLocaleString()}, the length to reach.`
      : "That's the length to reach.";
  return `${inWords(round.start_words)} when you began, ${now.toLocaleString()} now. ${so}`;
}

/** The book's length before and after a finished round, with the length it was cutting to. */
export function roundLengths(round: RevisionRound): string {
  const target = cutTarget(round);
  const aim = target === null ? "" : ` The aim was to cut ${round.cut_percent}%, to ${target.toLocaleString()}.`;
  return `${inWords(round.start_words)} before, ${(round.end_words ?? 0).toLocaleString()} after.${aim}`;
}

/** The reason something failed, for the writer. */
export const roundProblem = (e: unknown) => (e instanceof Error && !(e instanceof ApiError) && !(e instanceof TypeError) ? e.message : describeError(e));

const failedWith = (e: unknown, ...codes: string[]) => e instanceof ApiError && codes.includes(String(e.data?.code));

/**
 * Save everything, keep a milestone named after the aim, and start the round from it. `pending` holds
 * what was made so far, for the next try. `already` is true if another round turned out to be open.
 */
export async function startRound(
  projectId: string, { name, note, cutPercent }: RoundAim, pending: { current: PendingRound | null },
): Promise<{ round: RevisionRound; already: boolean }> {
  // Look first, so that a round started on another device doesn't leave a milestone here for nothing.
  const open = openRound(await api.rounds(projectId));
  if (open) return { round: open, already: open.id !== pending.current?.id };
  if (pending.current && pending.current.name !== name) {
    try {
      await api.updateMilestone(pending.current.milestoneId, { name });
      pending.current = { ...pending.current, name };
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
      pending.current = null; // deleted meanwhile
    }
  }
  if (!pending.current) {
    const milestone = await createMilestone(projectId, name, "", null);
    pending.current = { id: crypto.randomUUID(), milestoneId: milestone.id, name };
  }
  try {
    const { id, milestoneId } = pending.current;
    return { round: await api.startRound(projectId, { id, name, note, cutPercent, milestoneId }), already: false };
  } catch (e) {
    if (failedWith(e, "milestone_gone", "round_reused")) {
      pending.current = null;
      throw e;
    }
    throw new Error(`The milestone is saved, but the round didn't start. ${describeError(e)} Starting it again uses the same milestone.`);
  }
}

/** Save everything first, so the length it finishes at counts all the writing on this device. */
export async function finishRound(round: RevisionRound): Promise<RevisionRound> {
  if (typeof navigator !== "undefined" && !navigator.onLine) throw new Error("Finishing a round needs a connection. Reconnect and try again.");
  await saveMilestoneChapters((await api.getProject(round.project_id)).chapters, null);
  return api.updateRound(round.id, { finished: true });
}

/** Delete a round and its ticks. One already deleted, here or on another device, is as good as done. */
export async function deleteRound(id: string): Promise<void> {
  try {
    await api.deleteRound(id);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
}
