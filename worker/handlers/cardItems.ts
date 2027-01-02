import type { Env } from "../env";
import { requireProject } from "../db";
import { body, HttpError, json, newId, now, type Handler } from "../http";

// What plot threads (threads.ts) and plants and payoffs (payoffs.ts) have in common: a novel's list of
// named items, each with an optional note, and the rows that put them on scene cards. They are for
// planning, not part of the book: nothing here touches a chapter's text, History or daily words.

const LIVE_PROJECT = "project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)";

interface Item { id: string; name: string }

export interface ItemList<Row extends Item> {
  table: string;
  /** Every column, as SELECT and RETURNING give it. */
  cols: string;
  /** The list's ORDER BY. */
  order: string;
  /** A column a new item sets besides its name and note, and the SQL for its value. */
  first: { column: string; value: string };
  max: number;
  maxNameChars: number;
  maxNoteChars: number;
  /** Fields a change can have besides `name` and `note`: the value to store, or a refusal. */
  extra?: Record<string, (value: unknown) => string | number>;
  /** A row as the app reads it. */
  read: (row: Record<string, unknown>) => Row;
  words: {
    notObject: string; noName: string; longName: string; longNote: string; noChange: string;
    taken: (name: string) => string; full: string; fullCode: string; missing: string; outOfDate: string;
  };
}

/** Read a request that must be an object. */
export async function objectBody(req: Request, refusal: string): Promise<Record<string, unknown>> {
  const b = await body<unknown>(req);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, refusal);
  return b as Record<string, unknown>;
}

