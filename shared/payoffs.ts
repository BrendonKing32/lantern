// Plants and payoffs: clues, secrets and promises, marked on the scene cards that plant, repeat or pay
// off each one (docs/design/payoffs.md). Shared by the app and the Worker.

import { sceneColumns, type PlacedScene } from "./plotThreads";
import type { PayoffRole, SceneMeta, ScenePayoff, ScenePlaceholder } from "./types";

/** The most items one novel can hold. */
export const MAX_PAYOFFS = 200;
/** The longest name, in characters. */
export const MAX_PAYOFF_NAME_CHARS = 120;
/** The longest note on an item. */
export const MAX_PAYOFF_NOTE_CHARS = 2_000;

/** What a card can do for an item, in the order the card editor offers them, in the card's words. */
export const PAYOFF_ROLES: readonly { role: PayoffRole; label: string }[] = [
  { role: "plant", label: "Plants" }, { role: "remind", label: "Reminds" }, { role: "pay", label: "Pays off" },
];

/**
 * What a card does, a part for each kind of mark it has: "Plants: The key", "Pays off: Tom's lie, The bell".
 * A mark whose item isn't in the list is left out.
 */
export function payoffParts(items: readonly { id: string; name: string }[], marks: readonly ScenePayoff[]): { label: string; names: string }[] {
  const roles = new Map(marks.map(({ id, role }) => [id, role]));
  return PAYOFF_ROLES.flatMap(({ role, label }) => {
    const names = items.filter(({ id }) => roles.get(id) === role).map(({ name }) => name).join(", ");
    return names ? [{ label, names }] : [];
  });
}

/** The groups an item can be in, in the order they're tested and shown. */
export const PAYOFF_GROUPS = [
  { group: "early", heading: "Paid off too soon" },
  { group: "unplanted", heading: "Never planted" },
  { group: "unpaid", heading: "Not paid off" },
  { group: "open", heading: "Left open" },
  { group: "paid", heading: "Paid off" },
  { group: "unplaced", heading: "Not in a scene yet" },
] as const;
export type PayoffGroup = (typeof PAYOFF_GROUPS)[number]["group"];

/** One scene that carries an item, in the chapters. */
export interface PayoffPlace {
  scene_id: string;
  role: PayoffRole;
  /** Where the scene comes in reading order (its place in sceneColumns). */
  order: number;
  /** Words of the book before this scene, or null when the card isn't in the text. */
  at: number | null;
}

export interface PayoffRow {
  id: string;
  group: PayoffGroup;
  /** In reading order. Cards in no chapter aren't read anywhere, so they're in `loose`. */
  places: PayoffPlace[];
  /** Cards in no chapter that carry it. */
  loose: string[];
  /** Words from the end of its last scene in the text to the end of the book. */
  after_last: number | null;
}

function groupOf(places: readonly PayoffPlace[], leftOpen: boolean): PayoffGroup {
  if (!places.length) return "unplaced";
  const planted = places.findIndex(({ role }) => role === "plant");
  const paid = places.findIndex(({ role }) => role === "pay");
  if (planted < 0) return "unplanted";
  if (paid < 0) return leftOpen ? "open" : "unpaid";
  return paid < planted ? "early" : "paid";
}

/** Each item's scenes and group, by where it first comes in the book; those in no chapter's scenes last, as listed. */
export function payoffRows(
  items: readonly { id: string; left_open: boolean }[], scenes: readonly (PlacedScene & Pick<SceneMeta, "payoffs">)[],
  placeholders: readonly ScenePlaceholder[], chapters: readonly { id: string }[],
): PayoffRow[] {
  const rows = new Map(items.map(({ id }) => [id, { places: [] as PayoffPlace[], loose: [] as string[], end: null as number | null }]));
  let bookWords = 0;
  sceneColumns(scenes, placeholders, chapters).forEach(({ scene, chapter_id, words, at }, order) => {
    if (at !== null) bookWords = at + words;
    for (const { id, role } of scene?.payoffs ?? []) {
      const row = rows.get(id);
      if (!row) continue;
      if (chapter_id === null) {
        row.loose.push(scene!.id);
        continue;
      }
      row.places.push({ scene_id: scene!.id, role, order, at });
      if (at !== null) row.end = at + words;
    }
  });
  return items.map(({ id, left_open }) => {
    const { places, loose, end } = rows.get(id)!;
    return { id, group: groupOf(places, left_open), places, loose, after_last: end === null ? null : bookWords - end };
  }).sort((a, b) => {
    const [first, second] = [a.places[0]?.order ?? Infinity, b.places[0]?.order ?? Infinity];
    return first === second ? 0 : first - second;
  });
}

/** The items planted by the end of the scene at `order`, with those also paid off by then apart. */
export function knownBy(rows: readonly PayoffRow[], order: number): { waiting: string[]; paid: string[] } {
  const known = { waiting: [] as string[], paid: [] as string[] };
  for (const { id, places } of rows) {
    const read = places.filter((place) => place.order <= order);
    if (read.some(({ role }) => role === "plant")) known[read.some(({ role }) => role === "pay") ? "paid" : "waiting"].push(id);
  }
  return known;
}

/** The cards without a deleted item's marks. Cards that don't carry it are the same objects. */
export function withoutPayoff<S extends { payoffs: ScenePayoff[] }>(scenes: readonly S[], id: string): S[] {
  return scenes.map((scene) => scene.payoffs.some((mark) => mark.id === id)
    ? { ...scene, payoffs: scene.payoffs.filter((mark) => mark.id !== id) } : scene);
}
