import { MAX_CUT_PERCENT, MAX_ROUND_NAME_CHARS, MAX_ROUND_NOTE_CHARS } from "../../shared/revisionRounds";
import type { RevisionRound } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

// Revision rounds (docs/design/revision-rounds.md): passes through the book with one aim. Nothing here
// reads or changes a chapter's text. Splitting and joining carry the ticks: splitChapter.ts, joinChapters.ts.

type RoundRow = Omit<RevisionRound, "done_chapter_ids">;

// A milestone still being saved or deleted isn't one to compare with.
const COLS = `id, project_id, name, note, cut_percent,
  (SELECT m.id FROM milestones m WHERE m.id = revision_rounds.milestone_id AND m.complete = 1) AS milestone_id,
  start_words, end_words, started_at, finished_at`;
const LIVE_PROJECT = "project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new HttpError(404, "Round not found.");
const alreadyOpen = () => new HttpError(409, "A round is already open in this novel. Finish it first.", { code: "round_open" });

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "Send a round as an object.");
  return value as Record<string, unknown>;
}

function nameValue(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > MAX_ROUND_NAME_CHARS) {
    throw new HttpError(400, `Give the round an aim of ${MAX_ROUND_NAME_CHARS} characters or fewer.`);
  }
  return value.trim();
}

function noteValue(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_ROUND_NOTE_CHARS) {
    throw new HttpError(400, `A round's note can be up to ${MAX_ROUND_NOTE_CHARS.toLocaleString("en-US")} characters. Shorten the note.`);
  }
  return value.trim();
}

/** Null when the aim isn't length. */
function cutValue(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_CUT_PERCENT) {
    throw new HttpError(400, `Choose a whole percentage to cut, from 1 to ${MAX_CUT_PERCENT}.`);
  }
  return value;
}

async function withTicks(env: Env, row: RoundRow): Promise<RevisionRound> {
  const { results } = await env.DB.prepare("SELECT chapter_id FROM revision_round_chapters WHERE round_id = ? ORDER BY done_at, rowid")
    .bind(row.id).all<{ chapter_id: string }>();
  return { ...row, done_chapter_ids: results.map((tick) => tick.chapter_id) };
}

/** GET /api/projects/:id/rounds — newest first. Ticks include chapters now in Recently deleted. */
export const listRounds: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const [rounds, ticks] = await env.DB.batch([
    env.DB.prepare(`SELECT ${COLS} FROM revision_rounds WHERE project_id = ? ORDER BY started_at DESC, rowid DESC`).bind(p.id),
    env.DB.prepare(`SELECT round_id, chapter_id FROM revision_round_chapters
      WHERE round_id IN (SELECT id FROM revision_rounds WHERE project_id = ?) ORDER BY done_at, rowid`).bind(p.id),
  ]);
  const done = new Map<string, string[]>();
  for (const tick of ticks.results as { round_id: string; chapter_id: string }[]) {
    done.set(tick.round_id, [...done.get(tick.round_id) ?? [], tick.chapter_id]);
  }
  return json((rounds.results as RoundRow[]).map((row) => ({ ...row, done_chapter_ids: done.get(row.id) ?? [] })));
};

/** The round an earlier request with this id made, or null if none landed. */
async function earlier(env: Env, projectId: string, id: string, milestoneId: string): Promise<RevisionRound | null> {
  const row = await env.DB.prepare(`SELECT ${COLS}, milestone_id AS began_from FROM revision_rounds WHERE id = ?`)
    .bind(id).first<RoundRow & { began_from: string | null }>();
  if (!row) return null;
  const { began_from: beganFrom, ...round } = row;
  // A round whose milestone has since been deleted no longer names one to compare.
  if (round.project_id !== projectId || (beganFrom !== null && beganFrom !== milestoneId)) {
    throw new HttpError(409, "This round was already started from a different milestone. Start the round again.", { code: "round_reused" });
  }
  return withTicks(env, round);
}

/**
 * POST /api/projects/:id/rounds — `{ id, name, note?, cutPercent?, milestoneId }`, the id made by the
 * page. Answers 201 with the round. The same id and milestone again answers 200 with the round as it is now.
 */
export const startRound: Handler = async (req, env, p) => {
  const b = object(await body<unknown>(req));
  if (typeof b.id !== "string" || !UUID.test(b.id)) throw new HttpError(400, "id must be a UUID");
  if (typeof b.milestoneId !== "string" || !b.milestoneId) throw new HttpError(400, "milestoneId must be a milestone id");
  const id = b.id.toLowerCase();
  const milestoneId = b.milestoneId;
  const name = nameValue(b.name);
  const note = b.note === undefined ? "" : noteValue(b.note);
  const cut = b.cutPercent === undefined ? null : cutValue(b.cutPercent);
  await requireProject(env, p.id);
  const done = await earlier(env, p.id, id, milestoneId);
  if (done) return json(done);
  // The novel, the milestone and the round already open are checked in the statement that writes the round.
  const made = await env.DB.prepare(
    `INSERT INTO revision_rounds (id, project_id, name, note, cut_percent, milestone_id, start_words, started_at)
     SELECT ?, m.project_id, ?, ?, ?, m.id, m.word_count, ? FROM milestones m JOIN projects p ON p.id = m.project_id
     WHERE m.id = ? AND m.project_id = ? AND m.complete = 1 AND p.deleted_at IS NULL
     ON CONFLICT DO NOTHING RETURNING ${COLS}`,
  ).bind(id, name, note, cut, now(), milestoneId, p.id).first<RoundRow>();
  if (made) return json({ ...made, done_chapter_ids: [] }, 201);

  // Nothing was written. A simultaneous request with this id may have landed first.
  const landed = await earlier(env, p.id, id, milestoneId);
  if (landed) return json(landed);
  await requireProject(env, p.id);
  const milestone = await env.DB.prepare("SELECT 1 AS n FROM milestones WHERE id = ? AND project_id = ? AND complete = 1")
    .bind(milestoneId, p.id).first();
  if (!milestone) {
    throw new HttpError(400, "The milestone for this round isn't in this novel any more. Start the round again.", { code: "milestone_gone" });
  }
  throw alreadyOpen();
};

