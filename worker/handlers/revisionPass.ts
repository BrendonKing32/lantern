import type { BookCheckResult, CheckResult, RevisionPassItem } from "../../shared/types";
import { getChapterRow, requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

type ChapterRow = { id: string; title: string; position: number };
type CheckRow = { id: string; chapter_id: string; result: string; created_at: string };
type BookCheckRow = { id: string; result: string; created_at: string };

function findingItems(
  result: CheckResult | BookCheckResult,
  checkId: string,
  checkType: "chapter" | "book",
  chapterTitle: string,
  createdAt: string,
  done: Set<number>,
): RevisionPassItem[] {
  return result.findings.flatMap((finding, findingIndex) => {
    if (done.has(findingIndex)) return [];
    const chapterId = "chapter_id" in finding ? finding.chapter_id : "";
    return [{
      kind: "finding",
      check_id: checkId,
      check_type: checkType,
      finding_index: findingIndex,
      finding_kind: finding.kind,
      chapter_id: chapterId,
      chapter_title: "chapter_title" in finding ? finding.chapter_title : chapterTitle,
      quote: finding.quote,
      detail: finding.explanation,
      suggestion: finding.suggestion,
      created_at: createdAt,
    }];
  });
}

async function completedFindings(env: Env, projectId: string, checkId: string): Promise<Set<number>> {
  const { results } = await env.DB.prepare(
    "SELECT finding_index FROM revision_check_done WHERE project_id = ? AND check_id = ?",
  ).bind(projectId, checkId).all<{ finding_index: number }>();
  return new Set(results.map((row) => row.finding_index));
}

export async function doneFindingIndexes(env: Env, projectId: string, checkId: string): Promise<number[]> {
  return [...await completedFindings(env, projectId, checkId)].sort((a, b) => a - b);
}

export const lastChapterCheck: Handler = async (_req, env, p) => {
  const chapter = await getChapterRow(env, p.id);
  const row = await env.DB.prepare(
    `SELECT id, result FROM chapter_checks WHERE project_id = ? AND chapter_id = ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).bind(chapter.project_id, chapter.id).first<{ id: string; result: string }>();
  if (!row) return json(null);
  const result = JSON.parse(row.result) as CheckResult;
  return json({ ...result, check_id: row.id, done_findings: await doneFindingIndexes(env, chapter.project_id, row.id) });
};

export const getRevisionPass: Handler = async (_req, env, p, email = "") => {
  if (!email || email === "unknown") throw new HttpError(403, "A verified email is required to manage revision items");
  await requireProject(env, p.id);
  const [{ results: chapters }, { results: notes }, { results: feedback }, { results: answers }, { results: drafts }, { results: chapterChecks }, bookCheck, { results: doneRows }] =
    await Promise.all([
      env.DB.prepare("SELECT id, title, position FROM chapters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position")
        .bind(p.id).all<ChapterRow>(),
      env.DB.prepare(
        `SELECT n.id, n.chapter_id, c.title AS chapter_title, n.quote, n.body, n.author, n.created_at
           FROM margin_notes n JOIN chapters c ON c.id = n.chapter_id
          WHERE n.project_id = ? AND n.resolved_at IS NULL AND n.author != 'reader'
            AND c.deleted_at IS NULL ORDER BY c.position, n.created_at`,
      ).bind(p.id).all<{
        id: string; chapter_id: string; chapter_title: string; quote: string; body: string; author: "writer" | "claude"; created_at: string;
      }>(),
      env.DB.prepare(
        `SELECT * FROM (
           SELECT 'chapter' AS feedback_kind, comments.id, comments.chapter_id, chapters.title AS chapter_title,
                  comments.display_name AS reader_name, comments.body, NULL AS quote, shares.label AS share_label, comments.created_at
             FROM share_comments comments
             JOIN project_shares shares ON shares.id = comments.share_id
             JOIN chapters ON chapters.id = comments.chapter_id
            WHERE shares.project_id = ? AND shares.owner_email = ?
              AND comments.resolved_at IS NULL AND chapters.deleted_at IS NULL
           UNION ALL
           SELECT 'passage', notes.id, notes.chapter_id, chapters.title,
                  notes.reader_name, notes.body, notes.quote, shares.label, notes.created_at
             FROM margin_notes notes
             JOIN project_shares shares ON shares.id = notes.share_id
             JOIN chapters ON chapters.id = notes.chapter_id
            WHERE shares.project_id = ? AND shares.owner_email = ?
              AND notes.resolved_at IS NULL AND chapters.deleted_at IS NULL
         ) ORDER BY created_at`,
      ).bind(p.id, email, p.id, email).all<{
        feedback_kind: "chapter" | "passage"; id: string; chapter_id: string; chapter_title: string;
        reader_name: string; body: string; quote: string | null; share_label: string; created_at: string;
      }>(),
      // Revoked links too, and questions their link no longer shows: this is where those answers can be marked done.
      env.DB.prepare(
        `SELECT q.id AS question_id, answers.answer_key, q.chapter_id, chapters.title AS chapter_title, q.body AS question,
                answers.display_name AS reader_name, answers.body, shares.label AS share_label, answers.created_at, answers.updated_at
           FROM share_answers AS answers
           JOIN share_questions AS q ON q.id = answers.question_id
           JOIN project_shares AS shares ON shares.id = q.share_id
           LEFT JOIN chapters ON chapters.id = q.chapter_id AND chapters.deleted_at IS NULL
          WHERE shares.project_id = ? AND shares.owner_email = ? AND answers.resolved_at IS NULL
            AND (q.chapter_id IS NULL OR chapters.id IS NOT NULL)
          ORDER BY q.position, q.rowid, answers.created_at, answers.rowid`,
      ).bind(p.id, email).all<Omit<Extract<RevisionPassItem, { kind: "answer" }>, "kind">>(),
      env.DB.prepare(
        `SELECT d.chapter_id, c.title AS chapter_title, d.version, d.word_count, d.updated_at
           FROM claude_drafts d JOIN chapters c ON c.id = d.chapter_id
          WHERE d.project_id = ? AND c.deleted_at IS NULL ORDER BY c.position`,
      ).bind(p.id).all<{
        chapter_id: string; chapter_title: string; version: number; word_count: number; updated_at: string;
      }>(),
      env.DB.prepare(
        `SELECT checks.id, checks.chapter_id, checks.result, checks.created_at
           FROM chapter_checks checks JOIN chapters c ON c.id = checks.chapter_id
          WHERE checks.project_id = ? AND c.deleted_at IS NULL
            AND checks.id = (
              SELECT latest.id FROM chapter_checks latest
               WHERE latest.chapter_id = checks.chapter_id
               ORDER BY latest.created_at DESC, latest.rowid DESC LIMIT 1
            )
          ORDER BY c.position`,
      ).bind(p.id).all<CheckRow>(),
      env.DB.prepare("SELECT id, result, created_at FROM book_checks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .bind(p.id).first<BookCheckRow>(),
      env.DB.prepare("SELECT check_id, finding_index FROM revision_check_done WHERE project_id = ?")
        .bind(p.id).all<{ check_id: string; finding_index: number }>(),
    ]);
  const doneByCheck = new Map<string, Set<number>>();
  for (const row of doneRows) {
    const done = doneByCheck.get(row.check_id) ?? new Set<number>();
    done.add(row.finding_index);
    doneByCheck.set(row.check_id, done);
  }

  const items: RevisionPassItem[] = [
    ...notes.map((note) => ({ kind: "note" as const, ...note })),
    ...feedback.map((item) => ({ kind: "feedback" as const, ...item })),
    ...answers.map((answer) => ({ kind: "answer" as const, ...answer })),
    ...drafts.map((draft) => ({
      kind: "draft" as const,
      ...draft,
      id: draft.chapter_id,
      created_at: draft.updated_at,
    })),
  ];

  for (const check of chapterChecks) {
    const result = JSON.parse(check.result) as CheckResult;
    items.push(...findingItems(
      result, check.id, "chapter", chapters.find((chapter) => chapter.id === check.chapter_id)?.title ?? "",
      check.created_at, doneByCheck.get(check.id) ?? new Set(),
    ).map((item) => ({ ...item, chapter_id: check.chapter_id })));
  }
  if (bookCheck) {
    const result = JSON.parse(bookCheck.result) as BookCheckResult;
    const liveChapters = new Set(chapters.map((chapter) => chapter.id));
    items.push(...findingItems(result, bookCheck.id, "book", "", bookCheck.created_at, doneByCheck.get(bookCheck.id) ?? new Set())
      .filter((item) => item.chapter_id !== null && liveChapters.has(item.chapter_id)));
  }

  const order = new Map(chapters.map((chapter, index) => [chapter.id, index]));
  // The end of the book has no chapter, so it comes after the last one.
  const place = (item: RevisionPassItem) => order.get(item.chapter_id ?? "") ?? Number.MAX_SAFE_INTEGER;
  const date = (item: RevisionPassItem) => item.kind === "answer" ? item.updated_at : item.created_at;
  items.sort((a, b) => place(a) - place(b) || date(b).localeCompare(date(a)));
  return json({ items });
};

export const updateRevisionFinding: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<{ finding_index?: unknown; done?: unknown }>(req);
  if (!Number.isInteger(input.finding_index) || (input.finding_index as number) < 0) {
    throw new HttpError(400, "finding_index must be a non-negative whole number");
  }
  if (typeof input.done !== "boolean") throw new HttpError(400, "done must be true or false");
  const index = input.finding_index as number;
  const run = await env.DB.prepare(
    `SELECT result FROM chapter_checks WHERE id = ? AND project_id = ?
     UNION ALL SELECT result FROM book_checks WHERE id = ? AND project_id = ? LIMIT 1`,
  ).bind(p.checkId, p.id, p.checkId, p.id).first<{ result: string }>();
  if (!run) throw new HttpError(404, "Check result not found");
  const result = JSON.parse(run.result) as CheckResult | BookCheckResult;
  if (index >= result.findings.length) throw new HttpError(404, "Finding not found");
  if (input.done) {
    await env.DB.prepare(
      `INSERT INTO revision_check_done (project_id, check_id, finding_index, done_at)
       VALUES (?, ?, ?, ?) ON CONFLICT (project_id, check_id, finding_index) DO UPDATE SET done_at = excluded.done_at`,
    ).bind(p.id, p.checkId, index, now()).run();
  } else {
    await env.DB.prepare(
      "DELETE FROM revision_check_done WHERE project_id = ? AND check_id = ? AND finding_index = ?",
    ).bind(p.id, p.checkId, index).run();
  }
  return json({ ok: true });
};
