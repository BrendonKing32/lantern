import { api, ApiError } from "./api";
import type { EditorControls } from "./components/editorControls";
import { flushForSceneMove } from "./sceneArrangement";
import { forgetChapter } from "./sync";
import type { ChapterMeta, Milestone } from "../shared/types";

/** A milestone being compared with the novel as it is now. */
export interface ComparedMilestone {
  milestone: Milestone;
  /** The chapter open in Write when the comparison started, unsaved writing included. */
  activeText: { id: string; text: string } | null;
  readOnly?: boolean;
}

interface Novel {
  projectId: string;
  comparison: ComparedMilestone;
  editorControls: { readonly current: EditorControls | null };
  /**
   * Chapters created for ones deleted since the milestone and not filled yet. Kept between tries,
   * so another try fills the same chapter instead of making a second.
   */
  addedMilestoneChapters: Map<string, ChapterMeta>;
  /** Fetches the novel again. */
  load: () => void;
}

interface Restored {
  /** The chapter as it is now, or undefined if it was deleted since. */
  chapter: ChapterMeta | undefined;
  /** The chapter's id in the milestone. */
  oldId: string;
  title: string;
  /** The text to put back. */
  text: string;
  /** The chapter's text as compared. If it's different now, the restore is refused. */
  expected: string;
}

/** Whether the server says the writer has deleted this chapter. Any other trouble is left for the restore to report. */
async function isGone(chapterId: string): Promise<boolean> {
  try {
    await api.getChapter(chapterId);
    return false;
  } catch (e) {
    return e instanceof ApiError && e.status === 404;
  }
}

/**
 * Put one chapter back as it was in a milestone. The text it replaces goes to **History**, and
 * nothing is overwritten if the chapter changed while the writer was comparing.
 */
export async function restoreFromMilestone(
  { projectId, comparison, editorControls, addedMilestoneChapters, load }: Novel,
  { chapter, oldId, title, text, expected }: Restored,
): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) throw new Error("Restoring a chapter needs a connection. Reconnect and try again.");
  if (chapter && comparison.activeText?.id === chapter.id) {
    const controls = editorControls.current;
    if (!controls?.saveForMilestone || !controls.restore) throw new Error("Open this chapter and save it first.");
    await controls.saveForMilestone();
    if (controls.text() !== expected) throw new Error("This chapter changed while you were comparing. Close and compare again.");
    await controls.restore(text);
    await controls.saveForMilestone();
    return;
  }
  const key = `${comparison.milestone.id}:${oldId}`;
  let target = chapter ?? addedMilestoneChapters.get(key);
  if (!chapter && target && await isGone(target.id)) {
    addedMilestoneChapters.delete(key);
    target = undefined;
  }
  if (!target) {
    target = await api.createChapter(projectId, title);
    addedMilestoneChapters.set(key, target);
  }
  try {
    const current = await flushForSceneMove(target);
    if (chapter && current.content !== expected) throw new Error("This chapter changed while you were comparing. Close and compare again.");
    if (!chapter && current.content === text) {
      addedMilestoneChapters.delete(key);
      return;
    }
    if (!chapter && current.content !== "") throw new Error(`The new chapter “${title}” has changed. Open it before trying again.`);
    await forgetChapter(target.id);
    await api.saveChapter(target.id, text, current.version, { snapshot: "restore" });
    addedMilestoneChapters.delete(key);
  } catch (error) {
    if (!chapter) throw new Error(`The new chapter “${title}” was created but couldn't be filled. Try again or open it in your novel. ${error instanceof Error ? error.message : ""}`);
    throw error;
  } finally {
    await forgetChapter(target.id);
    load();
  }
}
