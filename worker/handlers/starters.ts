import { builtInOutline, type NovelOutline } from "../../shared/starters";
import { chapterKey, chapterPut } from "../db";
import { derivedId, UUID } from "../derivedIds";
import type { Env } from "../env";
import { HttpError, json, newId, now } from "../http";

// A new novel made from an outline starter (docs/design/outline-starters.md).

interface MadeNovel { id: string; title: string; created_at: string; updated_at: string }

function parseStarter(value: unknown): NovelOutline {
  const starter = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const outline = starter.kind === "built-in" ? builtInOutline(starter.id) : null;
  if (!outline) throw new HttpError(400, "That outline isn't one Lantern has. Reload the page and choose again.");
  return outline;
}

/** The novel an earlier request with this id made, as it is now. */
async function earlier(env: Env, projectId: string): Promise<MadeNovel | null> {
  const row = await env.DB.prepare("SELECT id, title, created_at, updated_at, deleted_at FROM projects WHERE id = ?")
    .bind(projectId).first<MadeNovel & { deleted_at: string | null }>();
  if (!row) return null;
  const { deleted_at, ...novel } = row;
  if (deleted_at) {
    throw new HttpError(409, "This novel was made, then deleted. Restore it from Deleted on the shelf, or try again to make another.");
  }
  return novel;
}

/**
 * Make a novel with a starter's acts, empty chapters and planned cards. Texts go to R2 first, then
 * one D1 batch creates every row, so there is never half an outline. The novel's id comes from
 * `operationId`, so the same request again finds the novel instead of making a second one. Chapter
 * ids are new each time: no two requests share an R2 key, so a repeated or failed one can't
 * overwrite or remove the text of a chapter that another made and the author has written in.
 */
export async function createFromStarter(env: Env, title: string, starter: unknown, operationId: unknown): Promise<Response> {
  const outline = parseStarter(starter);
  if (typeof operationId !== "string" || !UUID.test(operationId)) throw new HttpError(400, "operationId must be a UUID");
  const projectId = await derivedId(operationId.toLowerCase(), "starter-project");
  const done = await earlier(env, projectId);
  if (done) return json(done);

  const ts = now();
  const acts = outline.acts.map((actTitle, position) => ({ id: newId(), title: actTitle, position }));
  const chapters = outline.chapters.map((chapter, position) => ({
    id: newId(), title: chapter.title, position, act_id: chapter.act === null ? null : acts[chapter.act].id,
  }));
  const cards = outline.chapters.flatMap((chapter, i) => chapter.cards.map((card, position) => ({
    id: newId(), chapter_id: chapters[i].id, title: card.title, summary: card.summary, position,
  })));

  try {
    for (let i = 0; i < chapters.length; i += 10) {
      // Every write settles before any cleanup, so none can land after it.
      const puts = await Promise.allSettled(chapters.slice(i, i + 10).map(({ id }) => chapterPut(env, { project_id: projectId, id }, "", 0)));
      const failed = puts.find((put) => put.status === "rejected");
      if (failed) throw failed.reason;
    }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").bind(projectId, title, ts, ts),
      env.DB.prepare(
        `INSERT INTO acts (id, project_id, title, position, created_at, updated_at)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.title'), json_extract(value, '$.position'), ?, ?
           FROM json_each(?)`,
      ).bind(projectId, ts, ts, JSON.stringify(acts)),
      env.DB.prepare(
        `INSERT INTO chapters (id, project_id, title, position, act_id, created_at, updated_at, scenes_version)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.title'), json_extract(value, '$.position'),
                json_extract(value, '$.act_id'), ?, ?, 0
           FROM json_each(?)`,
      ).bind(projectId, ts, ts, JSON.stringify(chapters)),
      env.DB.prepare(
        `INSERT INTO scenes (id, project_id, chapter_id, title, summary, status, position, in_text, created_at, updated_at)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.chapter_id'), json_extract(value, '$.title'),
                json_extract(value, '$.summary'), 'planned', json_extract(value, '$.position'), 0, ?, ?
           FROM json_each(?)`,
      ).bind(projectId, ts, ts, JSON.stringify(cards)),
    ]);
  } catch (e) {
    console.error("making a novel from a starter failed", e);
    // The batch may have landed though its answer was lost; then these texts belong to the novel.
    // If D1 can't say, leave them: an unused empty text does no harm, and a retry finds the novel.
    let ours: unknown;
    try {
      ours = await env.DB.prepare("SELECT 1 AS n FROM chapters WHERE id = ?").bind(chapters[0].id).first();
    } catch {
      throw new HttpError(503, "Lantern couldn't tell whether the novel was made. Try again; it won't make a second one.");
    }
    if (!ours) await Promise.allSettled(chapters.map(({ id }) => env.BUCKET.delete(chapterKey(projectId, id))));
    // The same request sent twice at once: the other one made the novel.
    const landed = await earlier(env, projectId);
    if (landed) return json(landed);
    throw new HttpError(500, "The novel couldn't be made, so nothing was added. Try again.");
  }
  return json({ id: projectId, title, created_at: ts, updated_at: ts }, 201);
}
