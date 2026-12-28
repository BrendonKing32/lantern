import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS, MAX_THREADS } from "../../shared/plotThreads";
import type { PlotThread } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";

// Plot threads (docs/design/plot-threads.md): story lines tagged on scene cards. They are for
// planning, not part of the book: nothing here touches a chapter's text, History or daily words.
// A card's own tags are written with the card, in scenes.ts.

const COLS = "id, project_id, name, note, position, created_at, updated_at";
const LIVE_PROJECT = "project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)";
const LIST_ERROR = "The thread list is out of date. Reload and try again.";

/** The novel's threads in order. The caller checks the novel exists. */
export async function threadsOf(env: Env, projectId: string): Promise<PlotThread[]> {
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM plot_threads WHERE project_id = ? ORDER BY position, id`)
    .bind(projectId).all<PlotThread>();
  return results;
}

async function threadInput(req: Request): Promise<Record<string, unknown>> {
  const b = await body<unknown>(req);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Send a thread as an object.");
  return b as Record<string, unknown>;
}

function threadName(value: unknown): string {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name) throw new HttpError(400, "Give the thread a name.");
  if (name.length > MAX_THREAD_NAME_CHARS) {
    throw new HttpError(400, `A thread's name can be up to ${MAX_THREAD_NAME_CHARS} characters. Shorten the name.`);
  }
  return name;
}

function threadNote(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_THREAD_NOTE_CHARS) {
    throw new HttpError(400, `A note on a thread can be up to ${MAX_THREAD_NOTE_CHARS.toLocaleString("en-US")} characters. Shorten the note.`);
  }
  return value;
}

/** Compared here as well as by the index, which folds only A to Z. */
function assertThreadNameFree(threads: PlotThread[], name: string, exceptId: string | null) {
  const taken = threads.find((t) => t.id !== exceptId && t.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new HttpError(409, `This novel already has a thread called “${taken.name}”. Choose another name.`, { code: "name_taken" });
}

function assertRoom(threads: PlotThread[]) {
  if (threads.length >= MAX_THREADS) {
    throw new HttpError(409, `This novel has ${MAX_THREADS} threads, the most it can hold. Use one of those instead.`, { code: "threads_full" });
  }
}

/** GET /api/projects/:id/threads — the novel's threads in order. */
export const listThreads: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await threadsOf(env, p.id));
};

/** POST /api/projects/:id/threads — `{ name, note? }`, added at the end. */
export const createThread: Handler = async (req, env, p) => {
  const b = await threadInput(req);
  const name = threadName(b.name);
  const note = b.note === undefined ? "" : threadNote(b.note);
  await requireProject(env, p.id);
  const check = async () => {
    const threads = await threadsOf(env, p.id);
    assertThreadNameFree(threads, name, null);
    assertRoom(threads);
  };
  await check();
  const ts = now();
  // The novel, the limit and the name are checked again in the statement that adds the thread.
  const created = await env.DB.prepare(
    `INSERT INTO plot_threads (${COLS})
     SELECT ?, id, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM plot_threads WHERE project_id = projects.id), ?, ?
     FROM projects WHERE id = ? AND deleted_at IS NULL
       AND (SELECT COUNT(*) FROM plot_threads WHERE project_id = projects.id) < ?
     ON CONFLICT DO NOTHING
     RETURNING ${COLS}`,
  ).bind(newId(), name, note, ts, ts, p.id, MAX_THREADS).first<PlotThread>();
  if (created) return json(created, 201);
  // Another request got there first: say which check it now fails.
  await requireProject(env, p.id);
  await check();
  throw new HttpError(409, LIST_ERROR);
};

/** PATCH /api/threads/:id — `{ name?, note? }`. */
export const updateThread: Handler = async (req, env, p) => {
  const b = await threadInput(req);
  if (b.name === undefined && b.note === undefined) throw new HttpError(400, "Choose a change to the thread.");
  const sets = ["updated_at = ?"];
  const values = [now()];
  const name = b.name === undefined ? null : threadName(b.name);
  if (name !== null) { sets.push("name = ?"); values.push(name); }
  if (b.note !== undefined) { sets.push("note = ?"); values.push(threadNote(b.note)); }
  const check = async () => {
    const thread = await env.DB.prepare(`SELECT project_id FROM plot_threads WHERE id = ? AND ${LIVE_PROJECT}`)
      .bind(p.id).first<{ project_id: string }>();
    if (!thread) throw new HttpError(404, "Thread not found.");
    if (name !== null) assertThreadNameFree(await threadsOf(env, thread.project_id), name, p.id);
  };
  await check();
  // OR IGNORE: a name taken a moment ago changes nothing, and is reported below.
  const updated = await env.DB.prepare(
    `UPDATE OR IGNORE plot_threads SET ${sets.join(", ")} WHERE id = ? AND ${LIVE_PROJECT} RETURNING ${COLS}`,
  ).bind(...values, p.id).first<PlotThread>();
  if (updated) return json(updated);
  await check();
  throw new HttpError(409, LIST_ERROR);
};

/** PUT /api/projects/:id/threads/order — `{ ids }`, every thread of the novel once. */
export const reorderThreads: Handler = async (req, env, p) => {
  const b = await threadInput(req);
  if (!Array.isArray(b.ids) || !b.ids.every((id) => typeof id === "string")) throw new HttpError(400, "ids must be a list of thread ids");
  await requireProject(env, p.id);
  const ids = b.ids as string[];
  const existing = new Set((await threadsOf(env, p.id)).map((t) => t.id));
  if (ids.length !== existing.size || new Set(ids).size !== ids.length || !ids.every((id) => existing.has(id))) {
    throw new HttpError(409, LIST_ERROR);
  }
  // One statement, and only while the list is still the one checked above.
  const list = JSON.stringify(ids);
  const result = await env.DB.prepare(
    `UPDATE plot_threads SET position = (SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value = plot_threads.id)
     WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))
       AND (SELECT COUNT(*) FROM plot_threads WHERE project_id = ?) = ?
       AND (SELECT COUNT(*) FROM plot_threads WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))) = ?`,
  ).bind(list, p.id, list, p.id, ids.length, p.id, list, ids.length).run();
  if (result.meta.changes !== ids.length) throw new HttpError(409, LIST_ERROR);
  return json({ ok: true });
};

/** DELETE /api/threads/:id — the thread and its tags. Its scene cards stay. */
export const deleteThread: Handler = async (_req, env, p) => {
  const deleted = await env.DB.prepare(`DELETE FROM plot_threads WHERE id = ? AND ${LIVE_PROJECT} RETURNING id`)
    .bind(p.id).first<{ id: string }>();
  if (!deleted) throw new HttpError(404, "Thread not found.");
  return json({ ok: true });
};
