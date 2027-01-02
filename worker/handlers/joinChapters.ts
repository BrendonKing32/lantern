import { isJoinedText, joinChapterText } from "../../shared/joinChapters";
import { matchScenes, normalizeText, splitScenes, usualBreak, type Passage } from "../../shared/scenes";
import type { ChapterMeta } from "../../shared/types";
import { countWords } from "../../shared/wordcount";
import {
  assertChapterUnlocked, chapterKey, chapterMoveToken, chapterPut, chapterTextVersion, getChapterRow, MAX_CHAPTER_BYTES, MOVE_LOCK_MS,
  readChapter, reconcileChapter, snapshotKey,
} from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";
import { reanchorNotes, type AnchoredNote } from "../noteAnchors";
import { afterChapterWrite, matchCards, type SceneSyncRow } from "../sceneSync";
import { snapshotBeforeSave } from "./history";
import { sceneSnapshot } from "./scenes";
import { draftWaiting, hasDraft, matchSavedCards, placeCards } from "./splitChapter";

// Joining a chapter to the next (docs/design/split-join-chapters.md). The joined text is written before
// the second chapter is deleted, so a failure can leave the passage in both, never in neither.

const inBoth = () => new HttpError(500, "The second half is now in both chapters. Delete one copy.");
const unsure = () => new HttpError(500, "The join may have completed. Reload and check both chapters.");
const notJoined = () => new HttpError(500, "The chapters could not be joined. Try again.");
const notNext = () => new HttpError(409, "The chapter to join isn't the next one any more. Reload and try again.", { code: "not_next" });

interface JoinRequest {
  nextId: string;
  separator: "break" | "blank";
  baseVersions: { first: number; next: number };
}

function parse(raw: unknown): JoinRequest {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const versions = (b.baseVersions && typeof b.baseVersions === "object" ? b.baseVersions : {}) as Record<string, unknown>;
  const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (typeof b.nextId !== "string" || !b.nextId) throw new HttpError(400, "nextId must be a chapter id");
  if (b.separator !== "break" && b.separator !== "blank") throw new HttpError(400, "separator must be break or blank");
  if (!isVersion(versions.first) || !isVersion(versions.next)) {
    throw new HttpError(400, "baseVersions needs first and next as non-negative whole numbers");
  }
  return { nextId: b.nextId, separator: b.separator, baseVersions: { first: versions.first, next: versions.next } };
}

/** The live chapters' ids, in book order. */
async function bookOrder(env: Env, projectId: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT id FROM chapters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position")
    .bind(projectId).all<{ id: string }>();
  return results.map((row) => row.id);
}

const follows = (order: string[], id: string, nextId: string) => order.includes(id) && order[order.indexOf(id) + 1] === nextId;

/**
 * The first chapter, if an earlier request already made this join; null if none did. The texts are
 * compared, so a History copy that a split or a scene move left at the same version can't pass for one.
 */
async function earlier(env: Env, chapter: ChapterMeta, join: JoinRequest): Promise<ChapterMeta | null> {
  const next = await env.DB.prepare("SELECT version, deleted_at FROM chapters WHERE id = ? AND project_id = ?")
    .bind(join.nextId, chapter.project_id).first<{ version: number; deleted_at: string | null }>();
  if (!next || next.version !== join.baseVersions.next) return null;
  await assertChapterUnlocked(env, chapter.id);
  const joinedVersion = join.baseVersions.first + 1;
  const first = await reconcileChapter(env, chapter);
  if (first.version !== joinedVersion) return null;
  const read = await readChapter(env, first);
  if (read.row.version !== joinedVersion || read.textVersion !== joinedVersion) return null;
  const copy = await env.DB.prepare(
    "SELECT id FROM chapter_snapshots WHERE chapter_id = ? AND version = ? AND reason = 'move' ORDER BY created_at DESC LIMIT 1",
  ).bind(chapter.id, join.baseVersions.first).first<{ id: string }>();
  const [before, second] = await Promise.all([
    // A blank chapter leaves no copy.
    copy ? env.BUCKET.get(snapshotKey(chapter.project_id, chapter.id, copy.id)).then((object) => object?.text()) : "",
    env.BUCKET.get(chapterKey(chapter.project_id, join.nextId)).then((object) => object?.text()),
  ]);
  if (before === undefined || !isJoinedText(read.text, before, second ?? "", join.separator)) return null;
  // An earlier try stopped before it could delete the second chapter.
  if (!next.deleted_at) throw inBoth();
  return read.row;
}

