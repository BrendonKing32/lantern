import type { ShareAnswer, ShareQuestion } from "../../shared/types";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import {
  feedbackInLastHour, feedbackSince, findActiveShare, linkHasChapter, MAX_FEEDBACK_PER_HOUR, ownedShare, ownerError, readerName,
  tooMuchFeedback, verified,
} from "./sharing";

// Questions a review link asks its readers (docs/design/reader-questions.md). Nothing here may log
// a question, an answer, a name or an answer key, or join an answer to reading progress.

const MAX_QUESTIONS = 20;
const MAX_QUESTION_LENGTH = 300;
const MAX_ANSWER_LENGTH = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const revoked = () => new HttpError(409, "This link has been revoked, so its questions can't change. Create a new link to ask more.");
const wrongChapter = () => new HttpError(400, "Choose a chapter this link shows, or the end of the book.");
const questionNotFound = () => new HttpError(404, "Question not found");
const answerNotFound = () => new HttpError(404, "Answer not found");
const answerChanged = () => new HttpError(409, "The reader has changed this answer since you opened it. Read the new words, then try again.", { code: "changed" });

/** SQL: the link `share` still works and its novel isn't deleted. */
const linkOpen = (share: string) => `${share}.revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM projects WHERE id = ${share}.project_id AND deleted_at IS NULL)`;

function questionText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > MAX_QUESTION_LENGTH) throw new HttpError(400, "Write a question of 300 characters or fewer.");
  return text;
}

/** A reader's answer key. It tells readers apart, so it is only ever sent in a request's body: addresses are logged. */
function answerKey(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new HttpError(400, "key must be a UUID");
  return value.toLowerCase();
}

function questionPlace(value: unknown): string | null {
  if (value !== null && (typeof value !== "string" || !value)) throw wrongChapter();
  return value;
}

/**
 * A link's questions with their answers, in reading order: by chapter, then the end of the book,
 * then any whose chapter the link doesn't show. Or just the one named.
 */
async function readQuestions(env: Env, shareId: string, questionId: string | null = null): Promise<ShareQuestion[]> {
  const [questions, answers] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT q.id, q.chapter_id, COALESCE(copies.title, chapters.title) AS chapter_title,
              q.chapter_id IS NULL OR ${linkHasChapter("shares", "q.chapter_id")} AS asked, q.body, q.created_at
         FROM share_questions AS q
         JOIN project_shares AS shares ON shares.id = q.share_id
         LEFT JOIN chapters ON chapters.id = q.chapter_id
         LEFT JOIN milestone_chapters AS copies ON copies.milestone_id = shares.milestone_id AND copies.chapter_id = q.chapter_id
        WHERE q.share_id = ?1 AND (?2 IS NULL OR q.id = ?2)
        ORDER BY asked DESC, q.chapter_id IS NULL, COALESCE(copies.position, chapters.position), q.position, q.rowid`,
    ).bind(shareId, questionId),
    env.DB.prepare(
      `SELECT question_id, answer_key, display_name, body, resolved_at, created_at, updated_at FROM share_answers
        WHERE question_id IN (SELECT id FROM share_questions WHERE share_id = ?1 AND (?2 IS NULL OR id = ?2))
        ORDER BY created_at, rowid`,
    ).bind(shareId, questionId),
  ]);
  const byQuestion = new Map<unknown, ShareAnswer[]>();
  for (const { question_id: id, ...answer } of answers.results) {
    byQuestion.set(id, [...byQuestion.get(id) ?? [], answer as unknown as ShareAnswer]);
  }
  return questions.results.map((row) => ({
    ...row as unknown as ShareQuestion, asked: row.asked === 1, answers: byQuestion.get(row.id) ?? [],
  }));
}

async function readQuestion(env: Env, shareId: string, id: string): Promise<ShareQuestion> {
  const [question] = await readQuestions(env, shareId, id);
  if (!question) throw questionNotFound();
  return question;
}

/** The link a question belongs to, checked as `ownedShare` checks a link. */
async function ownedQuestion(env: Env, id: string, email: string): Promise<{ share_id: string }> {
  verified(email);
  const question = await env.DB.prepare(
    `SELECT q.share_id, shares.owner_email FROM share_questions AS q JOIN project_shares AS shares ON shares.id = q.share_id
      WHERE q.id = ? AND shares.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  ).bind(id).first<{ share_id: string; owner_email: string }>();
  if (!question) throw questionNotFound();
  if (question.owner_email !== email) throw new HttpError(403, ownerError);
  return question;
}

