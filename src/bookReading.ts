// Reading the whole book on this device, for Habits and Spellings in Analytics → Book.

import { mapConcurrent } from "../shared/concurrency";
import type { ChapterMeta } from "../shared/types";
import type { HabitsInput } from "./bookHabits";
import type { HabitsBook } from "./bookHabitsKept";
import type { SpellingsInput } from "./spellings";
import { chapterText } from "./sync";

const CHAPTER_READ_CONCURRENCY = 6;

/** What the web worker is asked to do. */
export type BookQuestion = HabitsInput | { spellings: SpellingsInput };

/**
 * Every chapter as Search reads it, with drafts on this device, or the titles of those that couldn't
 * be read: a count that left one out would be wrong without seeming to be. Null once `stopped` says so.
 */
export async function readChapters(
  chapters: ChapterMeta[], stopped: () => boolean, progress: (done: number, total: number) => void,
): Promise<{ book: HabitsBook } | { unread: string[] } | null> {
  const list = chapters.map(({ id, title, version }) => ({ id, title, version }));
  let done = 0;
  progress(done, list.length);
  const texts = await mapConcurrent(list, CHAPTER_READ_CONCURRENCY, async ({ id }) => {
    if (stopped()) return null;
    const text = await chapterText(id).catch(() => null);
    if (!stopped()) progress(++done, list.length);
    return text;
  });
  if (stopped()) return null;
  const unread = list.filter((_, i) => texts[i] === null).map(({ title }) => title);
  return unread.length ? { unread } : { book: { chapters: list, texts: texts as string[] } };
}

/**
 * Count off the main thread. The worker's file may not be on this device yet when it's
 * offline; then it's done here, which holds the page up for a moment. Null if neither works.
 * What it returns ends it, and then nothing comes back.
 */
export function countInWorker<T>(question: BookQuestion, here: () => T, done: (answer: T | null) => void): () => void {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const countHere = () => {
    worker?.terminate();
    // Once the page has had a chance to say it's counting.
    timer = setTimeout(() => {
      let answer: T | null = null;
      try {
        answer = here();
      } catch {
        // Said by the caller.
      }
      done(answer);
    }, 50);
  };
  try {
    worker = new Worker(new URL("./bookHabits.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<T>) => {
      worker?.terminate();
      done(data);
    };
    worker.onerror = worker.onmessageerror = countHere;
    worker.postMessage(question);
  } catch {
    countHere();
  }
  return () => {
    worker?.terminate();
    clearTimeout(timer);
  };
}
