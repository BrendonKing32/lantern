import { describe, expect, it } from "vitest";
import { arrangeChapters } from "./acts";

describe("arrangeChapters", () => {
  it("orders unassigned chapters first and acts by act position", () => {
    const result = arrangeChapters([
      { id: "b", act_id: "a2", position: 0 },
      { id: "u", act_id: null, position: 4 },
      { id: "a", act_id: "a1", position: 2 },
      { id: "c", act_id: "a2", position: 1 },
    ], [
      { id: "a1", position: 1 },
      { id: "a2", position: 0 },
    ]);
    expect(result.map((c) => c.id)).toEqual(["u", "b", "c", "a"]);
    expect(result.map((c) => c.position)).toEqual([0, 1, 2, 3]);
  });

  it("treats unknown acts as unassigned", () => {
    expect(arrangeChapters([
      { id: "known", act_id: "a", position: 0 },
      { id: "unknown", act_id: "missing", position: 1 },
    ], [{ id: "a", position: 0 }]).map((c) => c.act_id)).toEqual([null, "a"]);
  });
});
