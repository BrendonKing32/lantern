import type { ReplyKind, SampleUnit, SubmissionStatus } from "./types";

export type { SubmissionStatus } from "./types";

/** The parts of a reply the status depends on. */
export interface Reply {
  kind: ReplyKind;
  on_day: string;
  created_at: string;
}

const STATUS_OF: Record<Exclude<ReplyKind, "nudge">, SubmissionStatus> = {
  request: "requested",
  rejection: "rejected",
  offer: "offer",
  no_reply: "no_reply",
  withdrawn: "withdrawn",
};

/**
 * A submission's status: the latest reply's kind, nudges aside (by day, ties by when it was
 * recorded), or waiting with none. A request that a live follow-up answers is answered.
 */
export function submissionStatus(replies: Reply[], answeredBy: boolean): SubmissionStatus {
  const latest = replies
    .filter((r) => r.kind !== "nudge")
    .sort((a, b) => a.on_day.localeCompare(b.on_day) || a.created_at.localeCompare(b.created_at))
    .at(-1);
  if (!latest) return "waiting";
  const status = STATUS_OF[latest.kind as Exclude<ReplyKind, "nudge">];
  return status === "requested" && answeredBy ? "answered" : status;
}

/** Waiting for a reply, or asked for more. */
export const isOpen = (status: SubmissionStatus) => status === "waiting" || status === "requested";

/**
 * Open and past its reply-due day. A request is a prompt to send, not a wait for a reply,
 * so it is never overdue; it is listed under To send instead.
 */
export function isOverdue(s: { status: SubmissionStatus; reply_due: string | null }, today: string): boolean {
  return s.status === "waiting" && s.reply_due !== null && s.reply_due < today;
}

/** YYYY-MM-DD plus `n` days, computed in UTC so no time zone or daylight change shifts it. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const UNIT_ONE: Record<Exclude<SampleUnit, "">, string> = { chapters: "chapter", pages: "page", words: "word" };

/** "First 3 chapters", "First 10,000 words", or "" with no sample. */
export function describeSample(unit: SampleUnit | string, amount: number | null): string {
  if (!unit || !amount || !(unit in UNIT_ONE)) return "";
  const u = unit as Exclude<SampleUnit, "">;
  return amount === 1 ? `First ${UNIT_ONE[u]}` : `First ${amount.toLocaleString("en-US")} ${u}`;
}
