import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { BIBLE_KINDS, type EntryRelationship, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { type ChapterPlaces, chapterWords, entryNames, holdsIn, holdsInPart, relationshipLines, type RelationshipLine } from "../../shared/relationships";
import { isSeriesEntry } from "../../shared/wikilinks";
import { changeWords, circleLayout, drawingAt, everyoneLayout, joinedEntries, LABEL_ROOM, lineLabel, MAX_EVERYONE, NAME_ROOM, textWidth, wrapText, type MapDrawing, type Point } from "../relationshipMap";
import { KIND_LABEL, KIND_ONE } from "./BibleView";
import { EntryOptions, FromSeries, LineText } from "./Relationships";
import type { GuideMap } from "./useGuideMap";
import { useMediaQuery } from "./useMediaQuery";

/** Where only one entry's circle is drawn: **Everyone** is too small to read there. */
const PHONE = "(max-width: 600px)";

interface Props {
  /** The guide this is in. In a novel's, its series' entries and relationships are marked. */
  guide: EntryRelationship["owner"];
  /** The guide's own entries and, in a novel, its series', each as the list has them. */
  entries: GuideEntry[];
  seriesEntries?: SeriesEntry[];
  seriesTitle?: string;
  relationships: EntryRelationship[];
  /** The novel's chapters, for **At**. Left out in a series guide, whose relationships always hold. */
  chapters?: ChapterPlaces;
  /** Null until it's known whether the entries and relationships could be read. */
  loaded: boolean | null;
  map: GuideMap;
  onMap: (change: Partial<GuideMap>) => void;
  /** Open an entry in the list. */
  onOpenEntry: (id: string) => void;
  /** Put the keyboard on the entry in the middle when the map opens. */
  focusOnOpen: boolean;
}

const NO_ENTRIES: SeriesEntry[] = [];
const NO_CHAPTERS: ChapterPlaces = new Map();

/** The Story Guide's **Map**: **Everyone**, or one entry with those it's joined to around it. */
export function RelationshipMap({ guide, entries, seriesEntries = NO_ENTRIES, seriesTitle, relationships, chapters = NO_CHAPTERS, loaded, map, onMap, onOpenEntry, focusOnOpen }: Props) {
  // In the order the list has them.
  const everyone = useMemo<GuideEntry[]>(
    () => [...BIBLE_KINDS.flatMap((kind) => entries.filter((e) => e.kind === kind)), ...seriesEntries], [entries, seriesEntries]);
  const field = useId();
  const atField = useId();
  const phone = useMediaQuery(PHONE);
  const joined = useMemo(() => joinedEntries(everyone, relationships), [everyone, relationships]);
  const joinedList = everyone.filter((e) => joined.has(e.id));
  const centre = joinedList.find((e) => e.id === map.entryId) ?? null;
  const { twoSteps, without } = map;
  // A chapter that has been deleted since it was chosen is the whole book again.
  const at = map.chapterId && chapters.has(map.chapterId) ? map.chapterId : null;
  const held = useMemo(() => (at ? relationships.filter((r) => holdsIn(r, at, chapters)) : relationships), [relationships, at, chapters]);
  const joinedNow = useMemo(() => joinedEntries(everyone, held), [everyone, held]);
  // The entry in the middle stays, whatever its kind.
  const shown = useMemo(
    () => everyone.filter((e) => e.id === centre?.id || !without.includes(e.kind)), [everyone, centre?.id, without]);

  // Laid out again only when who there is or who is joined changes, not when an entry's words do.
  const shape = JSON.stringify([everyone.map((e) => [e.id, e.kind]), relationships.map((r) => [r.from, r.to])]);
  const heldShape = JSON.stringify(held.map((r) => [r.from, r.to]));
  const circle = useMemo(
    () => (centre ? circleLayout(centre.id, shown, held, twoSteps) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shape, heldShape, centre?.id, twoSteps, without]);
  // Kept while one entry is looked at. Always of the whole book: leaving a kind out, or choosing a
  // chapter, only hides what isn't there, so nobody moves.
  const everyoneDrawing = useMemo(() => {
    let made: MapDrawing | undefined;
    return () => (made ??= everyoneLayout(everyone, relationships));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  const drawn = useMemo(() => shown.filter((e) => joined.has(e.id)), [shown, joined]);
  const names = useMemo(() => entryNames(shown), [shown]);
  const linesOf = useCallback(
    (id: string) => relationshipLines(id, held, names, chapters).filter((l) => l.other.id !== id), [held, names, chapters]);
  /** In the whole book, a line that isn't there all through it is dashed. */
  const inPart = useCallback((line: RelationshipLine<EntryRelationship>) => !at && holdsInPart(line.relationship, chapters), [at, chapters]);
  const onEntry = useCallback((entryId: string) => onMap({ entryId }), [onMap]);

  // The chapter the map was at before this one, to say what changed.
  const [before, setBefore] = useState<string | null>(null);
  const moveTo = (chapterId: string | null) => {
    if (chapterId === at) return;
    setBefore(at);
    onMap({ chapterId });
  };
  const onAtKey = (e: KeyboardEvent<HTMLSelectElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Some browsers open the list instead of stepping through it.
    e.preventDefault();
    const stops = [null, ...chapters.keys()];
    const next = stops[stops.indexOf(at) + by];
    if (next !== undefined) moveTo(next);
  };
  /** The relationships the map shows, or would at another chapter. */
  const shownAt = (chapterId: string | null): Set<string> => {
    const list = relationships.filter((r) => r.from !== r.to && names.has(r.from) && names.has(r.to) && (!chapterId || holdsIn(r, chapterId, chapters)));
    if (!centre) return new Set(list.map((r) => r.id));
    const near = new Set([centre.id]);
    if (twoSteps) for (const r of list) {
      if (r.from === centre.id) near.add(r.to);
      if (r.to === centre.id) near.add(r.from);
    }
    return new Set(list.filter((r) => near.has(r.from) || near.has(r.to)).map((r) => r.id));
  };
  const status = () => {
    if (!at) return "";
    const now = shownAt(at);
    const was = before && before !== at ? chapters.get(before) : undefined;
    if (was) return changeWords(now, shownAt(before), was.number);
    const all = shownAt(null).size;
    return `${now.size} of ${all} relationship${all === 1 ? "" : "s"} ${now.size === 1 || all === 1 ? "holds" : "hold"} here.`;
  };

  if (!joinedList.length || (loaded === null && map.entryId && !centre)) {
    return (
      <div className="map">
        <p className="bible-note">
          {loaded === null ? "Opening the map…"
            : loaded ? <>Nobody is joined yet. Open an entry and choose <strong>Add a relationship</strong>.</>
            : "The relationships in this guide didn't load. Reload the page to try again."}
        </p>
      </div>
    );
  }

  const fromSeries = (e: GuideEntry) => guide === "novel" && isSeriesEntry(e);
  const tooMany = !centre && joinedList.length > MAX_EVERYONE;
  return (
    <div className="map">
      <div className="map-bar">
        <button className={`btn btn-quiet map-everyone${centre ? "" : " is-on"}`} aria-pressed={!centre} onClick={() => onMap({ entryId: null })}>Everyone</button>
        <div className="map-entry">
          <label htmlFor={field}>Entry</label>
          <select id={field} value={centre?.id ?? ""} onChange={(e) => onEntry(e.target.value)}>
            {!centre && <option value="">Choose an entry…</option>}
            {BIBLE_KINDS.map((kind) => (
              <EntryOptions key={kind} label={KIND_LABEL[kind]} entries={joinedList.filter((e) => e.kind === kind && !fromSeries(e))} />
            ))}
            <EntryOptions label={seriesTitle ? `From the series “${seriesTitle}”` : "From the series"} entries={joinedList.filter(fromSeries)} />
          </select>
        </div>
        {chapters.size > 0 && (
          <div className="map-entry">
            <label htmlFor={atField}>At</label>
            <select id={atField} value={at ?? ""} onChange={(e) => moveTo(e.target.value || null)} onKeyDown={onAtKey}>
              <option value="">The whole book</option>
              {[...chapters].map(([id, { number, title }]) => <option key={id} value={id}>{number}. {title}</option>)}
            </select>
          </div>
        )}
        {centre && (
          <label className="map-tick">
            <input type="checkbox" checked={twoSteps} onChange={(e) => onMap({ twoSteps: e.target.checked })} />
            Two steps
          </label>
        )}
        <div className="map-kinds" role="group" aria-label="Kinds to show">
          {BIBLE_KINDS.map((kind) => (
            <label key={kind} className="map-tick">
              <input type="checkbox" checked={!without.includes(kind)}
                onChange={(e) => onMap({ without: e.target.checked ? without.filter((k) => k !== kind) : [...without, kind] })} />
              {KIND_LABEL[kind]}
            </label>
          ))}
        </div>
        <span className="desk-spacer" />
        {centre && <button className="btn btn-quiet" onClick={() => onOpenEntry(centre.id)}>Open entry</button>}
      </div>
      {chapters.size > 0 && <p className="map-status" role="status">{status()}</p>}
      {tooMany ? <p className="bible-note">There are too many entries to draw at once. Choose one to see who it's joined to.</p>
        : !drawn.length ? <p className="bible-note">Nobody of the kinds you've ticked is joined. Tick another kind to see more.</p>
        : (centre || !phone) && (
          <Picture guide={guide} drawing={circle ?? everyoneDrawing()} centre={centre} entries={drawn} joined={joinedNow} linesOf={linesOf} inPart={inPart} onEntry={onEntry} focusOnOpen={focusOnOpen} />
        )}
      {centre && circle ? (
        <section className="map-lines" aria-label={`${centre.name}'s relationships`}>
          <h3>{centre.name}</h3>
          {circle.places.length > 1 ? <Lines guide={guide} lines={linesOf(centre.id)} onShow={onEntry} />
            : at && !joinedNow.has(centre.id) ? <p className="bible-note">{centre.name} isn't joined to anyone in {chapterWords(chapters.get(at)!)}.</p>
            : <p className="bible-note">Everyone {centre.name} is joined to is of a kind you've left out.</p>}
          {twoSteps && circle.places.filter((p) => p.step === 1).map(({ id }) => {
            const further = linesOf(id).filter((l) => l.other.id !== centre.id);
            return further.length > 0 && (
              <div key={id}>
                <h4>{names.get(id)}</h4>
                <Lines guide={guide} lines={further} onShow={onEntry} />
              </div>
            );
          })}
        </section>
      ) : <EveryoneLines guide={guide} drawn={drawn} joined={joinedNow} alone={shown.filter((e) => !joined.has(e.id))} linesOf={linesOf} onEntry={onEntry} onOpenEntry={onOpenEntry} />}
    </div>
  );
}

/** Under **Everyone**: each joined entry with its lines, then those joined to nobody at this chapter, or at all. */
function EveryoneLines({ guide, drawn, joined, alone, linesOf, onEntry, onOpenEntry }: {
  guide: EntryRelationship["owner"];
  drawn: GuideEntry[];
  /** Who is joined to whom at the map's chapter. */
  joined: ReadonlyMap<string, ReadonlySet<string>>;
  alone: GuideEntry[];
  linesOf: (id: string) => RelationshipLine<EntryRelationship>[];
  onEntry: (id: string) => void;
  onOpenEntry: (id: string) => void;
}) {
  const each = drawn.map((entry) => ({ entry, lines: linesOf(entry.id) }));
  return (
    <section className="map-lines" aria-label="Everyone's relationships">
      <h3>Everyone</h3>
      {each.filter((e) => e.lines.length).map(({ entry, lines }) => (
        <div key={entry.id}>
          <h4>{entry.name}</h4>
          <Lines guide={guide} lines={lines} onShow={onEntry} />
        </div>
      ))}
      <NameList guide={guide} title="Only joined to kinds you've left out" entries={each.filter((e) => !e.lines.length && joined.has(e.entry.id)).map((e) => e.entry)} onShow={onEntry} />
      <NameList guide={guide} title="Not joined to anyone in this chapter" entries={drawn.filter((e) => !joined.has(e.id))} onShow={onEntry} />
      {/* They have no circle, so their names open them in the list, where they can be joined. */}
      <NameList guide={guide} title="Not joined to anyone" entries={alone} onShow={onOpenEntry} />
    </section>
  );
}

function NameList({ guide, title, entries, onShow }: { guide: EntryRelationship["owner"]; title: string; entries: GuideEntry[]; onShow: (id: string) => void }) {
  if (!entries.length) return null;
  return (
    <div className="map-names">
      <h4>{title} ({entries.length})</h4>
      <ul className="relationship-list">
        {entries.map((e) => (
          <li key={e.id}>
            <button type="button" className="relationship-name" onClick={() => onShow(e.id)}>{e.name}</button>
            {guide === "novel" && isSeriesEntry(e) && <FromSeries />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Lines({ guide, lines, onShow }: { guide: EntryRelationship["owner"]; lines: RelationshipLine<EntryRelationship>[]; onShow: (id: string) => void }) {
  return (
    <ul className="relationship-list">
      {lines.map((line) => (
        <li key={line.relationship.id} className="relationship-text">
          <LineText line={line} onShow={onShow} />
          {line.relationship.owner !== guide && <FromSeries />}
        </li>
      ))}
    </ul>
  );
}

// ---------- the picture ----------

const NAME_SIZE = 14;
const NAME_LEADING = 17;
const KIND_LEADING = 13;
const LABEL_SIZE = 12;
const LABEL_LEADING = 15;
const MIN_SCALE = 0.05;
const MAX_SCALE = 3;
/** How far a pointer moves before it's dragging rather than choosing a name. */
const DRAG = 4;

/** What's in the window onto the map: a point on the map is drawn at `x + scale * point.x`. */
interface View extends Point { scale: number }
interface Room { width: number; height: number }

function fitted({ bounds }: MapDrawing, { width, height }: Room): View {
  const margin = 12;
  const scale = Math.min(1, Math.max(MIN_SCALE, Math.min(
    (width - 2 * margin) / (bounds.right - bounds.left), (height - 2 * margin) / (bounds.bottom - bounds.top))));
  return { scale, x: width / 2 - (scale * (bounds.left + bounds.right)) / 2, y: height / 2 - (scale * (bounds.top + bounds.bottom)) / 2 };
}

/** The view made larger or smaller, with the map under `at` staying there. */
function scaled(view: View, by: number, at: Point): View {
  const scale = Math.min(MAX_SCALE, Math.max(Math.min(MIN_SCALE, view.scale), view.scale * by));
  const real = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * real, y: at.y - (at.y - view.y) * real };
}

function Picture({ guide, drawing, centre, entries, joined, linesOf, inPart, onEntry, focusOnOpen }: {
  guide: EntryRelationship["owner"];
  drawing: MapDrawing;
  /** The entry in the middle. Null for **Everyone**. */
  centre: GuideEntry | null;
  /** Those to draw, in the list's order. Any other in the drawing is left out, with its lines. */
  entries: GuideEntry[];
  /** Who is joined to whom at the map's chapter. Other lines in the drawing are left out. */
  joined: ReadonlyMap<string, ReadonlySet<string>>;
  linesOf: (id: string) => RelationshipLine<EntryRelationship>[];
  /** Whether a relationship holds in only some of the book that's shown. */
  inPart: (line: RelationshipLine<EntryRelationship>) => boolean;
  onEntry: (id: string) => void;
  focusOnOpen: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  // Null while the whole map is fitted in, as it is until the writer moves it or changes its size.
  const [moved, setMoved] = useState<{ drawing: MapDrawing; view: View } | null>(null);
  const view = moved?.drawing === drawing ? moved.view : room ? fitted(drawing, room) : { x: 0, y: 0, scale: 1 };
  // The view as last set, for several moves between two draws.
  const latest = useRef(view);
  latest.current = view;
  const move = (next: View) => {
    latest.current = next;
    setMoved({ drawing, view: next });
  };
  const moveRef = useRef(move);
  moveRef.current = move;

  useLayoutEffect(() => {
    const el = svg.current!;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width && height) setRoom((r) => (r?.width === width && r.height === height ? r : { width, height }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  /** Where on the picture a pointer is. */
  const within = (e: { clientX: number; clientY: number }): Point => {
    const { left, top } = svg.current!.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };
  const zoom = (by: number) => room && move(scaled(latest.current, by, { x: room.width / 2, y: room.height / 2 }));

  // Ctrl or Cmd with the wheel, and a trackpad's pinch, which arrives as one. React's own wheel handler can't stop the page zooming too.
  useEffect(() => {
    const el = svg.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const pixels = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
      moveRef.current(scaled(latest.current, Math.exp(-Math.max(-100, Math.min(100, pixels)) / 200), within(e)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // One pointer drags the picture and two pinch it.
  const pointers = useRef(new Map<number, Point>());
  const start = useRef<Point>({ x: 0, y: 0 });
  const dragging = useRef(false);
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.isPrimary) {
      pointers.current.clear();
      dragging.current = false;
      start.current = within(e);
    }
    pointers.current.set(e.pointerId, within(e));
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const was = pointers.current.get(e.pointerId);
    if (!was) return;
    // Let go of outside the picture, before it was being dragged.
    if (e.buttons === 0) return void pointers.current.delete(e.pointerId);
    const now = within(e);
    if (!dragging.current) {
      if (pointers.current.size < 2 && Math.hypot(now.x - start.current.x, now.y - start.current.y) < DRAG) return;
      dragging.current = true;
      // Only now, or a press on a name would never be a click on it.
      for (const id of pointers.current.keys()) svg.current!.setPointerCapture(id);
    }
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, now);
    const v = latest.current;
    if (!other) return move({ ...v, x: v.x + now.x - was.x, y: v.y + now.y - was.y });
    const apart = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
    const middle = { x: (was.x + other.x) / 2, y: (was.y + other.y) / 2 };
    const next = scaled(v, apart(now) / apart(was), middle);
    move({ ...next, x: next.x + (now.x - was.x) / 2, y: next.y + (now.y - was.y) / 2 });
  };
  const onPointerEnd = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
    // The click that ends a drag comes before this.
    if (!pointers.current.size) window.setTimeout(() => { if (!pointers.current.size) dragging.current = false; });
  };

  /** Bring a name into view when the keyboard reaches it. */
  const reveal = (id: string) => {
    if (!room) return;
    const place = drawing.places.find((p) => p.id === id)!;
    const v = latest.current;
    const [x, y] = [v.x + place.x * v.scale, v.y + place.y * v.scale];
    const [w, h] = [(NAME_ROOM.w / 2) * v.scale + 8, (NAME_ROOM.h / 2) * v.scale + 8];
    const into = (at: number, half: number, size: number) =>
      2 * half > size ? size / 2 - at : at < half ? half - at : at > size - half ? size - half - at : 0;
    const [dx, dy] = [into(x, w, room.width), into(y, h, room.height)];
    if (dx || dy) move({ ...v, x: v.x + dx, y: v.y + dy });
  };

  // A name that was chosen moves to the middle, and the keyboard goes with it.
  const middle = useRef<SVGGElement>(null);
  const follow = useRef(focusOnOpen);
  useLayoutEffect(() => {
    if (follow.current) middle.current?.focus();
    follow.current = false;
  }, [centre?.id]);
  const choose = (id: string) => {
    if (id === centre?.id) return;
    follow.current = true;
    onEntry(id);
  };

  const acts = useRef({ choose, reveal });
  acts.current = { choose, reveal };

  // Not drawn again as the picture moves: there can be hundreds of names.
  const centreId = centre?.id;
  const drawn = useMemo(() => {
    const kept = new Set(entries.map((e) => e.id));
    const { places, lines: held, apart } = drawingAt(drawing, joined);
    const shown = new Map(places.filter((p) => kept.has(p.id)).map((p) => [p.id, p]));
    const lines = held.filter((l) => shown.has(l.from) && shown.has(l.to));
    const words = new Map<string, RelationshipLine<EntryRelationship>[]>();
    const between = (from: string, to: string) => {
      if (!words.has(from)) words.set(from, linesOf(from));
      return words.get(from)!.filter((l) => l.other.id === to);
    };
    const wordsFor = (from: string, to: string) => between(from, to).map((l) => l.before.trim() || `${l.other.name}${l.after}`);
    return (
      <>
        <g aria-hidden="true">
          {lines.map(({ from, to, bend }) => {
            const [a, b] = [shown.get(from)!, shown.get(to)!];
            return <path key={`${from} ${to}`} className={`map-line${between(from, to).every(inPart) ? " is-part" : ""}`} d={`M${a.x} ${a.y}${bend ? `Q${bend.x} ${bend.y} ` : "L"}${b.x} ${b.y}`} />;
          })}
          {lines.map(({ from, to, label }) => label && <Label key={`${from} ${to}`} at={label} words={wordsFor(from, to)} />)}
        </g>
        {entries.flatMap((entry) => {
          const place = shown.get(entry.id);
          return place ? [
            <Name
              key={entry.id}
              ref={entry.id === centreId ? middle : undefined}
              entry={entry}
              inSeries={guide === "novel" && isSeriesEntry(entry)}
              at={place}
              selected={entry.id === centreId}
              apart={entry.id !== centreId && apart.has(entry.id)}
              onChoose={() => acts.current.choose(entry.id)}
              onClick={() => { if (!dragging.current) acts.current.choose(entry.id); }}
              onReach={() => acts.current.reveal(entry.id)}
            />,
          ] : [];
        })}
      </>
    );
  }, [guide, drawing, centreId, entries, joined, linesOf, inPart]);

  return (
    <div className="map-frame">
      <svg
        ref={svg}
        className="map-picture"
        role="group"
        aria-label={`Map of ${centre?.name ?? "everyone"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {drawn}
        </g>
      </svg>
      <div className="map-size" role="group" aria-label="Size of the map">
        <button className="btn" aria-label="Smaller" title="Smaller" onClick={() => zoom(1 / 1.25)}>−</button>
        <button className="btn" aria-label="Larger" title="Larger" onClick={() => zoom(1.25)}>+</button>
        <button className="btn" onClick={() => setMoved(null)}>Fit</button>
      </div>
    </div>
  );
}

/** A line's words, over the line. */
function Label({ at, words }: { at: Point; words: string[] }) {
  const text = wrapText(lineLabel(words), LABEL_ROOM.w / LABEL_SIZE, 2);
  const width = Math.min(LABEL_ROOM.w, Math.max(...text.map(textWidth)) * LABEL_SIZE + 6);
  const height = text.length * LABEL_LEADING + 2;
  return (
    <g className="map-label" transform={`translate(${at.x} ${at.y})`}>
      <title>{words.join("\n")}</title>
      <rect x={-width / 2} y={-height / 2} width={width} height={height} />
      {text.map((line, i) => (
        <text key={i} y={(i - (text.length - 1) / 2) * LABEL_LEADING} dy="0.35em" fontSize={LABEL_SIZE}>{line}</text>
      ))}
    </g>
  );
}

/** An entry's name in its kind's outline, with the kind in words. */
function Name({ entry, inSeries, at, selected, apart, onChoose, onClick, onReach, ref }: {
  entry: GuideEntry;
  /** From the series, in a novel's map. */
  inSeries: boolean;
  at: Point;
  selected: boolean;
  /** Joined to nobody at the map's chapter. */
  apart: boolean;
  onChoose: () => void;
  onClick: () => void;
  onReach: () => void;
  ref?: React.Ref<SVGGElement>;
}) {
  const kind = `${KIND_ONE[entry.kind]}${inSeries ? ", series" : ""}`;
  const padding = 11;
  const name = wrapText(entry.name, (NAME_ROOM.w - 2 * padding) / NAME_SIZE, 2);
  const w = Math.min(NAME_ROOM.w, Math.max(...name.map((l) => textWidth(l) * NAME_SIZE), textWidth(kind) * 11) + 2 * padding);
  const h = name.length * NAME_LEADING + KIND_LEADING + 12;
  const [x, y] = [-w / 2, -h / 2];
  const cut = 9;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    onChoose();
  };
  return (
    <g
      ref={ref}
      className={`map-name${selected ? " is-selected" : ""}${inSeries ? " is-series" : ""}${apart ? " is-apart" : ""}`}
      transform={`translate(${at.x} ${at.y})`}
      role="button"
      tabIndex={0}
      aria-label={`${entry.name}, ${kind.toLowerCase()}${apart ? ", not joined in this chapter" : ""}`}
      aria-current={selected ? "true" : undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) onReach(); }}
    >
      <title>{entry.name}</title>
      <rect className="map-focus" x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={6} />
      {entry.kind === "thing" ? (
        <path className="map-outline" d={`M${x + cut} ${y}H${-x - cut}L${-x} ${y + cut}V${-y - cut}L${-x - cut} ${-y}H${x + cut}L${x} ${-y - cut}V${y + cut}Z`} />
      ) : entry.kind === "note" ? (
        <>
          <rect className="map-ground" x={x} y={y} width={w} height={h} />
          <path className="map-outline" d={`M${x} ${-y}H${-x}`} />
        </>
      ) : (
        <rect className="map-outline" x={x} y={y} width={w} height={h} rx={entry.kind === "character" ? 16 : 0} />
      )}
      {name.map((line, i) => (
        <text key={i} y={y + 6 + (i + 0.5) * NAME_LEADING} dy="0.35em" fontSize={NAME_SIZE}>{line}</text>
      ))}
      <text className="map-kind" y={-y - 6 - KIND_LEADING / 2} dy="0.35em" fontSize={11}>{kind}</text>
    </g>
  );
}
