import { countWords } from "../../shared/wordcount";
import { LETTER_KINDS } from "../../shared/types";
import type { Letter, LetterKind, Snapshot, SnapshotReason } from "../../shared/types";
import { letterKey, letterSnapshotKey, MARKDOWN, requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { keepSnapshot, type SnapshotTarget } from "./history";
import { letterWasSent } from "./submissions";

const COLS = "id, project_id, kind, name, word_count, version, position, created_at, updated_at";
/** The longest letter, in characters. */
export const MAX_LETTER = 50_000;

export const letterTarget = (row: Letter): SnapshotTarget => ({
  table: "letter_snapshots",
  column: "letter_id",
  id: row.id,
  version: row.version,
  textKey: letterKey(row.project_id, row.id),
  snapshotKey: (snapshotId) => letterSnapshotKey(row.project_id, row.id, snapshotId),
});

function cleanName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new HttpError(400, "A letter needs a name");
  if (name.length > 120) throw new HttpError(400, "Letter names can be up to 120 characters");
  return name;
}

export async function requireLetter(env: Env, id: string): Promise<Letter> {
  const row = await env.DB.prepare(
    `SELECT ${COLS} FROM letters
      WHERE id = ? AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  )
    .bind(id)
    .first<Letter>();
  if (!row) throw new HttpError(404, "That letter wasn't found");
  return row;
}

export async function letterText(env: Env, row: Letter): Promise<string> {
  const obj = await env.BUCKET.get(letterKey(row.project_id, row.id));
  return obj ? await obj.text() : "";
}

/** A novel's live letters, in order. */
export async function liveLetters(env: Env, projectId: string): Promise<Letter[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM letters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position, created_at`,
  )
    .bind(projectId)
    .all<Letter>();
  return results;
}

export const listLetters: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await liveLetters(env, p.id));
};

export const getLetter: Handler = async (_req, env, p) => {
  const row = await requireLetter(env, p.id);
  return json({ ...row, content: await letterText(env, row) });
};

export const createLetter: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ kind?: unknown; name?: unknown }>(req);
  if (!LETTER_KINDS.includes(b.kind as LetterKind)) throw new HttpError(400, "kind must be query, synopsis or other");
  const name = cleanName(b.name);
  const next = await env.DB.prepare(
    "SELECT COALESCE(MAX(position) + 1, 0) AS n FROM letters WHERE project_id = ? AND deleted_at IS NULL",
  ).bind(p.id).first<{ n: number }>();
  const ts = now();
  const letter: Letter = {
    id: newId(), project_id: p.id, kind: b.kind as LetterKind, name, word_count: 0, version: 0,
    position: next?.n ?? 0, created_at: ts, updated_at: ts,
  };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO letters (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      letter.id, letter.project_id, letter.kind, letter.name, 0, 0, letter.position, ts, ts,
    ),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  return json(letter, 201);
};

export const updateLetter: Handler = async (req, env, p) => {
  const row = await requireLetter(env, p.id);
  const b = await body<{ name?: unknown; position?: unknown }>(req);
  const name = b.name === undefined ? row.name : cleanName(b.name);
  if (b.position !== undefined && (!Number.isInteger(b.position) || (b.position as number) < 0)) {
    throw new HttpError(400, "position must be a whole number");
  }
  const position = b.position === undefined ? row.position : (b.position as number);
  const ts = now();
  await env.DB.prepare("UPDATE letters SET name = ?, position = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
    .bind(name, position, ts, row.id)
    .run();
  return json({ ...row, name, position, updated_at: ts });
};

/**
 * Save a letter's text, exactly as saveChapter does: claim version + 1, keep the previous
 * text in History first (refusing to save if that copy fails), and roll back on failure.
 * Letter words never count toward daily words or the streak.
 */
export const saveLetterText: Handler = async (req, env, p) => {
  const b = await body<{ content?: unknown; base_version?: unknown; snapshot?: unknown }>(req);
  if (typeof b.content !== "string") throw new HttpError(400, "content must be text");
  if (typeof b.base_version !== "number") throw new HttpError(400, "base_version must be a number");
  if (b.content.length > MAX_LETTER) throw new HttpError(413, `Letters can be up to ${MAX_LETTER.toLocaleString("en-US")} characters`);
  const reason: SnapshotReason = b.snapshot === "restore" || b.snapshot === "conflict" ? b.snapshot : "auto";
  const row = await requireLetter(env, p.id);
  const conflict = async () => {
    const current = await requireLetter(env, row.id);
    return new HttpError(409, "This letter changed on another device.", {
      code: "conflict", version: current.version, content: await letterText(env, current),
    });
  };
  if (row.version !== b.base_version) throw await conflict();

  const ts = now();
  const words = countWords(b.content);
  const claim = await env.DB.prepare(
    "UPDATE letters SET version = version + 1, word_count = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL",
  ).bind(words, ts, row.id, b.base_version).run();
  if (!claim.meta.changes) throw await conflict();
  const rollback = () => env.DB.prepare(
    "UPDATE letters SET version = ?, word_count = ?, updated_at = ? WHERE id = ? AND version = ?",
  ).bind(row.version, row.word_count, row.updated_at, row.id, row.version + 1).run();

  try {
    await keepSnapshot(env, letterTarget(row), reason);
  } catch (e) {
    console.error("letter snapshot failed", e);
    await rollback();
    throw new HttpError(500, "Lantern couldn't keep a copy of the letter in History, so it wasn't saved. Try again.");
  }
  try {
    await env.BUCKET.put(letterKey(row.project_id, row.id), b.content, MARKDOWN);
  } catch (e) {
    await rollback();
    throw e;
  }
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, row.project_id).run();
  return json({ ...row, version: row.version + 1, word_count: words, updated_at: ts });
};

export const deleteLetter: Handler = async (_req, env, p) => {
  const row = await requireLetter(env, p.id);
  if (await letterWasSent(env, row.id)) {
    throw new HttpError(409, `${row.name} was sent with a submission; its History copy is part of that record. Rename it instead.`);
  }
  const ts = now();
  // The text and History stay in R2.
  await env.DB.batch([
    env.DB.prepare("UPDATE letters SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(ts, row.id),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, row.project_id),
  ]);
  return json({ ok: true });
};

export const listLetterHistory: Handler = async (_req, env, p) => {
  const row = await requireLetter(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT id, version, word_count, reason, created_at FROM letter_snapshots
      WHERE letter_id = ? ORDER BY created_at DESC LIMIT 500`,
  )
    .bind(row.id)
    .all<Snapshot>();
  return json(results);
};

export const getLetterSnapshot: Handler = async (_req, env, p) => {
  const row = await requireLetter(env, p.id);
  const snap = await env.DB.prepare(
    "SELECT id, version, word_count, reason, created_at FROM letter_snapshots WHERE id = ? AND letter_id = ?",
  )
    .bind(p.snapshotId, row.id)
    .first<Snapshot>();
  if (!snap) throw new HttpError(404, "That version wasn't found");
  const obj = await env.BUCKET.get(letterSnapshotKey(row.project_id, row.id, snap.id));
  if (!obj) throw new HttpError(404, "That version's text is missing from storage");
  return json({ ...snap, content: await obj.text() });
};
