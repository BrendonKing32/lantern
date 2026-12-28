import { createAnchorMatcher, type TextAnchor } from "../shared/anchors";

export type AnchoredNote = TextAnchor & { id: string };

/**
 * The notes whose passage lies wholly between `from` and `to` in `source`, with the text beside each
 * one read again from `target`, where that passage is going. `place` turns the passage's offsets in
 * `source` into offsets in `target`; when it can't, the note keeps the context it had. Notes whose
 * passage isn't found, or is only partly inside, are left out.
 */
export function reanchorNotes(
  notes: AnchoredNote[],
  source: string,
  range: { from: number; to: number },
  target: string,
  place: (passage: { from: number; to: number }) => { from: number; to: number } | null,
): Array<{ id: string; prefix: string; suffix: string }> {
  const matchAnchor = createAnchorMatcher(source);
  return notes.flatMap((note) => {
    const match = matchAnchor(note);
    if (!match || match.from < range.from || match.to > range.to) return [];
    const placed = place(match);
    return [placed ? {
      id: note.id,
      prefix: target.slice(Math.max(0, placed.from - 32), placed.from),
      suffix: target.slice(placed.to, placed.to + 32),
    } : { id: note.id, prefix: note.prefix, suffix: note.suffix }];
  });
}
