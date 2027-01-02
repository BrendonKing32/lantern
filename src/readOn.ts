import type { ChapterMeta } from "../shared/types";

/**
 * Read aloud, chapter after chapter: what outlives a chapter's editor while the next one opens.
 * See docs/design/read-on.md.
 */

/** The wish to go on reading, set just before the next chapter opens and used once, when its text has loaded. */
export interface ReadingWish {
  chapterId: string;
  rate: number;
  /** The saved voice's `voiceURI`, or null when none was chosen. */
  voice: string | null;
  /** Keyboard focus was in the player, so it belongs in the next chapter's. */
  focus: boolean;
}

/** After typing, how long reading waits at the end of a chapter instead of moving the writer on. */
export const TYPING_HOLD = 10_000;
/** How long the page has to start changing chapter before the change counts as refused. */
export const CHANGE_WAIT = 1000;
export const NEXT_NOT_OPENED = "The next chapter couldn't be opened, so reading stopped.";

/**
 * The next chapter after `id` that may have something to say, or null at the end of the book.
 * A count of 0 can be out of date, so `hasDraft` looks for writing kept on this device.
 */
export async function chapterToRead(
  chapters: readonly ChapterMeta[],
  id: string,
  words: (chapter: ChapterMeta) => number,
  hasDraft: (chapterId: string) => Promise<boolean>,
): Promise<ChapterMeta | null> {
  const at = chapters.findIndex((c) => c.id === id);
  if (at < 0) return null;
  for (const chapter of chapters.slice(at + 1)) {
    if (words(chapter) > 0 || await hasDraft(chapter.id)) return chapter;
  }
  return null;
}
