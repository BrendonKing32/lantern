import { expect, it } from "vitest";
import { threadLine } from "./plotThreads";

it("names a card's threads in the novel's order, marks the resolved ones, and skips a thread it can't name", () => {
  const threads = [{ id: "a", name: "The debt" }, { id: "b", name: "Mara and Tom" }, { id: "c", name: "The storm" }];
  expect(threadLine(threads, [{ id: "b", resolves: true }, { id: "a", resolves: false }, { id: "gone", resolves: false }]))
    .toBe("The debt, Mara and Tom (resolved here)");
  expect(threadLine(threads, [])).toBe("");
  expect(threadLine([], [{ id: "a", resolves: true }])).toBe("");
});
