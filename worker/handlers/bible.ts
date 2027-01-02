import { BIBLE_KINDS } from "../../shared/types";
import type { BibleEntry, BibleKind } from "../../shared/types";
import { MAX_BORN_CHARS } from "../../shared/ages";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { deleteAttachmentObjects } from "./attachments";

const MAX_BIBLE_BODY = 200_000;
export const BIBLE_COLS = "id, project_id, kind, name, aliases, body, born, created_at, updated_at";
export type BibleRow = Omit<BibleEntry, "aliases"> & { aliases: string };

/** A stored row with its aliases parsed. Serves novel and series entries alike. */
export const toEntry = <R extends { aliases: string }>(r: R): Omit<R, "aliases"> & { aliases: string[] } => {
  let aliases: string[] = [];
  try {
    const parsed = JSON.parse(r.aliases);
    if (Array.isArray(parsed)) aliases = parsed.filter((a): a is string => typeof a === "string");
  } catch {
    /* treat as none */
  }
  return { ...r, aliases };
};

export function cleanAliases(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, "aliases must be a list of names");
  const seen = new Set([name.toLowerCase()]);
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string") continue;
    const a = v.trim().replace(/[[\]|]/g, "").slice(0, 100);
    if (a && !seen.has(a.toLowerCase())) {
      seen.add(a.toLowerCase());
      out.push(a);
    }
  }
  return out.slice(0, 30);
}

export function cleanName(value: unknown): string {
  // Brackets and pipes would break [[links]] to the entry.
  const n = typeof value === "string" ? value.trim().replace(/[[\]|]/g, "").slice(0, 120) : "";
  if (!n) throw new HttpError(400, "An entry needs a name");
  return n;
}

/** **Born**, which only a character has. One whose kind changes keeps it, out of sight. */
function cleanBorn(value: unknown, kind: BibleKind): string {
  if (typeof value !== "string") throw new HttpError(400, "born must be text");
  const born = value.trim().slice(0, MAX_BORN_CHARS);
  if (born && kind !== "character") throw new HttpError(400, "Only a character can have Born. Change the entry's kind to Character first.");
  return born;
}

