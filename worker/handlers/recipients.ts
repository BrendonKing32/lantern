import { RECIPIENT_KINDS, RECIPIENT_SAMPLE_UNITS } from "../../shared/types";
import type { Recipient, RecipientKind, RecipientSampleUnit } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";

const COLS = "id, project_id, kind, name, organisation, submit_at, wants_query, wants_synopsis, sample_unit, sample_amount, response_days, no_reply_means_no, exclusive, closed, notes, position, created_at, updated_at";
type RecipientRow = Omit<Recipient, "wants_query" | "wants_synopsis" | "no_reply_means_no" | "exclusive" | "closed"> & {
  wants_query: number;
  wants_synopsis: number;
  no_reply_means_no: number;
  exclusive: number;
  closed: number;
};

const fromRow = (row: RecipientRow): Recipient => ({
  ...row,
  wants_query: Boolean(row.wants_query),
  wants_synopsis: Boolean(row.wants_synopsis),
  no_reply_means_no: Boolean(row.no_reply_means_no),
  exclusive: Boolean(row.exclusive),
  closed: Boolean(row.closed),
});

type RecipientInput = {
  kind?: unknown;
  name?: unknown;
  organisation?: unknown;
  submit_at?: unknown;
  wants_query?: unknown;
  wants_synopsis?: unknown;
  sample_unit?: unknown;
  sample_amount?: unknown;
  response_days?: unknown;
  no_reply_means_no?: unknown;
  exclusive?: unknown;
  closed?: unknown;
  notes?: unknown;
};

function text(value: unknown, field: string, max: number, required = false): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text`);
  const result = value.trim();
  if (required && !result) throw new HttpError(400, `${field} is required`);
  if (result.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return result;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new HttpError(400, `${field} must be true or false`);
  return value;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function cleanKind(value: unknown): RecipientKind {
  if (!RECIPIENT_KINDS.includes(value as RecipientKind)) throw new HttpError(400, "kind is not valid");
  return value as RecipientKind;
}

function cleanSampleUnit(value: unknown): RecipientSampleUnit {
  if (!RECIPIENT_SAMPLE_UNITS.includes(value as RecipientSampleUnit)) throw new HttpError(400, "sample_unit is not valid");
  return value as RecipientSampleUnit;
}

function cleanSample(unit: RecipientSampleUnit, amount: unknown): number | null {
  if (!unit) {
    if (amount !== undefined && amount !== null) throw new HttpError(400, "sample_amount needs a sample_unit");
    return null;
  }
  return integer(amount, "sample_amount", 1, 1_000_000);
}

function cleanResponseDays(value: unknown): number | null {
  if (value === null) return null;
  return integer(value, "response_days", 1, 730);
}

function defaultResponseDays(kind: RecipientKind): number | null {
  if (kind === "agent") return 56;
  if (kind === "publisher" || kind === "magazine") return 90;
  return null;
}

async function requireRecipient(env: Env, id: string): Promise<Recipient> {
  const row = await env.DB.prepare(
    `SELECT ${COLS} FROM recipients
      WHERE id = ? AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  ).bind(id).first<RecipientRow>();
  if (!row) throw new HttpError(404, "That recipient wasn't found");
  return fromRow(row);
}

