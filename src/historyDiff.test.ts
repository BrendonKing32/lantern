import { describe, expect, it } from "vitest";
import { compareHistory } from "./historyDiff";

describe("History comparison", () => {
  it("marks a reworded line as changed, with the differing words picked out", () => {
    expect(compareHistory("Opening\nThe cat sat on the mat.\nEnding\n", "Opening\nThe dog sat on the mat.\nEnding\n")).toEqual({
      kind: "changes",
      rows: [
        { kind: "context", text: "Opening" },
        {
          kind: "removed",
          text: "The cat sat on the mat.",
          spans: [
            { text: "The ", changed: false },
            { text: "cat", changed: true },
            { text: " sat on the mat.", changed: false },
          ],
        },
        {
          kind: "added",
          text: "The dog sat on the mat.",
          spans: [
            { text: "The ", changed: false },
            { text: "dog", changed: true },
            { text: " sat on the mat.", changed: false },
          ],
        },
        { kind: "context", text: "Ending" },
      ],
      counts: { added: 0, removed: 0, changed: 1 },
      truncated: false,
    });
  });

  it("keeps unrelated lines as a removal and an addition", () => {
    expect(compareHistory("Old middle\n", "Something else entirely\n")).toEqual({
      kind: "changes",
      rows: [
        { kind: "removed", text: "Old middle" },
        { kind: "added", text: "Something else entirely" },
      ],
      counts: { added: 1, removed: 1, changed: 0 },
      truncated: false,
    });
  });

  it("pairs a changed line past a newly added one", () => {
    const result = compareHistory("She ran to the door.\n", "A new line first.\nShe walked to the door.\n");
    expect(result).toMatchObject({
      kind: "changes",
      rows: [
        { kind: "added", text: "A new line first." },
        { kind: "removed", text: "She ran to the door." },
        { kind: "added", text: "She walked to the door." },
      ],
      counts: { added: 1, removed: 0, changed: 1 },
    });
    if (result.kind === "changes") expect(result.rows[2]).toHaveProperty("spans");
  });

  it("shows two non-blank lines of context each side and hides the rest", () => {
    const before = ["a", "", "b", "", "c", "d", "e", "f", "g", "h", "i"].join("\n") + "\n";
    const after = before.replace("d\n", "D\n").replace("i\n", "i\nj\n");
    const result = compareHistory(before, after);
    expect(result).toMatchObject({
      kind: "changes",
      rows: [
        { kind: "unchanged", count: 2 },
        { kind: "context", text: "b" },
        { kind: "context", text: "" },
        { kind: "context", text: "c" },
        { kind: "removed", text: "d" },
        { kind: "added", text: "D" },
        { kind: "context", text: "e" },
        { kind: "context", text: "f" },
        { kind: "unchanged", count: 1 },
        { kind: "context", text: "h" },
        { kind: "context", text: "i" },
        { kind: "added", text: "j" },
      ],
    });
  });

  it("distinguishes identical drafts from an empty draft", () => {
    expect(compareHistory("One line\n", "One line\n")).toEqual({ kind: "identical" });
    expect(compareHistory("One line\n", "")).toEqual({
      kind: "changes",
      rows: [{ kind: "removed", text: "One line" }],
      counts: { added: 0, removed: 1, changed: 0 },
      truncated: false,
    });
  });

  it("limits both the number of rendered lines and the length of a single line", () => {
    const manyLines = compareHistory("", "An added line\n".repeat(301));
    expect(manyLines).toMatchObject({ kind: "changes", truncated: true });
    if (manyLines.kind === "changes") expect(manyLines.rows).toHaveLength(300);

    const longLine = compareHistory("", "a".repeat(60_001));
    expect(longLine).toEqual({
      kind: "changes",
      rows: [{ kind: "added", text: "a".repeat(60_000) + "…" }],
      counts: { added: 1, removed: 0, changed: 0 },
      truncated: true,
    });
  });

  it("declines a comparison above the edit limit", () => {
    expect(compareHistory("", "An added line\n".repeat(4_001))).toEqual({ kind: "too-large" });
  });
});
