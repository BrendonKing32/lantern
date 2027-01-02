import { countWords } from "../../shared/wordcount";
import { chapterKey, chapterPut, lastActId, MAX_CHAPTER_BYTES, requireProject } from "../db";
import { derivedId, sha256, UUID } from "../derivedIds";
import type { Env } from "../env";
import { body, cleanTitle, HttpError, json, newId, now, type Handler } from "../http";

export const MAX_IMPORT_CHAPTERS = 500;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_IMPORT_REQUEST_BYTES = 64 * 1024 * 1024;

const TOO_LARGE = "This manuscript is larger than Lantern can import at once (20 MB of text or 500 chapters). " +
  "Split it into two files and import each into the same novel.";

interface ImportNote { chapter: number; quote: string; prefix: string; suffix: string; body: string }

interface ImportBody {
  importId: string;
  projectId: string | null;
  title: string;
  acts: { title: string; chapters: { title: string; content: string }[] }[];
  /** Word comments as margin notes, by chapter index across acts. */
  notes: ImportNote[];
}

export const MAX_IMPORT_NOTES = 5000;

function text(value: unknown, min: number, max: number): string | null {
  return typeof value === "string" && value.length >= min && value.length <= max ? value : null;
}

function parseNotes(value: unknown, chapters: number): ImportNote[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_IMPORT_NOTES) throw new HttpError(400, `Import at most ${MAX_IMPORT_NOTES} comments at once.`);
  return value.map((raw) => {
    const n = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const chapter = typeof n.chapter === "number" && Number.isInteger(n.chapter) && n.chapter >= 0 && n.chapter < chapters ? n.chapter : null;
    const quote = text(n.quote, 1, 2000);
    const prefix = text(n.prefix, 0, 32);
    const suffix = text(n.suffix, 0, 32);
    const body = text(n.body, 1, 4000);
    if (chapter === null || quote === null || prefix === null || suffix === null || body === null) {
      throw new HttpError(400, "A comment couldn't be matched to its chapter. Start the import again.");
    }
    return { chapter, quote, prefix, suffix, body };
  });
}

interface ImportResult {
  projectId: string;
  firstChapterId: string;
  chapters: number;
  words: number;
}

function parse(input: unknown): ImportBody {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof b.importId !== "string" || !UUID.test(b.importId)) throw new HttpError(400, "importId must be a UUID");
  if (b.projectId !== undefined && b.projectId !== null && typeof b.projectId !== "string") throw new HttpError(400, "projectId must be text");
  if (!Array.isArray(b.acts)) throw new HttpError(400, "Choose at least one chapter to import.");
  let chapters = 0;
  let bytes = 0;
  const acts = b.acts.map((rawAct) => {
    const act = (rawAct && typeof rawAct === "object" ? rawAct : {}) as Record<string, unknown>;
    if (!Array.isArray(act.chapters)) throw new HttpError(400, "Each act needs a list of chapters");
    return {
      title: typeof act.title === "string" ? act.title.trim().slice(0, 200) : "",
      chapters: act.chapters.map((rawChapter) => {
        const chapter = (rawChapter && typeof rawChapter === "object" ? rawChapter : {}) as Record<string, unknown>;
        if (typeof chapter.content !== "string") throw new HttpError(400, "Each chapter needs its text");
        const size = new TextEncoder().encode(chapter.content).length;
        if (size > MAX_CHAPTER_BYTES) throw new HttpError(413, TOO_LARGE);
        chapters++;
        bytes += size;
        return { title: cleanTitle(chapter.title, "Untitled chapter"), content: chapter.content };
      }),
    };
  });
  if (chapters > MAX_IMPORT_CHAPTERS || bytes > MAX_IMPORT_BYTES) throw new HttpError(413, TOO_LARGE);
  if (!chapters) throw new HttpError(400, "Choose at least one chapter to import.");
  return {
    importId: b.importId.toLowerCase(), projectId: (b.projectId as string | null | undefined) ?? null,
    title: cleanTitle(b.title, "Untitled novel"), acts, notes: parseNotes(b.notes, chapters),
  };
}

async function earlier(env: Env, importId: string, hash: string): Promise<ImportResult | null> {
  const row = await env.DB.prepare(
    "SELECT project_id, input_hash, chapters, words, first_chapter_id FROM imports WHERE id = ?",
  ).bind(importId).first<{ project_id: string; input_hash: string; chapters: number; words: number; first_chapter_id: string }>();
  if (!row) return null;
  if (row.input_hash !== hash) throw new HttpError(409, "This import has already been used for different chapters. Start the import again.");
  return { projectId: row.project_id, firstChapterId: row.first_chapter_id, chapters: row.chapters, words: row.words };
}

