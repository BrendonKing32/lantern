import { describe, expect, it } from "vitest";
import { circleLayout, joinedEntries, LABEL_ROOM, lineLabel, NAME_ROOM, textWidth, wrapText, type MapCircle, type Point, type Size } from "./relationshipMap";
import type { BibleKind } from "../shared/types";

const entry = (id: string, kind: BibleKind = "character") => ({ id, kind });
const rel = (from: string, to: string) => ({ from, to });
const KINDS: BibleKind[] = ["character", "place", "thing", "note"];
const many = (n: number, prefix = "e") => Array.from({ length: n }, (_, i) => entry(`${prefix}${String(i).padStart(3, "0")}`, KINDS[i % 4]));

/** Any two names or labels that cover part of each other. */
function overlapping(map: MapCircle): string[] {
  const boxes: (Point & Size & { of: string })[] = [
    ...map.places.map((p) => ({ x: p.x, y: p.y, ...NAME_ROOM, of: p.id })),
    ...map.lines.flatMap((l) => (l.label ? [{ ...l.label, ...LABEL_ROOM, of: `${l.from}-${l.to}` }] : [])),
  ];
  return boxes.flatMap((a, i) => boxes.slice(i + 1)
    .filter((b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2)
    .map((b) => `${a.of} / ${b.of}`));
}
const place = (map: MapCircle, id: string) => map.places.find((p) => p.id === id)!;
const radius = (p: Point) => Math.hypot(p.x, p.y);
const turn = (a: Point, b: Point) => {
  const d = Math.abs(Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
  return Math.min(d, 2 * Math.PI - d);
};

describe("circleLayout", () => {
  it.each([1, 2, 5, 12, 60, 100])("puts %i joined entries on one circle, with nothing overlapping and every line's words shown", (n) => {
    const others = many(n);
    const map = circleLayout("m", [entry("m"), ...others], others.map((e) => rel("m", e.id)));
    expect(map.places).toHaveLength(n + 1);
    expect(place(map, "m")).toMatchObject({ x: 0, y: 0, step: 0 });
    const radii = others.map((e) => radius(place(map, e.id)));
    expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(0.5);
    expect(map.lines.filter((l) => l.label)).toHaveLength(n);
    expect(overlapping(map)).toEqual([]);
  });

  it("goes round by kind, then id, from the top", () => {
    const list = [entry("m"), entry("b", "note"), entry("d"), entry("a", "place"), entry("c")];
    const map = circleLayout("m", list, ["a", "b", "c", "d"].map((id) => rel(id, "m")));
    const clockwise = (id: string) => (Math.atan2(place(map, id).y, place(map, id).x) + 2.5 * Math.PI) % (2 * Math.PI);
    expect(["a", "b", "c", "d"].sort((x, y) => clockwise(x) - clockwise(y))).toEqual(["c", "d", "a", "b"]);
  });

  it("gives the same picture whatever order the entries and relationships come in", () => {
    const inner = many(9);
    const outer = many(14, "o");
    const entries = [entry("m"), ...inner, ...outer];
    const relationships = [...inner.map((e) => rel("m", e.id)), ...outer.map((e, i) => rel(e.id, inner[(i * 5) % 9].id)), rel("e001", "e006"), rel("o003", "e002")];
    const map = circleLayout("m", entries, relationships, true);
    const flipped = relationships.map(({ from, to }) => rel(to, from)).reverse();
    expect(circleLayout("m", [...entries].reverse(), flipped, true)).toEqual(map);
  });

  it("draws one line between two entries, however many relationships they have", () => {
    const map = circleLayout("m", [entry("m"), entry("t")], [rel("m", "t"), rel("t", "m"), rel("m", "t")], true);
    expect(map.lines).toHaveLength(1);
    expect(map.lines[0]).toMatchObject({ from: "m", to: "t" });
  });

  it("leaves out entries that are gone, and those joined to nobody", () => {
    const map = circleLayout("m", [entry("m"), entry("t"), entry("alone")], [rel("m", "t"), rel("m", "gone"), rel("m", "m")]);
    expect(map.places.map((p) => p.id)).toEqual(["m", "t"]);
    expect([...joinedEntries([entry("m"), entry("alone")], [rel("m", "gone")]).keys()]).toEqual([]);
  });

  it("with two steps, puts further entries on an outer circle near the one they come through", () => {
    const inner = many(8);
    const outer = many(16, "o");
    const map = circleLayout("m", [entry("m"), ...inner, ...outer],
      [...inner.map((e) => rel("m", e.id)), ...outer.map((e, i) => rel(inner[i % 8].id, e.id))], true);
    expect(overlapping(map)).toEqual([]);
    const ring = radius(place(map, "e000"));
    outer.forEach((e, i) => {
      const at = place(map, e.id);
      expect(at.step).toBe(2);
      expect(radius(at)).toBeGreaterThan(ring + NAME_ROOM.h);
      const nearest = [...inner].sort((a, b) => turn(at, place(map, a.id)) - turn(at, place(map, b.id)))[0];
      expect(nearest.id).toBe(inner[i % 8].id);
    });
    expect(map.lines).toHaveLength(24);
    expect(circleLayout("m", [entry("m"), ...inner, ...outer], [rel("m", "e000"), rel("e000", "o000")]).places).toHaveLength(2);
  });

  it.each([
    ["one entry with 60 others", 3, 60, () => 0],
    ["60 entries spread unevenly", 12, 60, (i: number) => (i * i) % 12],
    ["100 joined entries, each with others", 100, 200, (i: number) => i % 100],
  ])("with two steps, keeps names apart: %s", (_, innerCount, outerCount, through) => {
    const inner = many(innerCount);
    const outer = many(outerCount, "o");
    const map = circleLayout("m", [entry("m"), ...inner, ...outer],
      [...inner.map((e) => rel("m", e.id)), ...outer.map((e, i) => rel(inner[through(i)].id, e.id))], true);
    expect(overlapping(map)).toEqual([]);
    expect(map.lines.filter((l) => !l.label)).toEqual([]);
  });

  it("with two steps, joins entries of the inner circle to each other, bending round the middle", () => {
    const map = circleLayout("m", [entry("m"), entry("a"), entry("b")], [rel("m", "a"), rel("m", "b"), rel("a", "b")], true);
    const line = map.lines.find((l) => l.from !== "m")!;
    expect(line).toMatchObject({ from: "a", to: "b" });
    // Top and bottom, so straight down would go through the middle.
    const middle = (place(map, "a").x + 2 * line.bend!.x + place(map, "b").x) / 4;
    expect(Math.abs(middle)).toBeGreaterThan(NAME_ROOM.w / 2);
    expect(line.label).not.toBeNull();
    expect(overlapping(map)).toEqual([]);
    expect(map.bounds.right).toBeGreaterThanOrEqual(Math.max(...map.places.map((p) => p.x)) + NAME_ROOM.w / 2);
  });
});

describe("words on the map", () => {
  it("fits a long name into its lines, breaking a word only when it must", () => {
    expect(wrapText("Mara", 9, 2)).toEqual(["Mara"]);
    expect(wrapText("Captain Eleanor Whitlock", 9, 2)).toEqual(["Captain Eleanor", "Whitlock"]);
    for (const name of ["The Honourable Company of Merchant Adventurers of the Northern Isles", "W".repeat(120), "灯".repeat(40), "a ".repeat(60)]) {
      const lines = wrapText(name, 9, 2);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/…$/);
      for (const line of lines) expect(textWidth(line)).toBeLessThanOrEqual(9);
    }
  });

  it("cuts a line's words to 24 characters and counts the rest", () => {
    expect(lineLabel(["sister of"])).toBe("sister of");
    expect(lineLabel(["sister of", "owes money to", "hides from"])).toBe("sister of +2");
    const cut = lineLabel(["was once engaged to the brother of", "knows"]);
    expect(cut).toBe("was once engaged to the… +1");
    expect(cut.replace(" +1", "")).toHaveLength(24);
  });
});
