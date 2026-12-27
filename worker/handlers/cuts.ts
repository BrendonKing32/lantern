import { MAX_CUT_CHARS, MAX_CUT_NOTE_CHARS, MAX_CUTS } from "../../shared/cuts";
import type { Cut } from "../../shared/types";
import { countWords } from "../../shared/wordcount";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

// Cuts: passages the writer set aside (docs/design/cuts.md). Nothing here reads or changes a
// chapter's text, version, History or daily words; the open editor removes and inserts the
// passage. A cut's text is private: never log it.

const COLS = "id, project_id, chapter_id, chapter_title, body, word_count, note, put_back_at, created_at, updated_at";
const LIVE_PROJECT = "project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shown = (n: number) => n.toLocaleString("en-US");

interface NewCut {
  id: string;
  chapterId: string;
  body: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "Send a cut as an object.");
  return value as Record<string, unknown>;
}

function parse(raw: unknown): NewCut {
  const b = object(raw);
  if (typeof b.id !== "string" || !UUID.test(b.id)) throw new HttpError(400, "id must be a UUID");
  if (typeof b.chapterId !== "string" || !b.chapterId) throw new HttpError(400, "Choose the chapter the passage is from.");
  if (typeof b.body !== "string" || !b.body) throw new HttpError(400, "Select a passage to set aside.");
  if (b.body.length > MAX_CUT_CHARS) throw new HttpError(400, `Select a passage of ${shown(MAX_CUT_CHARS)} characters or fewer.`);
  return { id: b.id.toLowerCase(), chapterId: b.chapterId, body: b.body };
}

/** The cut an earlier request with this id saved, or null if none landed. */
async function earlier(env: Env, projectId: string, cut: NewCut): Promise<Cut | null> {
  const row = await env.DB.prepare(`SELECT ${COLS} FROM cuts WHERE id = ?`).bind(cut.id).first<Cut>();
  if (!row) return null;
  // A cut whose chapter has since been deleted for good no longer names one to compare.
  const sameChapter = row.chapter_id === null || row.chapter_id === cut.chapterId;
  if (row.project_id !== projectId || !sameChapter || row.body !== cut.body) {
    throw new HttpError(409, "This cut was already saved from a different passage. Set the passage aside again.", { code: "cut_reused" });
  }
  return row;
}

/** GET /api/projects/:id/cuts — all the novel's cuts, newest first. */
export const listCuts: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM cuts WHERE project_id = ? ORDER BY created_at DESC, id DESC`)
    .bind(p.id).all<Cut>();
  return json(results);
};

/**
 * POST /api/projects/:id/cuts — `{ id, chapterId, body }`, the id made by the page. Answers 201 with
 * the cut. The same id, chapter and body again answers 200 with the cut as it is now, so a retry
 * after a lost answer makes no second copy; the same id with anything different is a 409.
 */
export const createCut: Handler = async (req, env, p) => {
  const cut = parse(await body<unknown>(req));
  await requireProject(env, p.id);
  const done = await earlier(env, p.id, cut);
  if (done) return json(done);
  const ts = now();
  // The chapter, the novel and the limit are checked in the statement that writes the cut.
  const created = await env.DB.prepare(
    `INSERT INTO cuts (${COLS})
     SELECT ?, c.project_id, c.id, c.title, ?, ?, '', NULL, ?, ?
     FROM chapters c JOIN projects p ON p.id = c.project_id
     WHERE c.id = ? AND c.project_id = ? AND c.deleted_at IS NULL AND p.deleted_at IS NULL
       AND (SELECT COUNT(*) FROM cuts WHERE project_id = c.project_id) < ?
     ON CONFLICT(id) DO NOTHING
     RETURNING ${COLS}`,
  ).bind(cut.id, cut.body, countWords(cut.body), ts, ts, cut.chapterId, p.id, MAX_CUTS).first<Cut>();
  if (created) return json(created, 201);

  // Nothing was written. A simultaneous request with this id may have landed first.
  const landed = await earlier(env, p.id, cut);
  if (landed) return json(landed);
  await requireProject(env, p.id);
  const chapter = await env.DB.prepare("SELECT id FROM chapters WHERE id = ? AND project_id = ? AND deleted_at IS NULL")
    .bind(cut.chapterId, p.id).first();
  if (!chapter) throw new HttpError(400, "That chapter isn't in this novel.");
  throw new HttpError(409, `This novel has ${shown(MAX_CUTS)} cuts, the most it can hold. Delete some and try again.`, { code: "cuts_full" });
};

/** PATCH /api/cuts/:id — `{ note?, putBack? }`. putBack true records when it was put back; false clears it. */
export const updateCut: Handler = async (req, env, p) => {
  const b = object(await body<unknown>(req));
  if (b.note === undefined && b.putBack === undefined) throw new HttpError(400, "Choose a change to the cut.");
  if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > MAX_CUT_NOTE_CHARS)) {
    throw new HttpError(400, `A note on a cut can be up to ${MAX_CUT_NOTE_CHARS} characters. Shorten the note.`);
  }
  if (b.putBack !== undefined && typeof b.putBack !== "boolean") throw new HttpError(400, "putBack must be true or false");
  const ts = now();
  // Only the named fields are written, so a note and a put-back sent together can't undo each other.
  const sets = ["updated_at = ?"];
  const values: (string | null)[] = [ts];
  if (b.note !== undefined) {
    sets.push("note = ?");
    values.push(b.note as string);
  }
  if (b.putBack !== undefined) {
    sets.push("put_back_at = ?");
    values.push(b.putBack ? ts : null);
  }
  const updated = await env.DB.prepare(`UPDATE cuts SET ${sets.join(", ")} WHERE id = ? AND ${LIVE_PROJECT} RETURNING ${COLS}`)
    .bind(...values, p.id).first<Cut>();
  if (!updated) throw new HttpError(404, "Cut not found.");
  return json(updated);
};

/** DELETE /api/cuts/:id — for good; there is no trash for cuts. */
export const deleteCut: Handler = async (_req, env, p) => {
  const deleted = await env.DB.prepare(`DELETE FROM cuts WHERE id = ? AND ${LIVE_PROJECT} RETURNING id`)
    .bind(p.id).first<{ id: string }>();
  if (!deleted) throw new HttpError(404, "Cut not found.");
  return json({ ok: true });
};
