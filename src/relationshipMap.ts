// The layout of the relationship map (docs/design/relationship-map.md): where one entry's circle, or
// everyone's map, puts each name, line and label. No DOM. Positions come only from the entries' ids and kinds and from who is
// joined to whom, so the same guide always gives the same picture and renaming someone moves nobody:
// every name has the same room, whatever its length, and is fitted into it afterwards.

import { BIBLE_KINDS, type BibleKind, type EntryRelationship } from "../shared/types";

export interface Point { x: number; y: number }
export interface Size { w: number; h: number }

/** The room each name has, and each line's words. */
export const NAME_ROOM: Size = { w: 148, h: 62 };
export const LABEL_ROOM: Size = { w: 124, h: 32 };
/** The space kept between any two of them. */
const GAP = 6;

type MapEntry = { id: string; kind: BibleKind };
type Ends = Pick<EntryRelationship, "from" | "to">;

export interface MapPlace extends Point {
  id: string;
  /** How many relationships away from the entry in the middle. */
  step: 0 | 1 | 2;
}
export interface MapLine {
  /** The end nearer the middle, whose card the line's words come from. */
  from: string;
  to: string;
  /** Where the line bends to, so that it doesn't seem to pass through the entry in the middle. */
  bend: Point | null;
  /** The middle of the line's words. Null when there's no room for them on the map. */
  label: Point | null;
}
/** What's drawn: names, the lines between them, and how far it all reaches. */
export interface MapDrawing {
  places: (Point & { id: string })[];
  lines: MapLine[];
  bounds: Box;
}
export interface MapCircle extends MapDrawing { places: MapPlace[] }

/** Who each entry is joined to. Entries joined to nobody aren't in it. */
export function joinedEntries(entries: readonly { id: string }[], relationships: readonly Ends[]): Map<string, Set<string>> {
  const known = new Set(entries.map((e) => e.id));
  const joined = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    const list = joined.get(a);
    if (list) list.add(b);
    else joined.set(a, new Set([b]));
  };
  for (const { from, to } of relationships) {
    if (from === to || !known.has(from) || !known.has(to)) continue;
    add(from, to);
    add(to, from);
  }
  return joined;
}

