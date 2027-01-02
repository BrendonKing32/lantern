import { z } from "zod";
import { checkBackupReferences, MAX_RESTORE_BYTES, otherSnapshotIds, restoreBackupSchema, RESTORE_SIZE_ERROR } from "../../shared/restore";
import { countWords } from "../../shared/wordcount";
import { attachmentKey, chapterKey, letterKey, letterSnapshotKey, MARKDOWN, MAX_CHAPTER_BYTES } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, type Handler } from "../http";
import { fileType, MAX_TOTAL_BYTES } from "./attachments";

const requestSchema = z.strictObject({
  importId: z.uuid().toLowerCase(),
  title: z.string().trim().min(1).max(200),
  backup: restoreBackupSchema,
});
const FAILED = "The restore didn't finish, so no novel was added. Keep the ZIP and try again.";
type Result = { projectId: string; firstChapterId: string; chapters: number; words: number };

async function receipt(env: Env, id: string, hash: string): Promise<Result | null> {
  const found = await env.DB.prepare("SELECT project_id, first_chapter_id, chapters, words, input_hash FROM imports WHERE id = ?")
    .bind(id).first<{ project_id: string; first_chapter_id: string; chapters: number; words: number; input_hash: string }>();
  if (!found) return null;
  if (found.input_hash !== hash) throw new HttpError(409, "This restore was already used for a different novel. Start the import again.");
  return { projectId: found.project_id, firstChapterId: found.first_chapter_id, chapters: found.chapters, words: found.words };
}