/** What a link allows now, to say why a guarded write did nothing. */
async function linkState(env: Env, shareId: string, chapterId: string | null) {
  const state = await env.DB.prepare(
    `SELECT ${linkOpen("shares")} AS open, ?2 IS NULL OR ${linkHasChapter("shares", "?2")} AS has_chapter
       FROM project_shares AS shares WHERE id = ?1`,
  ).bind(shareId, chapterId).first<{ open: number; has_chapter: number }>();
  return { open: state?.open === 1, hasChapter: state?.has_chapter === 1 };
}

export const listQuestions: Handler = async (_req, env, p, email = "") => {
  const share = await ownedShare(env, p.id, email);
  return json(await readQuestions(env, share.id));
};

export const createQuestion: Handler = async (req, env, p, email = "") => {
  const share = await ownedShare(env, p.id, email);
  const input = await body<{ chapterId?: unknown; body?: unknown }>(req);
  const text = questionText(input.body);
  const chapterId = questionPlace(input.chapterId);
  const id = newId();
  // The limit, the link and the chapter are part of the insert so concurrent requests cannot bypass them.
  const result = await env.DB.prepare(
    `INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at)
     SELECT ?1, shares.id, ?3, ?4, (SELECT COALESCE(MAX(position), -1) + 1 FROM share_questions WHERE share_id = ?2), ?5
       FROM project_shares AS shares
      WHERE shares.id = ?2 AND ${linkOpen("shares")} AND (?3 IS NULL OR ${linkHasChapter("shares", "?3")})
        AND (SELECT COUNT(*) FROM share_questions WHERE share_id = ?2) < ${MAX_QUESTIONS}`,
  ).bind(id, share.id, chapterId, text, now()).run();
  if (!result.meta.changes) {
    const state = await linkState(env, share.id, chapterId);
    if (!state.open) throw revoked();
    if (!state.hasChapter) throw wrongChapter();
    throw new HttpError(409, "A link can ask 20 questions. Remove one before adding another.");
  }
  return json(await readQuestion(env, share.id, id), 201);
};

// A question already asked in the same words at the same place. The same words after another chapter
// are a different question ("Did this chapter drag?").
const ALREADY_THERE = `EXISTS (SELECT 1 FROM share_questions AS mine
  WHERE mine.share_id = ?1 AND mine.body = q.body AND mine.chapter_id IS q.chapter_id)`;

/** Adds another link's questions to this one, all or none. Answers with every question this link now has. */
export const copyQuestions: Handler = async (req, env, p, email = "") => {
  const share = await ownedShare(env, p.id, email);
  const input = await body<{ fromShareId?: unknown }>(req);
  if (typeof input.fromShareId !== "string" || !input.fromShareId) throw new HttpError(400, "Choose a link to copy questions from.");
  const from = await ownedShare(env, input.fromShareId, email);
  if (from.project_id !== share.project_id) throw new HttpError(404, "Review link not found");
  const { results } = await env.DB.prepare("SELECT id FROM share_questions WHERE share_id = ?").bind(from.id).all<{ id: string }>();
  const ids = JSON.stringify(Object.fromEntries(results.map((row) => [row.id, newId()])));
  // The words and places are read by the insert itself, so a chapter joined meanwhile isn't copied from before it.
  const result = await env.DB.prepare(
    `INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at)
     WITH fresh AS (
       SELECT ids.value AS id, q.chapter_id, q.body, ROW_NUMBER() OVER (ORDER BY q.position, q.rowid) AS n
         FROM share_questions AS q JOIN json_each(?3) AS ids ON ids.key = q.id
        WHERE q.share_id = ?2 AND NOT ${ALREADY_THERE})
     SELECT fresh.id, shares.id, fresh.chapter_id, fresh.body,
            (SELECT COALESCE(MAX(position), -1) FROM share_questions WHERE share_id = ?1) + fresh.n, ?4
       FROM fresh JOIN project_shares AS shares ON shares.id = ?1
      WHERE ${linkOpen("shares")}
        AND (SELECT COUNT(*) FROM share_questions WHERE share_id = ?1) + (SELECT COUNT(*) FROM fresh) <= ${MAX_QUESTIONS}`,
  ).bind(share.id, from.id, ids, now()).run();
  if (!result.meta.changes) {
    if (!(await linkState(env, share.id, null)).open) throw revoked();
    const left = await env.DB.prepare(`SELECT 1 AS n FROM share_questions AS q WHERE q.share_id = ?2 AND NOT ${ALREADY_THERE} LIMIT 1`)
      .bind(share.id, from.id).first();
    if (left) throw new HttpError(409, "That would be more than 20 questions, so none were copied. Remove some and try again.");
  }
  return json(await readQuestions(env, share.id));
};