/** One entry in the middle and those joined to it on a circle around it, with **Two steps** and those joined to them on another. */
export function circleLayout(centre: string, entries: readonly MapEntry[], relationships: readonly Ends[], twoSteps = false): MapCircle {
  const joined = joinedEntries(entries, relationships);
  const kinds = new Map(entries.map((e) => [e.id, BIBLE_KINDS.indexOf(e.kind)]));
  const byKind = (a: string, b: string) => kinds.get(a)! - kinds.get(b)! || (a < b ? -1 : a > b ? 1 : 0);
  const near = [...(joined.get(centre) ?? [])].sort(byKind);

  const boxes = [box({ x: 0, y: 0 }, NAME_ROOM)];
  const places: MapPlace[] = [{ id: centre, step: 0, x: 0, y: 0 }];
  const at = new Map<string, Point>([[centre, { x: 0, y: 0 }]]);
  const lines: MapLine[] = [];
  /** Put a circle's entries down at the smallest size where nothing overlaps, each with its line to `parent`. */
  const ring = (ids: string[], step: 1 | 2, least: number, parent: (id: string) => string, spread: (radius: number) => number[] | null) => {
    if (!ids.length) return 0;
    for (let radius = least, tries = 0; ; radius *= 1.04, tries++) {
      const angles = spread(radius);
      if (!angles) continue;
      const points = angles.map((a) => rounded({ x: radius * Math.cos(a), y: radius * Math.sin(a) }));
      const names = points.map((p) => box(p, NAME_ROOM));
      if (overlaps([...boxes, ...names])) continue;
      const choices = [false, true].map((crowded) => points.map((p, i) => labelBeside(p, at.get(parent(ids[i]))!, crowded)));
      const fits = choices.find((labels) => !overlaps([...boxes, ...names, ...labels.map((p) => box(p, LABEL_ROOM))]));
      // Far more tries than any guide needs. Past them the names still have their room, but some words may not.
      const enough = tries > 80;
      if (!fits && !enough) continue;
      const labels = fits ?? choices[1];
      boxes.push(...names);
      ids.forEach((id, i) => {
        at.set(id, points[i]);
        places.push({ id, step, ...points[i] });
        const label = !fits && boxes.some((b) => touching(b, box(labels[i], LABEL_ROOM))) ? null : labels[i];
        if (label) boxes.push(box(label, LABEL_ROOM));
        lines.push({ from: parent(id), to: id, bend: null, label });
      });
      return radius;
    }
  };

  const radius = ring(near, 1, 110, () => centre, (r) => {
    const length = lengthOf(r);
    return length < near.length ? null : near.map((_, i) => angleAt((i * length) / near.length, r));
  });

  if (twoSteps) {
    // Each further entry goes near the first entry of the inner circle that it's joined to.
    const through = new Map<string, string>();
    const groups = near.map((id) => [...joined.get(id)!].filter((o) => !at.has(o) && !through.has(o)).sort(byKind)
      .map((o) => { through.set(o, id); return o; }));
    const angleOf = (id: string) => Math.atan2(at.get(id)!.y, at.get(id)!.x);
    const filled = near.map((id, i) => ({ angle: angleOf(id), ids: groups[i] })).filter((g) => g.ids.length);
    const far = filled.flatMap((g) => g.ids);
    ring(far, 2, radius + 100, (id) => through.get(id)!, (r) => spreadGroups(filled, r));

    // The rest of what the inner circle's entries are joined to: each other, or an entry placed near another.
    const drawn = new Set(lines.map((l) => pairKey(l.from, l.to)));
    for (const from of near) {
      for (const to of [...joined.get(from)!].sort(byKind)) {
        if (drawn.has(pairKey(from, to))) continue;
        drawn.add(pairKey(from, to));
        const bend = bendAround(at.get(from)!, at.get(to)!);
        const label = [0.5, 0.4, 0.6, 0.3, 0.7, 0.25, 0.75].map((t) => rounded(along(at.get(from)!, bend, at.get(to)!, t)))
          .find((p) => !boxes.some((b) => touching(b, box(p, LABEL_ROOM)))) ?? null;
        if (label) boxes.push(box(label, LABEL_ROOM));
        lines.push({ from, to, bend, label });
      }
    }
  }

  // A bend can reach past the names.
  const bends = lines.flatMap((l) => (l.bend ? [box(l.bend, { w: 0, h: 0 })] : []));
  return { places, lines, bounds: around([...boxes, ...bends]) };
}

// ---------- everyone ----------

/** The most joined entries that **Everyone** draws. */
export const MAX_EVERYONE = 400;
const ROUNDS = 300;
/** How far apart joined names settle, across and down: more across, as names are wide. */
const SPREAD: Size = { w: 130, h: 85 };
/** How strongly a group is drawn in towards its middle, so that it's compact and its names can be read. */
const INWARD = 0.4;
/** The space between groups, and how much wider than tall the rows of them are. */
const GROUP_GAP = 48;
const ROWS_SHAPE = 1.7;

/**
 * Everyone joined to anyone. Those joined to each other are a group, laid out by itself, and the groups
 * are in rows, largest first. Entries joined to nobody aren't in it, so adding one moves nobody.
 */
