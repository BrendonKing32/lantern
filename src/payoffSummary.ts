// The plain words of Payoffs in Scenes (docs/design/payoffs.md, section 4).
import type { PayoffPlace, PayoffRow } from "../shared/payoffs";
import type { SceneColumn } from "../shared/plotThreads";
import type { PayoffRole, SceneMeta } from "../shared/types";
import { countOf } from "./bookStructure";

const DONE: Record<PayoffRole, string> = { plant: "Planted", remind: "Reminded", pay: "Paid off" };

/** Its scenes as sentences: neighbours that do the same are in one, "Reminded in The storm, chapter 9, and The wreck, chapter 12". */
export function placeRuns(places: readonly PayoffPlace[]): { verb: string; places: PayoffPlace[] }[] {
  const runs: { verb: string; places: PayoffPlace[] }[] = [];
  for (const place of places) {
    const last = runs.at(-1);
    if (last?.places[0].role === place.role) last.places.push(place);
    else runs.push({ verb: DONE[place.role], places: [place] });
  }
  return runs;
}

/** What comes between the names of a list: "A", "A and B", "A, B and C". */
export const joint = (index: number, count: number) => index === 0 ? "" : index === count - 1 ? " and " : ", ";

/** How the item stands, or "" when its scenes have said it. */
export function payoffState({ group, places, loose, after_last }: PayoffRow): string {
  switch (group) {
    case "early": return "Paid off before it's planted.";
    case "unplanted": return "No scene plants it.";
    case "open": return "Left open on purpose.";
    case "unpaid":
      if (places.every(({ at }) => at === null)) return "Not paid off; none of its scenes are in the text yet.";
      return `Not paid off; ${after_last ? `${countOf(after_last, "word")} to the end` : "its last scene ends the book"}.`;
    case "unplaced": return loose.length ? "" : "No scene card carries it yet.";
    case "paid": return "";
  }
}

/**
 * The scene "What does the reader know by…" starts at: the last card of the chapter open in Write,
 * or of the nearest chapter before it with any, or else the book's first. Null with no cards in chapters.
 */
export function startingScene(columns: readonly SceneColumn<SceneMeta>[], chapters: readonly { id: string }[], openId: string | undefined): string | null {
  const numbers = new Map(chapters.map(({ id }, i) => [id, i]));
  const open = numbers.get(openId ?? "") ?? 0;
  const cards = columns.flatMap(({ scene, chapter_id }) => scene && chapter_id ? [{ id: scene.id, chapter: numbers.get(chapter_id)! }] : []);
  return (cards.filter(({ chapter }) => chapter <= open).at(-1) ?? cards[0])?.id ?? null;
}