export const updateQuestion: Handler = async (req, env, p, email = "") => {
  const { share_id: shareId } = await ownedQuestion(env, p.id, email);
  const input = await body<{ body?: unknown; chapterId?: unknown }>(req);
  const text = input.body === undefined ? null : questionText(input.body);
  const moving = input.chapterId !== undefined;
  const chapterId = moving ? questionPlace(input.chapterId) : null;
  // Whether it has been answered is checked by the update, so an answer arriving now can't be to other words.
  const result = await env.DB.prepare(
    `UPDATE share_questions SET body = COALESCE(?2, body),
        position = CASE WHEN ?3 = 1 AND chapter_id IS NOT ?4
          THEN (SELECT MAX(q.position) + 1 FROM share_questions AS q WHERE q.share_id = share_questions.share_id) ELSE position END,
        chapter_id = CASE WHEN ?3 = 1 THEN ?4 ELSE chapter_id END
      WHERE id = ?1
        AND (?2 IS NULL OR body = ?2 OR NOT EXISTS (SELECT 1 FROM share_answers WHERE question_id = share_questions.id))
        AND EXISTS (SELECT 1 FROM project_shares AS shares WHERE shares.id = share_questions.share_id AND ${linkOpen("shares")}
          AND (?3 = 0 OR ?4 IS NULL OR share_questions.chapter_id IS ?4 OR ${linkHasChapter("shares", "?4")}))`,
  ).bind(p.id, text, Number(moving), chapterId).run();
  const question = await readQuestion(env, shareId, p.id);
  if (!result.meta.changes) {
    const state = await linkState(env, shareId, chapterId);
    if (!state.open) throw revoked();
    if (!state.hasChapter) throw wrongChapter();
    throw new HttpError(409, "This question has been answered, so its words can't change. Move it, or remove it with its answers.",
      { code: "answered" });
  }
  return json(question);
};

export const deleteQuestion: Handler = async (_req, env, p, email = "") => {
  await ownedQuestion(env, p.id, email);
  await env.DB.prepare("DELETE FROM share_questions WHERE id = ?").bind(p.id).run(); // and its answers, by cascade
  return json({ ok: true });
};

/** The answer as the author's page showed it, so that words the author hasn't read aren't marked done or deleted. */
function shownAnswer(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "answer must be the answer's words. Reload the page and try again.");
  return value;
}

/** Why a write to one answer did nothing: it has gone, or its words have changed. */
async function missedAnswer(env: Env, questionId: string, key: string) {
  const there = await env.DB.prepare("SELECT 1 AS n FROM share_answers WHERE question_id = ? AND answer_key = ?").bind(questionId, key).first();
  return there ? answerChanged() : answerNotFound();
}

// Answers can be marked done or deleted after the link is revoked, as comments can.
export const resolveAnswer: Handler = async (req, env, p, email = "") => {
  await ownedQuestion(env, p.id, email);
  const input = await body<{ key?: unknown; answer?: unknown; resolved?: unknown }>(req);
  const key = answerKey(input.key);
  if (typeof input.resolved !== "boolean") throw new HttpError(400, "resolved must be true or false");
  const answer = shownAnswer(input.answer);
  const result = await env.DB.prepare(
    `UPDATE share_answers SET resolved_at = CASE WHEN ? = 1 THEN COALESCE(resolved_at, ?) ELSE NULL END
      WHERE question_id = ? AND answer_key = ? AND body = ?`,
  ).bind(Number(input.resolved), now(), p.id, key, answer).run();
  if (!result.meta.changes) throw await missedAnswer(env, p.id, key);
  return json({ ok: true });
};