export const listRecipients: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM recipients WHERE project_id = ? AND deleted_at IS NULL ORDER BY position`,
  ).bind(p.id).all<RecipientRow>();
  return json(results.map(fromRow));
};

export const createRecipient: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<RecipientInput>(req);
  const kind = cleanKind(input.kind);
  const name = text(input.name, "name", 200, true);
  const organisation = input.organisation === undefined ? "" : text(input.organisation, "organisation", 300);
  const submitAt = input.submit_at === undefined ? "" : text(input.submit_at, "submit_at", 300);
  const wantsQuery = input.wants_query === undefined ? true : booleanValue(input.wants_query, "wants_query");
  const wantsSynopsis = input.wants_synopsis === undefined ? false : booleanValue(input.wants_synopsis, "wants_synopsis");
  const sampleUnit = input.sample_unit === undefined ? "" : cleanSampleUnit(input.sample_unit);
  const sampleAmount = cleanSample(sampleUnit, input.sample_amount);
  const responseDays = input.response_days === undefined ? defaultResponseDays(kind) : cleanResponseDays(input.response_days);
  const noReplyMeansNo = input.no_reply_means_no === undefined ? false : booleanValue(input.no_reply_means_no, "no_reply_means_no");
  const exclusive = input.exclusive === undefined ? false : booleanValue(input.exclusive, "exclusive");
  const closed = input.closed === undefined ? false : booleanValue(input.closed, "closed");
  const notes = input.notes === undefined ? "" : text(input.notes, "notes", 20_000);
  const id = newId();
  const ts = now();
  const position = await env.DB.prepare(
    "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM recipients WHERE project_id = ? AND deleted_at IS NULL",
  ).bind(p.id).first<{ position: number }>();
  const recipient: Recipient = {
    id, project_id: p.id, kind, name, organisation, submit_at: submitAt, wants_query: wantsQuery, wants_synopsis: wantsSynopsis,
    sample_unit: sampleUnit, sample_amount: sampleAmount, response_days: responseDays, no_reply_means_no: noReplyMeansNo,
    exclusive, closed, notes, position: position?.position ?? 0, created_at: ts, updated_at: ts,
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO recipients (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      recipient.id, recipient.project_id, recipient.kind, recipient.name, recipient.organisation, recipient.submit_at,
      Number(recipient.wants_query), Number(recipient.wants_synopsis), recipient.sample_unit, recipient.sample_amount,
      recipient.response_days, Number(recipient.no_reply_means_no), Number(recipient.exclusive), Number(recipient.closed),
      recipient.notes, recipient.position, recipient.created_at, recipient.updated_at,
    ),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  return json(recipient, 201);
};

export const updateRecipient: Handler = async (req, env, p) => {
  const current = await requireRecipient(env, p.id);
  const input = await body<RecipientInput>(req);
  const kind = input.kind === undefined ? current.kind : cleanKind(input.kind);
  const name = input.name === undefined ? current.name : text(input.name, "name", 200, true);
  const organisation = input.organisation === undefined ? current.organisation : text(input.organisation, "organisation", 300);
  const submitAt = input.submit_at === undefined ? current.submit_at : text(input.submit_at, "submit_at", 300);
  const wantsQuery = input.wants_query === undefined ? current.wants_query : booleanValue(input.wants_query, "wants_query");
  const wantsSynopsis = input.wants_synopsis === undefined ? current.wants_synopsis : booleanValue(input.wants_synopsis, "wants_synopsis");
  const sampleUnit = input.sample_unit === undefined ? current.sample_unit : cleanSampleUnit(input.sample_unit);
  // Changing only the unit keeps the amount already stored; clearing the unit clears it.
  const sampleAmount = input.sample_amount !== undefined
    ? cleanSample(sampleUnit, input.sample_amount)
    : !sampleUnit ? null : current.sample_amount ?? cleanSample(sampleUnit, undefined);
  const responseDays = input.response_days === undefined ? current.response_days : cleanResponseDays(input.response_days);
  const noReplyMeansNo = input.no_reply_means_no === undefined ? current.no_reply_means_no : booleanValue(input.no_reply_means_no, "no_reply_means_no");
  const exclusive = input.exclusive === undefined ? current.exclusive : booleanValue(input.exclusive, "exclusive");
  const closed = input.closed === undefined ? current.closed : booleanValue(input.closed, "closed");
  const notes = input.notes === undefined ? current.notes : text(input.notes, "notes", 20_000);
  const updatedAt = now();
  const updated: Recipient = {
    ...current, kind, name, organisation, submit_at: submitAt, wants_query: wantsQuery, wants_synopsis: wantsSynopsis,
    sample_unit: sampleUnit, sample_amount: sampleAmount, response_days: responseDays,
    no_reply_means_no: noReplyMeansNo, exclusive, closed, notes, updated_at: updatedAt,
  };
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE recipients SET kind = ?, name = ?, organisation = ?, submit_at = ?, wants_query = ?, wants_synopsis = ?,
        sample_unit = ?, sample_amount = ?, response_days = ?, no_reply_means_no = ?, exclusive = ?, closed = ?,
        notes = ?, updated_at = ? WHERE id = ?`,
    ).bind(
      kind, name, organisation, submitAt, Number(wantsQuery), Number(wantsSynopsis), sampleUnit, sampleAmount,
      responseDays, Number(noReplyMeansNo), Number(exclusive), Number(closed), notes, updatedAt, current.id,
    ),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(updatedAt, current.project_id),
  ]);
  return json(updated);
};

