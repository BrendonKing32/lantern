import { mapConcurrent } from "../../shared/concurrency";
import { matchScenes, splitScenes } from "../../shared/scenes";
import {
  builtInOutline, MAX_SHAPE_CARDS, MAX_SHAPE_CHAPTERS, novelOutline, type NovelOutline, type NovelShape,
} from "../../shared/starters";
import { chapterKey, chapterPut } from "../db";
import { derivedId, UUID } from "../derivedIds";
import type { Env } from "../env";
import { HttpError, json, newId, now } from "../http";
import { matchCards, pairsInOrder, type SceneSyncRow } from "../sceneSync";

// A new novel made from an outline starter (docs/design/outline-starters.md).

interface MadeNovel { id: string; title: string; created_at: string; updated_at: string }

/** Most chapter texts read from R2, and so held, at once. */
const READS_AT_ONCE = 6;

/**
 * Most cards in one statement. A summary can quote three long names, and D1 takes at most 2 MB in a
 * bound value.
 */
const CARDS_PER_STATEMENT = 250;

/** What to make the outline from. A novel isn't read until it's known that this request hasn't already been done. */
function parseStarter(value: unknown): (env: Env) => Promise<NovelOutline> {
  const starter = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const { projectId, lengthsOnly = false } = starter;
  if (starter.kind === "novel" && typeof projectId === "string" && typeof lengthsOnly === "boolean") {
    return async (env) => novelOutline(await readShape(env, projectId), lengthsOnly);
  }
  const outline = starter.kind === "built-in" ? builtInOutline(starter.id) : null;
  if (!outline) throw new HttpError(400, "That outline isn't one Lantern has. Reload the page and choose again.");
  return async () => outline;
}

const tooLong = () => new HttpError(413, "That novel is too long to copy the shape of.");

interface ShapeChapter { id: string; act_id: string | null; title: string; word_count: number; scenes_version: number }
type ShapeCard = SceneSyncRow & { title: string; pov: string };

/**
 * A novel's acts, and the length and card of each passage. It only reads: **Scenes** also saves what
 * it matches, and repairs rows as it goes, so this uses the same matching without going through it.
 */
async function readShape(env: Env, projectId: string): Promise<NovelShape> {
  const live = "SELECT id FROM chapters WHERE project_id = ? AND deleted_at IS NULL";
  // One transaction, so the acts, chapters and cards belong together.
  const [projects, acts, chapters, cards] = await env.DB.batch([
    env.DB.prepare("SELECT title FROM projects WHERE id = ? AND deleted_at IS NULL").bind(projectId),
    env.DB.prepare("SELECT id, title FROM acts WHERE project_id = ? ORDER BY position").bind(projectId),
    env.DB.prepare(
      `SELECT id, act_id, title, word_count, scenes_version FROM chapters
        WHERE project_id = ? AND deleted_at IS NULL ORDER BY position LIMIT ${MAX_SHAPE_CHAPTERS + 1}`,
    ).bind(projectId),
    env.DB.prepare(
      `SELECT id, chapter_id, title, pov, position, status, in_text, anchor_head, anchor_tail, word_count, unlinked_at, unconfirmed
         FROM scenes WHERE project_id = ? AND chapter_id IN (${live}) ORDER BY position`,
    ).bind(projectId, projectId),
  ]);
  const project = (projects.results as { title: string }[])[0];
  if (!project) throw new HttpError(404, "That novel has been deleted or can't be found. Choose another.");
  const rows = chapters.results as ShapeChapter[];
  if (rows.length > MAX_SHAPE_CHAPTERS) throw tooLong();

  const cardsIn = new Map<string, ShapeCard[]>();
  for (const card of cards.results as ShapeCard[]) {
    const list = cardsIn.get(card.chapter_id);
    if (list) list.push(card);
    else cardsIn.set(card.chapter_id, [card]);
  }
  let made = 0;
  const shaped = await mapConcurrent(rows, READS_AT_ONCE, async (chapter) => {
    const passages = passagesOf(chapter, await chapterText(env, projectId, chapter), cardsIn.get(chapter.id) ?? []);
    made += passages.filter(({ words }) => words > 0).length;
    if (made > MAX_SHAPE_CARDS) throw tooLong();
    return { act_id: chapter.act_id, passages };
  });
  return { title: project.title, acts: acts.results as NovelShape["acts"], chapters: shaped };
}