/**
 * Import a manuscript into a new novel, or after the last chapter of an existing one. Text goes
 * to R2 first, then one D1 batch creates everything, so an import lands whole or not at all, and a
 * retry returns the first result. Chapter ids are new for each request: no two requests share an R2
 * key, so a repeated or failed one can't overwrite or remove the text of a chapter that another
 * made and the author has written in. Imported words are not writing: no daily words, writing
 * activity or History.
 */
export const importManuscript: Handler = async (req, env) => {
  const raw = await body<unknown>(req, MAX_IMPORT_REQUEST_BYTES);
  const input = parse(raw);
  const hash = await sha256(JSON.stringify(input));
  const done = await earlier(env, input.importId, hash);
  if (done) return json(done);

  const ts = now();
  const projectId = input.projectId ?? await derivedId(input.importId, "project");
  const statements: D1PreparedStatement[] = [];
  let position = 0;
  let actPosition = 0;
  let fallbackAct: string | null = null;
  if (input.projectId) {
    await requireProject(env, input.projectId);
    const max = await env.DB.prepare(
      "SELECT COALESCE(MAX(position), -1) AS m FROM chapters WHERE project_id = ? AND deleted_at IS NULL",
    ).bind(projectId).first<{ m: number }>();
    position = (max?.m ?? -1) + 1;
    const acts = await env.DB.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM acts WHERE project_id = ?")
      .bind(projectId).first<{ m: number }>();
    actPosition = (acts?.m ?? -1) + 1;
    fallbackAct = await lastActId(env, projectId);
    statements.push(env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, projectId));
  } else {
    statements.push(env.DB.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .bind(projectId, input.title, ts, ts));
  }

  const written: { project_id: string; id: string }[] = [];
  let words = 0;
  let actId = fallbackAct;
  let firstChapterId = "";
  for (const [a, act] of input.acts.entries()) {
    if (act.title) {
      actId = await derivedId(input.importId, `act:${a}`);
      statements.push(env.DB.prepare(
        "INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(actId, projectId, act.title, actPosition++, ts, ts));
    }
    for (const chapter of act.chapters) {
      const id = newId();
      firstChapterId ||= id;
      const count = countWords(chapter.content);
      words += count;
      written.push({ project_id: projectId, id });
      statements.push(env.DB.prepare(
        `INSERT INTO chapters (id, project_id, title, position, act_id, word_count, version, created_at, updated_at, scenes_version)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0)`,
      ).bind(id, projectId, chapter.title, position++, actId, count, ts, ts));
    }
  }
  // Word comments become the writer's margin notes on their passages, in the same batch.
  for (const [i, note] of input.notes.entries()) {
    statements.push(env.DB.prepare(
      `INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'writer', ?, ?)`,
    ).bind(await derivedId(input.importId, `note:${i}`), projectId, written[note.chapter].id, note.quote, note.prefix, note.suffix, note.body, ts, ts));
  }
  const result: ImportResult = { projectId, firstChapterId, chapters: written.length, words };
  statements.push(env.DB.prepare(
    "INSERT INTO imports (id, project_id, input_hash, chapters, words, first_chapter_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(input.importId, projectId, hash, result.chapters, words, firstChapterId, ts));

  // Text first: nothing refers to it until the batch lands.
  const chapters = input.acts.flatMap((act) => act.chapters);
  try {
    for (let i = 0; i < written.length; i += 10) {
      // Every write settles before any cleanup, so none can land after it.
      const puts = await Promise.allSettled(written.slice(i, i + 10).map((row, j) => chapterPut(env, row, chapters[i + j].content, 0)));
      const failed = puts.find((put) => put.status === "rejected");
      if (failed) throw failed.reason;
    }
    await env.DB.batch(statements);
  } catch (e) {
    console.error("import failed", e);
    // The batch may have landed though its answer was lost; then these texts are the chapters'.
    // If D1 can't say, leave them: unused text does no harm, and a retry finds the import.
    let ours: unknown;
    try {
      ours = await env.DB.prepare("SELECT 1 AS n FROM chapters WHERE id = ?").bind(firstChapterId).first();
    } catch {
      throw new HttpError(503, "Lantern couldn't tell whether the import finished. Try again; it won't import twice.");
    }
    // One call, as R2 takes up to 1,000 keys at a time and a Worker may make only so many calls.
    if (!ours) {
      await env.BUCKET.delete(written.map((row) => chapterKey(row.project_id, row.id)))
        .catch((error) => console.error("removing an unfinished import's text failed", error));
    }
    // The same import sent twice at once: the other one landed.
    const landed = await earlier(env, input.importId, hash);
    if (landed) return json(landed);
    throw new HttpError(500, "The import didn't finish, so nothing was added. Try again.");
  }
  return json(result, 201);
};
