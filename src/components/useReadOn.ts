import { useEffect, useRef, type RefObject } from "react";
import { drafts } from "../local";
import { sentenceAt } from "../readAloud";
import { TYPING_HOLD, chapterToRead, type ReadingWish } from "../readOn";
import type { ChapterMeta } from "../../shared/types";

interface Options {
  chapters: ChapterMeta[];
  selectedId: string | undefined;
  /** **Write** is showing. */
  writing: boolean;
  wordsFor: (chapter: ChapterMeta) => number;
  /** The chapter needs the writer: a version to choose, or writing that couldn't be kept. */
  needsWriter: boolean;
  /** The page's usual chapter change. */
  openChapter: (id: string) => void;
}

/** What the chapter's reader needs from the novel page to go on to the next chapter. */
export interface ReadOn {
  wish: RefObject<ReadingWish | null>;
  /** Where a chapter comes in the book, from 1. */
  place: (chapterId: string) => { number: number; total: number };
  /** The next chapter to read, or null at the end of the book. */
  next: (chapterId: string) => Promise<ChapterMeta | null>;
  /** The writer typed in the chapter. */
  typed: () => void;
  /** Moving now would interrupt the writer. */
  busy: () => boolean;
  /** Open a chapter and go on reading there. */
  open: (wish: ReadingWish) => void;
}

const draftSpeaks = (id: string) =>
  drafts.read(id).then((draft) => !!draft && sentenceAt(draft.content, 0) !== null, () => false);

/**
 * What a change of chapter would take from under the writer: a dialog, the chapter list open over the
 * page on small screens (it makes the desk inert), or a note being written, which goes with the chapter.
 */
const IN_THE_WAY = "dialog[open], .desk[inert], .margin-notes textarea";

/**
 * Keeps the wish to go on reading above the chapter's editor, which goes when the chapter does.
 * Another chapter opening instead, or another view, drops it.
 */
export function useReadOn({ chapters, selectedId, writing, wordsFor, needsWriter, openChapter }: Options): ReadOn {
  const wish = useRef<ReadingWish | null>(null);
  const typedAt = useRef(-Infinity);

  useEffect(() => {
    if (wish.current && (!writing || wish.current.chapterId !== selectedId)) wish.current = null;
  }, [selectedId, writing]);

  // Typing anywhere else on the page, such as a note or a chapter's name. The chapter's editor calls `typed`.
  useEffect(() => {
    const onInput = ({ target }: Event) => {
      const field = target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLInputElement && !["range", "checkbox", "radio"].includes(target.type));
      if (field) typedAt.current = Date.now();
    };
    document.addEventListener("input", onInput, true);
    return () => document.removeEventListener("input", onInput, true);
  }, []);

  return {
    wish,
    place: (id) => ({ number: chapters.findIndex((c) => c.id === id) + 1, total: chapters.length }),
    next: (id) => chapterToRead(chapters, id, wordsFor, draftSpeaks),
    typed: () => { typedAt.current = Date.now(); },
    busy: () =>
      needsWriter ||
      Date.now() - typedAt.current < TYPING_HOLD ||
      document.querySelector(IN_THE_WAY) !== null,
    open: (next) => {
      wish.current = next;
      openChapter(next.chapterId);
    },
  };
}
