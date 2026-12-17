import { replayDraft } from "../../shared/draftReplay";
import type { ClaudeDraft, DraftOp } from "../../shared/types";
import { assertChapterUnlocked, claudeDraftBaseKey, claudeDraftKey, getChapterRow, MARKDOWN, MAX_CHAPTER_BYTES, readChapter, snapshotKey } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, type Handler } from "../http";
import { afterChapterWrite } from "../sceneSync";
import { writeChapter } from "./chapters";
import { logClaudeChange } from "./claudeChanges";

// AI draft of a chapter: changes made through MCP clients, kept
// beside the chapter until the author accepts or discards them. Accepting puts
// the draft in the chapter (keeping the chapter's text in History first) and
// adds nothing to the author's daily words.
// Legacy Claude names in storage and API paths stay unchanged for compatibility.

type DraftRow = Omit<ClaudeDraft, "content" | "base_text">;
/** A draft row with where its text is stored. The key never leaves the Worker. */
export type StoredDraftRow = DraftRow & { text_key: string; base_text_key: string | null };

// Each draft version's text is written to its own R2 object before the row
// naming it is committed, so a row always points at that version's complete
// text. A row written before that (text_key NULL) uses the older shared key.
export async function draftRow(env: Env, chapterId: string): Promise<StoredDraftRow | null> {
  const row = await env.DB.prepare(
    `SELECT d.chapter_id, d.version, d.base_version, d.word_count, d.ops, d.created_at, d.updated_at, d.text_key, d.base_text_key,
            d.project_id
       FROM claude_drafts d WHERE d.chapter_id = ?`,
  )
    .bind(chapterId)
    .first<Omit<DraftRow, "ops"> & { ops: string; text_key: string | null; base_text_key: string | null; project_id: string }>();
  if (!row) return null;
  const { project_id, text_key, ops, ...rest } = row;
  return { ...rest, ops: JSON.parse(ops), text_key: text_key ?? claudeDraftKey(project_id, row.chapter_id) };
}

/** Remove one draft version's text once no draft row names it. */
async function forgetDraftText(env: Env, key: string) {
  try {
    const inUse = await env.DB.prepare("SELECT 1 FROM claude_drafts WHERE text_key = ? OR base_text_key = ?").bind(key, key).first();
    if (!inUse) await env.BUCKET.delete(key);
  } catch (e) {
    console.error("couldn't remove the text of an earlier AI draft version", e);
  }
}

/**
 * The chapter's AI draft with its text, or null if there isn't one. The text
 * is always the text of the version returned: if a newer version is committed
 * while reading, the newer one is read instead.
 */
export async function readClaudeDraft(env: Env, _projectId: string, chapterId: string): Promise<(StoredDraftRow & { content: string }) | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await draftRow(env, chapterId);
    if (!row) return null;
    const obj = await env.BUCKET.get(row.text_key);
    if (obj) return { ...row, content: await obj.text() };
    // The object may have been replaced by a newer version since the row was read.
    const again = await draftRow(env, chapterId);
    if (!again) return null;
    if (again.version === row.version && again.text_key === row.text_key) {
      throw new HttpError(404, "The AI draft's text is missing from storage. Discard the draft and ask your AI client to try again.");
    }
  }
  throw new HttpError(409, "The AI draft kept changing while it was being read. Try again in a moment.");
}

/**
 * Commit a new draft version whose text is already stored at `textKey`.
 * `from` is the version it replaces (null to start a draft). Returns false if
 * another write got there first; nothing is changed then.
 */
export async function commitDraftVersion(
  env: Env,
  chapter: { id: string; project_id: string; version: number },
  from: StoredDraftRow | null,
  next: { textKey: string; baseTextKey: string | null; words: number; ops: DraftOp[]; ts: string },
): Promise<boolean> {
  const result = from
    ? await env.DB.prepare(
        `UPDATE claude_drafts SET version = version + 1, word_count = ?, updated_at = ?, ops = ?, text_key = ?
          WHERE chapter_id = ? AND version = ?`,
      ).bind(next.words, next.ts, JSON.stringify([...from.ops, ...next.ops]), next.textKey, chapter.id, from.version).run()
    : await env.DB.prepare(
        `INSERT INTO claude_drafts (chapter_id, project_id, version, base_version, word_count, ops, created_at, updated_at, text_key, base_text_key)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (chapter_id) DO NOTHING`,
      ).bind(chapter.id, chapter.project_id, chapter.version, next.words, JSON.stringify(next.ops), next.ts, next.ts, next.textKey, next.baseTextKey).run();
  if (!result.meta.changes) return false;
  if (from) await forgetDraftText(env, from.text_key);
  return true;
}

/** Remove the draft row of exactly this version, then its text. */
async function removeDraft(env: Env, draft: StoredDraftRow): Promise<boolean> {
  const removed = await env.DB.prepare(
    "DELETE FROM claude_drafts WHERE chapter_id = ? AND version = ? RETURNING text_key, base_text_key",
  ).bind(draft.chapter_id, draft.version).first<{ text_key: string | null; base_text_key: string | null }>();
  if (removed) {
    await forgetDraftText(env, removed.text_key ?? draft.text_key);
    if (removed.base_text_key) await forgetDraftText(env, removed.base_text_key);
  }
  return Boolean(removed);
}

