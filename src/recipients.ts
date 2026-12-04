import { DEFAULT_RESPONSE_DAYS } from "../shared/recipients";
import type { Recipient, RecipientFields, RecipientKind, SampleUnit } from "../shared/types";

export const KIND_NAMES: Record<RecipientKind, string> = {
  agent: "Agent",
  publisher: "Publisher",
  magazine: "Magazine",
  competition: "Competition",
  other: "Other",
};

export const OFFLINE_RECIPIENTS = "Changing the list needs a connection.";

/** A blank recipient for the **Add** form. The Worker fills in how long the kind usually takes. */
export const blankRecipient = (): RecipientFields => ({
  kind: "agent",
  name: "",
  organisation: "",
  submit_at: "",
  wants_query: true,
  wants_synopsis: false,
  sample_unit: "",
  sample_amount: null,
  response_days: DEFAULT_RESPONSE_DAYS.agent,
  no_reply_means_no: false,
  exclusive: false,
  closed: false,
  notes: "",
});

const UNIT_ONE: Record<Exclude<SampleUnit, "">, string> = { chapters: "chapter", pages: "page", words: "word" };

/** "First 3 chapters", "First 10,000 words", or "" for no sample. */
export function sampleText(unit: SampleUnit, amount: number | null): string {
  if (!unit || !amount) return "";
  return `First ${amount === 1 ? "" : `${amount.toLocaleString("en-US")} `}${amount === 1 ? UNIT_ONE[unit] : unit}`;
}

/** "8 weeks" when the days are whole weeks, else "10 days". */
export function replyTime(days: number): string {
  if (days % 7 === 0) return `${days / 7} ${days === 7 ? "week" : "weeks"}`;
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** What a recipient wants, in a line: "Query, synopsis, first 3 chapters · usually 8 weeks". */
export function wantsLine(r: Pick<Recipient, "wants_query" | "wants_synopsis" | "sample_unit" | "sample_amount" | "response_days">): string {
  const parts = [r.wants_query && "Query", r.wants_synopsis && "synopsis", sampleText(r.sample_unit, r.sample_amount).toLowerCase()]
    .filter(Boolean) as string[];
  const wants = parts.join(", ");
  const what = wants ? wants[0].toUpperCase() + wants.slice(1) : "";
  const when = r.response_days ? `usually ${replyTime(r.response_days)}` : "";
  return [what, when].filter(Boolean).join(" · ");
}

/** A link for `submit_at` when it is an https address or an email address; null shows it as text. */
export function submitHref(value: string): string | null {
  const v = value.trim();
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  if (/^mailto:[^\s@/]+@[^\s@/]+\.[^\s@/]+$/i.test(v)) return v;
  try {
    const url = new URL(v);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The **Usually replies in** controls for a number of days: whole weeks as weeks, else days. */
export function replyControls(days: number | null): [string, "weeks" | "days"] {
  if (days === null) return ["", "weeks"];
  return days % 7 === 0 ? [String(days / 7), "weeks"] : [String(days), "days"];
}

/** Days from the **Usually replies in** controls, or null for unknown. */
export function toDays(amount: string, unit: "weeks" | "days"): number | null {
  const n = Number(amount);
  if (!amount.trim() || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(unit === "weeks" ? n * 7 : n);
}

/** The order with `id` moved one place up (-1) or down (1), or null at an end. */
export function moveId(ids: string[], id: string, step: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
