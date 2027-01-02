// Plants and payoffs: clues, secrets and promises, marked on the scene cards that plant, repeat or pay
// off each one (docs/design/payoffs.md). Shared by the app and the Worker.

import type { PayoffRole, ScenePayoff } from "./types";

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
