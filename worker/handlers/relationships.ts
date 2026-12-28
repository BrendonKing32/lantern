import { MAX_ENTRY_RELATIONSHIPS, MAX_RELATIONSHIP_LABEL_CHARS, sameLabel } from "../../shared/relationships";
import type { EntryRelationship } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { seriesGuideOf } from "./seriesGuide";

// Relationships between Story Guide entries (docs/design/relationships.md). They are private notes:
// never in the book, a share or a check. A novel's relationship starts at one of its own entries and
// ends at another of them or at an entry of its series.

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

const TABLE = "entry_relationships";
/** A novel's row as the page sees it. */
const SHOWN = `id, 'novel' AS owner, from_id AS "from", COALESCE(to_entry_id, to_series_entry_id) AS "to", label, back_label`;
const NOT_FOUND = "That relationship wasn't found. Reload the Story Guide and try again.";
const OUT_OF_DATE = "The Story Guide changed while this was being saved. Reload and try again.";

/** A novel's own relationships, in the order they were made. The caller checks the novel exists. */
async function novelRelationships(env: Env, projectId: string): Promise<EntryRelationship[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SHOWN} FROM ${TABLE} WHERE project_id = ? AND ${liveRelationship(TABLE)} ORDER BY created_at, rowid`,
  ).bind(projectId).all<EntryRelationship>();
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

/** GET /api/projects/:id/relationships — in the order they were made. */
export const listRelationships: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await novelRelationships(env, p.id));
};

/** POST /api/projects/:id/relationships — `{ from, to, label, backLabel? }`. */
export const createRelationship: Handler = async (req, env, p) => {
  const b = await relationshipInput(req);
  const { from, to } = b;
  if (typeof from !== "string" || typeof to !== "string" || !from || !to) throw new HttpError(400, "Choose the two entries to relate.");
  if (from === to) throw new HttpError(400, "An entry can't be related to itself. Choose another entry.");
  const label = firstLabel(b.label);
  const backLabel = b.backLabel === undefined ? "" : labelText(b.backLabel);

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
    const list = await novelRelationships(env, p.id);
    assertLabelFree(list, from, to, label, null);
    for (const id of [from, to]) {
      if (list.filter((r) => r.from === id || r.to === id).length >= MAX_ENTRY_RELATIONSHIPS) {
        throw new HttpError(409, `“${names.get(id)}” has ${MAX_ENTRY_RELATIONSHIPS} relationships, the most an entry can have. Remove one first.`, { code: "relationships_full" });
      }
    }
  };
  await check();

  const ts = now();
  const count = (id: string) => `(SELECT COUNT(*) FROM ${TABLE} r WHERE r.project_id = p.id
    AND ${id} IN (r.from_id, r.to_entry_id, r.to_series_entry_id) AND ${liveRelationship("r")})`;
  // Everything checked above is checked again in the statement that adds it.
  const created = await env.DB.prepare(
    `INSERT INTO ${TABLE} (id, project_id, from_id, to_entry_id, to_series_entry_id, label, back_label, created_at, updated_at)
     SELECT n.id, p.id, f.id, t.id, s.id, n.label, n.back_label, n.ts, n.ts
     FROM (SELECT ? AS id, ? AS project_id, ? AS from_id, ? AS to_id, ? AS label, ? AS back_label, ? AS ts) n
     JOIN projects p ON p.id = n.project_id AND p.deleted_at IS NULL
     JOIN bible_entries f ON f.id = n.from_id AND f.project_id = p.id AND f.deleted_at IS NULL
     LEFT JOIN bible_entries t ON t.id = n.to_id AND t.project_id = p.id AND t.deleted_at IS NULL
     LEFT JOIN series_entries s ON s.id = n.to_id AND s.deleted_at IS NULL
       AND s.series_id = (SELECT series_id FROM series_books WHERE project_id = p.id)
     WHERE (t.id IS NOT NULL OR s.id IS NOT NULL)
       AND ${count("n.from_id")} < ${MAX_ENTRY_RELATIONSHIPS} AND ${count("n.to_id")} < ${MAX_ENTRY_RELATIONSHIPS}
       AND NOT EXISTS (SELECT 1 FROM ${TABLE} o WHERE o.from_id = n.from_id
         AND COALESCE(o.to_entry_id, o.to_series_entry_id) = n.to_id AND o.label = n.label COLLATE NOCASE)
     RETURNING ${SHOWN}`,
  ).bind(newId(), p.id, from, to, label, backLabel, ts).first<EntryRelationship>();
  if (created) return json(created, 201);
  // Another request got there first: say which check it now fails.
  await check();
  throw new HttpError(409, OUT_OF_DATE);
};

/** PATCH /api/relationships/:id — `{ label?, backLabel? }`. The two entries stay as they are. */
export const updateRelationship: Handler = async (req, env, p) => {
  const b = await relationshipInput(req);
  if (b.label === undefined && b.backLabel === undefined) throw new HttpError(400, "Choose a change to the relationship.");
  const sets = ["updated_at = ?"];
  const values = [now()];
  const label = b.label === undefined ? null : firstLabel(b.label);
  if (label !== null) { sets.push("label = ?"); values.push(label); }
  if (b.backLabel !== undefined) { sets.push("back_label = ?"); values.push(labelText(b.backLabel)); }

  const check = async () => {
    const found = await env.DB.prepare(`SELECT project_id, ${SHOWN} FROM ${TABLE} WHERE id = ? AND ${liveRelationship(TABLE)}`)
      .bind(p.id).first<EntryRelationship & { project_id: string }>();
    if (!found) throw new HttpError(404, NOT_FOUND);
    if (label !== null) assertLabelFree(await novelRelationships(env, found.project_id), found.from, found.to, label, p.id);
  };
  await check();
  const taken = label === null ? "" : `AND NOT EXISTS (SELECT 1 FROM ${TABLE} o WHERE o.id <> ${TABLE}.id AND o.from_id = ${TABLE}.from_id
    AND COALESCE(o.to_entry_id, o.to_series_entry_id) = COALESCE(${TABLE}.to_entry_id, ${TABLE}.to_series_entry_id) AND o.label = ? COLLATE NOCASE)`;
  const updated = await env.DB.prepare(
    `UPDATE ${TABLE} SET ${sets.join(", ")} WHERE id = ? AND ${liveRelationship(TABLE)} ${taken} RETURNING ${SHOWN}`,
  ).bind(...values, p.id, ...(label === null ? [] : [label])).first<EntryRelationship>();
  if (updated) return json(updated);
  await check();
  throw new HttpError(409, OUT_OF_DATE);
};

/** DELETE /api/relationships/:id */
export const deleteRelationship: Handler = async (_req, env, p) => {
  const gone = await env.DB.prepare(`DELETE FROM ${TABLE} WHERE id = ? AND ${liveRelationship(TABLE)}`).bind(p.id).run();
  if (!gone.meta.changes) throw new HttpError(404, NOT_FOUND);
  return json({ ok: true });
};
