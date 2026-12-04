import { addDays, submissionStatus } from "../../shared/submissions";
import { REPLY_KINDS } from "../../shared/types";
import type { Letter, ReplyKind, Submission, SubmissionReply, SubmissionStatus, SubmissionsDue } from "../../shared/types";
import { letterKey, letterSnapshotKey, requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, isDay, json, newId, now, type Handler } from "../http";
import { keepSnapshot } from "./history";
import { letterTarget, requireLetter } from "./letters";
import { requireRecipient } from "./recipients";

const COLS = `s.id, s.project_id, s.recipient_id, r.name AS recipient_name, s.follows_id, s.sent_on, s.reply_due,
  s.exclusive, s.milestone_id, s.milestone_name, s.sample, s.query_snapshot_id, s.synopsis_snapshot_id,
  s.other_snapshot_ids, s.note, s.status, s.created_at, s.updated_at,
  (s.milestone_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM milestones m WHERE m.id = s.milestone_id AND m.complete = 1)) AS milestone_deleted`;
type SentLetter = Submission["sent_letters"][number];
type Row = Omit<Submission, "exclusive" | "milestone_deleted" | "other_snapshot_ids" | "replies" | "sent_letters"> & {
  exclusive: number;
  milestone_deleted: number;
  other_snapshot_ids: string;
};
const REPLY_COLS = "id, submission_id, kind, on_day, note, created_at";

function toSubmission(row: Row, replies: SubmissionReply[], letters: SentLetter[]): Submission {
  let others: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.other_snapshot_ids);
    if (Array.isArray(parsed)) others = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    /* none */
  }
  return {
    ...row,
    exclusive: Boolean(row.exclusive),
    milestone_deleted: Boolean(row.milestone_deleted),
    other_snapshot_ids: others,
    replies: replies.filter((r) => r.submission_id === row.id),
    sent_letters: [row.query_snapshot_id, row.synopsis_snapshot_id, ...others]
      .map((id) => letters.find((l) => l.snapshot_id === id))
      .filter((l): l is SentLetter => Boolean(l)),
  };
}

/** The letter behind each History copy this novel's submissions keep, deleted letters included. */
const sentLettersQuery = (env: Env, projectId: string) =>
  env.DB.prepare(
    `SELECT ls.id AS snapshot_id, l.id AS letter_id, l.name, l.kind FROM letter_snapshots ls JOIN letters l ON l.id = ls.letter_id
      WHERE l.project_id = ? AND ls.reason = 'sent'`,
  ).bind(projectId);

export async function liveSubmissions(env: Env, projectId: string): Promise<Submission[]> {
  const [rows, replies, letters] = await env.DB.batch([
    env.DB.prepare(
      `SELECT ${COLS} FROM submissions s JOIN recipients r ON r.id = s.recipient_id
        WHERE s.project_id = ? AND s.deleted_at IS NULL ORDER BY s.sent_on DESC, s.created_at DESC`,
    ).bind(projectId),
    env.DB.prepare(
      `SELECT ${REPLY_COLS} FROM submission_replies
        WHERE deleted_at IS NULL AND submission_id IN (SELECT id FROM submissions WHERE project_id = ? AND deleted_at IS NULL)
        ORDER BY on_day, created_at`,
    ).bind(projectId),
    sentLettersQuery(env, projectId),
  ]);
  return (rows.results as Row[]).map((row) => toSubmission(row, replies.results as SubmissionReply[], letters.results as SentLetter[]));
}