/** R2 first, then one D1 transaction: the novel is never visible in parts. */
export const restoreNovel: Handler = async (req, env) => {
  let raw: unknown;
  try {
    raw = await body(req, MAX_RESTORE_BYTES);
  } catch (e) {
    if (e instanceof HttpError && e.status === 413) throw new HttpError(413, RESTORE_SIZE_ERROR);
    throw e;
  }
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.code === "too_big")) {
      throw new HttpError(413, "This backup exceeds Lantern's restore limits (500 chapters, 5 MB per chapter, 20 MB manuscript text or 24 MB including attachments). Keep the ZIP and use the nightly backup restore.");
    }
    throw new HttpError(400, "This backup has invalid or unsupported data. Keep the ZIP and download a fresh copy.");
  }
  const { importId, title, backup: b } = parsed.data;
  try { checkBackupReferences(b); } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "The backup has invalid references.");
  }
  let textBytes = 0;
  for (const chapter of b.chapters) {
    const bytes = new TextEncoder().encode(chapter.content).length;
    textBytes += bytes;
    if (bytes > MAX_CHAPTER_BYTES) throw new HttpError(413, "A chapter in this backup is larger than 5 MB. Keep the ZIP and use the nightly backup restore.");
  }
  if (textBytes > 20 * 1024 * 1024) throw new HttpError(413, "This backup has more than 20 MB of manuscript text. Keep the ZIP and use the nightly backup restore.");
  for (const row of [...b.chapters, ...b.letters, ...b.letter_snapshots]) {
    if (row.text_missing || (row.content_length !== undefined && row.content.length !== row.content_length)) {
      throw new HttpError(400, "Text is missing from this backup. Keep the ZIP and recover it from History or the nightly backup.");
    }
    if (b.format_version === 2 && row.content_length === undefined) throw new HttpError(400, "This backup is missing its original text lengths. Download it again.");
  }
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parsed.data)));
  const hash = [...new Uint8Array(hashBytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
  const prior = await receipt(env, importId, hash);
  if (prior) return json(prior);

  const binaries = b.attachments.map((a) => {
    let value: string;
    try { value = atob(a.data); } catch { throw new HttpError(400, `The attachment "${a.name}" couldn't be read. Download the ZIP again.`); }
    const data = Uint8Array.from(value, (c) => c.charCodeAt(0));
    if (data.length !== a.bytes || fileType(data.subarray(0, 16)) !== a.content_type) {
      throw new HttpError(400, `The attachment "${a.name}" doesn't match its backup data. Download the ZIP again.`);
    }
    return data;
  });
  const used = async () => (await env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM attachments").first<{ n: number }>())?.n ?? 0;
  const addedBytes = b.attachments.reduce((n, a) => n + a.bytes, 0);
  if (await used() + addedBytes > MAX_TOTAL_BYTES) throw new HttpError(413, "The restored attachments would exceed 1 GB. Remove some attachments from the shelf and try again.");

  // Each attempt owns its keys. A losing concurrent retry can safely clean up its own writes.
  const projectId = newId();
  const ids = new Map<string, string>();
  const mapped = (table: string, old: string): string => {
    const key = `${table}:${old}`;
    if (!ids.has(key)) ids.set(key, newId());
    return ids.get(key)!;
  };
  const ref = (table: string, old: string | null | undefined) => old == null ? null : mapped(table, old);
  const statements: D1PreparedStatement[] = [];
  type Value = string | number | null;
  const insert = (table: string, values: Record<string, Value>) => {
    const columns = Object.keys(values);
    statements.push(env.DB.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...Object.values(values)));
  };
  const { id: _project, ...project } = b.project;
  insert("projects", { ...project, id: projectId, title });
  const owned = (table: string, row: { id: string }) => ({ id: mapped(table, row.id), project_id: projectId });
  for (const a of b.acts) insert("acts", { ...a, ...owned("acts", a) });
  const writes: { key: string; value: string | Uint8Array; contentType: string; version?: number }[] = [];
  let words = 0;
  for (const c of b.chapters) {
    const { file: _file, content, content_length: _length, text_missing: _missing, ...meta } = c;
    const row = { ...meta, ...owned("chapters", c), act_id: ref("acts", c.act_id), version: 0, scenes_version: 0, word_count: countWords(content) };
    words += row.word_count;
    insert("chapters", row);
    writes.push({ key: chapterKey(projectId, row.id), value: content, contentType: MARKDOWN.httpMetadata.contentType, version: 0 });
  }
  for (const e of b.story_guide) insert("bible_entries", { ...e, ...owned("bible_entries", e), aliases: JSON.stringify(e.aliases) });
  const chapterIds = new Set(b.chapters.map((c) => c.id));
  const chapterInZip = (id: string | null) => id !== null && chapterIds.has(id) ? mapped("chapters", id) : null;
  for (const r of b.relationships) {
    insert("entry_relationships", {
      ...r, ...owned("entry_relationships", r), from_id: mapped("bible_entries", r.from_id), to_entry_id: mapped("bible_entries", r.to_entry_id),
      from_chapter_id: chapterInZip(r.from_chapter_id), until_chapter_id: chapterInZip(r.until_chapter_id),
    });
  }
  for (const s of b.scenes) insert("scenes", { ...s, ...owned("scenes", s), chapter_id: ref("chapters", s.chapter_id) });
  /** Put an item on its cards: `into` names the table and its columns, for the scene, the item and its value. */
  const onCards = (into: string, itemId: string, cards: [sceneId: string, value: Value][]) => {
    if (!cards.length) return;
    statements.push(env.DB.prepare(`INSERT INTO ${into}
      SELECT json_extract(value, '$[0]'), ?, json_extract(value, '$[1]') FROM json_each(?)`)
      .bind(itemId, JSON.stringify(cards.map(([sceneId, value]) => [mapped("scenes", sceneId), value]))));
  };
  for (const { scenes: tagged, ...t } of b.threads) {
    insert("plot_threads", { ...t, ...owned("plot_threads", t) });
    onCards("scene_threads (scene_id, thread_id, resolves)", mapped("plot_threads", t.id), tagged.map((s) => [s.scene_id, s.resolves]));
  }
  for (const { scenes: marked, ...t } of b.payoffs) {
    insert("payoffs", { ...t, ...owned("payoffs", t) });
    onCards("scene_payoffs (scene_id, payoff_id, role)", mapped("payoffs", t.id), marked.map((s) => [s.scene_id, s.role]));
  }
  for (const t of b.tasks) insert("project_tasks", { ...t, ...owned("project_tasks", t), chapter_id: ref("chapters", t.chapter_id), scene_id: ref("scenes", t.scene_id) });
  for (const n of b.margin_notes) insert("margin_notes", { ...n, ...owned("margin_notes", n), chapter_id: mapped("chapters", n.chapter_id) });
  for (const c of b.cuts) insert("cuts", { ...c, ...owned("cuts", c), chapter_id: ref("chapters", c.chapter_id), word_count: countWords(c.body) });
  if (b.next_note) insert("next_notes", { ...b.next_note, project_id: projectId, chapter_id: ref("chapters", b.next_note.chapter_id) });
  for (const c of b.spelling_choices) insert("spelling_choices", { ...c, project_id: projectId });
  const liveLetters = new Set(b.letters.map((l) => l.id));
  for (const l of b.letters) {
    const { file: _file, content, content_length: _length, text_missing: _missing, ...meta } = l;
    insert("letters", { ...meta, ...owned("letters", l), word_count: countWords(content), version: 0 });
    writes.push({ key: letterKey(projectId, mapped("letters", l.id)), value: content, contentType: MARKDOWN.httpMetadata.contentType });
  }
  for (const s of b.letter_snapshots) {
    if (!liveLetters.has(s.letter_id)) {
      liveLetters.add(s.letter_id);
      insert("letters", {
        id: mapped("letters", s.letter_id), project_id: projectId, kind: s.kind, name: s.name,
        position: 0, created_at: s.created_at, updated_at: s.created_at, deleted_at: s.created_at,
      });
    }
    insert("letter_snapshots", {
      id: mapped("letter_snapshots", s.id), letter_id: mapped("letters", s.letter_id), version: s.version,
      word_count: countWords(s.content), reason: "sent", created_at: s.created_at,
    });
    writes.push({ key: letterSnapshotKey(projectId, mapped("letters", s.letter_id), mapped("letter_snapshots", s.id)), value: s.content, contentType: MARKDOWN.httpMetadata.contentType });
  }
  for (const [i, a] of b.attachments.entries()) {
    const { file: _file, data: _data, ...meta } = a;
    insert("attachments", { ...meta, ...owned("attachments", a), entry_id: ref("bible_entries", a.entry_id), scene_id: ref("scenes", a.scene_id) });
    writes.push({ key: attachmentKey(projectId, mapped("attachments", a.id)), value: binaries[i], contentType: a.content_type });
  }
  // A fresh row at version 1, as a first save from Export would make.
  if (b.publication) {
    insert("publications", { ...b.publication, project_id: projectId, cover_id: ref("attachments", b.publication.cover_id), version: 1 });
  }
  if (b.style_sheet) {
    // An id that isn't one of this novel's entries is a series entry's. The series guide isn't in
    // the ZIP, so it stays as it is: if the copy joins that series, the name is still left out.
    const own = new Set(b.story_guide.map((e) => e.id));
    const entry = (old: string) => (own.has(old) ? mapped("bible_entries", old) : old);
    insert("style_sheets", {
      project_id: projectId, rules: b.style_sheet.rules, version: 1, updated_at: new Date().toISOString(),
      hidden: JSON.stringify(b.style_sheet.hidden.map((h) => (typeof h === "string" ? entry(h) : { ...h, id: entry(h.id) }))),
    });
  }
  for (const r of b.recipients) insert("recipients", { ...r, ...owned("recipients", r) });
  const submissionIds = new Set(b.submissions.map((s) => s.id));
  for (const s of b.submissions) {
    const { replies: _replies, ...meta } = s;
    insert("submissions", {
      ...meta, ...owned("submissions", s), recipient_id: mapped("recipients", s.recipient_id), follows_id: null,
      milestone_id: null, query_snapshot_id: ref("letter_snapshots", s.query_snapshot_id),
      synopsis_snapshot_id: ref("letter_snapshots", s.synopsis_snapshot_id),
      other_snapshot_ids: JSON.stringify(otherSnapshotIds(s.other_snapshot_ids).map((id) => mapped("letter_snapshots", id))),
    });
  }
  for (const s of b.submissions) {
    if (s.follows_id && submissionIds.has(s.follows_id)) statements.push(env.DB.prepare("UPDATE submissions SET follows_id = ? WHERE id = ?")
      .bind(mapped("submissions", s.follows_id), mapped("submissions", s.id)));
    for (const r of s.replies) insert("submission_replies", { ...r, id: mapped("submission_replies", r.id), submission_id: mapped("submissions", s.id) });
  }
  const result: Result = { projectId, firstChapterId: b.chapters.length ? mapped("chapters", b.chapters[0].id) : "", chapters: b.chapters.length, words };
  // The NOT NULL constraint rolls the entire batch back if a concurrent upload filled the quota.
  statements.push(env.DB.prepare(`INSERT INTO imports (id, project_id, input_hash, chapters, words, first_chapter_id, created_at)
    VALUES (?, ?, ?, ?, CASE WHEN (SELECT COALESCE(SUM(bytes), 0) FROM attachments) <= ? THEN ? ELSE NULL END, ?, ?)`)
    .bind(importId, projectId, hash, result.chapters, MAX_TOTAL_BYTES, words, result.firstChapterId, new Date().toISOString()));
  try {
    for (const w of writes) await env.BUCKET.put(w.key, w.value, {
      httpMetadata: { contentType: w.contentType },
      ...(w.version === undefined ? {} : { customMetadata: { version: String(w.version) } }),
    });
    await env.DB.batch(statements);
  } catch (e) {
    console.error("novel restore failed", e);
    // Never delete keys if the commit outcome cannot be read; they may belong to a landed novel.
    let landed: Result | null;
    try { landed = await receipt(env, importId, hash); } catch (readError) {
      if (readError instanceof HttpError && readError.status === 409) {
        const cleanup = await Promise.allSettled(writes.map((w) => env.BUCKET.delete(w.key)));
        if (cleanup.some((r) => r.status === "rejected")) console.error("novel restore object cleanup incomplete", { projectId });
        throw readError;
      }
      console.error("novel restore receipt unavailable", readError);
      throw new HttpError(503, "The restore couldn't be confirmed. Keep the ZIP and retry this same restore before starting another.");
    }
    if (landed?.projectId === projectId) return json(landed);
    const cleanup = await Promise.allSettled(writes.map((w) => env.BUCKET.delete(w.key)));
    if (cleanup.some((r) => r.status === "rejected")) console.error("novel restore object cleanup incomplete", { projectId });
    if (landed) return json(landed);
    throw new HttpError(500, FAILED);
  }
  return json(result, 201);
};
