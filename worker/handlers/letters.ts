import { countWords } from "../../shared/wordcount";
import type { LetterKind, LetterMeta, Snapshot, SnapshotReason } from "../../shared/types";
import { getLetterRow, letterKey, letterPut, letterSnapshotKey, requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { snapshotBeforeSave } from "./history";

const LETTER_KINDS = new Set<LetterKind>(["query", "synopsis", "other"]);
const MAX_LETTER_LENGTH = 50_000;
const WRITE_LOCK_MS = 5 * 60 * 1000;
const SNAPSHOT_OPTIONS = {
  table: "letter_snapshots" as const,
  foreignKey: "letter_id" as const,
  key: letterSnapshotKey,
  textKey: letterKey,
};

function letterName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 120) {
    throw new HttpError(400, "name must be 1 to 120 characters");
  }
  return value.trim();
}

function validPosition(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

async function letterWriteInProgress(env: Env, id: string): Promise<boolean> {
  const lock = await env.DB.prepare(
    "SELECT write_token, write_until FROM letters WHERE id = ?",
  ).bind(id).first<{ write_token: string | null; write_until: string | null }>();
  return Boolean(lock?.write_token && lock.write_until && lock.write_until > now());
}

export const listLetters: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT id, project_id, kind, name, word_count, version, position, created_at, updated_at
       FROM letters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position, created_at`,
  ).bind(p.id).all<LetterMeta>();
  return json(results);
};

export const getLetter: Handler = async (_req, env, p) => {
  const row = await getLetterRow(env, p.id);
  const obj = await env.BUCKET.get(letterKey(row.project_id, row.id));
  return json({ ...row, content: obj ? await obj.text() : "" });
};

export const createLetter: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ kind?: unknown; name?: unknown }>(req);
  if (typeof b.kind !== "string" || !LETTER_KINDS.has(b.kind as LetterKind)) {
    throw new HttpError(400, "kind must be query, synopsis or other");
  }
  const name = letterName(b.name);
  const max = await env.DB.prepare(
    "SELECT COALESCE(MAX(position), -1) AS m FROM letters WHERE project_id = ? AND deleted_at IS NULL",
  ).bind(p.id).first<{ m: number }>();
  const id = newId();
  const ts = now();
  const row: LetterMeta = {
    id, project_id: p.id, kind: b.kind as LetterKind, name, word_count: 0, version: 0,
    position: (max?.m ?? -1) + 1, created_at: ts, updated_at: ts,
  };
  await letterPut(env, row, "", 0);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO letters (id, project_id, kind, name, word_count, version, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)`,
    ).bind(row.id, row.project_id, row.kind, row.name, row.position, ts, ts),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  return json(row, 201);
};

export const updateLetter: Handler = async (req, env, p) => {
  const row = await getLetterRow(env, p.id);
  const b = await body<{ name?: unknown; position?: unknown }>(req);
  const name = b.name === undefined ? row.name : letterName(b.name);
  if (b.position !== undefined && !validPosition(b.position)) {
    throw new HttpError(400, "position must be a non-negative whole number");
  }
  const position = b.position === undefined ? row.position : b.position as number;
  const ts = now();
  const result = await env.DB.prepare(
    `UPDATE letters SET name = ?, position = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL AND (write_token IS NULL OR write_until <= ?)`,
  ).bind(name, position, ts, row.id, ts).run();
  if (!result.meta.changes) throw new HttpError(409, "Letter changed; reload and try again");
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, row.project_id).run();
  return json({ ...row, name, position, updated_at: ts });
};