async function requireSubmission(env: Env, id: string): Promise<Submission> {
  const row = await env.DB.prepare(
    `SELECT ${COLS} FROM submissions s JOIN recipients r ON r.id = s.recipient_id
      WHERE s.id = ? AND s.deleted_at IS NULL AND s.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  ).bind(id).first<Row>();
  if (!row) throw new HttpError(404, "That submission wasn't found");
  const { results } = await env.DB.prepare(
    `SELECT ${REPLY_COLS} FROM submission_replies WHERE submission_id = ? AND deleted_at IS NULL ORDER BY on_day, created_at`,
  ).bind(id).all<SubmissionReply>();
  const letters = await sentLettersQuery(env, row.project_id).all<SentLetter>();
  return toSubmission(row, results, letters.results);
}

/**
 * The status a submission will have after a change, as an UPDATE to put in that change's batch.
 * `replies` are its live replies after the change; `answered` whether a live follow-up answers it.
 */
async function statusUpdate(env: Env, id: string, change: { add?: SubmissionReply; remove?: string; ignoreFollowUp?: string; addFollowUp?: boolean }) {
  const { results } = await env.DB.prepare(
    `SELECT ${REPLY_COLS} FROM submission_replies WHERE submission_id = ? AND deleted_at IS NULL`,
  ).bind(id).all<SubmissionReply>();
  const replies = results.filter((r) => r.id !== change.remove).concat(change.add ? [change.add] : []);
  const followUps = await env.DB.prepare(
    "SELECT id FROM submissions WHERE follows_id = ? AND deleted_at IS NULL",
  ).bind(id).all<{ id: string }>();
  const answered = change.addFollowUp || followUps.results.some((f) => f.id !== change.ignoreFollowUp);
  const status: SubmissionStatus = submissionStatus(replies, answered);
  return { status, statement: env.DB.prepare("UPDATE submissions SET status = ?, updated_at = ? WHERE id = ?").bind(status, now(), id) };
}

const text = (value: unknown, field: string, max: number): string => {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text`);
  if (value.length > max) throw new HttpError(400, `${field[0].toUpperCase()}${field.slice(1)} can be up to ${max.toLocaleString("en-US")} characters`);
  return value.trim();
};

const day = (value: unknown, field: string): string => {
  if (!isDay(value)) throw new HttpError(400, `${field} must be a day (YYYY-MM-DD)`);
  return value;
};

/** Long date for warnings: "3 March 2026". */
const longDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const listSubmissions: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await liveSubmissions(env, p.id));
};