export function everyoneLayout(entries: readonly { id: string }[], relationships: readonly Ends[]): MapDrawing {
  const joined = joinedEntries(entries, relationships);
  const groups = joinedGroups(joined).map((ids) => {
    const points = groupLayout(ids, joined);
    return { ids, points, bounds: around(points.map((p) => box(p, NAME_ROOM))) };
  });

  const width = (b: Box) => b.right - b.left;
  const height = (b: Box) => b.bottom - b.top;
  const area = groups.reduce((sum, { bounds: b }) => sum + (width(b) + GROUP_GAP) * (height(b) + GROUP_GAP), 0);
  const across = Math.max(Math.sqrt(area * ROWS_SHAPE), ...groups.map((g) => width(g.bounds)));
  const rows: (typeof groups)[] = [];
  let used = Infinity;
  for (const group of groups) {
    if (used + width(group.bounds) > across) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1].push(group);
    used += width(group.bounds) + GROUP_GAP;
  }

  const places: MapDrawing["places"] = [];
  let top = 0;
  for (const row of rows) {
    const tall = Math.max(...row.map((g) => height(g.bounds)));
    let left = 0;
    for (const { ids, points, bounds } of row) {
      const [dx, dy] = [left - bounds.left, top + (tall - height(bounds)) / 2 - bounds.top];
      ids.forEach((id, i) => places.push({ id, ...rounded({ x: points[i].x + dx, y: points[i].y + dy }) }));
      left += width(bounds) + GROUP_GAP;
    }
    top += tall + GROUP_GAP;
  }
  const lines = groups.flatMap(({ ids }) => ids.flatMap((from) =>
    [...joined.get(from)!].filter((to) => from < to).sort().map((to): MapLine => ({ from, to, bend: null, label: null }))));
  return { places, lines, bounds: around(places.map((p) => box(p, NAME_ROOM))) };
}

/**
 * The lines of a drawing of the whole book that are there at one point in it. `joined` is who is joined to
 * whom then. Everyone stays where they are, and those joined to nobody at that point are `apart`.
 */
export function drawingAt({ places, lines }: MapDrawing, joined: ReadonlyMap<string, ReadonlySet<string>>) {
  return {
    places,
    lines: lines.filter((l) => joined.get(l.from)?.has(l.to)),
    apart: new Set(places.filter((p) => !joined.has(p.id)).map((p) => p.id)),
  };
}

/** How the relationships at one chapter differ from those at another: "2 more than in chapter 11, 1 fewer." */
export function changeWords(now: ReadonlySet<string>, before: ReadonlySet<string>, chapter: number): string {
  const more = [...now].filter((id) => !before.has(id)).length;
  const fewer = [...before].filter((id) => !now.has(id)).length;
  const than = `than in chapter ${chapter}`;
  if (!more && !fewer) return `The same as in chapter ${chapter}.`;
  return more ? `${more} more ${than}${fewer ? `, ${fewer} fewer` : ""}.` : `${fewer} fewer ${than}.`;
}

/** The entries that can be reached from each other, each group in id order, largest first. */
function joinedGroups(joined: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const first of [...joined.keys()].sort()) {
    if (seen.has(first)) continue;
    seen.add(first);
    const group = [first];
    // The group grows as it's gone through.
    for (const id of group) {
      for (const other of joined.get(id)!) {
        if (seen.has(other)) continue;
        seen.add(other);
        group.push(other);
      }
    }
    groups.push(group.sort());
  }
  // Groups of one size stay in the order of their first ids.
  return groups.sort((a, b) => b.length - a.length);
}

