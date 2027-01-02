// What Habits found, kept while the novel is open so the writer can look at a use and come back to
// the list. ProjectView holds it and starts a new one when chapters are split or joined; closing or
// locking the novel drops it. It's in memory only: it has the text of every chapter in it.

import type { ChapterMeta } from "../shared/types";
import type { Habits } from "./bookHabits";
import { waitForChapterActivity } from "./chapterActivity";
import { chapters as chapterCopies, drafts } from "./local";
import type { SpellingPair } from "./spellings";

/** The chapters as they were read. Results keep to these, whatever changes later. */
export interface HabitsBook {
  chapters: { id: string; title: string; version: number }[];
  texts: string[];
}

export interface HabitsResults {
  book: HabitsBook;
  /** Whether speech was left out. */
  skipDialogue: boolean;
  /** Null while they're still being counted. */
  habits: Habits | null;
  /** The phrase that is open. */
  open: string | null;
  ends: "openings" | "endings";
  /** Where the lists start on the page, from the top of the desk, when the writer left. */
  top: number | null;
}

/** What Spellings found, kept the same way. */
export interface SpellingsResults {
  book: HabitsBook;
  pairs: SpellingPair[];
  /** The key of the pair that is open. */
  open: string | null;
  top: number | null;
}

export interface KeptHabits {
  current: HabitsResults | null;
  spellings?: SpellingsResults | null;
  /** Whether Analytics opens at Spellings, as **Decide them** in the style sheet asks. */
  atSpellings?: boolean;
}

export const keepHabits = (): KeptHabits => ({ current: null });

/** What to keep so Analytics opens at Spellings, with what the style sheet found already listed. */
export const keepForSpellings = ({ current }: KeptHabits, found: Pick<SpellingsResults, "book" | "pairs">): KeptHabits =>
  ({ current: current && { ...current, top: null }, spellings: { ...found, open: null, top: null }, atSpellings: true });

/** How long a save that has just finished may take to reach this device's copy. */
const SETTLES = 1000;

/** Whether the novel's chapters may not be as they were read: another order, or other text on this device or the server. */
export async function chaptersChanged(book: HabitsBook, now: ChapterMeta[]): Promise<boolean> {
  if (now.length !== book.chapters.length || now.some(({ id }, i) => id !== book.chapters[i].id)) return true;
  const check = async () => {
    let behind = false;
    for (const [i, { id, version }] of now.entries()) {
      await waitForChapterActivity(id);
      const draft = await drafts.read(id).catch(() => null);
      const copy = draft ? null : await chapterCopies.read(id);
      const text = draft?.content ?? copy?.content;
      if (text !== undefined && text !== book.texts[i]) return "changed";
      // Saved since, and this device doesn't have that text yet.
      if (!draft && version > book.chapters[i].version && (copy?.version ?? 0) < version) behind = true;
    }
    return behind ? "behind" : "same";
  };
  const first = await check();
  if (first !== "behind") return first === "changed";
  await new Promise((resolve) => setTimeout(resolve, SETTLES));
  return (await check()) !== "same";
}

const TAKES_OVER = ["wheel", "pointerdown", "touchstart", "keydown", "click"] as const;

/**
 * Put an element back where it was on the desk, and keep it there while what's above it loads. It
 * ends when the writer scrolls, clicks or types. Returns whether it's still held, and a way to end it.
 */
export function holdOnPage(element: HTMLElement, top: number): { held: () => boolean; stop: () => void } {
  const desk = element.closest<HTMLElement>(".desk");
  const place = () => { if (desk) desk.scrollTop += topOnPage(element) - top; };
  const sizes = new ResizeObserver(place);
  let held = true;
  const stop = () => {
    held = false;
    sizes.disconnect();
    for (const event of TAKES_OVER) window.removeEventListener(event, stop, true);
  };
  for (const event of TAKES_OVER) window.addEventListener(event, stop, { capture: true, passive: true });
  place();
  const page = element.closest(".analytics");
  if (page) sizes.observe(page);
  return { held: () => held, stop };
}

/** Where an element is on the desk, from the top of what's on screen. Views slide in, which offsets leave out. */
export function topOnPage(element: HTMLElement): number {
  const desk = element.closest<HTMLElement>(".desk");
  let top = -(desk?.scrollTop ?? 0);
  for (let at: HTMLElement | null = element; at && at !== desk; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
  return top;
}
