import { MAX_ENTRY_RELATIONSHIPS, MAX_RELATIONSHIP_LABEL_CHARS, sameLabel } from "../../shared/relationships";
import type { EntryRelationship } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { requireSeries } from "./series";
import { seriesGuideOf } from "./seriesGuide";

// Relationships between Story Guide entries (docs/design/relationships.md). They are private notes:
// never in the book, a share or a check. A novel's relationship starts at one of its own entries and
// ends at another of them or at an entry of its series. One between two entries of a series belongs to
// the series: it's changed in the series guide, and every novel in the series shows it.

/**
 * Whether a novel's relationship can be seen: the novel and both ends are live, and a series entry
 * is in the series the novel is in now. Nothing is removed when that stops being true, so a
 * relationship comes back when a novel rejoins its series. `r` is the table's name or alias.
 */
export const liveRelationship = (r: string) => `EXISTS (SELECT 1 FROM projects WHERE id = ${r}.project_id AND deleted_at IS NULL)
  AND EXISTS (SELECT 1 FROM bible_entries WHERE id = ${r}.from_id AND project_id = ${r}.project_id AND deleted_at IS NULL)
  AND (EXISTS (SELECT 1 FROM bible_entries WHERE id = ${r}.to_entry_id AND project_id = ${r}.project_id AND deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM series_entries e JOIN series_books b ON b.series_id = e.series_id
      WHERE e.id = ${r}.to_series_entry_id AND e.deleted_at IS NULL AND b.project_id = ${r}.project_id))`;

/** Whether a series' relationship can be seen: the series is there, and both ends are live entries of it. */
const liveSeriesRelationship = (r: string) => `EXISTS (SELECT 1 FROM series WHERE id = ${r}.series_id)
  AND EXISTS (SELECT 1 FROM series_entries WHERE id = ${r}.from_id AND series_id = ${r}.series_id AND deleted_at IS NULL)
  AND EXISTS (SELECT 1 FROM series_entries WHERE id = ${r}.to_id AND series_id = ${r}.series_id AND deleted_at IS NULL)`;

/** One kind of guide's relationships. Each keeps its own table, limits and labels. */
interface Guide {
  table: string;
  /** The column naming the novel or series a row belongs to. */
  owner: string;
  /** The second entry of the row `r`. */
  to: (r: string) => string;
  live: (r: string) => string;
  /** A row as the page sees it. */
  shown: string;
  notFound: string;
  outOfDate: string;
}

const NOVEL: Guide = {
  table: "entry_relationships",
  owner: "project_id",
  to: (r) => `COALESCE(${r}.to_entry_id, ${r}.to_series_entry_id)`,
  live: liveRelationship,
  shown: `id, 'novel' AS owner, from_id AS "from", COALESCE(to_entry_id, to_series_entry_id) AS "to", label, back_label,
    from_chapter_id, until_chapter_id`,
  notFound: "That relationship wasn't found. Reload the Story Guide and try again.",
  outOfDate: "The Story Guide changed while this was being saved. Reload and try again.",
};
const SERIES: Guide = {
  table: "series_entry_relationships",
  owner: "series_id",
  to: (r) => `${r}.to_id`,
  live: liveSeriesRelationship,
  shown: `id, 'series' AS owner, from_id AS "from", to_id AS "to", label, back_label,
    NULL AS from_chapter_id, NULL AS until_chapter_id`,
  notFound: "That relationship wasn't found. Reload the series guide and try again.",
  outOfDate: "The series guide changed while this was being saved. Reload and try again.",
};

