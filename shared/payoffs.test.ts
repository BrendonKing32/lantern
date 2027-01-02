import { describe, expect, it } from "vitest";
import { knownBy, payoffParts, payoffRows, withoutPayoff } from "./payoffs";
import type { PlacedScene } from "./plotThreads";
import type { PayoffRole, SceneMeta, ScenePlaceholder } from "./types";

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

describe("payoffRows", () => {
  const chapters = [{ id: "one" }, { id: "two" }, { id: "three" }];
  const key = [{ id: "key", left_open: false }];
  type Card = PlacedScene & Pick<SceneMeta, "payoffs">;
  let position = 0;
  /** A card's marks, such as { key: "plant" }. */
  const planned = (id: string, chapter_id: string | null, marks: Record<string, PayoffRole>): Card => ({
    id, chapter_id, in_text: false, passage_index: null, word_count: 0, position: position++,
    payoffs: Object.entries(marks).map(([id, role]) => ({ id, role })),
  });
  const inText = (id: string, chapter: string, index: number, words: number, marks: Record<string, PayoffRole>): Card =>
    ({ ...planned(id, chapter, marks), in_text: true, passage_index: index, word_count: words });
  const passage = (chapter_id: string, passage_index: number, words: number): ScenePlaceholder => ({ chapter_id, passage_index, words, excerpt: "" });
  const group = (scenes: Card[], left_open = false, order = chapters) => payoffRows([{ id: "key", left_open }], scenes, [], order)[0].group;

  it("puts an item in exactly one group", () => {
    const [plant, remind, pay] = [inText("a", "one", 0, 10, { key: "plant" }), inText("b", "two", 0, 10, { key: "remind" }), inText("c", "three", 0, 10, { key: "pay" })];
    expect(group([inText("x", "one", 0, 10, { key: "pay" }), inText("y", "two", 0, 10, { key: "plant" })])).toBe("early");
    expect(group([remind])).toBe("unplanted");
    expect(group([pay])).toBe("unplanted");
    expect(group([remind, pay])).toBe("unplanted");
    expect(group([plant])).toBe("unpaid");
    expect(group([plant, remind])).toBe("unpaid");
    expect(group([plant, remind], true)).toBe("open");
    expect(group([plant, remind, pay])).toBe("paid");
    expect(group([])).toBe("unplaced");
  });

  it("lets Leave open on purpose change only an item that is planted and never paid off", () => {
    const plant = inText("a", "one", 0, 10, { key: "plant" });
    const pay = inText("c", "three", 0, 10, { key: "pay" });
    expect(group([plant, pay], true)).toBe("paid");
    expect(group([pay], true)).toBe("unplanted");
    expect(group([], true)).toBe("unplaced");
  });

  it("goes by the first plant and the first payoff when there are two of either", () => {
    const at = (id: string, chapter: string, role: PayoffRole) => inText(id, chapter, 0, 10, { key: role });
    expect(group([at("a", "one", "plant"), at("b", "two", "plant"), at("c", "three", "pay")])).toBe("paid");
    // Paid off between two plants: the reader had been told by then.
    expect(group([at("a", "one", "plant"), at("b", "two", "pay"), at("c", "three", "plant")])).toBe("paid");
    expect(group([at("a", "one", "pay"), at("b", "two", "plant"), at("c", "three", "pay")])).toBe("early");
  });

  it("reads a plant and a payoff in one chapter by their passages, whatever order the cards were made in", () => {
    const later = inText("later", "one", 2, 10, { key: "pay" });
    const earlier = inText("earlier", "one", 0, 10, { key: "plant" });
    expect(group([later, earlier])).toBe("paid");
    expect(group([inText("x", "one", 0, 10, { key: "pay" }), inText("y", "one", 1, 10, { key: "plant" })])).toBe("early");
  });

  it("counts planned cards, after their chapter's text", () => {
    expect(group([planned("a", "one", { key: "plant" }), planned("b", "two", { key: "pay" })])).toBe("paid");
    expect(group([planned("a", "two", { key: "plant" }), inText("b", "one", 0, 10, { key: "pay" })])).toBe("early");
    const [row] = payoffRows(key, [planned("a", "one", { key: "plant" }), inText("b", "one", 0, 10, { key: "remind" })], [passage("two", 0, 7)], chapters);
    expect(row.places).toEqual([{ scene_id: "b", role: "remind", order: 0, at: 0 }, { scene_id: "a", role: "plant", order: 1, at: null }]);
    // Measured from the last scene that is in the text.
    expect(row.after_last).toBe(7);
    expect(payoffRows(key, [planned("a", "one", { key: "plant" })], [passage("two", 0, 7)], chapters)[0].after_last).toBeNull();
  });

  it("follows a chapter that is moved so that the payoff comes first", () => {
    const scenes = [inText("a", "one", 0, 10, { key: "plant" }), inText("b", "two", 0, 20, { key: "pay" })];
    expect(group(scenes)).toBe("paid");
    expect(group(scenes, false, [chapters[1], chapters[0], chapters[2]])).toBe("early");
  });

  it("leaves cards in no chapter out of the order", () => {
    const loose = planned("loose", null, { key: "pay" });
    expect(payoffRows(key, [loose], [], chapters)).toEqual([{ id: "key", group: "unplaced", places: [], loose: ["loose"], after_last: null }]);
    expect(payoffRows(key, [loose, inText("a", "one", 0, 10, { key: "plant" })], [], chapters)[0]).toMatchObject({ group: "unpaid", loose: ["loose"] });
    expect(group([planned("gone", "deleted", { key: "pay" })])).toBe("unplaced");
  });

  it("lists items by where they first come, then those with no place as they were added", () => {
    const items = ["none", "late", "early", "also"].map((id) => ({ id, left_open: false }));
    const scenes = [inText("b", "two", 0, 10, { late: "plant" }), inText("a", "one", 0, 10, { early: "plant", unknown: "pay" })];
    expect(payoffRows(items, scenes, [], chapters).map(({ id }) => id)).toEqual(["early", "late", "none", "also"]);
  });

  it("knows what the reader has been told by the end of a scene", () => {
    const items = ["key", "lie", "bell"].map((id) => ({ id, left_open: false }));
    const rows = payoffRows(items, [
      inText("a", "one", 0, 10, { key: "plant", bell: "remind" }),
      inText("b", "two", 0, 10, { lie: "plant", key: "pay" }),
      inText("c", "three", 0, 10, { bell: "plant" }),
    ], [], chapters);
    expect(knownBy(rows, 0)).toEqual({ waiting: ["key"], paid: [] });
    expect(knownBy(rows, 1)).toEqual({ waiting: ["lie"], paid: ["key"] });
    expect(knownBy(rows, 2)).toEqual({ waiting: ["bell", "lie"], paid: ["key"] });
  });
});

it("takes a deleted item off the cards that carry it, and leaves the others as they are", () => {
  const cards = [{ id: "a", payoffs: [{ id: "k", role: "plant" as const }, { id: "l", role: "pay" as const }] }, { id: "b", payoffs: [] }];
  const after = withoutPayoff(cards, "k");
  expect(after[0].payoffs).toEqual([{ id: "l", role: "pay" }]);
  expect(after[1]).toBe(cards[1]);
});