async function chapterText(env: Env, projectId: string, chapter: ShapeChapter): Promise<string> {
  try {
    const object = await env.BUCKET.get(chapterKey(projectId, chapter.id));
    if (object) return await object.text();
    // Nothing is missing from a chapter that never had words.
    if (!chapter.word_count) return "";
    console.error("copying a novel's shape: a chapter has no text in storage", chapter.id);
  } catch (e) {
    console.error("copying a novel's shape: a chapter couldn't be read", chapter.id, e);
  }
  throw new HttpError(503, "A chapter of that novel couldn't be read, so nothing was made. Try again.");
}

/** A chapter's passages, each with its card's title and point of view. */
function passagesOf(chapter: ShapeChapter, text: string, cards: ShapeCard[]): NovelShape["chapters"][number]["passages"] {
  const passages = splitScenes(text, chapter.title);
  const pairs = pairsInOrder(chapter.scenes_version, cards, passages)
    ? new Map(cards.map((card, i) => [card.id, i]))
    : matchScenes(passages, matchCards(cards)).pairs;
  const cardOn = new Map(cards.filter((card) => pairs.has(card.id)).map((card) => [pairs.get(card.id)!, card]));
  return passages.map(({ index, words }) => {
    const card = cardOn.get(index);
    return { words, card: card ? { title: card.title, pov: card.pov } : null };
  });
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
  const readOutline = parseStarter(starter);
  if (typeof operationId !== "string" || !UUID.test(operationId)) throw new HttpError(400, "operationId must be a UUID");
  const projectId = await derivedId(operationId.toLowerCase(), "starter-project");
  const done = await earlier(env, projectId);
  if (done) return json(done);
  const outline = await readOutline(env);

  const ts = now();
  const acts = outline.acts.map((actTitle, position) => ({ id: newId(), title: actTitle, position }));
  const chapters = outline.chapters.map((chapter, position) => ({
    id: newId(), title: chapter.title, position, act_id: chapter.act === null ? null : acts[chapter.act].id,
  }));
  const cards = outline.chapters.flatMap((chapter, i) => chapter.cards.map((card, position) => ({
    id: newId(), chapter_id: chapters[i].id, title: card.title, summary: card.summary, position,
  })));

  const cardGroups = Array.from({ length: Math.ceil(cards.length / CARDS_PER_STATEMENT) },
    (_, i) => cards.slice(i * CARDS_PER_STATEMENT, (i + 1) * CARDS_PER_STATEMENT));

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
      ...cardGroups.map((group) => env.DB.prepare(
        `INSERT INTO scenes (id, project_id, chapter_id, title, summary, status, position, in_text, created_at, updated_at)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.chapter_id'), json_extract(value, '$.title'),
                json_extract(value, '$.summary'), 'planned', json_extract(value, '$.position'), 0, ?, ?
           FROM json_each(?)`,
      ).bind(projectId, ts, ts, JSON.stringify(group))),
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
    // One call, as R2 takes up to 1,000 keys at a time and a Worker may make only so many calls.
    if (!ours) {
      await env.BUCKET.delete(chapters.map(({ id }) => chapterKey(projectId, id)))
        .catch((error) => console.error("removing unused empty chapters failed", error));
    }
    // The same request sent twice at once: the other one made the novel.
    const landed = await earlier(env, projectId);
    if (landed) return json(landed);
    throw new HttpError(500, "The novel couldn't be made, so nothing was added. Try again.");
  }
  return json({ id: projectId, title, created_at: ts, updated_at: ts }, 201);
}
