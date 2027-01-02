import { describe, expect, it } from "vitest";
import { payoffParts } from "./payoffs";

describe("what a card does", () => {
  const items = [{ id: "k", name: "The key" }, { id: "l", name: "Tom's lie" }, { id: "b", name: "The bell" }];

  it("names what it plants, reminds of and pays off, in that order", () => {
    expect(payoffParts(items, [{ id: "b", role: "pay" }, { id: "l", role: "pay" }, { id: "k", role: "plant" }])).toEqual([
      { label: "Plants", names: "The key" }, { label: "Pays off", names: "Tom's lie, The bell" },
    ]);
    expect(payoffParts(items, [{ id: "k", role: "remind" }])).toEqual([{ label: "Reminds", names: "The key" }]);
  });

  it("leaves out a mark whose item isn't in the list", () => {
    expect(payoffParts(items, [{ id: "gone", role: "plant" }])).toEqual([]);
    expect(payoffParts([], [{ id: "k", role: "plant" }])).toEqual([]);
  });
});