export const createSubmission: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const check = new URL(req.url).searchParams.get("check") === "1";
  const b = await body<{
    recipient_id?: unknown; sent_on?: unknown; reply_due?: unknown; exclusive?: unknown; milestone_id?: unknown;
    sample?: unknown; letter_ids?: unknown; follows_id?: unknown; note?: unknown;
  }>(req);
  if (typeof b.recipient_id !== "string") throw new HttpError(400, "Choose who it went to");
  const recipient = await requireRecipient(env, b.recipient_id);
  if (recipient.project_id !== p.id) throw new HttpError(404, "That recipient wasn't found");
  const sentOn = day(b.sent_on, "sent_on");
  const replyDue = b.reply_due === undefined
    ? (recipient.response_days ? addDays(sentOn, recipient.response_days) : null)
    : b.reply_due === null ? null : day(b.reply_due, "reply_due");
  const exclusive = b.exclusive === undefined ? recipient.exclusive : b.exclusive === true;
  const sample = text(b.sample, "sample", 200);
  const note = text(b.note, "note", 2000);

  let milestone: { id: string; name: string } | null = null;
  if (b.milestone_id !== undefined && b.milestone_id !== null) {
    milestone = await env.DB.prepare("SELECT id, name FROM milestones WHERE id = ? AND project_id = ? AND complete = 1")
      .bind(b.milestone_id, p.id).first<{ id: string; name: string }>();
    if (!milestone) throw new HttpError(404, "That milestone wasn't found");
  }

  if (b.letter_ids !== undefined && (!Array.isArray(b.letter_ids) || !b.letter_ids.every((x) => typeof x === "string"))) {
    throw new HttpError(400, "letter_ids must be a list of ids");
  }
  const letters: Letter[] = [];
  for (const id of new Set((b.letter_ids as string[] | undefined) ?? [])) {
    const letter = await requireLetter(env, id);
    if (letter.project_id !== p.id) throw new HttpError(404, "That letter wasn't found");
    const obj = await env.BUCKET.get(letterKey(letter.project_id, letter.id));
    if (!(obj ? await obj.text() : "").trim()) throw new HttpError(400, `${letter.name} is empty.`);
    letters.push(letter);
  }

  let follows: Submission | null = null;
  if (b.follows_id !== undefined && b.follows_id !== null) {
    if (typeof b.follows_id !== "string") throw new HttpError(400, "follows_id must be an id");
    follows = await requireSubmission(env, b.follows_id);
    if (follows.project_id !== p.id || follows.recipient_id !== recipient.id || follows.status !== "requested") {
      throw new HttpError(409, "That submission isn't waiting for this to be sent.");
    }
  }

  // Warnings never refuse; they're shown before Record.
  const existing = await liveSubmissions(env, p.id);
  const warnings: string[] = [];
  for (const s of existing) {
    if (s.exclusive && (s.status === "waiting" || s.status === "requested") && s.recipient_id !== recipient.id) {
      warnings.push(`${s.recipient_name} has this novel on exclusive${s.reply_due ? ` until ${longDay(s.reply_due)}` : ""}.`);
    }
  }
  const openHere = existing.find((s) => s.recipient_id === recipient.id && (s.status === "waiting" || s.status === "requested") && s.id !== follows?.id);
  if (openHere) warnings.push(`${recipient.name} already has this novel, sent on ${longDay(openHere.sent_on)}.`);
  const rejected = existing.find((s) => s.recipient_id === recipient.id && s.status === "rejected");
  if (rejected) {
    const no = rejected.replies.filter((r) => r.kind === "rejection").at(-1);
    warnings.push(`${recipient.name} replied no on ${longDay(no?.on_day ?? rejected.sent_on)}.`);
  }
  if (check) return json({ warnings });

  // Keep each letter as it is today. If any copy fails, nothing is recorded.
  const kept: { letter: Letter; snapshotId: string }[] = [];
  for (const letter of letters) {
    try {
      const { snapshotId } = await keepSnapshot(env, letterTarget(letter), "sent");
      if (!snapshotId) throw new Error("empty");
      kept.push({ letter, snapshotId });
    } catch (e) {
      console.error("sent snapshot failed", e);
      for (const k of kept) {
        await env.DB.prepare("DELETE FROM letter_snapshots WHERE id = ?").bind(k.snapshotId).run().catch(() => {});
        await env.BUCKET.delete(letterSnapshotKey(k.letter.project_id, k.letter.id, k.snapshotId)).catch(() => {});
      }
      throw new HttpError(500, `Couldn't keep a copy of ${letter.name}, so the submission wasn't recorded. Try again.`);
    }
  }
  const first = (kind: string) => kept.find((k) => k.letter.kind === kind);
  const query = first("query");
  const synopsis = first("synopsis");
  const others = kept.filter((k) => k !== query && k !== synopsis).map((k) => k.snapshotId);

  const id = newId();
  const ts = now();
  const statements = [
    env.DB.prepare(
      `INSERT INTO submissions (id, project_id, recipient_id, follows_id, sent_on, reply_due, exclusive, milestone_id,
         milestone_name, sample, query_snapshot_id, synopsis_snapshot_id, other_snapshot_ids, note, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
    ).bind(
      id, p.id, recipient.id, follows?.id ?? null, sentOn, replyDue, Number(exclusive), milestone?.id ?? null,
      milestone?.name ?? "", sample, query?.snapshotId ?? null, synopsis?.snapshotId ?? null, JSON.stringify(others), note, ts, ts,
    ),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, p.id),
  ];
  if (follows) statements.push((await statusUpdate(env, follows.id, { addFollowUp: true })).statement);
  await env.DB.batch(statements);
  return json({ submission: await requireSubmission(env, id), warnings }, 201);
};

export const updateSubmission: Handler = async (req, env, p) => {
  const current = await requireSubmission(env, p.id);
  const b = await body<Record<string, unknown>>(req);
  for (const k of ["recipient_id", "milestone_id", "letter_ids", "follows_id"]) {
    if (b[k] !== undefined) throw new HttpError(400, "Who it went to and what was sent can't change. Delete the record and record it again.");
  }
  const next = {
    sent_on: b.sent_on === undefined ? current.sent_on : day(b.sent_on, "sent_on"),
    reply_due: b.reply_due === undefined ? current.reply_due : b.reply_due === null ? null : day(b.reply_due, "reply_due"),
    exclusive: b.exclusive === undefined ? current.exclusive : b.exclusive === true,
    sample: b.sample === undefined ? current.sample : text(b.sample, "sample", 200),
    note: b.note === undefined ? current.note : text(b.note, "note", 2000),
  };
  await env.DB.prepare(
    "UPDATE submissions SET sent_on = ?, reply_due = ?, exclusive = ?, sample = ?, note = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).bind(next.sent_on, next.reply_due, Number(next.exclusive), next.sample, next.note, now(), current.id).run();
  return json(await requireSubmission(env, current.id));
};

export const deleteSubmission: Handler = async (_req, env, p) => {
  const current = await requireSubmission(env, p.id);
  const ts = now();
  const statements = [
    env.DB.prepare("UPDATE submissions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(ts, current.id),
    env.DB.prepare("UPDATE submission_replies SET deleted_at = ? WHERE submission_id = ? AND deleted_at IS NULL").bind(ts, current.id),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(ts, current.project_id),
  ];
  // A request this answered is waiting to be sent again.
  if (current.follows_id) statements.push((await statusUpdate(env, current.follows_id, { ignoreFollowUp: current.id })).statement);
  await env.DB.batch(statements);
  return json({ ok: true });
};

export const addReply: Handler = async (req, env, p) => {
  const current = await requireSubmission(env, p.id);
  const b = await body<{ kind?: unknown; on_day?: unknown; note?: unknown; reply_due?: unknown }>(req);
  if (!REPLY_KINDS.includes(b.kind as ReplyKind)) throw new HttpError(400, "Unknown kind of reply");
  const reply: SubmissionReply = {
    id: newId(), submission_id: current.id, kind: b.kind as ReplyKind, on_day: day(b.on_day, "on_day"),
    note: text(b.note, "note", 1000), created_at: now(),
  };
  const statements = [
    env.DB.prepare(`INSERT INTO submission_replies (${REPLY_COLS}) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(reply.id, reply.submission_id, reply.kind, reply.on_day, reply.note, reply.created_at),
    (await statusUpdate(env, current.id, { add: reply })).statement,
  ];
  if (reply.kind === "nudge") {
    // A nudge moves the reminder: by default to four weeks after it.
    const due = b.reply_due === undefined ? addDays(reply.on_day, 28) : b.reply_due === null ? null : day(b.reply_due, "reply_due");
    statements.push(env.DB.prepare("UPDATE submissions SET reply_due = ? WHERE id = ?").bind(due, current.id));
  } else if (b.reply_due !== undefined) {
    throw new HttpError(400, "Only a nudge moves the reminder");
  }
  await env.DB.batch(statements);
  return json(await requireSubmission(env, current.id), 201);
};