/** Listing, adding, changing and deleting one kind of item. */
export function itemHandlers<Row extends Item>(list: ItemList<Row>) {
  const { table, cols, order, first, max, maxNameChars, maxNoteChars, extra = {}, read, words } = list;

  /** The novel's items in order. The caller checks the novel exists. */
  const itemsOf = async (env: Env, projectId: string): Promise<Row[]> => {
    const { results } = await env.DB.prepare(`SELECT ${cols} FROM ${table} WHERE project_id = ? ORDER BY ${order}`)
      .bind(projectId).all<Record<string, unknown>>();
    return results.map(read);
  };
  const itemName = (value: unknown): string => {
    const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (!name) throw new HttpError(400, words.noName);
    if (name.length > maxNameChars) throw new HttpError(400, words.longName);
    return name;
  };
  const itemNote = (value: unknown): string => {
    if (typeof value !== "string" || value.length > maxNoteChars) throw new HttpError(400, words.longNote);
    return value;
  };
  /** Compared here as well as by the index, which folds only A to Z. */
  const assertNameFree = (items: Row[], name: string, exceptId: string | null) => {
    const taken = items.find((item) => item.id !== exceptId && item.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new HttpError(409, words.taken(taken.name), { code: "name_taken" });
  };

  const listItems: Handler = async (_req, env, p) => {
    await requireProject(env, p.id);
    return json(await itemsOf(env, p.id));
  };

  const createItem: Handler = async (req, env, p) => {
    const b = await objectBody(req, words.notObject);
    const name = itemName(b.name);
    const note = b.note === undefined ? "" : itemNote(b.note);
    await requireProject(env, p.id);
    const check = async () => {
      const items = await itemsOf(env, p.id);
      assertNameFree(items, name, null);
      if (items.length >= max) throw new HttpError(409, words.full, { code: words.fullCode });
    };
    await check();
    const ts = now();
    // The novel, the limit and the name are checked again in the statement that adds the item.
    const created = await env.DB.prepare(
      `INSERT INTO ${table} (id, project_id, name, note, ${first.column}, created_at, updated_at)
       SELECT ?, id, ?, ?, ${first.value}, ?, ?
       FROM projects WHERE id = ? AND deleted_at IS NULL
         AND (SELECT COUNT(*) FROM ${table} WHERE project_id = projects.id) < ?
       ON CONFLICT DO NOTHING
       RETURNING ${cols}`,
    ).bind(newId(), name, note, ts, ts, p.id, max).first<Record<string, unknown>>();
    if (created) return json(read(created), 201);
    // Another request got there first: say which check it now fails.
    await requireProject(env, p.id);
    await check();
    throw new HttpError(409, words.outOfDate);
  };

  const updateItem: Handler = async (req, env, p) => {
    const b = await objectBody(req, words.notObject);
    const sets = ["updated_at = ?"];
    const values: (string | number)[] = [now()];
    const set = (column: string, value: string | number) => { sets.push(`${column} = ?`); values.push(value); };
    const name = b.name === undefined ? null : itemName(b.name);
    if (name !== null) set("name", name);
    if (b.note !== undefined) set("note", itemNote(b.note));
    for (const [field, check] of Object.entries(extra)) if (b[field] !== undefined) set(field, check(b[field]));
    if (sets.length === 1) throw new HttpError(400, words.noChange);
    const check = async () => {
      const item = await env.DB.prepare(`SELECT project_id FROM ${table} WHERE id = ? AND ${LIVE_PROJECT}`)
        .bind(p.id).first<{ project_id: string }>();
      if (!item) throw new HttpError(404, words.missing);
      if (name !== null) assertNameFree(await itemsOf(env, item.project_id), name, p.id);
    };
    await check();
    // OR IGNORE: a name taken a moment ago changes nothing, and is reported below.
    const updated = await env.DB.prepare(
      `UPDATE OR IGNORE ${table} SET ${sets.join(", ")} WHERE id = ? AND ${LIVE_PROJECT} RETURNING ${cols}`,
    ).bind(...values, p.id).first<Record<string, unknown>>();
    if (updated) return json(read(updated));
    await check();
    throw new HttpError(409, words.outOfDate);
  };

  /** The item and its marks. Its scene cards stay. */
  const deleteItem: Handler = async (_req, env, p) => {
    const deleted = await env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND ${LIVE_PROJECT} RETURNING id`)
      .bind(p.id).first<{ id: string }>();
    if (!deleted) throw new HttpError(404, words.missing);
    return json({ ok: true });
  };

  return { itemsOf, listItems, createItem, updateItem, deleteItem };
}

/** A card's whole list of one kind of item, as a change to the card sends it. */
export interface CardMarks {
  /** The items' table, the table that puts them on cards, and its two columns besides scene_id. */
  items: string; marks: string; itemColumn: string; valueColumn: string;
  list: { id: string; value: string | boolean }[];
  /** What to say when an item isn't the novel's. */
  missing: string;
}

/** Check a card's whole list: each id once, with a value `valid` accepts. Whether the items exist is for cardMarkWrites. */
export function markList<T extends { id: string }>(value: unknown, max: number, valid: (mark: Record<string, unknown>) => boolean, refusal: string): T[] {
  const ok = Array.isArray(value) && value.length <= max && value.every((mark) =>
    mark && typeof mark === "object" && typeof mark.id === "string" && valid(mark));
  if (!ok || new Set(value.map((mark) => mark.id)).size !== value.length) throw new HttpError(400, refusal);
  return value as T[];
}

const markIds = (change: CardMarks) => JSON.stringify(change.list.map(({ id }) => id));

/** Refuse a list that names an item of another novel, or one that has gone. */
export async function assertMarksKnown(env: Env, projectId: string, change: CardMarks) {
  if (!change.list.length) return;
  const known = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${change.items} WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`)
    .bind(projectId, markIds(change)).first<{ n: number }>();
  if (known?.n !== change.list.length) throw new HttpError(400, change.missing);
}

/**
 * The guard to add to the card's own UPDATE, and the writes that go after it in the same batch.
 * `ts` is the updated_at that UPDATE writes, which the card must not already have.
 */
export function cardMarkWrites(env: Env, scene: { id: string; project_id: string }, ts: string, change: CardMarks) {
  // Only if the card's own update applied: it's the one that wrote this updated_at.
  const applied = "EXISTS (SELECT 1 FROM scenes WHERE id = ? AND updated_at = ?)";
  return {
    // An item deleted since assertMarksKnown refuses the whole change.
    guard: ` AND (SELECT COUNT(*) FROM ${change.items} WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))) = ?`,
    guardValues: [scene.project_id, markIds(change), change.list.length],
    writes: [
      env.DB.prepare(`DELETE FROM ${change.marks} WHERE scene_id = ? AND ${applied}`).bind(scene.id, scene.id, ts),
      env.DB.prepare(`INSERT INTO ${change.marks} (scene_id, ${change.itemColumn}, ${change.valueColumn})
        SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.value') FROM json_each(?) WHERE ${applied}`)
        .bind(scene.id, JSON.stringify(change.list), scene.id, ts),
    ],
  };
}
