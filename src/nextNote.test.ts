import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { leftAgo, newerNote } from "./nextNote";
import { projectDetail } from "./schemas";

describe("how long ago a note was left", () => {
  // Local times, as days are counted by the writer's calendar.
  const now = new Date(2026, 5, 15, 9, 0);
  const left = (...args: [number, number, number, number, number]) => leftAgo(new Date(...args).toISOString(), now);

  it("counts minutes, hours and days", () => {
    expect(left(2026, 5, 15, 9, 0)).toBe("just now");
    expect(left(2026, 5, 15, 8, 59)).toBe("1 minute ago");
    expect(left(2026, 5, 15, 8, 15)).toBe("45 minutes ago");
    expect(left(2026, 5, 15, 6, 30)).toBe("2 hours ago");
    expect(left(2026, 5, 14, 23, 0)).toBe("10 hours ago");
    expect(left(2026, 5, 14, 20, 0)).toBe("yesterday");
    expect(left(2026, 5, 12, 22, 0)).toBe("3 days ago");
    expect(left(2026, 4, 16, 9, 0)).toBe("30 days ago");
  });

  it("gives the date after a month, and isn't upset by a clock that's behind", () => {
    expect(left(2026, 3, 2, 9, 0)).toMatch(/^on .*2026/);
    expect(left(2026, 5, 15, 10, 0)).toBe("just now");
  });
});

describe("a note changed on another device", () => {
  const note = { chapter_id: null, body: "Theirs", updated_at: "2026-06-01T00:00:00.000Z" };

  it("is read from the refusal", () => {
    expect(newerNote(new ApiError(409, "Changed", { code: "note_changed", next_note: note }))).toEqual(note);
    expect(newerNote(new ApiError(409, "Changed", { code: "note_changed", next_note: null }))).toBeNull();
  });

  it("isn't made up for any other failure", () => {
    expect(newerNote(new ApiError(409, "Changed", { code: "note_changed" }))).toBeUndefined();
    expect(newerNote(new ApiError(500, "Broken", null))).toBeUndefined();
    expect(newerNote(new TypeError("offline"))).toBeUndefined();
  });
});

it("reads novel details from before there were notes as having none", () => {
  const project = { id: "p", title: "Book", created_at: "", updated_at: "", target_words: null, target_date: null, dialect: "british" };
  expect(projectDetail({ project, chapters: [], acts: [] }, "").next_note).toBeNull();
});