/** Which passage of the joined text each card labels. Null when the cards can't be paired exactly. */
function pairCards(
  first: { text: string; passages: Passage[]; rows: SceneSyncRow[] },
  second: { text: string; passages: Passage[]; rows: SceneSyncRow[] },
  joined: { text: string; secondStart: number; passages: Passage[] },
): { pairs: Map<string, number>; leftText: string[] } | null {
  const place = (half: typeof first, shift: number) => {
    const matched = matchScenes(half.text.trim() ? half.passages : [], matchCards(half.rows));
    return matched.leftText.length ? null : placeCards([...matched.pairs], half.passages, shift, joined.passages);
  };
  const pairs = place(first, 0);
  const added = place(second, -normalizeText(joined.text.slice(0, joined.secondStart)).length);
  if (!pairs || !added) return null;
  const taken = new Set(pairs.values());
  const shared = [...added].filter(([, index]) => taken.has(index)).map(([id]) => id);
  // With no break between them, the last passage and the first become one, and the first chapter's card keeps it.
  if (shared.length > 1) return null;
  for (const [id, index] of added) if (!shared.includes(id)) pairs.set(id, index);
  return { pairs, leftText: shared };
}

/** POST /api/chapters/:id/join — `{ nextId, separator, baseVersions: { first, next } }`. Answers with the joined chapter. */
export const joinChapters: Handler = async (req, env, p) => {
  const join = parse(await body<unknown>(req));
  let first = await getChapterRow(env, p.id);
  if (join.nextId === first.id) throw new HttpError(400, "Choose a different chapter to join");
  const done = await earlier(env, first, join);
  if (done) return json(done);
  const order = await bookOrder(env, first.project_id);
  if (!follows(order, first.id, join.nextId)) {
    // The same join may have finished since the check above.
    const landed = await earlier(env, first, join);
    if (landed) return json(landed);
    throw notNext();
  }
  let next = await getChapterRow(env, join.nextId);
  const assertUnlocked = async () => {
    await assertChapterUnlocked(env, first.id);
    await assertChapterUnlocked(env, next.id);
  };
  const conflict = async () => {
    const { results } = await env.DB.prepare("SELECT id, version FROM chapters WHERE id IN (?, ?)")
      .bind(first.id, next.id).all<{ id: string; version: number }>();
    const version = (id: string) => results.find((row) => row.id === id)?.version;
    return new HttpError(409, "conflict", { versions: { first: version(first.id), next: version(next.id) } });
  };
  const anyDraft = async () => await hasDraft(env, first.id) || await hasDraft(env, next.id);
  await assertUnlocked();
  [first, next] = await Promise.all([reconcileChapter(env, first), reconcileChapter(env, next)]);
  if (first.version !== join.baseVersions.first || next.version !== join.baseVersions.next) throw await conflict();
  if (await anyDraft()) throw draftWaiting();
  await matchSavedCards(env, first);
  await matchSavedCards(env, next);
  // The book's usual break needs every chapter's text. Read the others before taking the locks.
  const others = new Map(join.separator === "blank" ? [] : await Promise.all(
    order.filter((id) => id !== first.id && id !== next.id).map(async (id): Promise<[string, Passage[]]> =>
      [id, splitScenes(await (await env.BUCKET.get(chapterKey(first.project_id, id)))?.text() ?? "")]),
  ));

  const tokens = [await chapterMoveToken(env, first.id), await chapterMoveToken(env, next.id)];
  const lockUntil = new Date(Date.now() + MOVE_LOCK_MS).toISOString();
  /** Taken in place of `lockUntil` to stop a deletion that may still be on its way. */
  const undoUntil = new Date(Date.parse(lockUntil) + MOVE_LOCK_MS / 2).toISOString();
  // In the past, and different from every token a request could have read before the join.
  const released = new Date(Math.min(Date.now(), ...tokens.flatMap((token) => token === null ? [] : [Date.parse(token)])) - 1).toISOString();
  const enoughTime = async () => {
    const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM chapters WHERE id IN (?, ?) AND moving_until = ? AND moving_until >= ?")
      .bind(first.id, next.id, lockUntil, new Date(Date.now() + 30_000).toISOString()).first<{ n: number }>();
    if (held?.n !== 2) throw new HttpError(503, "The join took too long; nothing was changed. Try again.");
  };
  const claimedAt = now();
  const claim = await env.DB.batch([first, next].map((chapter, i) => env.DB.prepare(
    `UPDATE chapters SET moving_until = ? WHERE id = ? AND version = ? AND moving_until IS ?
      AND (moving_until IS NULL OR moving_until <= ?) AND deleted_at IS NULL`,
  ).bind(lockUntil, chapter.id, chapter.version, tokens[i], claimedAt)));
  if (claim.some((result) => result.meta.changes !== 1)) {
    // Let go of only the one it got: a request sent in the same millisecond can hold an identical lock.
    const got = [first, next].find((_, i) => claim[i].meta.changes === 1);
    if (got) {
      await env.DB.prepare("UPDATE chapters SET moving_until = ? WHERE id = ? AND moving_until = ?").bind(released, got.id, lockUntil).run();
    }
    await assertUnlocked();
    const landed = await earlier(env, await getChapterRow(env, first.id), join);
    if (landed) return json(landed);
    throw await conflict();
  }

  try {
    const readLocked = async (chapter: ChapterMeta) => {
      const object = await env.BUCKET.get(chapterKey(chapter.project_id, chapter.id));
      if ((chapter.version > 0 && !object?.customMetadata?.version) || chapterTextVersion(object, chapter.version) !== chapter.version) {
        throw await conflict();
      }
      const text = await object?.text() ?? "";
      const { results: rows } = await env.DB.prepare(
        "SELECT id, chapter_id, position, status, in_text, anchor_head, anchor_tail, word_count, unlinked_at, unconfirmed FROM scenes WHERE chapter_id = ? ORDER BY position",
      ).bind(chapter.id).all<SceneSyncRow>();
      const { results: notes } = await env.DB.prepare("SELECT id, quote, prefix, suffix FROM margin_notes WHERE chapter_id = ?")
        .bind(chapter.id).all<AnchoredNote>();
      return { text, rows, notes, passages: splitScenes(text, chapter.title) };
    };
    const [one, two] = [await readLocked(first), await readLocked(next)];
    const breakLine = join.separator === "blank" ? null : usualBreak(order.flatMap((id) =>
      id === first.id ? one.passages : id === next.id ? two.passages : others.get(id) ?? []));
    const { text: joined, secondStart } = joinChapterText(one.text, two.text, breakLine);
    if (new TextEncoder().encode(joined).length > MAX_CHAPTER_BYTES) {
      throw new HttpError(413, "The joined chapter would be too large (5 MB limit), so nothing was joined.");
    }
    const cards = pairCards(one, two, { text: joined, secondStart, passages: splitScenes(joined, first.title) });
    const lastPosition = Math.max(-1, ...one.rows.map((row) => row.position));
    const movedRows = two.rows.map((row, i) => ({ ...row, chapter_id: first.id, position: lastPosition + 1 + i }));
    // The first chapter's own notes are read again too: words they quote may now be in the chapter twice.
    const context = JSON.stringify([
      ...reanchorNotes(one.notes, one.text, { from: 0, to: one.text.length }, joined, (passage) => passage),
      ...reanchorNotes(two.notes, two.text, { from: 0, to: two.text.length }, joined,
        (passage) => ({ from: passage.from + secondStart, to: passage.to + secondStart })),
    ]);

    try {
      await enoughTime();
      await snapshotBeforeSave(env, first, "move", one.text);
      await enoughTime();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error("join snapshot failed", e);
      throw new HttpError(500, "Could not keep a copy in History, so nothing was joined. Try again.");
    }

    /** Which text the first chapter has in storage, after a write that may or may not have landed. */
    const stored = async (): Promise<"before" | "joined" | "unknown"> => {
      try {
        const object = await env.BUCKET.get(chapterKey(first.project_id, first.id));
        const [version, text] = [chapterTextVersion(object, first.version), await object?.text() ?? ""];
        if (version === first.version && text === one.text) return "before";
        if (version === first.version + 1 && text === joined) return "joined";
      } catch (e) {
        console.error("checking a joined chapter failed", e);
      }
      return "unknown";
    };
    try {
      await chapterPut(env, first, joined, first.version + 1);
    } catch (e) {
      console.error("writing a joined chapter failed", e);
      const state = await stored();
      if (state !== "joined") throw state === "before" ? notJoined() : unsure();
    }

    const finished = now();
    /** Put the first chapter's text back, unless the second turns out to be deleted after all. */
    const undo = async (): Promise<"undone" | "landed"> => {
      // The batch needs this lock, so once it is replaced a batch whose answer was lost can't land later.
      await env.DB.prepare("UPDATE chapters SET moving_until = ? WHERE id = ? AND version = ? AND moving_until = ?")
        .bind(undoUntil, first.id, first.version, lockUntil).run()
        .catch((e: unknown) => console.error("locking a chapter to undo a join failed", e));
      const state = await env.DB.prepare(`SELECT version, moving_until,
          (SELECT deleted_at FROM chapters WHERE id = ?) AS next_deleted_at FROM chapters WHERE id = ?`)
        .bind(next.id, first.id).first<{ version: number; moving_until: string | null; next_deleted_at: string | null }>()
        .catch(() => null);
      if (!state) throw unsure();
      if (state.next_deleted_at === finished) return "landed";
      if (state.version !== first.version || state.moving_until !== undoUntil) {
        throw !state.next_deleted_at && state.version <= first.version + 1 ? inBoth() : unsure();
      }
      try {
        await chapterPut(env, first, one.text, first.version);
      } catch (e) {
        console.error("putting back a chapter's text failed", e);
        const text = await stored();
        if (text !== "before") throw text === "joined" ? inBoth() : unsure();
      }
      return "undone";
    };

    const sceneGuard = `(SELECT json_group_array(json_array(id, position, in_text, anchor_head, anchor_tail))
      FROM (SELECT id, position, in_text, anchor_head, anchor_tail FROM scenes WHERE chapter_id = ? ORDER BY id)) = ?`;
    // Only the batch's first statement leaves the first chapter like this, so the others follow it or do nothing.
    const raised = "EXISTS (SELECT 1 FROM chapters WHERE id = ? AND version = ? AND moving_until = ?)";
    const raisedValues = [first.id, first.version + 1, released] as const;
    let failure: unknown = null;
    try {
      const [claimed] = await env.DB.batch([
        // Everything the join depends on is checked in the statement every other one depends on.
        env.DB.prepare(`UPDATE chapters SET version = ?, word_count = ?, updated_at = ?, moving_until = ?
          WHERE id = ? AND version = ? AND moving_until = ? AND moving_until > ? AND deleted_at IS NULL
            AND EXISTS (SELECT 1 FROM chapters n WHERE n.id = ? AND n.version = ? AND n.moving_until = ? AND n.deleted_at IS NULL
              AND n.position >= chapters.position AND NOT EXISTS (SELECT 1 FROM chapters between_them
                WHERE between_them.project_id = n.project_id AND between_them.deleted_at IS NULL
                  AND between_them.position > chapters.position AND between_them.position < n.position))
            AND NOT EXISTS (SELECT 1 FROM claude_drafts WHERE chapter_id IN (?, ?))
            AND ${sceneGuard} AND ${sceneGuard}`)
          .bind(first.version + 1, countWords(joined), finished, released, first.id, first.version, lockUntil, finished,
            next.id, next.version, lockUntil, first.id, next.id,
            first.id, sceneSnapshot(one.rows), next.id, sceneSnapshot(two.rows)),
        env.DB.prepare(`UPDATE scenes SET chapter_id = ?,
            position = (SELECT json_extract(value, '$.position') FROM json_each(?) WHERE json_extract(value, '$.id') = scenes.id)
          WHERE chapter_id = ? AND ${raised}`)
          .bind(first.id, JSON.stringify(movedRows.map(({ id, position }) => ({ id, position }))), next.id, ...raisedValues),
        // A note whose passage isn't found keeps the context it had, but still moves.
        env.DB.prepare(`UPDATE margin_notes SET chapter_id = ?,
            prefix = COALESCE((SELECT json_extract(value, '$.prefix') FROM json_each(?) WHERE json_extract(value, '$.id') = margin_notes.id), prefix),
            suffix = COALESCE((SELECT json_extract(value, '$.suffix') FROM json_each(?) WHERE json_extract(value, '$.id') = margin_notes.id), suffix)
          WHERE chapter_id IN (?, ?) AND ${raised}`)
          .bind(first.id, context, context, first.id, next.id, ...raisedValues),
        env.DB.prepare(`UPDATE project_tasks SET chapter_id = ? WHERE chapter_id = ? AND ${raised}`)
          .bind(first.id, next.id, ...raisedValues),
        env.DB.prepare(`UPDATE next_notes SET chapter_id = ? WHERE chapter_id = ? AND ${raised}`)
          .bind(first.id, next.id, ...raisedValues),
        env.DB.prepare(`UPDATE entry_relationships SET
            from_chapter_id = CASE WHEN from_chapter_id = ? THEN ? ELSE from_chapter_id END,
            until_chapter_id = CASE WHEN until_chapter_id = ? THEN ? ELSE until_chapter_id END
          WHERE project_id = ? AND ? IN (from_chapter_id, until_chapter_id) AND ${raised}`)
          .bind(next.id, first.id, next.id, first.id, first.project_id, next.id, ...raisedValues),
        // After the first chapter's own. A milestone link's copy still has both chapters, so its questions stay.
        env.DB.prepare(`UPDATE share_questions SET chapter_id = ?, position = moved.position
          FROM (SELECT q.id, (SELECT MAX(position) FROM share_questions WHERE share_id = q.share_id)
                + ROW_NUMBER() OVER (PARTITION BY q.share_id ORDER BY q.position, q.rowid) AS position
              FROM share_questions AS q JOIN project_shares AS shares ON shares.id = q.share_id
              WHERE q.chapter_id = ? AND shares.milestone_id IS NULL) AS moved
          WHERE share_questions.id = moved.id AND ${raised}`)
          .bind(first.id, next.id, ...raisedValues),
        // The joined chapter is done in the open revision round only if both were. The second's own tick stays
        // with it in Recently deleted.
        env.DB.prepare(`DELETE FROM revision_round_chapters WHERE chapter_id = ?
          AND round_id IN (SELECT id FROM revision_rounds WHERE finished_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM revision_round_chapters other
            WHERE other.round_id = revision_round_chapters.round_id AND other.chapter_id = ?) AND ${raised}`)
          .bind(first.id, next.id, ...raisedValues),
        env.DB.prepare(`UPDATE chapters SET deleted_at = ?, moving_until = ? WHERE id = ? AND ${raised}`)
          .bind(finished, released, next.id, ...raisedValues),
        env.DB.prepare(`UPDATE projects SET updated_at = ? WHERE id = ? AND ${raised}`)
          .bind(finished, first.project_id, ...raisedValues),
      ]);
      if (claimed.meta.changes !== 1) failure = new HttpError(409, "The chapters changed while they were being joined. Reload and try again.");
    } catch (e) {
      console.error("chapter join failed", e);
      failure = notJoined();
    }
    if (failure && await undo() === "undone") {
      if (failure instanceof HttpError && failure.status === 409) {
        if (await anyDraft()) throw draftWaiting();
        if (!follows(await bookOrder(env, first.project_id), first.id, next.id)) throw notNext();
      }
      throw failure;
    }

    const result = await getChapterRow(env, first.id);
    await afterChapterWrite(env, result, joined, first.version + 1,
      cards ? { snapshot: sceneSnapshot([...one.rows, ...movedRows]), ...cards } : undefined);
    return json(result);
  } finally {
    // The locks also run out by themselves, so a failure here mustn't hide how the join went.
    await env.DB.prepare("UPDATE chapters SET moving_until = ? WHERE id IN (?, ?) AND moving_until IN (?, ?)")
      .bind(released, first.id, next.id, lockUntil, undoUntil).run()
      .catch((e: unknown) => console.error("releasing joined chapters failed", e));
  }
};