/** PATCH /api/rounds/:id — `{ name?, note?, cutPercent?, finished? }`. Finishing keeps the book's length; reopening forgets it. */
export const updateRound: Handler = async (req, env, p) => {
  const b = object(await body<unknown>(req));
  if (b.name === undefined && b.note === undefined && b.cutPercent === undefined && b.finished === undefined) {
    throw new HttpError(400, "Choose a change to the round.");
  }
  if (b.finished !== undefined && typeof b.finished !== "boolean") throw new HttpError(400, "finished must be true or false");
  const sets: string[] = [];
  const values: unknown[] = [];
  if (b.name !== undefined) {
    sets.push("name = ?");
    values.push(nameValue(b.name));
  }
  if (b.note !== undefined) {
    sets.push("note = ?");
    values.push(noteValue(b.note));
  }
  if (b.cutPercent !== undefined) {
    sets.push("cut_percent = ?");
    values.push(cutValue(b.cutPercent));
  }
  let guard = "";
  if (b.finished === true) {
    // Finishing a finished round again keeps when it finished and how long the book was then.
    sets.push(`end_words = CASE WHEN finished_at IS NULL THEN (SELECT COALESCE(SUM(word_count), 0) FROM chapters
      WHERE chapters.project_id = revision_rounds.project_id AND chapters.deleted_at IS NULL) ELSE end_words END`,
    "finished_at = COALESCE(finished_at, ?)");
    values.push(now());
  } else if (b.finished === false) {
    sets.push("finished_at = NULL", "end_words = NULL");
    guard = ` AND NOT EXISTS (SELECT 1 FROM revision_rounds other
      WHERE other.project_id = revision_rounds.project_id AND other.finished_at IS NULL AND other.id != revision_rounds.id)`;
  }
  const row = await env.DB.prepare(`UPDATE revision_rounds SET ${sets.join(", ")} WHERE id = ? AND ${LIVE_PROJECT}${guard} RETURNING ${COLS}`)
    .bind(...values, p.id).first<RoundRow>();
  if (row) return json(await withTicks(env, row));
  if (!await env.DB.prepare(`SELECT 1 AS n FROM revision_rounds WHERE id = ? AND ${LIVE_PROJECT}`).bind(p.id).first()) throw notFound();
  throw alreadyOpen();
};

/** PUT /api/rounds/:id/chapters/:chapterId — `{ done }`, for an open round and a chapter in the book. */
export const tickRoundChapter: Handler = async (req, env, p) => {
  const { done } = object(await body<unknown>(req));
  if (typeof done !== "boolean") throw new HttpError(400, "done must be true or false");
  const open = `FROM revision_rounds r JOIN chapters c ON c.project_id = r.project_id JOIN projects p ON p.id = r.project_id
    WHERE r.id = ? AND c.id = ? AND r.finished_at IS NULL AND c.deleted_at IS NULL AND p.deleted_at IS NULL`;
  const change = done
    ? env.DB.prepare(`INSERT INTO revision_round_chapters (round_id, chapter_id, done_at)
        SELECT r.id, c.id, ? ${open} ON CONFLICT DO NOTHING`).bind(now(), p.id, p.chapterId)
    : env.DB.prepare(`DELETE FROM revision_round_chapters WHERE round_id IN (SELECT r.id ${open}) AND chapter_id = ?`).bind(p.id, p.chapterId, p.chapterId);
  const [allowed] = await env.DB.batch([env.DB.prepare(`SELECT r.id ${open}`).bind(p.id, p.chapterId), change]);
  if (allowed.results.length) return json({ ok: true });

  const round = await env.DB.prepare(`SELECT finished_at FROM revision_rounds WHERE id = ? AND ${LIVE_PROJECT}`)
    .bind(p.id).first<{ finished_at: string | null }>();
  if (!round) throw notFound();
  if (round.finished_at) throw new HttpError(409, "This round is finished, so its chapters can't be ticked.", { code: "round_finished" });
  throw new HttpError(404, "That chapter isn't in this novel.");
};

/** DELETE /api/rounds/:id — the round and its ticks. Its milestone stays. */
export const deleteRound: Handler = async (_req, env, p) => {
  const deleted = await env.DB.prepare(`DELETE FROM revision_rounds WHERE id = ? AND ${LIVE_PROJECT} RETURNING id`)
    .bind(p.id).first<{ id: string }>();
  if (!deleted) throw notFound();
  return json({ ok: true });
};
