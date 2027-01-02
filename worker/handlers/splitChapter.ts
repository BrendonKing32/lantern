import { matchScenes, normalizeText, splitScenes, type Passage } from "../../shared/scenes";
import { splitChapterText, type ChapterSplit } from "../../shared/splitChapter";
import type { ChapterMeta } from "../../shared/types";
import { countWords } from "../../shared/wordcount";
import {
  assertChapterUnlocked, chapterKey, chapterMoveToken, chapterPut, chapterTextVersion, getChapterRow, MOVE_LOCK_MS, readChapter,
  reconcileChapter, snapshotKey,
} from "../db";
import type { Env } from "../env";
import { body, cleanTitle, HttpError, json, now, type Handler } from "../http";
import { reanchorNotes, type AnchoredNote } from "../noteAnchors";
import { afterChapterWrite, matchCards, type SceneSyncRow } from "../sceneSync";
import { snapshotBeforeSave } from "./history";
import { sceneSnapshot } from "./scenes";

// Splitting a chapter (docs/design/split-join-chapters.md). The second half is written to its new
// chapter before it is taken out of the first, so a failure can leave it in both, never in neither.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The version a new half starts at: it has text, so it isn't the 0 of an empty new chapter. */
const FIRST_VERSION = 1;

const inBoth = () => new HttpError(500, "The second half is now in both chapters. Delete one copy.");
const unsure = () => new HttpError(500, "The split may have completed. Reload and check both chapters.");
const notSplit = () => new HttpError(500, "The chapter could not be split. Try again.");
const reused = () => new HttpError(409, "This split was already used for something else. Reload and split the chapter again.", { code: "split_reused" });
export const draftWaiting = () => new HttpError(409, "This chapter has an AI draft waiting. Accept or discard it, then try again.", { code: "draft_waiting" });

interface SplitRequest {
  newId: string;
  at: number;
  title: string;
  baseVersion: number;
}

function parse(raw: unknown): SplitRequest {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof b.newId !== "string" || !UUID.test(b.newId)) throw new HttpError(400, "newId must be a UUID");
  if (!Number.isSafeInteger(b.at) || (b.at as number) < 0) throw new HttpError(400, "at must be a non-negative whole number");
  if (!Number.isSafeInteger(b.baseVersion) || (b.baseVersion as number) < 0) {
    throw new HttpError(400, "baseVersion must be a non-negative whole number");
  }
  if (b.title !== undefined && typeof b.title !== "string") throw new HttpError(400, "title must be text");
  return {
    newId: b.newId.toLowerCase(), at: b.at as number, title: cleanTitle(b.title, "Untitled chapter"), baseVersion: b.baseVersion as number,
  };
}

export async function hasDraft(env: Env, chapterId: string): Promise<boolean> {
  return !!await env.DB.prepare("SELECT 1 AS n FROM claude_drafts WHERE chapter_id = ?").bind(chapterId).first();
}

/** Match the cards to the saved text first if that hasn't happened yet, so none is left behind. */
export async function matchSavedCards(env: Env, chapter: ChapterMeta): Promise<void> {
  const synced = await env.DB.prepare("SELECT scenes_version FROM chapters WHERE id = ?")
    .bind(chapter.id).first<{ scenes_version: number }>();
  if (synced && synced.scenes_version < chapter.version) {
    const read = await readChapter(env, chapter);
    if (read.textVersion !== null) await afterChapterWrite(env, read.row, read.text, read.textVersion);
  }
}

