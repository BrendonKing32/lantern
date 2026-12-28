// Splitting a chapter and joining it to the next from the page (docs/design/split-join-chapters.md,
// step 3). The server makes the change. What matters here is that this device sends it only with
// everything saved, and that no copy of the text from before is left to be saved over the result.

import { api, ApiError, describeError, INVALID_RESPONSE } from "./api";
import { draftWriteSucceeded, waitForChapterActivity } from "./chapterActivity";
import { chapterSplitterLoader } from "./chapterSplitter";
import type { HeldText } from "./components/editorControls";
import { chapters, drafts } from "./local";
import { flushForSceneMove } from "./sceneArrangement";
import { forgetChapter, isNetworkError } from "./sync";
import { stripLinks } from "../shared/wikilinks";
import type { ChapterMeta, SceneMeta } from "../shared/types";

export type Action = "split" | "join";

export const needsConnection = (action: Action) =>
  `${action === "split" ? "Splitting a chapter" : "Joining chapters"} needs a connection. Reconnect and try again.`;
export const NOWHERE_TO_SPLIT = "Put the caret where there's writing before and after it, then choose Split chapter here.";
export const UNTITLED = "Untitled chapter";

// ---------- before ----------

/** The chapter open in the editor, which saves and holds its own text. */
export interface OpenChapter {
  id: string;
  hold: () => Promise<HeldText>;
}

export interface HeldChapter extends HeldText {
  chapter: ChapterMeta;
}

/** Save each chapter and hold it. If any can't be saved, none stays held and the reason is thrown. */
export async function holdChapters(list: ChapterMeta[], open: OpenChapter | null): Promise<HeldChapter[]> {
  const held = new Map<string, HeldChapter>();
  // The open one last, so it's held for as short a time as possible.
  for (const chapter of [...list].sort((a, b) => Number(a.id === open?.id) - Number(b.id === open?.id))) {
    if (chapter.id === open?.id) {
      held.set(chapter.id, { ...await open.hold(), chapter });
    } else {
      const saved = await flushForSceneMove(chapter);
      held.set(chapter.id, { chapter, text: saved.content, version: saved.version, unchanged: () => true, release: () => {} });
    }
  }
  return list.map((chapter) => held.get(chapter.id)!);
}

/** The first chapter with writing on this device that the server doesn't have, or null. */
async function unsavedIn(held: HeldChapter[]): Promise<ChapterMeta | null> {
  for (const { chapter, text } of held) {
    await waitForChapterActivity(chapter.id);
    const draft = await drafts.read(chapter.id);
    if (!draft) continue;
    if (draft.content !== text || draft.snapshot || (draft.revised ?? 0) > 0 || (draft.moved ?? 0) !== 0) return chapter;
    // It says only what is saved, but afterwards it would look like unsaved writing.
    await drafts.clearIf(chapter.id, text);
  }
  return held.find((item) => !item.unchanged())?.chapter ?? null;
}

// ---------- the request ----------

export type Outcome<T> =
  | { kind: "done"; result: T }
  /** Nothing changed, and the writer can try again from the dialog. */
  | { kind: "refused"; message: string }
  /** It may have happened. Sending exactly the same request again is safe, and says. */
  | { kind: "unheard"; message: string }
  /** This request can't be used again. Both chapters need loading again. */
  | { kind: "stopped"; message: string };

const quoted = (list: HeldChapter[], word: string) => list.map(({ chapter }) => `“${chapter.title}”`).join(` ${word} `);

/** What an error answer means for the dialog. `again`: an earlier try of the same request may have worked. */
function outcomeOf(action: Action, held: HeldChapter[], error: unknown, again: boolean): Exclude<Outcome<never>, { kind: "done" }> {
  const [done, button] = action === "split" ? ["split", "Split"] : ["joined", "Join"];
  // Including the Worker's answer to an error it didn't expect, which says nothing about how far it got.
  if (isNetworkError(error) || (error instanceof ApiError && (error.data?.code === INVALID_RESPONSE || (error.status >= 500 && (!error.data?.error || error.data.error === "Server error"))))) {
    return { kind: "unheard", message: `Lantern didn't hear back, so this may have been ${done} already. Choose ${button} again to finish. It won't be ${done} twice.` };
  }
  const { status, data } = error as ApiError;
  const code = data?.code;
  const waiting = (message: string): Outcome<never> & { kind: "refused" | "unheard" } => ({ kind: again ? "unheard" : "refused", message });
  if (status === 423) {
    const seconds = typeof data?.retryAfter === "number" ? data.retryAfter : 0;
    const wait = seconds > 0 ? `Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.` : "Try again shortly.";
    return waiting(`Another change to ${quoted(held, "or")} is still finishing. ${wait}`);
  }
  if (status === 401 || status === 403 || status === 503) return waiting(describeError(error));
  // Its message says what may have happened, so it's shown as it is.
  if (status >= 500) return { kind: "stopped", message: describeError(error) };
  if (again) {
    return { kind: "stopped", message: `This couldn't be finished, and the earlier try may have ${done} the ${action === "split" ? "chapter" : "chapters"}. Check the chapter list before trying again.` };
  }
  if (code === "draft_waiting") {
    const where = action === "split" ? "This chapter" : quoted(held, "or");
    return { kind: "refused", message: `${where} has an AI draft waiting. Accept or discard it, then try again.` };
  }
  if (code === "not_next") {
    return { kind: "stopped", message: `“${held[1]?.chapter.title}” isn't the next chapter any more, so nothing was joined. Check the chapter list, then try again.` };
  }
  if (status === 404) return { kind: "stopped", message: `${quoted(held, "or")} was deleted somewhere else, so nothing was ${done}.` };
  if (status === 409) return { kind: "stopped", message: changedElsewhere(action, held) };
  return { kind: "refused", message: describeError(error) };
}