export const reorderRecipients: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<{ ids?: unknown }>(req);
  if (!Array.isArray(input.ids) || !input.ids.every((id) => typeof id === "string")) {
    throw new HttpError(400, "ids must be an array of recipient ids");
  }
  const ids = input.ids as string[];
  const { results } = await env.DB.prepare(
    "SELECT id FROM recipients WHERE project_id = ? AND deleted_at IS NULL ORDER BY position",
  ).bind(p.id).all<{ id: string }>();
  const current = new Set(results.map((row) => row.id));
  if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every((id) => current.has(id))) {
    throw new HttpError(409, "The recipient list is out of date; reload and try again");
  }
  const ts = now();
  await env.DB.batch([
    ...ids.map((id, position) => env.DB.prepare(
      "UPDATE recipients SET position = ?, updated_at = ? WHERE id = ? AND project_id = ?",
    ).bind(position, ts, id, p.id)),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  return json({ ok: true });
};

export const deleteRecipient: Handler = async (_req, env, p) => {
  const recipient = await requireRecipient(env, p.id);
  const ts = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE recipients SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, recipient.id),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, recipient.project_id),
  ]);
  return json({ ok: true });
};

export const copyRecipients: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<{ from_project_id?: unknown; ids?: unknown }>(req);
  if (typeof input.from_project_id !== "string" || input.from_project_id === p.id) {
    throw new HttpError(400, "Choose another novel to copy from");
  }
  await requireProject(env, input.from_project_id);
  if (!Array.isArray(input.ids) || !input.ids.every((id) => typeof id === "string")) {
    throw new HttpError(400, "ids must be an array of recipient ids");
  }
  const ids = input.ids as string[];
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "ids must not contain duplicates");
  if (!ids.length) return json([]);
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM recipients WHERE project_id = ? AND deleted_at IS NULL`,
  ).bind(input.from_project_id).all<RecipientRow>();
  const byId = new Map(results.map((row) => [row.id, fromRow(row)]));
  if (!ids.every((id) => byId.has(id))) throw new HttpError(409, "Some recipients are no longer available; reload and try again");
  const source = ids.map((id) => byId.get(id)!);
  const start = await env.DB.prepare(
    "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM recipients WHERE project_id = ? AND deleted_at IS NULL",
  ).bind(p.id).first<{ position: number }>();
  const ts = now();
  const copied = source.map((recipient, index): Recipient => ({
    ...recipient, id: newId(), project_id: p.id, position: (start?.position ?? 0) + index, created_at: ts, updated_at: ts,
  }));
  await env.DB.batch([
    ...copied.map((recipient) => env.DB.prepare(
      `INSERT INTO recipients (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      recipient.id, recipient.project_id, recipient.kind, recipient.name, recipient.organisation, recipient.submit_at,
      Number(recipient.wants_query), Number(recipient.wants_synopsis), recipient.sample_unit, recipient.sample_amount,
      recipient.response_days, Number(recipient.no_reply_means_no), Number(recipient.exclusive), Number(recipient.closed),
      recipient.notes, recipient.position, recipient.created_at, recipient.updated_at,
    )),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  return json(copied, 201);
};
