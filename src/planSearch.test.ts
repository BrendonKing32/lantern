import { describe, expect, it } from "vitest";
import { PLAN_KINDS } from "../shared/types";
import { markMatches, nothingIn, planGroups, SEARCH_GROUPS, whereFound } from "./planSearch";

const base = { id: "1", title: "T", excerpt: "", matches: 1, chapter_id: null, done: false };

describe("planning results", () => {
  it("puts every kind in exactly one group", () => {
    expect(SEARCH_GROUPS.flatMap((g) => [...g.kinds]).sort()).toEqual([...PLAN_KINDS].sort());
  });

  it("gives the groups turned on, in order, with whether there are more", () => {
    const answer = { results: [{ ...base, kind: "task" as const, field: "title" }, { ...base, kind: "feedback" as const, field: "body" }], more: ["note" as const] };
    expect(planGroups(answer, ["chapters", "notes", "cuts"]).map((g) => [g.name, g.results.length, g.more])).toEqual([["Notes", 1, true], ["Cuts", 0, false]]);
  });

  it("says where a result was found", () => {
    expect(whereFound({ ...base, kind: "series_entry", field: "aliases" })).toBe("in its other names · from the series");
    expect(whereFound({ ...base, kind: "task", field: "notes", done: true, matches: 2 })).toBe("in its notes · done · 2 matches");
    expect(nothingIn(["Cuts"])).toBe("Nothing in Cuts.");
    expect(nothingIn(["Cuts", "Letters", "To-do"])).toBe("Nothing in Cuts, Letters or To-do.");
  });

  it("marks the term in an excerpt, whatever its capitals, spacing or punctuation", () => {
    expect(markMatches("…an École, an école", "école", false).filter((p) => p.match).map((p) => p.text)).toEqual(["École", "école"]);
    expect(markMatches("the brass key.", "brass  key", true)).toEqual([
      { text: "the ", match: false }, { text: "brass key", match: true }, { text: ".", match: false },
    ]);
    expect(markMatches("a (b) c", "(b)", false)[1]).toEqual({ text: "(b)", match: true });
    expect(markMatches("nothing", "key", false)).toEqual([{ text: "nothing", match: false }]);
  });
});
