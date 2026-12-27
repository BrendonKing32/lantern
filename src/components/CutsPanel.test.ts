import { describe, expect, it } from "vitest";
import type { Cut } from "../../shared/types";
import { findCuts, preview } from "./CutsPanel";

const cut = (id: string, fields: Partial<Cut>): Cut => ({
  id, project_id: "p", chapter_id: null, chapter_title: "One", body: "Text.", word_count: 1, note: "",
  put_back_at: null, created_at: "", updated_at: "", ...fields,
});

describe("Find in cuts", () => {
  const cuts = [cut("a", { body: "The Storm broke." }), cut("b", { note: "use after the storm" }), cut("c", { chapter_title: "Stormy" }), cut("d", {})];

  it("looks in the text, note and chapter title, ignoring case", () => {
    expect(findCuts(cuts, " STORM ").map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(findCuts(cuts, "  ")).toEqual(cuts);
    expect(findCuts(cuts, "nowhere")).toEqual([]);
  });
});

describe("a cut's first lines", () => {
  it("shows a short cut whole, and the start of a long one", () => {
    expect(preview("  One\n\ntwo ")).toBe("  One\n\ntwo ");
    expect(preview("1\n2\n3\n4\n5")).toBe("1\n2\n3\n4");
    expect(preview("a".repeat(500))).toHaveLength(280);
    expect(preview("a".repeat(279) + "🌊🌊")).toBe("a".repeat(279));
  });
});