export const deleteAnswer: Handler = async (req, env, p, email = "") => {
  await ownedQuestion(env, p.id, email);
  const input = await body<{ key?: unknown; answer?: unknown }>(req);
  const key = answerKey(input.key);
  const result = await env.DB.prepare("DELETE FROM share_answers WHERE question_id = ? AND answer_key = ? AND body = ?")
    .bind(p.id, key, shownAnswer(input.answer)).run();
  if (!result.meta.changes) throw await missedAnswer(env, p.id, key);
  return json({ ok: true });
};

// The question ?2, if the working link ?1 asks it. A milestone link asks after every chapter in its copy,
// deleted since or not: the reader was shown it there, and an answer belongs to the question, not the chapter.
const ASKED = `FROM project_shares AS shares JOIN share_questions AS q ON q.share_id = shares.id
  WHERE shares.id = ?1 AND q.id = ?2 AND ${linkOpen("shares")}
    AND (q.chapter_id IS NULL OR ${linkHasChapter("shares", "q.chapter_id")})`;

// This reader (?3) has answered already, so the words can't have changed since; or ?4 are still the words.
const SAME_WORDS = "(q.body = ?4 OR EXISTS (SELECT 1 FROM share_answers WHERE question_id = q.id AND answer_key = ?3))";

/**
 * A reader's answer, or a change to the one they sent before with the same key. `question` is the
 * question as their page showed it. Says nothing back but ok.
 */
export const answerQuestion: Handler = async (req, env, p) => {
  const share = await findActiveShare(env, p.token);
  const input = await body<{ key?: unknown; question?: unknown; displayName?: unknown; body?: unknown }>(req);
  const key = answerKey(input.key);
  if (typeof input.question !== "string") throw new HttpError(400, "question must be the question's words");
  const answer = typeof input.body === "string" ? input.body.trim() : "";
  if (!answer || answer.length > MAX_ANSWER_LENGTH) throw new HttpError(400, "Answers must be between 1 and 2,000 characters");
  const displayName = readerName(input.displayName);
  const [writeId, at, since] = [newId(), now(), feedbackSince()];
  const [counted] = await env.DB.batch([
    // The link, the question, its words and the hourly limit are all checked here, and the answer is only kept if this was.
    env.DB.prepare(
      `INSERT INTO share_answer_writes (id, share_id, created_at)
       SELECT ?5, shares.id, ?6 ${ASKED} AND ${SAME_WORDS} AND ${feedbackInLastHour("?1", "?7")} < ${MAX_FEEDBACK_PER_HOUR}`,
    ).bind(share.id, p.id, key, input.question, writeId, at, since),
    // New words haven't been dealt with, so they undo "done".
    env.DB.prepare(
      `INSERT INTO share_answers (question_id, answer_key, display_name, body, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE EXISTS (SELECT 1 FROM share_answer_writes WHERE id = ?6)
       ON CONFLICT (question_id, answer_key) DO UPDATE SET
         resolved_at = CASE WHEN body = excluded.body THEN resolved_at END,
         display_name = excluded.display_name, body = excluded.body, updated_at = excluded.updated_at`,
    ).bind(p.id, key, displayName, answer, at, writeId),
    // Older ones no longer count.
    env.DB.prepare("DELETE FROM share_answer_writes WHERE share_id = ? AND created_at < ?").bind(share.id, since),
  ]);
  if (!counted.meta.changes) {
    await findActiveShare(env, p.token); // revoked since the check above
    const asked = await env.DB.prepare(`SELECT ${SAME_WORDS} AS same_words ${ASKED}`)
      .bind(share.id, p.id, key, input.question).first<{ same_words: number }>();
    // The same for a question that never existed, another link's, or one whose chapter has gone.
    if (!asked) throw new HttpError(404, "This question is no longer asked. Reload the page to see the ones that are.", { code: "not_asked" });
    // The new words aren't sent: it may have moved to a chapter this reader hasn't reached. Opening the chapter gives them.
    if (!asked.same_words) throw new HttpError(409, "The author has changed this question. Open the chapter again to read it before you answer.", { code: "reworded" });
    throw tooMuchFeedback();
  }
  return json({ ok: true });
};
