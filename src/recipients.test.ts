import { describe, expect, it } from "vitest";
import { moveId, replyControls, replyTime, sampleText, submitHref, toDays, wantsLine } from "./recipients";

describe("recipient helpers", () => {
  it("describes what a recipient wants", () => {
    const r = { wants_query: true, wants_synopsis: true, sample_unit: "chapters" as const, sample_amount: 3, response_days: 56 };
    expect(wantsLine(r)).toBe("Query, synopsis, first 3 chapters · usually 8 weeks");
    expect(wantsLine({ ...r, wants_query: false, sample_unit: "", sample_amount: null, response_days: 10 })).toBe("Synopsis · usually 10 days");
    expect(wantsLine({ ...r, wants_query: false, wants_synopsis: false, sample_unit: "words", sample_amount: 10000, response_days: null }))
      .toBe("First 10,000 words");
    expect(wantsLine({ wants_query: false, wants_synopsis: false, sample_unit: "", sample_amount: null, response_days: null })).toBe("");
  });

  it("names samples and reply times", () => {
    expect(sampleText("chapters", 1)).toBe("First chapter");
    expect(sampleText("pages", 50)).toBe("First 50 pages");
    expect(sampleText("", null)).toBe("");
    expect(replyTime(7)).toBe("1 week");
    expect(replyTime(90)).toBe("90 days");
    expect(replyTime(1)).toBe("1 day");
    expect(toDays("8", "weeks")).toBe(56);
    expect(toDays("10", "days")).toBe(10);
    expect(toDays("", "weeks")).toBeNull();
    expect(toDays("0", "days")).toBeNull();
    expect(replyControls(56)).toEqual(["8", "weeks"]);
    expect(replyControls(90)).toEqual(["90", "days"]);
    expect(replyControls(null)).toEqual(["", "weeks"]);
    expect(toDays(...replyControls(90))).toBe(90);
  });

  it("links only https addresses and email addresses", () => {
    expect(submitHref("https://agency.example/submit")).toBe("https://agency.example/submit");
    expect(submitHref("queries@agency.example")).toBe("mailto:queries@agency.example");
    expect(submitHref("mailto:queries@agency.example")).toBe("mailto:queries@agency.example");
    expect(submitHref("http://agency.example")).toBeNull();
    expect(submitHref("javascript:alert(1)")).toBeNull();
    expect(submitHref("By post to 1 High Street")).toBeNull();
    expect(submitHref("QueryManager")).toBeNull();
  });

  it("moves one place, not past either end", () => {
    expect(moveId(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveId(["a", "b", "c"], "c", 1)).toBeNull();
  });
});