/** What an earlier request with this id did, as both chapters are now, or null if it made no chapter. */
async function earlier(env: Env, chapter: ChapterMeta, split: SplitRequest): Promise<{ first: ChapterMeta; second: ChapterMeta } | null> {
  const made = await env.DB.prepare("SELECT project_id, deleted_at FROM chapters WHERE id = ?")
    .bind(split.newId).first<{ project_id: string; deleted_at: string | null }>();
  if (!made) return null;
  if (split.newId === chapter.id || made.project_id !== chapter.project_id || made.deleted_at) throw reused();
  await assertChapterUnlocked(env, chapter.id);
  await assertChapterUnlocked(env, split.newId);
  // The copy the split kept in History shows that it was this chapter, at this version, that was split.
  const copy = await env.DB.prepare(
    "SELECT id FROM chapter_snapshots WHERE chapter_id = ? AND version = ? AND reason = 'move' ORDER BY created_at DESC LIMIT 1",
  ).bind(chapter.id, split.baseVersion).first<{ id: string }>();
  const text = copy && await (await env.BUCKET.get(snapshotKey(chapter.project_id, chapter.id, copy.id)))?.text();
  const parts = text ? splitChapterText(text, split.at) : null;
  if (!parts) throw reused();
  const second = await readChapter(env, await getChapterRow(env, split.newId));
  if (second.row.version === FIRST_VERSION && second.text !== parts.second) throw reused();
  const first = await reconcileChapter(env, await getChapterRow(env, chapter.id));
  // An earlier try stopped before it could take the second half out of the first chapter.
  if (first.version === split.baseVersion) throw inBoth();
  return { first, second: second.row };
}

/**
 * Pair the cards of one half with its passages, by where each passage's text now starts.
 * Null when two cards fall in one passage: a cut through a code block can change what counts as a break.
 */
export function placeCards(cards: Array<[string, number]>, before: Passage[], shift: number, after: Passage[]): Map<string, number> | null {
  const pairs = new Map<string, number>();
  for (const [id, index] of cards) {
    const start = Math.max(0, before[index].start - shift);
    pairs.set(id, after.filter((passage) => passage.start <= start).length - 1);
  }
  return new Set(pairs.values()).size === pairs.size ? pairs : null;
}

/** Which cards go to the new chapter, in order, and the passage each in-text card labels in its half. */
function divideCards(rows: SceneSyncRow[], text: string, parts: ChapterSplit, titles: { first: string; second: string }) {
  const matched = matchScenes(parts.passages, matchCards(rows));
  const moving: SceneSyncRow[] = [];
  const staying: SceneSyncRow[] = [];
  // A card that isn't in the text follows the in-text card before it.
  let follows = staying;
  for (const row of rows) {
    const index = matched.pairs.get(row.id);
    if (index !== undefined) follows = index >= parts.secondFrom ? moving : staying;
    follows.push(row);
  }
  const place = (group: SceneSyncRow[], start: number, half: string, title: string) => placeCards(
    group.flatMap((row): Array<[string, number]> => matched.pairs.has(row.id) ? [[row.id, matched.pairs.get(row.id)!]] : []),
    parts.passages, normalizeText(text.slice(0, start)).length, splitScenes(half, title),
  );
  // Without exact pairs, afterChapterWrite matches the cards itself.
  const exact = !matched.leftText.length;
  return {
    moving, staying,
    movingPairs: exact ? place(moving, parts.secondStart, parts.second, titles.second) : null,
    stayingPairs: exact ? place(staying, 0, parts.first, titles.first) : null,
  };
}

const positionsJson = (rows: SceneSyncRow[]) => JSON.stringify(rows.map(({ id, position }) => ({ id, position })));

