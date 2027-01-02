import { expect, it } from "vitest";
import type { PayoffGroup, PayoffPlace, PayoffRow } from "../shared/payoffs";
import type { SceneColumn } from "../shared/plotThreads";
import type { SceneMeta } from "../shared/types";
import { joint, payoffState, placeRuns, startingScene } from "./payoffSummary";

const place = (scene_id: string, role: PayoffPlace["role"], at: number | null = 0): PayoffPlace => ({ scene_id, role, order: 0, at });
const row = (group: PayoffGroup, over: Partial<PayoffRow> = {}): PayoffRow =>
  ({ id: "k", group, places: [place("a", "plant")], loose: [], after_last: 41_000, ...over });

it("says how an item stands", () => {
  expect(payoffState(row("unpaid"))).toBe("Not paid off; 41,000 words to the end.");
  expect(payoffState(row("unpaid", { after_last: 1 }))).toBe("Not paid off; 1 word to the end.");
  expect(payoffState(row("unpaid", { after_last: 0 }))).toBe("Not paid off; its last scene ends the book.");
  expect(payoffState(row("unpaid", { places: [place("a", "plant", null)], after_last: null }))).toBe("Not paid off; none of its scenes are in the text yet.");
  expect(payoffState(row("early"))).toBe("Paid off before it's planted.");
  expect(payoffState(row("unplanted"))).toBe("No scene plants it.");
  expect(payoffState(row("open"))).toBe("Left open on purpose.");
  expect(payoffState(row("paid"))).toBe("");
  expect(payoffState(row("unplaced", { places: [] }))).toBe("No scene card carries it yet.");
  expect(payoffState(row("unplaced", { places: [], loose: ["a"] }))).toBe("");
});

it("puts neighbouring scenes that do the same in one sentence", () => {
  const places = [place("a", "plant"), place("b", "remind"), place("c", "remind"), place("d", "pay"), place("e", "remind")];
  expect(placeRuns(places).map(({ verb, places }) => [verb, places.map((p) => p.scene_id).join("")]))
    .toEqual([["Planted", "a"], ["Reminded", "bc"], ["Paid off", "d"], ["Reminded", "e"]]);
  expect([0, 1, 2].map((i) => joint(i, 3))).toEqual(["", ", ", " and "]);
});

it("starts at the chapter open in Write, or the nearest before it with a card", () => {
  const chapters = [{ id: "one" }, { id: "two" }, { id: "three" }, { id: "four" }];
  const column = (id: string | null, chapter_id: string | null) => ({ chapter_id, scene: id && { id }, words: 0, at: 0 }) as unknown as SceneColumn<SceneMeta>;
  const columns = [column("a", "two"), column("b", "two"), column(null, "three"), column("c", "four"), column("loose", null)];
  expect(startingScene(columns, chapters, "two")).toBe("b");
  expect(startingScene(columns, chapters, "three")).toBe("b");
  expect(startingScene(columns, chapters, "four")).toBe("c");
  expect(startingScene(columns, chapters, "one")).toBe("a");
  expect(startingScene(columns, chapters, undefined)).toBe("a");
  expect(startingScene([column("loose", null)], chapters, "one")).toBeNull();
});