export const changedElsewhere = (action: Action, held: HeldChapter[]) =>
  `${quoted(held, "or")} changed somewhere else, so nothing was ${action === "split" ? "split" : "joined"}. Look it over, then try again.`;

/**
 * Send a split or a join, unless there's writing here that isn't saved. This device's copies of the
 * chapters go before and after it, whatever the answer: a lost one may still have changed them.
 */
export async function sendChange<T>(action: Action, held: HeldChapter[], request: () => Promise<T>, again: boolean): Promise<Outcome<T>> {
  const ids = held.map((item) => item.chapter.id);
  const forget = () => Promise.all(ids.map(forgetChapter));
  try {
    await forget();
    const unsaved = await unsavedIn(held);
    if (unsaved) {
      return again
        ? { kind: "stopped", message: `“${unsaved.title}” has new writing that isn't saved yet. Open it, then check both chapters.` }
        : { kind: "refused", message: `“${unsaved.title}” has writing that isn't saved yet, so nothing was ${action === "split" ? "split" : "joined"}. Choose Cancel, wait until it says Saved, then try again.` };
    }
  } catch (e) {
    return { kind: again ? "unheard" : "refused", message: e instanceof Error ? e.message : describeError(e) };
  }
  try {
    const result = await request();
    // A draft that once failed to be kept here is in the saved text, and must not block later moves.
    ids.forEach(draftWriteSucceeded);
    return { kind: "done", result };
  } catch (e) {
    return outcomeOf(action, held, e, again);
  } finally {
    await forget();
  }
}

/** Fetch the chapters' new text for reading offline. Without a connection they're fetched on the next open. */
export async function refillChapters(ids: string[]): Promise<void> {
  await Promise.all(ids.map(async (id) => {
    try {
      await chapters.restore(await api.getChapter(id));
    } catch {
      // The old text is already gone.
    }
  }));
}

// ---------- what the dialogs say ----------

/** Enough of a paragraph to know the place by. */
const EXCERPT = 160;

function lastLine(text: string): string {
  const line = stripLinks(text.trimEnd().split(/\r\n?|\n/).at(-1) ?? "").trim();
  return line.length > EXCERPT ? `…${line.slice(-EXCERPT).replace(/^\S*\s+/, "")}` : line;
}

function firstLine(text: string): string {
  const line = stripLinks(text.trimStart().split(/\r\n?|\n/)[0]).trim();
  return line.length > EXCERPT ? `${line.slice(0, EXCERPT).replace(/\s+\S*$/, "")}…` : line;
}

export interface SplitPlan {
  /** The offset to send, into the saved text. */
  at: number;
  /** The last line of the first part and the first line of the second. */
  before: string;
  after: string;
}

/** The split at `caret`, an offset in the editor, where every line ending counts as one. Null where there can't be one. */
export async function planSplit(text: string, caret: number, title: string): Promise<SplitPlan | null> {
  const { rawOffset, splitChapterText } = await chapterSplitterLoader.reload();
  const at = rawOffset(text, caret);
  const parts = splitChapterText(text, at, title);
  return parts && { at, before: lastLine(parts.first), after: firstLine(parts.second) };
}

export interface JoinPlan {
  /** Both chapters have writing, so there's something to put between them. */
  hasBoth: boolean;
  /** The second chapter's own opening heading, or null. */
  heading: string | null;
  /** The cards on either side of the join, when joining without a break would leave one passage for both. */
  merging: { kept: string; dropped: string } | null;
}

export async function planJoin(first: { id: string; text: string }, next: { id: string; text: string }, scenes: SceneMeta[]): Promise<JoinPlan> {
  const { countScenePassages, openingHeading } = await chapterSplitterLoader.reload();
  const hasBoth = Boolean(first.text.trim() && next.text.trim());
  const card = (chapterId: string, passage: number) =>
    scenes.find((scene) => scene.chapter_id === chapterId && scene.in_text && scene.passage_index === passage)?.title;
  const kept = hasBoth ? card(first.id, countScenePassages(first.text) - 1) : undefined;
  const dropped = hasBoth ? card(next.id, 0) : undefined;
  return { hasBoth, heading: openingHeading(next.text), merging: kept !== undefined && dropped !== undefined ? { kept, dropped } : null };
}

// ---------- after ----------

const inOrder = (list: ChapterMeta[]) => list.map((chapter, position) => ({ ...chapter, position }));

export function afterSplit(list: ChapterMeta[], first: ChapterMeta, second: ChapterMeta): ChapterMeta[] {
  return inOrder(list.filter((c) => c.id !== second.id).flatMap((c) => (c.id === first.id ? [first, second] : [c])));
}

export function afterJoin(list: ChapterMeta[], first: ChapterMeta, nextId: string): ChapterMeta[] {
  return inOrder(list.filter((c) => c.id !== nextId).map((c) => (c.id === first.id ? first : c)));
}

/** The server's chapter list, without going back on a chapter this page has saved since it was read. */
export function withNewerSaves(server: ChapterMeta[], page: ChapterMeta[]): ChapterMeta[] {
  const mine = new Map(page.map((c) => [c.id, c]));
  return server.map((c) => {
    const known = mine.get(c.id);
    return known && known.version > c.version
      ? { ...c, version: known.version, word_count: known.word_count, updated_at: known.updated_at }
      : c;
  });
}
