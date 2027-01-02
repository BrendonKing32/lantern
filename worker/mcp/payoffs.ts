// Plants and payoffs as the connector shows them: read only (docs/design/payoffs.md, step 3). No tool
// adds, changes, marks or deletes one.
import { payoffRows, type PayoffGroup } from "../../shared/payoffs";
import type { Payoff, SceneListing, ScenePayoff } from "../../shared/types";
import { outlineNotes } from "./threads";

/** Each group in Payoffs, in words a client can read without the app's headings. */
const STATUS: Record<PayoffGroup, string> = {
  early: "paid_off_too_soon",
  unplanted: "never_planted",
  unpaid: "not_paid_off",
  open: "left_open",
  paid: "paid_off",
  unplaced: "not_in_a_scene",
};

/** The novel's plants and payoffs for get_outline, by where each first comes in the book, as Payoffs lists them. */
export function outlinePayoffs(payoffs: readonly Payoff[], { scenes, placeholders }: SceneListing, chapters: readonly { id: string }[]) {
  const notes = outlineNotes(payoffs);
  const shown = new Map(payoffs.map(({ id, name }, i) => [id, { name, ...notes[i] }]));
  return payoffRows(payoffs, scenes, placeholders, chapters).map(({ id, group }) => ({ ...shown.get(id)!, status: STATUS[group] }));
}

/** A card's `payoffs`, by name, to spread into the card. A card with none has no such field, as with its threads. */
export function cardPayoffs(payoffs: readonly Pick<Payoff, "id" | "name">[], marks: readonly ScenePayoff[]) {
  const names = new Map(payoffs.map(({ id, name }) => [id, name]));
  const named = marks.flatMap(({ id, role }) => {
    const name = names.get(id);
    return name === undefined ? [] : [{ name, role }];
  });
  return named.length ? { payoffs: named } : {};
}