/** One group: all pushed apart and joined ones pulled together, for a fixed number of rounds, then names moved off each other. */
function groupLayout(ids: string[], joined: ReadonlyMap<string, ReadonlySet<string>>): Point[] {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const pairs = ids.flatMap((id, i) => [...joined.get(id)!].map((o) => index.get(o)!).filter((j) => i < j).sort((a, b) => a - b).map((j) => [i, j]));
  // Counted in SPREADs, so that joined entries settle about 1 apart.
  const size = Math.sqrt(n);
  const x = ids.map((id) => size * Math.cos(angleFrom(id)));
  const y = ids.map((id) => size * Math.sin(angleFrom(id)));
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  for (let round = 0; round < ROUNDS; round++) {
    px.fill(0);
    py.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = x[i] - x[j];
        const dy = y[i] - y[j];
        const push = 1 / Math.max(dx * dx + dy * dy, 0.0001);
        px[i] += dx * push;
        py[i] += dy * push;
        px[j] -= dx * push;
        py[j] -= dy * push;
      }
    }
    for (const [i, j] of pairs) {
      const dx = x[i] - x[j];
      const dy = y[i] - y[j];
      const pull = Math.sqrt(dx * dx + dy * dy);
      px[i] -= dx * pull;
      py[i] -= dy * pull;
      px[j] += dx * pull;
      py[j] += dy * pull;
    }
    for (let i = 0; i < n; i++) {
      px[i] -= x[i] * INWARD;
      py[i] -= y[i] * INWARD;
    }
    // Each round moves an entry less far than the one before, so that it settles.
    const most = (size / 4) * (1 - round / ROUNDS);
    for (let i = 0; i < n; i++) {
      const length = Math.sqrt(px[i] * px[i] + py[i] * py[i]);
      if (!length) continue;
      const step = Math.min(length, most) / length;
      x[i] += px[i] * step;
      y[i] += py[i] * step;
    }
  }
  return apart(ids.map((_, i) => ({ x: x[i] * SPREAD.w, y: y[i] * SPREAD.h })));
}

/** An angle that depends on an id alone. */
function angleFrom(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  // Ids that differ only at the end would otherwise be side by side.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32) * 2 * Math.PI;
}

/** Points moved as far as it takes for their names not to overlap. */
function apart(points: Point[]): Point[] {
  const at = points.map((p) => ({ ...p }));
  // A little more than the gap, so that rounding doesn't use it up.
  const [w, h] = [NAME_ROOM.w + GAP + 1, NAME_ROOM.h + GAP + 1];
  for (let pass = 0; ; pass++) {
    let moved = false;
    for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[j].x - at[i].x;
        const dy = at[j].y - at[i].y;
        const [overX, overY] = [w - Math.abs(dx), h - Math.abs(dy)];
        // What's left of a push can be too small to matter.
        if (overX <= 0.01 || overY <= 0.01) continue;
        moved = true;
        if (overX / w < overY / h) {
          const by = (dx < 0 ? -overX : overX) / 2;
          at[i].x -= by;
          at[j].x += by;
        } else {
          const by = (dy < 0 ? -overY : overY) / 2;
          at[i].y -= by;
          at[j].y += by;
        }
      }
    }
    if (!moved) return at;
    // Where names are too crowded to sort out between themselves, the whole group grows until they can.
    if (pass > 30) for (const p of at) { p.x *= 1.03; p.y *= 1.03; }
  }
}

export const pairKey = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

const rounded = ({ x, y }: Point): Point => ({ x: Math.round(x * 10) / 10 || 0, y: Math.round(y * 10) / 10 || 0 });

// ---------- around a circle ----------

// Names are wide and short, so they can be closer together at a circle's sides than at its top and
// bottom. Positions are counted in names: `UPTO[i]` is how many fit, on a circle of radius 1, in the
// first i steps clockwise from the top.
const STEPS = 720;
const TOP = -Math.PI / 2;
const UPTO: number[] = [0];
for (let i = 0; i < STEPS; i++) {
  const a = TOP + ((i + 0.5) / STEPS) * 2 * Math.PI;
  const need = Math.max(Math.abs(Math.sin(a)) / (NAME_ROOM.w + GAP), Math.abs(Math.cos(a)) / (NAME_ROOM.h + GAP));
  UPTO.push(UPTO[i] + (need * 2 * Math.PI) / STEPS);
}
/** How many names fit around a circle. */
const lengthOf = (radius: number) => UPTO[STEPS] * radius;

function angleAt(position: number, radius: number): number {
  const length = lengthOf(radius);
  const target = (((position % length) + length) % length) / radius;
  let lo = 0;
  let hi = STEPS;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (UPTO[mid] <= target) lo = mid;
    else hi = mid;
  }
  return TOP + ((lo + (target - UPTO[lo]) / (UPTO[hi] - UPTO[lo])) / STEPS) * 2 * Math.PI;
}

