import { isOpen, isOverdue } from "../shared/submissions";
import type { Submission, SubmissionStatus } from "../shared/types";

/** "3 March", or "3 March 2025" outside this year. */
export function shortDay(day: string, thisYear = new Date().getFullYear()): string {
  const d = new Date(`${day}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: d.getUTCFullYear() === thisYear ? undefined : "numeric", timeZone: "UTC" });
}

export const STATUS_WORDS: Record<SubmissionStatus, string> = {
  waiting: "Waiting",
  requested: "Asked for more",
  answered: "Sent what was asked",
  rejected: "No",
  offer: "Offer",
  no_reply: "No reply",
  withdrawn: "Withdrawn",
};

export const REPLY_WORDS = {
  request: "Asked for more",
  rejection: "No",
  offer: "Offer",
  no_reply: "No reply",
  withdrawn: "Withdrawn",
  nudge: "Nudged",
} as const;

/** "14 sent · 6 waiting · 2 asked for more · 5 no · 1 no reply", leaving out what's zero. */
export function totalsLine(list: Submission[]): string {
  const count = (s: SubmissionStatus) => list.filter((x) => x.status === s).length;
  const parts = [`${list.length} sent`];
  for (const [status, words] of [
    ["waiting", "waiting"], ["requested", "asked for more"], ["answered", "sent what was asked"], ["rejected", "no"],
    ["offer", "offer"], ["no_reply", "no reply"], ["withdrawn", "withdrawn"],
  ] as const) {
    const n = count(status);
    if (n) parts.push(`${n} ${words}`);
  }
  return parts.join(" · ");
}

/** What went: "Draft 3 · query, synopsis, first 3 chapters". */
export function whatWent(s: Submission): string {
  const letters = [s.query_snapshot_id && "query", s.synopsis_snapshot_id && "synopsis", ...s.other_snapshot_ids.map(() => "letter")].filter(Boolean) as string[];
  const pieces = [...letters, s.sample.toLowerCase()].filter(Boolean).join(", ");
  const milestone = s.milestone_name ? `${s.milestone_name}${s.milestone_deleted ? " (milestone deleted)" : ""}` : "";
  return [milestone, pieces].filter(Boolean).join(" · ");
}

/** The Overdue line: "Literary Agency X · sent 3 March · reply due 28 April", or "No reply by 28 April means no". */
export function overdueLine(s: Submission, noReplyMeansNo: boolean): string {
  const due = s.reply_due ? shortDay(s.reply_due) : "";
  return `${s.recipient_name} · sent ${shortDay(s.sent_on)} · ${noReplyMeansNo ? `No reply by ${due} means no` : `reply due ${due}`}`;
}

/** The To send line: "Asked for the full on 2 May". */
export function toSendLine(s: Submission): string {
  const request = s.replies.filter((r) => r.kind === "request").at(-1);
  return `${s.recipient_name} · ${request?.note.trim() || "Asked for more"} on ${shortDay(request?.on_day ?? s.sent_on)}`;
}

export const overdue = (list: Submission[], today: string) => list.filter((s) => isOverdue(s, today));
export const toSend = (list: Submission[]) => list.filter((s) => s.status === "requested");
export const openOthers = (list: Submission[], except: string) => list.filter((s) => s.id !== except && isOpen(s.status));

/** The latest reply's note, nudges included, for the list. */
export const latestNote = (s: Submission) => s.replies.filter((r) => r.note.trim()).at(-1)?.note ?? "";

/** "Sent to Ada Agent on 3 March" for each letter copy a submission keeps. */
export function sentLabels(list: Submission[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const s of list) {
    for (const id of [s.query_snapshot_id, s.synopsis_snapshot_id, ...s.other_snapshot_ids]) {
      if (id) labels.set(id, `Sent to ${s.recipient_name} on ${shortDay(s.sent_on)}`);
    }
  }
  return labels;
}
