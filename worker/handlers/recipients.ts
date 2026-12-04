import { RECIPIENT_KINDS, SAMPLE_UNITS } from "../../shared/types";
import type { Recipient, RecipientFields, RecipientKind, SampleUnit } from "../../shared/types";
import { DEFAULT_RESPONSE_DAYS } from "../../shared/recipients";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";

const COLS = `id, project_id, kind, name, organisation, submit_at, wants_query, wants_synopsis, sample_unit,
  sample_amount, response_days, no_reply_means_no, exclusive, closed, notes, position, created_at, updated_at`;
const FLAGS = ["wants_query", "wants_synopsis", "no_reply_means_no", "exclusive", "closed"] as const;
type Flag = (typeof FLAGS)[number];
type Row = Omit<Recipient, Flag> & Record<Flag, number>;

const toRecipient = (r: Row): Recipient => ({
  ...r,
  wants_query: Boolean(r.wants_query),
  wants_synopsis: Boolean(r.wants_synopsis),
  no_reply_means_no: Boolean(r.no_reply_means_no),
  exclusive: Boolean(r.exclusive),
  closed: Boolean(r.closed),
});

function text(value: unknown, field: string, max: number, min = 0): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text`);
  const t = value.trim();
  if (t.length < min) throw new HttpError(400, `A recipient needs a ${field}`);
  if (t.length > max) throw new HttpError(400, `${field[0].toUpperCase()}${field.slice(1)} can be up to ${max.toLocaleString("en-US")} characters`);
  return t;
}

function whole(value: unknown, field: string, min: number, max: number): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be a whole number from ${min} to ${max.toLocaleString("en-US")}`);
  }
  return value;
}

/** Check the fields given, leaving out any not sent. */
function clean(b: Record<string, unknown>): Partial<RecipientFields> {
  const out: Partial<RecipientFields> = {};
  if (b.kind !== undefined) {
    if (!RECIPIENT_KINDS.includes(b.kind as RecipientKind)) throw new HttpError(400, "Unknown kind of recipient");
    out.kind = b.kind as RecipientKind;
  }
  if (b.name !== undefined) out.name = text(b.name, "name", 200, 1);
  if (b.organisation !== undefined) out.organisation = text(b.organisation, "organisation", 300);
  if (b.submit_at !== undefined) out.submit_at = text(b.submit_at, "where to submit", 300);
  if (b.notes !== undefined) {
    if (typeof b.notes !== "string") throw new HttpError(400, "notes must be text");
    if (b.notes.length > 20_000) throw new HttpError(400, "Notes can be up to 20,000 characters");
    out.notes = b.notes;
  }
  if (b.sample_unit !== undefined) {
    if (!SAMPLE_UNITS.includes(b.sample_unit as SampleUnit)) throw new HttpError(400, "Unknown sample unit");
    out.sample_unit = b.sample_unit as SampleUnit;
  }
  if (b.sample_amount !== undefined) out.sample_amount = whole(b.sample_amount, "Sample amount", 1, 1_000_000);
  if (b.response_days !== undefined) out.response_days = whole(b.response_days, "Usually replies in", 1, 730);
  for (const flag of FLAGS) {
    if (b[flag] === undefined) continue;
    if (typeof b[flag] !== "boolean") throw new HttpError(400, `${flag} must be true or false`);
    out[flag] = b[flag] as boolean;
  }
  return out;
}

/** A sample has an amount exactly when it has a unit. */
function settleSample(r: Pick<RecipientFields, "sample_unit" | "sample_amount">) {
  if (r.sample_unit === "") return { sample_unit: "" as const, sample_amount: null };
  if (r.sample_amount === null) throw new HttpError(400, "Say how much of a sample they want");
  return r;
}

export async function listRows(env: Env, projectId: string): Promise<Recipient[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM recipients WHERE project_id = ? AND deleted_at IS NULL ORDER BY position, created_at`,
  )
    .bind(projectId)
    .all<Row>();
  return results.map(toRecipient);
}

export async function requireRecipient(env: Env, id: string): Promise<Recipient> {
  const row = await env.DB.prepare(
    `SELECT ${COLS} FROM recipients
      WHERE id = ? AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  )
    .bind(id)
    .first<Row>();
  if (!row) throw new HttpError(404, "That recipient wasn't found");
  return toRecipient(row);
}

const nextPosition = (env: Env, projectId: string) =>
  env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM recipients WHERE project_id = ? AND deleted_at IS NULL")
    .bind(projectId)
    .first<{ n: number }>()
    .then((r) => r?.n ?? 0);