function positionAt(angle: number, radius: number): number {
  const turn = (((angle - TOP) / (2 * Math.PI)) % 1 + 1) % 1;
  const i = Math.min(STEPS - 1, Math.floor(turn * STEPS));
  return (UPTO[i] + (UPTO[i + 1] - UPTO[i]) * (turn * STEPS - i)) * radius;
}

/** Angles for the outer circle: each group side by side, as near its own angle as the others leave room for. Null when they don't fit. */
function spreadGroups(groups: { angle: number; ids: string[] }[], radius: number): number[] | null {
  const length = lengthOf(radius);
  if (groups.reduce((n, g) => n + g.ids.length, 0) > length) return null;
  const wanted = groups.map((g) => positionAt(g.angle, radius));
  // Positions are worked out along a line, so try cutting the circle before each group in turn.
  for (let cut = 0; cut < groups.length; cut++) {
    const order = groups.map((_, i) => (cut + i) % groups.length);
    const starts = pushApart(order.map((g) => {
      const size = groups[g].ids.length;
      return { size, start: wanted[g] + (wanted[g] < wanted[cut] ? length : 0) - size / 2 };
    }));
    const last = groups[order[order.length - 1]].ids.length + starts[starts.length - 1];
    if (last - starts[0] > length) continue;
    const angles: number[][] = [];
    order.forEach((g, i) => { angles[g] = groups[g].ids.map((_, n) => angleAt(starts[i] + n + 0.5, radius)); });
    return angles.flat();
  }
  return null;
}

/** Blocks along a line, moved as little as they can be so that none covers the next. */
function pushApart(blocks: { size: number; start: number }[]): number[] {
  const runs: { start: number; size: number; sum: number; count: number }[] = [];
  for (const { size, start } of blocks) {
    let run = { start, size, sum: start, count: 1 };
    for (let before = runs[runs.length - 1]; before && before.start + before.size > run.start; before = runs[runs.length - 1]) {
      runs.pop();
      // Each start in a run is measured back to where the run itself would begin.
      const sum = before.sum + run.sum - before.size * run.count;
      const count = before.count + run.count;
      run = { start: sum / count, size: before.size + run.size, sum, count };
    }
    runs.push(run);
  }
  const starts: number[] = [];
  let next = 0;
  for (const run of runs) {
    let at = run.start;
    for (let i = 0; i < run.count; i++) {
      starts.push(at);
      at += blocks[next++].size;
    }
  }
  return starts;
}

// ---------- lines and their words ----------

/**
 * A line's words go beside the entry it leads to, clear of its name. On a crowded circle, names at the
 * sides are one above another, so there the words go to the left or right of the name, never under it.
 */
function labelBeside(p: Point, from: Point, crowded: boolean): Point {
  const length = Math.hypot(from.x - p.x, from.y - p.y) || 1;
  const [ux, uy] = [(from.x - p.x) / length, (from.y - p.y) / length];
  const across = ((NAME_ROOM.w + LABEL_ROOM.w) / 2 + GAP) / Math.abs(ux || 1e-9);
  const down = ((NAME_ROOM.h + LABEL_ROOM.h) / 2 + GAP) / Math.abs(uy || 1e-9);
  const atSide = Math.abs(p.x) * (NAME_ROOM.w + GAP) > Math.abs(p.y) * (NAME_ROOM.h + GAP);
  const clear = !crowded ? Math.min(across, down) : atSide ? across : down;
  // Rounding must not bring them back together.
  return rounded({ x: p.x + ux * (clear + 0.2), y: p.y + uy * (clear + 0.2) });
}

