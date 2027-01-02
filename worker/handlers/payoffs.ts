import { MAX_PAYOFF_NAME_CHARS, MAX_PAYOFF_NOTE_CHARS, MAX_PAYOFFS, PAYOFF_ROLES } from "../../shared/payoffs";
import type { Payoff, ScenePayoff } from "../../shared/types";
import { HttpError } from "../http";
import { itemHandlers, markList, type CardMarks } from "./cardItems";

// Plants and payoffs (docs/design/payoffs.md): clues, secrets and promises, marked on scene cards. What
// they share with plot threads is in cardItems.ts. A card's own marks are written with the card, in scenes.ts.

const handlers = itemHandlers<Payoff>({
  table: "payoffs",
  cols: "id, project_id, name, note, left_open, created_at, updated_at",
  // The app works out reading order from the cards (shared/payoffs.ts).
  order: "created_at, id",
  first: { column: "left_open", value: "0" },
  max: MAX_PAYOFFS,
  maxNameChars: MAX_PAYOFF_NAME_CHARS,
  maxNoteChars: MAX_PAYOFF_NOTE_CHARS,
  extra: {
    left_open: (value) => {
      if (typeof value !== "boolean") throw new HttpError(400, "left_open must be true or false");
      return +value;
    },
  },
  read: (row) => ({ ...row, left_open: !!row.left_open }) as unknown as Payoff,
  words: {
    notObject: "Send a clue, secret or promise as an object.",
    noName: "Give the clue, secret or promise a name.",
    longName: `A name can be up to ${MAX_PAYOFF_NAME_CHARS} characters. Shorten the name.`,
    longNote: `A note can be up to ${MAX_PAYOFF_NOTE_CHARS.toLocaleString("en-US")} characters. Shorten the note.`,
    noChange: "Choose a change to make.",
    taken: (name) => `This novel already has “${name}” in its plants and payoffs. Choose another name.`,
    full: `This novel has ${MAX_PAYOFFS} plants and payoffs, the most it can hold. Use one of those instead.`,
    fullCode: "payoffs_full",
    missing: "That isn't in this novel's plants and payoffs any more.",
    outOfDate: "The plants and payoffs are out of date. Reload and try again.",
  },
});

/** The novel's plants and payoffs, oldest first. The caller checks the novel exists. */
export const payoffsOf = handlers.itemsOf;
/** GET /api/projects/:id/payoffs */
export const listPayoffs = handlers.listItems;
/** POST /api/projects/:id/payoffs — `{ name, note? }`. */
export const createPayoff = handlers.createItem;
/** PATCH /api/payoffs/:id — `{ name?, note?, left_open? }`. */
export const updatePayoff = handlers.updateItem;
/** DELETE /api/payoffs/:id — the item and its marks. Its scene cards stay. */
export const deletePayoff = handlers.deleteItem;

/** Check a card's whole list of marks as the app sends it. */
export function payoffMarks(value: unknown): CardMarks {
  const marks = markList<ScenePayoff>(value, MAX_PAYOFFS, (mark) => PAYOFF_ROLES.some(({ role }) => role === mark.role),
    "payoffs must list each of the card's items once, with its id and a role of plant, remind or pay");
  return {
    items: "payoffs", marks: "scene_payoffs", itemColumn: "payoff_id", valueColumn: "role",
    list: marks.map(({ id, role }) => ({ id, value: role })),
    missing: "One of those plants and payoffs isn't in this novel any more. Reload and try again.",
  };
}