export const saveLetter: Handler = async (req, env, p) => {
  const b = await body<{ content?: unknown; base_version?: unknown; snapshot?: unknown }>(req);
  if (typeof b.content !== "string") throw new HttpError(400, "content must be a string");
  if (typeof b.base_version !== "number" || !Number.isSafeInteger(b.base_version) || b.base_version < 0) {
    throw new HttpError(400, "base_version must be a non-negative whole number");
  }
  if (b.content.length > MAX_LETTER_LENGTH) throw new HttpError(413, "A letter can be at most 50,000 characters");
  if (b.snapshot !== undefined && b.snapshot !== "auto" && b.snapshot !== "restore" && b.snapshot !== "conflict") {
    throw new HttpError(400, "snapshot must be auto, restore or conflict");
  }
  const reason: SnapshotReason = b.snapshot === "restore" || b.snapshot === "conflict" ? b.snapshot : "auto";
  const row = await getLetterRow(env, p.id);
  if (await letterWriteInProgress(env, row.id)) {
    throw new HttpError(423, "A letter is being saved. Try again shortly.");
  }
  if (row.version !== b.base_version) {
    const obj = await env.BUCKET.get(letterKey(row.project_id, row.id));
    throw new HttpError(409, "conflict", { version: row.version, content: obj ? await obj.text() : "" });
  }
  const ts = now();
  const words = countWords(b.content);
  const writeToken = newId();
  const writeUntil = new Date(Date.now() + WRITE_LOCK_MS).toISOString();
  const claim = await env.DB.prepare(
    `UPDATE letters SET version = version + 1, word_count = ?, updated_at = ?, write_token = ?, write_until = ?
      WHERE id = ? AND version = ? AND deleted_at IS NULL AND (write_token IS NULL OR write_until <= ?)`,
  ).bind(words, ts, writeToken, writeUntil, row.id, b.base_version, ts).run();
  if (!claim.meta.changes) {
    if (await letterWriteInProgress(env, row.id)) {
      throw new HttpError(423, "A letter is being saved. Try again shortly.");
    }
    const current = await getLetterRow(env, row.id);
    const obj = await env.BUCKET.get(letterKey(current.project_id, current.id));
    throw new HttpError(409, "conflict", { version: current.version, content: obj ? await obj.text() : "" });
  }
  const rollback = () => env.DB.prepare(
    `UPDATE letters SET version = ?, word_count = ?, updated_at = ?, write_token = NULL, write_until = NULL
      WHERE id = ? AND version = ? AND write_token = ?`,
  ).bind(row.version, row.word_count, row.updated_at, row.id, row.version + 1, writeToken).run();
  try {
    await snapshotBeforeSave(env, row, reason, undefined, SNAPSHOT_OPTIONS);
  } catch (e) {
    await rollback();
    console.error("letter history snapshot failed", e);
    throw new HttpError(500, "Could not keep the earlier version in History, so the letter wasn't saved. Try again.");
  }
  try {
    await letterPut(env, row, b.content, row.version + 1);
  } catch (e) {
    await rollback();
    console.error("letter save failed", e);
    throw new HttpError(500, "Could not save the letter. Try again.");
  }
  await env.DB.prepare(
    "UPDATE letters SET write_token = NULL, write_until = NULL WHERE id = ? AND version = ? AND write_token = ?",
  ).bind(row.id, row.version + 1, writeToken).run();
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, row.project_id).run();
  return json({ version: row.version + 1, word_count: words, updated_at: ts });
};

export const deleteLetter: Handler = async (_req, env, p) => {
  const row = await getLetterRow(env, p.id);
  const ts = now();
  const result = await env.DB.prepare(
    `UPDATE letters SET deleted_at = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL AND (write_token IS NULL OR write_until <= ?)`,
  ).bind(ts, ts, row.id, ts).run();
  if (!result.meta.changes) throw new HttpError(409, "Letter changed; reload and try again");
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, row.project_id).run();
  return json({ ok: true });
};

export const listLetterHistory: Handler = async (_req, env, p) => {
  await getLetterRow(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT id, version, word_count, reason, created_at FROM letter_snapshots
      WHERE letter_id = ? ORDER BY created_at DESC LIMIT 500`,
  ).bind(p.id).all<Snapshot>();
  return json(results);
};

export const getLetterSnapshot: Handler = async (_req, env, p) => {
  const row = await getLetterRow(env, p.id);
  const snap = await env.DB.prepare(
    "SELECT id, version, word_count, reason, created_at FROM letter_snapshots WHERE id = ? AND letter_id = ?",
  ).bind(p.snapshotId, row.id).first<Snapshot>();
  if (!snap) throw new HttpError(404, "That version wasn't found");
  const obj = await env.BUCKET.get(letterSnapshotKey(row.project_id, row.id, snap.id));
  if (!obj) throw new HttpError(404, "That version's text is missing from storage");
  return json({ ...snap, content: await obj.text() });
};