export const getClaudeDraft: Handler = async (_req, env, p) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const chapter = await getChapterRow(env, p.id);
    const draft = await readClaudeDraft(env, chapter.project_id, chapter.id);
    if (!draft) return json(null);
    let baseText: string | null = null;
    if (draft.base_text_key) {
      const obj = await env.BUCKET.get(draft.base_text_key);
      if (!obj) {
        const again = await draftRow(env, chapter.id);
        if (!again || again.base_text_key !== draft.base_text_key) continue;
        console.error("the original AI comparison is missing from storage");
      } else {
        baseText = await obj.text();
      }
    } else {
      // Older drafts did not keep a base. Recover it only from the exact chapter version.
      const current = await readChapter(env, chapter);
      if (current.row.version === draft.base_version && current.textVersion === draft.base_version) baseText = current.text;
      else {
        const snapshot = await env.DB.prepare(
          "SELECT id FROM chapter_snapshots WHERE chapter_id = ? AND version = ? AND reason != 'replace' ORDER BY created_at DESC LIMIT 1",
        ).bind(chapter.id, draft.base_version).first<{ id: string }>();
        if (snapshot) {
          const obj = await env.BUCKET.get(snapshotKey(chapter.project_id, chapter.id, snapshot.id));
          if (obj) baseText = await obj.text();
        }
      }
      if (baseText !== null) {
        const key = claudeDraftBaseKey(chapter.project_id, chapter.id, newId());
        await env.BUCKET.put(key, baseText, MARKDOWN);
        let kept = false;
        try {
          const result = await env.DB.prepare(
            "UPDATE claude_drafts SET base_text_key = ? WHERE chapter_id = ? AND version = ? AND created_at = ? AND base_text_key IS NULL",
          ).bind(key, chapter.id, draft.version, draft.created_at).run();
          kept = Boolean(result.meta.changes);
        } finally {
          if (!kept) await forgetDraftText(env, key);
        }
        if (!kept) continue;
      }
    }
    const { text_key: _key, base_text_key: _baseKey, ...shown } = draft;
    return json({ ...shown, base_text: baseText });
  }
  throw new HttpError(409, "The AI draft kept changing while it was being read. Try again in a moment.");
};

/**
 * Put the AI draft in the chapter. Needs the chapter version on screen and
 * the draft version the author reviewed, so neither changes unseen.
 */
export const acceptClaudeDraft: Handler = async (req, env, p) => {
  const b = await body<{ baseVersion?: unknown; draftVersion?: unknown; mode?: unknown; expectedText?: unknown }>(
    req,
    // A replay sends the whole reviewed chapter back as expectedText.
    MAX_CHAPTER_BYTES * 6 + 64 * 1024,
  );
  if (typeof b.baseVersion !== "number") throw new HttpError(400, "baseVersion must be a number");
  if (typeof b.draftVersion !== "number") throw new HttpError(400, "draftVersion must be a number");
  if (b.mode !== "as-drafted" && b.mode !== "replayed") throw new HttpError(400, "Choose how to accept the draft");
  if (b.mode === "replayed" && typeof b.expectedText !== "string") throw new HttpError(400, "expectedText must be text");
  await assertChapterUnlocked(env, p.id);
  const { row, text: chapterText } = await readChapter(env, await getChapterRow(env, p.id));
  const draft = await readClaudeDraft(env, row.project_id, row.id);
  if (!draft) throw new HttpError(404, "The AI draft of this chapter is no longer there. It may have been accepted or discarded on another device.");
  if (draft.version !== b.draftVersion) {
    throw new HttpError(409, "An AI client changed this draft while you were reviewing it. Look it over again, then accept it.", {
      code: "draft_changed",
    });
  }

  if (row.version !== b.baseVersion) {
    throw new HttpError(409, "This chapter was saved somewhere else. Open it again, then accept the draft.", {
      version: row.version,
    });
  }
  let content = draft.content;
  let applied = draft.ops.length;
  if (b.mode === "as-drafted") {
    if (draft.base_version !== row.version) throw new HttpError(409, "The chapter changed since this draft began. Look it over again.");
  } else {
    const replay = replayDraft(chapterText, draft.ops);
    if (replay.text !== b.expectedText) {
      throw new HttpError(409, "The chapter changed again while you were reviewing. Look it over again.");
    }
    if (!replay.applied) throw new HttpError(409, "None of the AI edits fit the chapter any more.");
    content = replay.text;
    applied = replay.applied;
  }
  if (new TextEncoder().encode(content).length > MAX_CHAPTER_BYTES) throw new HttpError(413, "Chapter is too large (5 MB limit)");
  const saved = await writeChapter(env, row, content, b.baseVersion, "claude", { draftVersion: draft.version });
  await afterChapterWrite(env, row, content, saved.version);
  // AI words aren't the author's writing, so daily_words is left alone.
  await removeDraft(env, draft);
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(saved.updated_at, row.project_id).run();
  await logClaudeChange(env, {
    project_id: row.project_id, action: "accept_draft", target_kind: "chapter", target_id: row.id,
    chapter_id: row.id, summary: `Accepted the AI draft of “${row.title}”` +
      (applied < draft.ops.length ? ` (${applied} of ${draft.ops.length} edits applied)` : ""),
    detail: "",
  });
  return json({ ...row, ...saved, content });
};

export const discardClaudeDraft: Handler = async (_req, env, p) => {
  const row = await getChapterRow(env, p.id);
  // Discard whatever version is there, removing each version's text with it.
  for (let draft = await draftRow(env, row.id); draft; draft = await draftRow(env, row.id)) {
    await removeDraft(env, draft);
  }
  await logClaudeChange(env, {
    project_id: row.project_id, action: "discard_draft", target_kind: "chapter", target_id: row.id,
    chapter_id: row.id, summary: `Discarded the AI draft of “${row.title}”`, detail: "",
  });
  return json({ ok: true });
};