const insert = (env: Env, r: Recipient) =>
  env.DB.prepare(
    `INSERT INTO recipients (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    r.id, r.project_id, r.kind, r.name, r.organisation, r.submit_at, Number(r.wants_query), Number(r.wants_synopsis),
    r.sample_unit, r.sample_amount, r.response_days, Number(r.no_reply_means_no), Number(r.exclusive), Number(r.closed),
    r.notes, r.position, r.created_at, r.updated_at,
  );

export const listRecipients: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await listRows(env, p.id));
};

export const createRecipient: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const given = clean(await body<Record<string, unknown>>(req));
  if (given.name === undefined) throw new HttpError(400, "A recipient needs a name");
  const kind = given.kind ?? "agent";
  const ts = now();
  const fields: RecipientFields = {
    kind,
    name: given.name,
    organisation: given.organisation ?? "",
    submit_at: given.submit_at ?? "",
    wants_query: given.wants_query ?? true,
    wants_synopsis: given.wants_synopsis ?? false,
    ...settleSample({ sample_unit: given.sample_unit ?? "", sample_amount: given.sample_amount ?? null }),
    response_days: given.response_days !== undefined ? given.response_days : DEFAULT_RESPONSE_DAYS[kind],
    no_reply_means_no: given.no_reply_means_no ?? false,
    exclusive: given.exclusive ?? false,
    closed: given.closed ?? false,
    notes: given.notes ?? "",
  };
  const recipient: Recipient = {
    id: newId(), project_id: p.id, ...fields, position: await nextPosition(env, p.id), created_at: ts, updated_at: ts,
  };
  await env.DB.batch([insert(env, recipient), env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id)]);
  return json(recipient, 201);
};

export const updateRecipient: Handler = async (req, env, p) => {
  const current = await requireRecipient(env, p.id);
  const given = clean(await body<Record<string, unknown>>(req));
  const next: Recipient = { ...current, ...given, updated_at: now() };
  // Choosing no sample clears the amount; choosing a unit needs one.
  Object.assign(next, settleSample(next));
  const changed = (Object.keys(given) as (keyof RecipientFields)[]).concat("sample_amount");
  const sets = [...new Set(changed)].map((k) => `${k} = ?`).join(", ");
  const values = [...new Set(changed)].map((k) => (typeof next[k] === "boolean" ? Number(next[k]) : next[k]));
  await env.DB.prepare(`UPDATE recipients SET ${sets}, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
    .bind(...values, next.updated_at, current.id)
    .run();
  return json(next);
};

export const reorderRecipients: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ ids?: unknown }>(req);
  if (!Array.isArray(b.ids) || !b.ids.every((x) => typeof x === "string")) throw new HttpError(400, "ids must be a list of ids");
  const ids = b.ids as string[];
  const current = new Set((await listRows(env, p.id)).map((r) => r.id));
  if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every((id) => current.has(id))) {
    throw new HttpError(409, "The list changed. Reload and try again.");
  }
  const ts = now();
  await env.DB.batch(
    ids.map((id, position) =>
      env.DB.prepare("UPDATE recipients SET position = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(position, ts, id, p.id),
    ),
  );
  return json({ ok: true });
};

export const deleteRecipient: Handler = async (_req, env, p) => {
  const current = await requireRecipient(env, p.id);
  const used = await env.DB.prepare("SELECT 1 AS used FROM submissions WHERE recipient_id = ? AND deleted_at IS NULL LIMIT 1")
    .bind(current.id).first<{ used: number }>();
  if (used) throw new HttpError(409, `${current.name} has submissions recorded. Mark them Closed to submissions instead.`);
  const ts = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE recipients SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(ts, current.id),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, current.project_id),
  ]);
  return json({ ok: true });
};

export const copyRecipients: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ from_project_id?: unknown; ids?: unknown }>(req);
  if (typeof b.from_project_id !== "string") throw new HttpError(400, "from_project_id is required");
  if (!Array.isArray(b.ids) || !b.ids.length || !b.ids.every((x) => typeof x === "string")) {
    throw new HttpError(400, "Choose at least one recipient to copy");
  }
  if (b.from_project_id === p.id) throw new HttpError(400, "Those recipients are already in this novel");
  await requireProject(env, b.from_project_id);
  const source = new Map((await listRows(env, b.from_project_id)).map((r) => [r.id, r]));
  const wanted = [...new Set(b.ids as string[])];
  if (!wanted.every((id) => source.has(id))) throw new HttpError(404, "Some of those recipients weren't found");
  let position = await nextPosition(env, p.id);
  const ts = now();
  const copies = wanted.map((id): Recipient => ({
    ...source.get(id)!, id: newId(), project_id: p.id, position: position++, created_at: ts, updated_at: ts,
  }));
  await env.DB.batch([...copies.map((r) => insert(env, r)), env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id)]);
  return json(copies, 201);
};