async function requireEntry(env: Env, id: string): Promise<BibleEntry> {
  const row = await env.DB.prepare(
    `SELECT ${BIBLE_COLS} FROM bible_entries
      WHERE id = ? AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  )
    .bind(id)
    .first<BibleRow>();
  if (!row) throw new HttpError(404, "That entry wasn't found");
  return toEntry(row);
}

/** Where one Story Guide keeps its entries: a novel's, or a series' shared one. */
export interface GuideStore {
  table: "bible_entries" | "series_entries";
  owner: "project_id" | "series_id";
  /** The columns an entry is read with. */
  cols: string;
  /** How a clashing entry is named in errors. */
  noun: string;
}
export const NOVEL_GUIDE: GuideStore = { table: "bible_entries", owner: "project_id", cols: BIBLE_COLS, noun: "entry" };
export const SERIES_GUIDE: GuideStore = {
  table: "series_entries",
  owner: "series_id",
  cols: "id, series_id, kind, name, aliases, body, born, created_at, updated_at",
  noun: "series entry",
};

// Names are matched case-insensitively, so two entries in one guide can't share one.
// A novel's guide and its series' guide are checked separately: a novel entry may
// intentionally hide a series entry of the same name.
export async function assertNameFree(env: Env, ownerId: string, names: string[], exceptId: string | null, guide: GuideStore = NOVEL_GUIDE) {
  const { results } = await env.DB.prepare(
    `SELECT id, name, aliases FROM ${guide.table} WHERE ${guide.owner} = ? AND deleted_at IS NULL`,
  )
    .bind(ownerId)
    .all<{ id: string; name: string; aliases: string }>();
  const wanted = new Map(names.map((n) => [n.toLowerCase(), n]));
  for (const r of results) {
    if (r.id === exceptId) continue;
    const e = toEntry(r);
    for (const taken of [e.name, ...e.aliases]) {
      const clash = wanted.get(taken.toLowerCase());
      if (clash) {
        throw new HttpError(409, `“${clash}” is already used by the ${guide.noun} “${e.name}”. Choose another name, or add to “${e.name}” instead.`);
      }
    }
  }
}

export type EntryInput = { kind?: unknown; name?: unknown; aliases?: unknown; body?: unknown; born?: unknown };
type EntryFields = Pick<BibleEntry, "kind" | "name" | "aliases" | "body" | "born">;

/** The fields of a new entry, cleaned the same way for every guide. */
export function newEntryFields(b: EntryInput): EntryFields {
  const name = cleanName(b.name);
  const kind: BibleKind = BIBLE_KINDS.includes(b.kind as BibleKind) ? (b.kind as BibleKind) : "note";
  const aliases = cleanAliases(b.aliases ?? [], name);
  const body = typeof b.body === "string" ? b.body.slice(0, MAX_BIBLE_BODY) : "";
  return { kind, name, aliases, body, born: cleanBorn(b.born ?? "", kind) };
}

/** An entry's fields after a patch; `named` says whether names or aliases may have changed. */
export function patchedEntryFields(entry: EntryFields, b: EntryInput): EntryFields & { named: boolean } {
  const name = b.name === undefined ? entry.name : cleanName(b.name);
  const kind = b.kind === undefined ? entry.kind : BIBLE_KINDS.includes(b.kind as BibleKind) ? (b.kind as BibleKind) : entry.kind;
  const aliases = b.aliases === undefined ? entry.aliases.filter((a) => a.toLowerCase() !== name.toLowerCase()) : cleanAliases(b.aliases, name);
  const body = typeof b.body === "string" ? b.body.slice(0, MAX_BIBLE_BODY) : entry.body;
  const born = b.born === undefined ? entry.born : cleanBorn(b.born, kind);
  return { kind, name, aliases, body, born, named: b.name !== undefined || b.aliases !== undefined };
}

/**
 * Applies a patch to a stored entry and answers with the entry as stored afterwards.
 *
 * Only the fields the patch names are written. The editor saves each field as its own request,
 * so two can overlap: writing every field from an older read would put back a name or notes that
 * a newer request had just changed. Other names are also written when a rename drops one that
 * now matches the name.
 */
export async function writeEntryPatch<E extends StoredEntry>(env: Env, guide: GuideStore, ownerId: string, entry: StoredEntry, b: EntryInput): Promise<E> {
  const next = patchedEntryFields(entry, b);
  if (next.named) await assertNameFree(env, ownerId, [next.name, ...next.aliases], entry.id, guide);
  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (b.kind !== undefined) sets.push("kind = ?"), args.push(next.kind);
  if (b.name !== undefined) sets.push("name = ?"), args.push(next.name);
  if (b.aliases !== undefined || !sameNames(next.aliases, entry.aliases)) sets.push("aliases = ?"), args.push(JSON.stringify(next.aliases));
  if (typeof b.body === "string") sets.push("body = ?"), args.push(next.body);
  if (b.born !== undefined) sets.push("born = ?"), args.push(next.born);
  sets.push("updated_at = ?");
  args.push(now());
  const row = await env.DB.prepare(
    `UPDATE ${guide.table} SET ${sets.join(", ")} WHERE id = ? AND deleted_at IS NULL RETURNING ${guide.cols}`,
  )
    .bind(...args, entry.id)
    .first<Omit<E, "aliases"> & { aliases: string }>();
  if (!row) throw new HttpError(404, `That ${guide.noun} wasn't found. Reload the Story Guide and try again.`);
  return toEntry(row) as unknown as E;
}

type StoredEntry = EntryFields & { id: string };
const sameNames = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const listBible: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT ${BIBLE_COLS} FROM bible_entries WHERE project_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE`,
  )
    .bind(p.id)
    .all<BibleRow>();
  return json(results.map(toEntry));
};

/**
 * A new entry in a novel's Story Guide. With a receipt (a connector operation_id,
 * worker/mcp/operations.ts), the receipt is written in the same batch as the entry.
 */
export async function insertEntry(
  env: Env, projectId: string, input: EntryInput, receipt?: (entry: BibleEntry) => D1PreparedStatement,
): Promise<BibleEntry> {
  await requireProject(env, projectId);
  const { kind, name, aliases, body: text, born } = newEntryFields(input);
  await assertNameFree(env, projectId, [name, ...aliases], null);
  const id = newId();
  const ts = now();
  const entry: BibleEntry = { id, project_id: projectId, kind, name, aliases, body: text, born, created_at: ts, updated_at: ts };
  const insert = env.DB.prepare(
    `INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, born, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, projectId, kind, name, JSON.stringify(aliases), text, born, ts, ts);
  if (receipt) await env.DB.batch([insert, receipt(entry)]);
  else await insert.run();
  return entry;
}

export const createEntry: Handler = async (req, env, p) => json(await insertEntry(env, p.id, await body<EntryInput>(req)), 201);

export const updateEntry: Handler = async (req, env, p) => {
  const entry = await requireEntry(env, p.id);
  return json(await writeEntryPatch<BibleEntry>(env, NOVEL_GUIDE, entry.project_id, entry, await body<EntryInput>(req)));
};

export const deleteEntry: Handler = async (_req, env, p) => {
  const entry = await requireEntry(env, p.id);
  const { results: attachments } = await env.DB.prepare(
    "SELECT id, project_id FROM attachments WHERE entry_id = ?",
  ).bind(entry.id).all<{ id: string; project_id: string }>();
  const ts = now();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM attachments WHERE entry_id = ? AND EXISTS (
      SELECT 1 FROM bible_entries WHERE id = ? AND project_id = ? AND deleted_at IS NULL)`)
      .bind(entry.id, entry.id, entry.project_id),
    env.DB.prepare("UPDATE bible_entries SET deleted_at = ? WHERE id = ?").bind(ts, entry.id),
  ]);
  await deleteAttachmentObjects(env, attachments);
  return json({ ok: true });
};
