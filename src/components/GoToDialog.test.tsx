import { describe, expect, it } from "vitest";
import { goToStatus } from "./GoToDialog";

describe("what Go to says it found", () => {
  const state = { hint: "a novel", typed: true, shown: 3, found: 3, loading: false, missing: false };
  it("counts the places", () => {
    expect(goToStatus(state)).toBe("3 places.");
    expect(goToStatus({ ...state, shown: 1, found: 1 })).toBe("1 place.");
    expect(goToStatus({ ...state, shown: 12, found: 1200 })).toBe("12 of 1,200 places.");
  });
  it("waits for the cards before saying there's nothing", () => {
    expect(goToStatus({ ...state, shown: 0, found: 0, loading: true })).toBe("Looking…");
    expect(goToStatus({ ...state, shown: 0, found: 0 })).toBe("Nothing has that name.");
  });
  it("says when cards and threads can't be had", () => {
    expect(goToStatus({ ...state, missing: true })).toBe("3 places. Scene cards and threads aren't all on this device. Reconnect to find them.");
  });
  it("explains itself before anything is typed", () => {
    expect(goToStatus({ ...state, typed: false, shown: 0, found: 0 })).toBe("Type part of a name: a novel.");
    expect(goToStatus({ ...state, typed: false, shown: 2, found: 0 })).toBe("Places you went to lately.");
  });
});
