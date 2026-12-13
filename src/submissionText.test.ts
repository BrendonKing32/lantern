import { describe, expect, it } from "vitest";
import type { Submission } from "../shared/types";
import { overdue, overdueLine, sentLabels, shortDay, toSend, toSendLine, totalsLine, whatWent } from "./submissionText";
import { dueLine } from "./components/ProjectList";
import { defaultLetters, parseSample } from "./components/SubmissionsTab";

const submission = (over: Partial<Submission> = {}): Submission => ({
  id: "s", project_id: "p", recipient_id: "r", recipient_name: "Literary Agency X", follows_id: null,
  sent_on: "2026-03-03", reply_due: "2026-04-28", exclusive: false, milestone_id: "m", milestone_name: "Draft 3",
  milestone_deleted: false, sample: "First 3 chapters", query_snapshot_id: "a", synopsis_snapshot_id: "b",
  other_snapshot_ids: [], note: "", status: "waiting", created_at: "", updated_at: "", replies: [], sent_letters: [], ...over,
});

describe("submission wording", () => {
  it("writes dates the short way within this year", () => {
    expect(shortDay("2026-03-03", 2026)).toBe("3 March");
    expect(shortDay("2025-03-03", 2026)).toBe("3 March 2025");
  });

  it("totals by status, leaving out what's zero", () => {
    expect(totalsLine([
      submission(), submission({ status: "requested" }), submission({ status: "rejected" }), submission({ status: "rejected" }), submission({ status: "no_reply" }),
    ])).toBe("5 sent · 1 waiting · 1 asked for more · 2 no · 1 no reply");
  });

  it("says what went, and when its milestone is gone", () => {
    expect(whatWent(submission())).toBe("Draft 3 · query, synopsis, first 3 chapters");
    expect(whatWent(submission({ milestone_deleted: true, query_snapshot_id: null, synopsis_snapshot_id: null, sample: "" }))).toBe("Draft 3 (milestone deleted)");
  });

  it("writes overdue and to-send lines", () => {
    expect(overdueLine(submission(), false)).toMatch(/^Literary Agency X · sent 3 March( 2026)? · reply due 28 April( 2026)?$/);
    expect(overdueLine(submission(), true)).toMatch(/No reply by 28 April( 2026)? means no$/);
    const asked = submission({ status: "requested", replies: [{ id: "x", submission_id: "s", kind: "request", on_day: "2026-05-02", note: "Asked for the full", created_at: "" }] });
    expect(toSendLine(asked)).toMatch(/^Literary Agency X · Asked for the full on 2 May( 2026)?$/);
    expect(overdue([submission(), asked, submission({ id: "later", reply_due: "2026-06-01" })], "2026-05-03").map((s) => s.id)).toEqual(["s"]);
    expect(toSend([submission(), asked])).toEqual([asked]);
  });

  it("labels each sent letter copy", () => {
    const labels = sentLabels([submission()]);
    expect(labels.get("a")).toMatch(/^Sent to Literary Agency X on 3 March/);
    expect(labels.get("b")).toBeDefined();
  });

  it("writes the shelf line", () => {
    expect(dueLine({ project_id: "p", overdue: 2, to_send: 1 })).toBe("2 replies overdue · 1 to send");
    expect(dueLine({ project_id: "p", overdue: 1, to_send: 0 })).toBe("1 reply overdue");
    expect(dueLine(undefined)).toBe("");
  });

  it("checks the letters each recipient wants, and reads samples back", () => {
    const letters = [
      { id: "q1", kind: "query" }, { id: "q2", kind: "query" }, { id: "s1", kind: "synopsis" }, { id: "o", kind: "other" },
    ] as Parameters<typeof defaultLetters>[0];
    const wants = (q: boolean, s: boolean) => ({ wants_query: q, wants_synopsis: s }) as Parameters<typeof defaultLetters>[1];
    expect(defaultLetters(letters, wants(true, true))).toEqual(["q1", "s1"]);
    expect(defaultLetters(letters, wants(true, false))).toEqual(["q1"]);
    expect(defaultLetters(letters, undefined)).toEqual([]);
    expect(parseSample("First 3 chapters")).toEqual({ unit: "chapters", amount: 3 });
    expect(parseSample("First 10,000 words")).toEqual({ unit: "words", amount: 10000 });
    expect(parseSample("First chapter")).toEqual({ unit: "chapters", amount: 1 });
    expect(parseSample("Full manuscript")).toEqual({ unit: "", amount: null });
  });
});
