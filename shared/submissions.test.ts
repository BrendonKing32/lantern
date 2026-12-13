import { describe, expect, it } from "vitest";
import { addDays, describeSample, isOpen, isOverdue, submissionStatus, type Reply } from "./submissions";

const r = (kind: Reply["kind"], on_day: string, created_at = "2026-01-01T00:00:00Z"): Reply => ({ kind, on_day, created_at });

describe("submissionStatus", () => {
  it("is waiting with no replies, and the latest reply's kind otherwise", () => {
    expect(submissionStatus([], false)).toBe("waiting");
    expect(submissionStatus([r("request", "2026-03-01")], false)).toBe("requested");
    expect(submissionStatus([r("rejection", "2026-03-01")], false)).toBe("rejected");
    expect(submissionStatus([r("offer", "2026-03-01")], false)).toBe("offer");
    expect(submissionStatus([r("no_reply", "2026-03-01")], false)).toBe("no_reply");
    expect(submissionStatus([r("withdrawn", "2026-03-01")], false)).toBe("withdrawn");
  });

  it("ignores nudges and orders by day, then by when recorded", () => {
    expect(submissionStatus([r("nudge", "2026-03-05")], false)).toBe("waiting");
    expect(submissionStatus([r("request", "2026-03-01"), r("nudge", "2026-03-09")], false)).toBe("requested");
    expect(submissionStatus([r("rejection", "2026-03-09"), r("request", "2026-03-01")], false)).toBe("rejected");
    expect(submissionStatus([
      r("offer", "2026-03-01", "2026-03-01T10:00:00Z"),
      r("rejection", "2026-03-01", "2026-03-01T09:00:00Z"),
    ], false)).toBe("offer");
  });

  it("marks a request answered by a live follow-up", () => {
    expect(submissionStatus([r("request", "2026-03-01")], true)).toBe("answered");
    expect(submissionStatus([r("rejection", "2026-03-01")], true)).toBe("rejected");
  });
});

describe("open and overdue", () => {
  it("is open while waiting or requested", () => {
    expect(isOpen("waiting")).toBe(true);
    expect(isOpen("requested")).toBe(true);
    for (const s of ["answered", "rejected", "offer", "no_reply", "withdrawn"] as const) expect(isOpen(s)).toBe(false);
  });

  it("is overdue only when waiting and past due, never for a request", () => {
    expect(isOverdue({ status: "waiting", reply_due: "2026-04-28" }, "2026-04-29")).toBe(true);
    expect(isOverdue({ status: "waiting", reply_due: "2026-04-28" }, "2026-04-28")).toBe(false);
    expect(isOverdue({ status: "waiting", reply_due: null }, "2027-01-01")).toBe(false);
    expect(isOverdue({ status: "requested", reply_due: "2026-01-01" }, "2026-04-29")).toBe(false);
    expect(isOverdue({ status: "rejected", reply_due: "2026-01-01" }, "2026-04-29")).toBe(false);
  });
});

describe("addDays", () => {
  it("crosses months, leap years and years", () => {
    expect(addDays("2026-03-03", 56)).toBe("2026-04-28");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2026-12-20", 28)).toBe("2027-01-17");
    expect(addDays("2026-03-29", 0)).toBe("2026-03-29");
  });
});

describe("describeSample", () => {
  it("names the sample", () => {
    expect(describeSample("chapters", 3)).toBe("First 3 chapters");
    expect(describeSample("chapters", 1)).toBe("First chapter");
    expect(describeSample("words", 10000)).toBe("First 10,000 words");
    expect(describeSample("pages", 50)).toBe("First 50 pages");
    expect(describeSample("", null)).toBe("");
  });
});