/** A novel's or a series' own relationships, in the order they were made. The caller checks it exists. */
async function relationshipsOf(env: Env, { table, owner, live, shown }: Guide, ownerId: string): Promise<EntryRelationship[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${shown} FROM ${table} WHERE ${owner} = ? AND ${live(table)} ORDER BY created_at, rowid`,
  ).bind(ownerId).all<EntryRelationship>();
  return results;
}

async function relationshipInput(req: Request): Promise<Record<string, unknown>> {
  const b = await body<unknown>(req);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a relationship as an object.");
  return b as Record<string, unknown>;
}

function labelText(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "Write the relationship as text.");
  const label = value.trim();
  if (/[\r\n\u2028\u2029]/.test(label)) throw new HttpError(400, "Write the relationship on one line.");
  if (label.length > MAX_RELATIONSHIP_LABEL_CHARS) {
    throw new HttpError(400, `The words for a relationship can be up to ${MAX_RELATIONSHIP_LABEL_CHARS} characters. Shorten them.`);
  }
  return label;
}

function firstLabel(value: unknown): string {
  const label = labelText(value ?? "");
  if (!label) throw new HttpError(400, "Say how the two are related, such as “sister of”.");
  return label;
}

function assertLabelFree(list: EntryRelationship[], from: string, to: string, label: string, exceptId: string | null) {
  if (list.some((r) => r.id !== exceptId && r.from === from && r.to === to && sameLabel(r.label, label))) {
    throw new HttpError(409, `These two already have the relationship “${label}”. Use other words, or edit that one.`, { code: "relationship_taken" });
  }
}

/** The chapters in which a relationship holds. A side left undefined stays as it is. */
interface Chapters { from?: string | null; until?: string | null }

/** The chapters a request names. A series' relationships always hold, as its chapters belong to its novels. */
function chaptersInput({ owner }: Guide, b: Record<string, unknown>): Chapters {
  const side = (value: unknown) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== "string" || !value) throw new HttpError(400, "Choose a chapter of this novel, or none.");
    if (owner !== NOVEL.owner) throw new HttpError(400, "A relationship in a series' Story Guide always holds. Leave out its chapters.");
    return value;
  };
  const chapters = { from: side(b.fromChapterId), until: side(b.untilChapterId) };
  return owner === NOVEL.owner ? chapters : {};
}

/** Refuse a chapter that isn't a live one of the novel, or an end before the start. `kept` has the sides not being changed. */
async function assertChapters(env: Env, projectId: string, chapters: Chapters, kept: { from: string | null; until: string | null }) {
  if (!chapters.from && !chapters.until) return;
  const from = chapters.from === undefined ? kept.from : chapters.from;
  const until = chapters.until === undefined ? kept.until : chapters.until;
  const { results } = await env.DB.prepare("SELECT id, position FROM chapters WHERE project_id = ? AND id IN (?, ?) AND deleted_at IS NULL")
    .bind(projectId, from, until).all<{ id: string; position: number }>();
  const position = new Map(results.map((c) => [c.id, c.position]));
  if ([chapters.from, chapters.until].some((id) => id && !position.has(id))) {
    throw new HttpError(404, "That chapter isn't in this novel. Reload the Story Guide and choose another.");
  }
  // A deleted chapter kept on the other side has no place in the book to compare.
  const [start, end] = [position.get(from ?? ""), position.get(until ?? "")];
  if (start !== undefined && end !== undefined && start > end) {
    throw new HttpError(400, "This relationship would end before it starts. Choose a later chapter for Until, or an earlier one for From.");
  }
}

/** What assertChapters checks, for the statement that saves them. `project`, `from` and `until` are SQL for the row's own. */
function chaptersHold(chapters: Chapters, project: string, from: string, until: string): { sql: string; values: (string | null)[] } {
  const given = [chapters.from, chapters.until].filter((id): id is string => !!id);
  if (!given.length) return { sql: "", values: [] };
  const sides: [string | null | undefined, string][] = [[chapters.from, from], [chapters.until, until]];
  return {
    sql: `${given.map(() => `AND EXISTS (SELECT 1 FROM chapters WHERE id = ? AND project_id = ${project} AND deleted_at IS NULL)`).join(" ")}
      AND NOT EXISTS (SELECT 1 FROM chapters a JOIN chapters b ON b.position < a.position
        WHERE ${sides.map(([id, own], i) => `${"ab"[i]}.id = ${id === undefined ? own : "?"} AND ${"ab"[i]}.deleted_at IS NULL`).join(" AND ")})`,
    values: [...given, ...sides.flatMap(([id]) => id === undefined ? [] : [id])],
  };
}

interface NewRelationship { from: string; to: string; label: string; backLabel: string; chapters: Chapters }

async function newRelationship(req: Request, guide: Guide): Promise<NewRelationship> {
  const b = await relationshipInput(req);
  const { from, to } = b;
  if (typeof from !== "string" || typeof to !== "string" || !from || !to) throw new HttpError(400, "Choose the two entries to relate.");
  if (from === to) throw new HttpError(400, "An entry can't be related to itself. Choose another entry.");
  const label = firstLabel(b.label);
  return { from, to, label, backLabel: b.backLabel === undefined ? "" : labelText(b.backLabel), chapters: chaptersInput(guide, b) };
}

/** Refuse words the two already have, or one more for an entry that's full. `names` has both entries'. */
async function assertRoom(env: Env, guide: Guide, ownerId: string, { from, to, label }: NewRelationship, names: ReadonlyMap<string, string>) {
  const list = await relationshipsOf(env, guide, ownerId);
  assertLabelFree(list, from, to, label, null);
  for (const id of [from, to]) {
    if (list.filter((r) => r.from === id || r.to === id).length >= MAX_ENTRY_RELATIONSHIPS) {
      throw new HttpError(409, `“${names.get(id)}” has ${MAX_ENTRY_RELATIONSHIPS} relationships, the most an entry can have. Remove one first.`, { code: "relationships_full" });
    }
  }
}

/** The row being added, as `n`, for the statement that adds it. */
const NEW_ROW = "(SELECT ? AS id, ? AS owner_id, ? AS from_id, ? AS to_id, ? AS label, ? AS back_label, ? AS ts) n";
const newRow = (ownerId: string, { from, to, label, backLabel }: NewRelationship) => [newId(), ownerId, from, to, label, backLabel, now()];

/** What assertRoom checks, for the statement that adds the row `n`. */
function hasRoom({ table, owner, to, live }: Guide): string {
  const count = (id: string) => `(SELECT COUNT(*) FROM ${table} r WHERE r.${owner} = n.owner_id AND ${id} IN (r.from_id, ${to("r")}) AND ${live("r")})`;
  return `${count("n.from_id")} < ${MAX_ENTRY_RELATIONSHIPS} AND ${count("n.to_id")} < ${MAX_ENTRY_RELATIONSHIPS}
       AND NOT EXISTS (SELECT 1 FROM ${table} o WHERE o.from_id = n.from_id AND ${to("o")} = n.to_id AND o.label = n.label COLLATE NOCASE)`;
}

/**
 * What a novel shows: its own in the order they were made, then its series'. For a novel already
 * known to exist. The connector reads it too.
 */
export async function relationshipsInNovel(env: Env, projectId: string): Promise<EntryRelationship[]> {
  const series = await env.DB.prepare("SELECT series_id FROM series_books WHERE project_id = ?").bind(projectId).first<{ series_id: string }>();
  return [
    ...await relationshipsOf(env, NOVEL, projectId),
    ...series ? await relationshipsOf(env, SERIES, series.series_id) : [],
  ];
}

/** GET /api/projects/:id/relationships */
export const listRelationships: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await relationshipsInNovel(env, p.id));
};

/** POST /api/projects/:id/relationships — `{ from, to, label, backLabel?, fromChapterId?, untilChapterId? }`. */
export const createRelationship: Handler = async (req, env, p) => {
  const input = await newRelationship(req, NOVEL);
  const { from, to } = input;
  const chapters = { from: input.chapters.from ?? null, until: input.chapters.until ?? null };
  const check = async () => {
    await requireProject(env, p.id);
    const { results: own } = await env.DB.prepare(
      "SELECT id, name FROM bible_entries WHERE project_id = ? AND id IN (?, ?) AND deleted_at IS NULL",
    ).bind(p.id, from, to).all<{ id: string; name: string }>();
    const names = new Map(own.map((e) => [e.id, e.name]));
    if (names.size < 2) for (const e of (await seriesGuideOf(env, p.id)).entries) {
      if (e.id === from) throw new HttpError(400, "A novel's relationship starts at one of its own entries. Add it from that entry.");
      if (e.id === to) names.set(e.id, e.name);
    }
    if (!names.has(from) || !names.has(to)) {
      throw new HttpError(404, "One of those entries isn't in this novel's Story Guide or its series'. Reload the Story Guide and try again.");
    }
    await assertRoom(env, NOVEL, p.id, input, names);
    await assertChapters(env, p.id, chapters, chapters);
  };
  await check();
  const hold = chaptersHold(chapters, "p.id", "NULL", "NULL");
  // Everything checked above is checked again in the statement that adds it.
  const created = await env.DB.prepare(
    `INSERT INTO ${NOVEL.table} (id, project_id, from_id, to_entry_id, to_series_entry_id, label, back_label, from_chapter_id, until_chapter_id, created_at, updated_at)
     SELECT n.id, p.id, f.id, t.id, s.id, n.label, n.back_label, ?, ?, n.ts, n.ts
     FROM ${NEW_ROW}
     JOIN projects p ON p.id = n.owner_id AND p.deleted_at IS NULL
     JOIN bible_entries f ON f.id = n.from_id AND f.project_id = p.id AND f.deleted_at IS NULL
     LEFT JOIN bible_entries t ON t.id = n.to_id AND t.project_id = p.id AND t.deleted_at IS NULL
     LEFT JOIN series_entries s ON s.id = n.to_id AND s.deleted_at IS NULL
       AND s.series_id = (SELECT series_id FROM series_books WHERE project_id = p.id)
     WHERE (t.id IS NOT NULL OR s.id IS NOT NULL) AND ${hasRoom(NOVEL)} ${hold.sql}
     RETURNING ${NOVEL.shown}`,
  ).bind(chapters.from, chapters.until, ...newRow(p.id, input), ...hold.values).first<EntryRelationship>();
  if (created) return json(created, 201);
  // Another request got there first: say which check it now fails.
  await check();
  throw new HttpError(409, NOVEL.outOfDate);
};

/** GET /api/series/:id/relationships — in the order they were made. The novels' own aren't here. */
export const listSeriesRelationships: Handler = async (_req, env, p) => {
  await requireSeries(env, p.id);
  return json(await relationshipsOf(env, SERIES, p.id));
};

/** POST /api/series/:id/relationships — `{ from, to, label, backLabel? }`, both entries of the series. */
export const createSeriesRelationship: Handler = async (req, env, p) => {
  const input = await newRelationship(req, SERIES);
  const check = async () => {
    await requireSeries(env, p.id);
    const { results } = await env.DB.prepare(
      "SELECT id, name FROM series_entries WHERE series_id = ? AND id IN (?, ?) AND deleted_at IS NULL",
    ).bind(p.id, input.from, input.to).all<{ id: string; name: string }>();
    if (results.length < 2) throw new HttpError(404, "One of those entries isn't in this series' Story Guide. Reload the series guide and try again.");
    await assertRoom(env, SERIES, p.id, input, new Map(results.map((e) => [e.id, e.name])));
  };
  await check();
  // As for a novel's, everything checked above is checked again here.
  const created = await env.DB.prepare(
    `INSERT INTO ${SERIES.table} (id, series_id, from_id, to_id, label, back_label, created_at, updated_at)
     SELECT n.id, s.id, f.id, t.id, n.label, n.back_label, n.ts, n.ts
     FROM ${NEW_ROW}
     JOIN series s ON s.id = n.owner_id
     JOIN series_entries f ON f.id = n.from_id AND f.series_id = s.id AND f.deleted_at IS NULL
     JOIN series_entries t ON t.id = n.to_id AND t.series_id = s.id AND t.deleted_at IS NULL
     WHERE ${hasRoom(SERIES)}
     RETURNING ${SERIES.shown}`,
  ).bind(...newRow(p.id, input)).first<EntryRelationship>();
  if (created) return json(created, 201);
  await check();
  throw new HttpError(409, SERIES.outOfDate);
};

/** `{ label?, backLabel? }`, and for a novel's `{ fromChapterId?, untilChapterId? }`. The two entries stay as they are. */
const updateIn = (guide: Guide): Handler => async (req, env, p) => {
  const { table, owner, to, live, shown } = guide;
  const b = await relationshipInput(req);
  const chapters = chaptersInput(guide, b);
  if (b.label === undefined && b.backLabel === undefined && chapters.from === undefined && chapters.until === undefined) throw new HttpError(400, "Choose a change to the relationship.");
  const sets = ["updated_at = ?"];
  const values: (string | null)[] = [now()];
  const label = b.label === undefined ? null : firstLabel(b.label);
  if (label !== null) { sets.push("label = ?"); values.push(label); }
  if (b.backLabel !== undefined) { sets.push("back_label = ?"); values.push(labelText(b.backLabel)); }
  if (chapters.from !== undefined) { sets.push("from_chapter_id = ?"); values.push(chapters.from); }
  if (chapters.until !== undefined) { sets.push("until_chapter_id = ?"); values.push(chapters.until); }

  const check = async () => {
    const found = await env.DB.prepare(`SELECT ${owner} AS owner_id, ${shown} FROM ${table} WHERE id = ? AND ${live(table)}`)
      .bind(p.id).first<EntryRelationship & { owner_id: string }>();
    if (!found) throw new HttpError(404, guide.notFound);
    if (label !== null) assertLabelFree(await relationshipsOf(env, guide, found.owner_id), found.from, found.to, label, p.id);
    await assertChapters(env, found.owner_id, chapters, { from: found.from_chapter_id, until: found.until_chapter_id });
  };
  await check();
  const taken = label === null ? "" : `AND NOT EXISTS (SELECT 1 FROM ${table} o WHERE o.id <> ${table}.id AND o.from_id = ${table}.from_id
    AND ${to("o")} = ${to(table)} AND o.label = ? COLLATE NOCASE)`;
  const hold = chaptersHold(chapters, `${table}.project_id`, `${table}.from_chapter_id`, `${table}.until_chapter_id`);
  const updated = await env.DB.prepare(
    `UPDATE ${table} SET ${sets.join(", ")} WHERE id = ? AND ${live(table)} ${taken} ${hold.sql} RETURNING ${shown}`,
  ).bind(...values, p.id, ...(label === null ? [] : [label]), ...hold.values).first<EntryRelationship>();
  if (updated) return json(updated);
  await check();
  throw new HttpError(409, guide.outOfDate);
};

const deleteIn = ({ table, live, notFound }: Guide): Handler => async (_req, env, p) => {
  const gone = await env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND ${live(table)}`).bind(p.id).run();
  if (!gone.meta.changes) throw new HttpError(404, notFound);
  return json({ ok: true });
};

/** PATCH and DELETE /api/relationships/:id — a novel's own. */
export const updateRelationship = updateIn(NOVEL);
export const deleteRelationship = deleteIn(NOVEL);
/** PATCH and DELETE /api/series-relationships/:id — a series'. */
export const updateSeriesRelationship = updateIn(SERIES);
export const deleteSeriesRelationship = deleteIn(SERIES);
