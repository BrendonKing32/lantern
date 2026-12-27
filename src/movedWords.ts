import { invertedEffects } from "@codemirror/commands";
import { StateEffect, type Extension } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { revisedWords } from "./revisedWords";

/**
 * Marks a transaction that moves words out of or into the chapter rather than writing them. The
 * value is the change in the chapter's word count from that transaction: negative when a passage
 * is taken out, positive when one is put in.
 */
export const movedWords = StateEffect.define<number>();

/** Makes Undo and Redo of a move reverse its count too, so neither looks like writing. */
export const movedWordsHistory: Extension = invertedEffects.of((tr) =>
  tr.effects.filter((effect) => effect.is(movedWords)).map((effect) => movedWords.of(0 - effect.value)));

/** What an edit adds to the chapter's revised words and to its moved words. A move revises nothing. */
export function wordsChanged(update: Pick<ViewUpdate, "changes" | "startState" | "transactions">): { revised: number; moved: number } {
  const moves = update.transactions.flatMap((tr) => tr.effects.filter((effect) => effect.is(movedWords)));
  if (!moves.length) return { revised: revisedWords(update.changes, update.startState.doc), moved: 0 };
  // One update can carry several transactions; only the ones that move words are left out of the revision.
  return {
    revised: update.transactions
      .filter((tr) => !tr.effects.some((effect) => effect.is(movedWords)))
      .reduce((sum, tr) => sum + revisedWords(tr.changes, tr.startState.doc), 0),
    moved: moves.reduce((sum, effect) => sum + effect.value, 0),
  };
}