/** POST /api/chapters/:id/split — `{ newId, at, title, baseVersion }`. Answers with both chapters. */
export const splitChapter: Handler = async (req, env, p) => {
  const split = parse(await body<unknown>(req));
  let first = await getChapterRow(env, p.id);
  const done = await earlier(env, first, split);
  if (done) return json(done);
  await assertChapterUnlocked(env, first.id);
  first = await reconcileChapter(env, first);
  if (first.version !== split.baseVersion) throw new HttpError(409, "conflict", { version: first.version });
  if (await hasDraft(env, first.id)) throw draftWaiting();
  await matchSavedCards(env, first);

  const token = await chapterMoveToken(env, first.id);
  const lockUntil = new Date(Date.now() + MOVE_LOCK_MS).toISOString();
  const released = new Date(token === null ? Date.now() - 1 : Date.parse(token) - 1).toISOString();
  const ts = now();
  const claim = await env.DB.prepare(`UPDATE chapters SET moving_until = ? WHERE id = ? AND version = ? AND moving_until IS ?
    AND (moving_until IS NULL OR moving_until <= ?) AND deleted_at IS NULL`)
    .bind(lockUntil, first.id, split.baseVersion, token, ts).run();
  if (claim.meta.changes !== 1) {
    await assertChapterUnlocked(env, first.id);
    const landed = await earlier(env, first, split);
    if (landed) return json(landed);
    throw new HttpError(409, "conflict", { version: (await getChapterRow(env, first.id)).version });
  }

  const second = { id: split.newId, project_id: first.project_id };
  const enoughTime = async () => {
    const held = await env.DB.prepare("SELECT 1 AS n FROM chapters WHERE id = ? AND moving_until = ? AND moving_until >= ?")
      .bind(first.id, lockUntil, new Date(Date.now() + 30_000).toISOString()).first();
    if (!held) throw new HttpError(503, "The split took too long; nothing was changed. Try again.");
  };
  try {
    // The same split sent twice at once may have stopped halfway just before this one took the lock.
    if (await env.DB.prepare("SELECT 1 AS n FROM chapters WHERE id = ?").bind(second.id).first()) throw inBoth();
    const object = await env.BUCKET.get(chapterKey(first.project_id, first.id));
    if ((first.version > 0 && !object?.customMetadata?.version) || chapterTextVersion(object, first.version) !== first.version) {
      throw new HttpError(409, "conflict", { version: first.version });
    }
    const text = await object?.text() ?? "";
    const parts = splitChapterText(text, split.at, first.title);
    if (!parts) throw new HttpError(400, "Choose a place with writing before and after it, then split the chapter again.");

    const { results: rows } = await env.DB.prepare(
      "SELECT id, chapter_id, position, status, in_text, anchor_head, anchor_tail, word_count, unlinked_at, unconfirmed FROM scenes WHERE chapter_id = ? ORDER BY position",
    ).bind(first.id).all<SceneSyncRow>();
    const cards = divideCards(rows, text, parts, { first: first.title, second: split.title });
    const movedRows = cards.moving.map((row, position) => ({ ...row, chapter_id: second.id, position }));
    const { results: notes } = await env.DB.prepare("SELECT id, quote, prefix, suffix FROM margin_notes WHERE chapter_id = ?")
      .bind(first.id).all<AnchoredNote>();
    const movedNotes = reanchorNotes(notes, text, { from: parts.secondStart, to: text.length }, parts.second,
      (passage) => ({ from: passage.from - parts.secondStart, to: passage.to - parts.secondStart }));
    const movedNoteIds = new Set(movedNotes.map((note) => note.id));

    const moveCards = (to: string, positions: SceneSyncRow[], guard: string, ...values: unknown[]) => env.DB.prepare(
      `UPDATE scenes SET chapter_id = ?,
        position = (SELECT json_extract(value, '$.position') FROM json_each(?) WHERE json_extract(value, '$.id') = scenes.id)
       WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND chapter_id = ? AND ${guard}`,
    ).bind(to, positionsJson(positions), positionsJson(positions), to === second.id ? first.id : second.id, ...values);
    const moveNotes = (to: string, context: Array<{ id: string; prefix: string; suffix: string }>, guard: string, ...values: unknown[]) => env.DB.prepare(
      `UPDATE margin_notes SET chapter_id = ?,
        prefix = (SELECT json_extract(value, '$.prefix') FROM json_each(?) WHERE json_extract(value, '$.id') = margin_notes.id),
        suffix = (SELECT json_extract(value, '$.suffix') FROM json_each(?) WHERE json_extract(value, '$.id') = margin_notes.id)
       WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND chapter_id = ? AND ${guard}`,
    ).bind(to, JSON.stringify(context), JSON.stringify(context), JSON.stringify(context), to === second.id ? first.id : second.id, ...values);
    const moveQuestions = (from: string, to: string, guard: string, ...values: unknown[]) => env.DB.prepare(
      `UPDATE share_questions SET chapter_id = ? WHERE chapter_id = ? AND ${guard}
        AND share_id IN (SELECT id FROM project_shares WHERE milestone_id IS NULL)`,
    ).bind(to, from, ...values);
    const moveUntil = (from: string, to: string, guard: string, ...values: unknown[]) => env.DB.prepare(
      `UPDATE entry_relationships SET until_chapter_id = ? WHERE project_id = ? AND until_chapter_id = ? AND ${guard}`,
    ).bind(to, first.project_id, from, ...values);
    // Everything below holds only while the new chapter is locked by this split and unchanged since.
    const ours = "EXISTS (SELECT 1 FROM chapters WHERE id = ? AND version = ? AND moving_until = ?)";
    const oursValues = [second.id, FIRST_VERSION, lockUntil] as const;

    /** Take the new chapter and the moves back out. The first chapter must still have its whole text. */
    const takeBack = async (): Promise<"out" | "in" | "unknown"> => {
      try {
        await env.DB.batch([
          moveCards(first.id, cards.moving, ours, ...oursValues),
          moveNotes(first.id, notes.filter((note) => movedNoteIds.has(note.id)), ours, ...oursValues),
          // Deleting the new chapter would delete its questions and their answers. Its copy of a revision round's tick does go with it.
          moveQuestions(second.id, first.id, ours, ...oursValues),
          // It would also leave these relationships with no end.
          moveUntil(second.id, first.id, ours, ...oursValues),
          // Close the gap, unless the chapters were reordered meanwhile and there isn't one.
          env.DB.prepare(`UPDATE chapters SET position = position - 1
            WHERE project_id = ? AND deleted_at IS NULL AND position > (SELECT position FROM chapters WHERE id = ?) AND ${ours}
              AND NOT EXISTS (SELECT 1 FROM chapters other WHERE other.project_id = ? AND other.deleted_at IS NULL AND other.id != ?
                AND other.position = (SELECT position FROM chapters WHERE id = ?))`)
            .bind(first.project_id, second.id, ...oursValues, first.project_id, second.id, second.id),
          env.DB.prepare("DELETE FROM chapters WHERE id = ? AND version = ? AND moving_until = ?").bind(...oursValues),
        ]);
      } catch (e) {
        console.error("taking back a split failed", e);
      }
      try {
        if (await env.DB.prepare("SELECT 1 AS n FROM chapters WHERE id = ?").bind(second.id).first()) return "in";
      } catch {
        return "unknown";
      }
      // No chapter names this text now, so a copy that can't be deleted does no harm.
      await env.BUCKET.delete(chapterKey(second.project_id, second.id)).catch(() => {});
      return "out";
    };
    const giveUp = async (e: unknown): Promise<never> => {
      const state = await takeBack();
      if (state !== "out") throw state === "in" ? inBoth() : unsure();
      if (e instanceof HttpError) throw e;
      console.error("chapter split failed", e);
      throw notSplit();
    };

    try {
      await enoughTime();
      await snapshotBeforeSave(env, first, "move", text);
      await enoughTime();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error("split snapshot failed", e);
      throw new HttpError(500, "Could not keep a copy in History, so nothing was split. Try again.");
    }

    const [firstWords, secondWords] = [countWords(parts.first), countWords(parts.second)];
    try {
      await chapterPut(env, second, parts.second, FIRST_VERSION);
      const at = now();
      const [inserted] = await env.DB.batch([
        // The scene list and AI draft are checked in the statement every other one depends on.
        env.DB.prepare(`INSERT INTO chapters
          (id, project_id, title, position, act_id, revision_status, word_count, version, created_at, updated_at, scenes_version, moving_until)
          SELECT ?, project_id, ?, position + 1, act_id, revision_status, ?, ?, ?, ?, 0, ? FROM chapters
          WHERE id = ? AND version = ? AND moving_until = ? AND moving_until > ? AND deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM claude_drafts WHERE chapter_id = chapters.id)
            AND (SELECT json_group_array(json_array(id, position, in_text, anchor_head, anchor_tail))
              FROM (SELECT id, position, in_text, anchor_head, anchor_tail FROM scenes WHERE chapter_id = ? ORDER BY id)) = ?`)
          .bind(second.id, split.title, secondWords, FIRST_VERSION, at, at, lockUntil,
            first.id, first.version, lockUntil, at, first.id, sceneSnapshot(rows)),
        env.DB.prepare(`UPDATE chapters SET position = position + 1
          WHERE project_id = ? AND deleted_at IS NULL AND id != ? AND position > (SELECT position FROM chapters WHERE id = ?) AND ${ours}`)
          .bind(first.project_id, second.id, first.id, ...oursValues),
        moveCards(second.id, movedRows, ours, ...oursValues),
        moveNotes(second.id, movedNotes, ours, ...oursValues),
        // They are asked once the reader has read to the end, which is now the end of the new chapter.
        // A milestone link's copy still has the whole chapter, so its questions stay.
        moveQuestions(first.id, second.id, ours, ...oursValues),
        // Both halves are as done in the open revision round as the whole chapter was.
        env.DB.prepare(`INSERT INTO revision_round_chapters (round_id, chapter_id, done_at)
          SELECT t.round_id, ?, t.done_at FROM revision_round_chapters t JOIN revision_rounds r ON r.id = t.round_id
          WHERE t.chapter_id = ? AND r.finished_at IS NULL AND ${ours}`)
          .bind(second.id, first.id, ...oursValues),
        // A relationship still holds to the end of what was one chapter.
        moveUntil(first.id, second.id, ours, ...oursValues),
      ]);
      if (inserted.meta.changes !== 1) {
        throw await hasDraft(env, first.id) ? draftWaiting() : new HttpError(409, "The chapter changed while it was being split. Reload and try again.");
      }
      await enoughTime();
    } catch (e) {
      return await giveUp(e);
    }

    try {
      await chapterPut(env, first, parts.first, first.version + 1);
    } catch (e) {
      // A failed put can still have written. Take the second half back out only if the first chapter surely has it.
      let current: string | undefined;
      try {
        current = await (await env.BUCKET.get(chapterKey(first.project_id, first.id)))?.text();
      } catch {
        throw unsure();
      }
      if (current === text) return await giveUp(e);
      if (current !== parts.first) throw unsure();
    }

    const finished = now();
    try {
      const [raised] = await env.DB.batch([
        env.DB.prepare(`UPDATE chapters SET version = ?, word_count = ?, updated_at = ?, moving_until = ?
          WHERE id = ? AND version = ? AND moving_until = ?`)
          .bind(first.version + 1, firstWords, finished, released, first.id, first.version, lockUntil),
        env.DB.prepare("UPDATE chapters SET moving_until = ? WHERE id = ? AND moving_until = ?").bind(released, second.id, lockUntil),
        env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(finished, first.project_id),
      ]);
      if (raised.meta.changes !== 1) throw new Error("Split lock expired during finalization");
    } catch (e) {
      // Both texts are in place, and the next read of the first chapter raises its version to match.
      console.error("chapter split partially completed", e);
      throw unsure();
    }

    const [newFirst, newSecond] = await Promise.all([getChapterRow(env, first.id), getChapterRow(env, second.id)]);
    await afterChapterWrite(env, newSecond, parts.second, FIRST_VERSION,
      cards.movingPairs ? { snapshot: sceneSnapshot(movedRows), pairs: cards.movingPairs } : undefined);
    await afterChapterWrite(env, newFirst, parts.first, first.version + 1,
      cards.stayingPairs ? { snapshot: sceneSnapshot(cards.staying), pairs: cards.stayingPairs } : undefined);
    return json({ first: newFirst, second: newSecond }, 201);
  } finally {
    // The locks also run out by themselves, so a failure here mustn't hide how the split went.
    await env.DB.prepare("UPDATE chapters SET moving_until = ? WHERE id IN (?, ?) AND moving_until = ?")
      .bind(released, first.id, second.id, lockUntil).run()
      .catch((e: unknown) => console.error("releasing a split chapter failed", e));
  }
};