export const deleteReply: Handler = async (_req, env, p) => {
  const row = await env.DB.prepare(
    `SELECT r.id, r.submission_id FROM submission_replies r JOIN submissions s ON s.id = r.submission_id
      WHERE r.id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL
        AND s.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
  ).bind(p.id).first<{ id: string; submission_id: string }>();
  if (!row) throw new HttpError(404, "That reply wasn't found");
  await env.DB.batch([
    env.DB.prepare("UPDATE submission_replies SET deleted_at = ? WHERE id = ?").bind(now(), row.id),
    (await statusUpdate(env, row.submission_id, { remove: row.id })).statement,
  ]);
  return json(await requireSubmission(env, row.submission_id));
};

/** Per novel on the shelf (not archived or deleted): overdue replies and requests to send. */
export const submissionsDue: Handler = async (req, env) => {
  const today = new URL(req.url).searchParams.get("today");
  if (!isDay(today)) throw new HttpError(400, "today must be a day (YYYY-MM-DD)");
  const { results } = await env.DB.prepare(
    `SELECT s.project_id,
        SUM(CASE WHEN s.status = 'waiting' AND s.reply_due IS NOT NULL AND s.reply_due < ? THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN s.status = 'requested' THEN 1 ELSE 0 END) AS to_send
       FROM submissions s JOIN projects p ON p.id = s.project_id
      WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL
      GROUP BY s.project_id`,
  ).bind(today).all<SubmissionsDue>();
  return json(results.filter((r) => r.overdue > 0 || r.to_send > 0));
};

/** Whether a live submission records sending this letter. */
export async function letterWasSent(env: Env, letterId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS used FROM submissions s
      WHERE s.deleted_at IS NULL AND (
        s.query_snapshot_id IN (SELECT id FROM letter_snapshots WHERE letter_id = ?1)
        OR s.synopsis_snapshot_id IN (SELECT id FROM letter_snapshots WHERE letter_id = ?1)
        OR EXISTS (SELECT 1 FROM json_each(s.other_snapshot_ids) j WHERE j.value IN (SELECT id FROM letter_snapshots WHERE letter_id = ?1))
      ) LIMIT 1`,
  ).bind(letterId).first<{ used: number }>();
  return Boolean(row);
}