/** The point a straight line should bend to so as to miss the middle, or null when it already does. */
function bendAround(a: Point, b: Point): Point | null {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = Math.hypot(dx, dy) || 1;
  // How far the middle is to one side of the line, and where along it that is.
  const side = (a.x * dy - a.y * dx) / length;
  const t = -(a.x * dx + a.y * dy) / (length * length);
  const reach = ({ w, h }: Size) => (Math.abs(dy) * w + Math.abs(dx) * h) / (2 * length) + GAP;
  if (t <= 0 || t >= 1 || Math.abs(side) >= reach(NAME_ROOM)) return null;
  const room = reach(NAME_ROOM) + reach(LABEL_ROOM);
  // At t the curve moves 2t(1 - t) of the way that its bend does.
  const push = ((side < 0 ? -room : room) - side) / (2 * t * (1 - t));
  return rounded({ x: (a.x + b.x) / 2 + (dy / length) * push, y: (a.y + b.y) / 2 - (dx / length) * push });
}

/** A point on a line, `t` of the way along it. */
function along(a: Point, bend: Point | null, b: Point, t: number): Point {
  const mid = bend ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
  return { x: p * a.x + q * mid.x + r * b.x, y: p * a.y + q * mid.y + r * b.y };
}

// ---------- room ----------

interface Box { left: number; top: number; right: number; bottom: number }
const box = ({ x, y }: Point, { w, h }: Size): Box => ({ left: x - w / 2, top: y - h / 2, right: x + w / 2, bottom: y + h / 2 });
const touching = (a: Box, b: Box) =>
  a.left < b.right + GAP / 2 && b.left < a.right + GAP / 2 && a.top < b.bottom + GAP / 2 && b.top < a.bottom + GAP / 2;

/** The smallest box that holds them all. */
const around = (boxes: readonly Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)),
});

function overlaps(boxes: Box[]): boolean {
  const sorted = [...boxes].sort((a, b) => a.left - b.left);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].left < sorted[i].right + GAP / 2; j++) {
      if (touching(sorted[i], sorted[j])) return true;
    }
  }
  return false;
}

// ---------- fitting words into their room ----------

const NARROW = /[ .,:;'’‘!|()[\]ijlftrI1-]/;
const WIDE = /[mwMW@%&—]/;
/** About how wide some text is, in ems, erring wide. Not measured, so a font that loads late changes nothing. */
export function textWidth(text: string): number {
  let width = 0;
  for (const c of text) {
    const code = c.codePointAt(0)!;
    if (code >= 0x300 && code <= 0x36f) continue; // accents over the letter before
    width += code >= 0x1100 ? (code >= 0x2000 && code < 0x2e80 ? 0.6 : 1.05)
      : NARROW.test(c) ? 0.38 : WIDE.test(c) ? 0.95 : c !== c.toLowerCase() ? 0.74 : 0.6;
  }
  return width;
}

/** Text on as many as `most` lines of `width` ems. A longer word is broken, and what doesn't fit ends in "…". */
export function wrapText(text: string, width: number, most: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.trim().split(/\s+/)) {
    if (line && textWidth(`${line} ${word}`) <= width) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (textWidth(word) > width) {
      const start = fitting(word, width);
      lines.push(start);
      word = word.slice(start.length);
    }
    line = word;
  }
  if (line) lines.push(line);
  if (lines.length <= most) return lines;
  return [...lines.slice(0, most - 1), `${fitting(lines.slice(most - 1).join(" "), width - textWidth("…")).trimEnd()}…`];
}

/** The start of some text that fits in `width` ems: at least one letter. */
function fitting(text: string, width: number): string {
  let kept = "";
  for (const c of text) {
    if (kept && textWidth(kept + c) > width) break;
    kept += c;
  }
  return kept;
}

export const MAX_LINE_CHARS = 24;
/** A line's words on the map: the first relationship's, cut to 24 characters, and how many more there are. */
export function lineLabel(words: readonly string[]): string {
  const letters = Array.from(words[0] ?? "");
  const first = letters.length > MAX_LINE_CHARS ? `${letters.slice(0, MAX_LINE_CHARS - 1).join("").trimEnd()}…` : letters.join("");
  return words.length > 1 ? `${first} +${words.length - 1}` : first;
}
