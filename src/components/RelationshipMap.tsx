import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { BIBLE_KINDS, type BibleEntry, type EntryRelationship, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { entryNames, relationshipLines, type RelationshipLine } from "../../shared/relationships";
import { isSeriesEntry } from "../../shared/wikilinks";
import { circleLayout, joinedEntries, LABEL_ROOM, lineLabel, NAME_ROOM, textWidth, wrapText, type MapCircle, type Point } from "../relationshipMap";
import { KIND_LABEL, KIND_ONE } from "./BibleView";
import { EntryOptions, FromSeries, LineText } from "./Relationships";

interface Props {
  /** The novel's own entries and its series', each as the list has them. */
  entries: BibleEntry[];
  seriesEntries: SeriesEntry[];
  seriesTitle?: string;
  relationships: EntryRelationship[];
  /** Null until it's known whether the entries and relationships could be read. */
  loaded: boolean | null;
  /** The entry to show, if one was chosen. */
  entryId: string | null;
  onEntry: (id: string) => void;
  twoSteps: boolean;
  onTwoSteps: (on: boolean) => void;
  /** Open an entry in the list. */
  onOpenEntry: (id: string) => void;
  /** Put the keyboard on the entry in the middle when the map opens. */
  focusOnOpen: boolean;
}

/** The Story Guide's **Map**: one entry, with those it's joined to around it. */
export function RelationshipMap({ entries, seriesEntries, seriesTitle, relationships, loaded, entryId, onEntry, twoSteps, onTwoSteps, onOpenEntry, focusOnOpen }: Props) {
  // In the order the list has them.
  const everyone = useMemo<GuideEntry[]>(
    () => [...BIBLE_KINDS.flatMap((kind) => entries.filter((e) => e.kind === kind)), ...seriesEntries], [entries, seriesEntries]);
  const names = useMemo(() => entryNames(everyone), [everyone]);
  const field = useId();
  const joined = useMemo(() => joinedEntries(everyone, relationships), [everyone, relationships]);
  const onMap = everyone.filter((e) => joined.has(e.id));
  const centre = onMap.find((e) => e.id === entryId) ?? onMap.find((e) => e.kind === "character") ?? onMap[0];

  // Laid out again only when who there is or who is joined changes, not when an entry's words do.
  const shape = JSON.stringify([everyone.map((e) => [e.id, e.kind]), relationships.map((r) => [r.from, r.to])]);
  const circle = useMemo(
    () => (centre ? circleLayout(centre.id, everyone, relationships, twoSteps) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shape, centre?.id, twoSteps]);

  if (!centre || !circle) {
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

  const inner = circle.places.filter((p) => p.step === 1).map((p) => p.id);
  const linesOf = (id: string) => relationshipLines(id, relationships, names).filter((l) => l.other.id !== id);
  return (
    <div className="map">
      <div className="map-bar">
        <div className="map-entry">
          <label htmlFor={field}>Entry</label>
          <select id={field} value={centre.id} onChange={(e) => onEntry(e.target.value)}>
            {BIBLE_KINDS.map((kind) => (
              <EntryOptions key={kind} label={KIND_LABEL[kind]} entries={onMap.filter((e) => e.kind === kind && !isSeriesEntry(e))} />
            ))}
            <EntryOptions label={seriesTitle ? `From the series “${seriesTitle}”` : "From the series"} entries={onMap.filter(isSeriesEntry)} />
          </select>
        </div>
        <label className="map-steps">
          <input type="checkbox" checked={twoSteps} onChange={(e) => onTwoSteps(e.target.checked)} />
          Two steps
        </label>
        <span className="desk-spacer" />
        <button className="btn btn-quiet" onClick={() => onOpenEntry(centre.id)}>Open entry</button>
      </div>
      <Picture circle={circle} centre={centre} everyone={everyone} linesOf={linesOf} onEntry={onEntry} focusOnOpen={focusOnOpen} />
      <section className="map-lines" aria-label={`${centre.name}'s relationships`}>
        <h3>{centre.name}</h3>
        <Lines lines={linesOf(centre.id)} onShow={onEntry} />
        {twoSteps && inner.map((id) => {
          const further = linesOf(id).filter((l) => l.other.id !== centre.id);
          return further.length > 0 && (
            <div key={id}>
              <h4>{names.get(id)}</h4>
              <Lines lines={further} onShow={onEntry} />
            </div>
          );
        })}
      </section>
    </div>
  );
}

function Lines({ lines, onShow }: { lines: RelationshipLine<EntryRelationship>[]; onShow: (id: string) => void }) {
  return (
    <ul className="relationship-list">
      {lines.map((line) => (
        <li key={line.relationship.id} className="relationship-text">
          <LineText line={line} onShow={onShow} />
          {line.relationship.owner === "series" && <FromSeries />}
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

function fitted({ bounds }: MapCircle, { width, height }: Room): View {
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

function Picture({ circle, centre, everyone, linesOf, onEntry, focusOnOpen }: {
  circle: MapCircle;
  centre: GuideEntry;
  everyone: GuideEntry[];
  linesOf: (id: string) => RelationshipLine<EntryRelationship>[];
  onEntry: (id: string) => void;
  focusOnOpen: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  // Null while the whole circle is fitted in, as it is until the writer moves it or changes its size.
  const [moved, setMoved] = useState<{ circle: MapCircle; view: View } | null>(null);
  const view = moved?.circle === circle ? moved.view : room ? fitted(circle, room) : { x: 0, y: 0, scale: 1 };
  // The view as last set, for several moves between two draws.
  const latest = useRef(view);
  latest.current = view;
  const move = (next: View) => {
    latest.current = next;
    setMoved({ circle, view: next });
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

  const shown = new Map(circle.places.map((p) => [p.id, p]));
  /** Bring a name into view when the keyboard reaches it. */
  const reveal = (id: string) => {
    if (!room) return;
    const place = shown.get(id)!;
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
  }, [centre.id]);
  const choose = (id: string) => {
    if (id === centre.id) return;
    follow.current = true;
    onEntry(id);
  };

  const words = new Map<string, RelationshipLine<EntryRelationship>[]>();
  const wordsFor = (from: string, to: string) => {
    if (!words.has(from)) words.set(from, linesOf(from));
    return words.get(from)!.filter((l) => l.other.id === to).map((l) => l.before.trim() || `${l.other.name}${l.after}`);
  };

  return (
    <div className="map-frame">
      <svg
        ref={svg}
        className="map-picture"
        role="group"
        aria-label={`Map of ${centre.name}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          <g aria-hidden="true">
            {circle.lines.map(({ from, to, bend }) => {
              const [a, b] = [shown.get(from)!, shown.get(to)!];
              return <path key={`${from} ${to}`} className="map-line" d={`M${a.x} ${a.y}${bend ? `Q${bend.x} ${bend.y} ` : "L"}${b.x} ${b.y}`} />;
            })}
            {circle.lines.map(({ from, to, label }) => label && <Label key={`${from} ${to}`} at={label} words={wordsFor(from, to)} />)}
          </g>
          {everyone.flatMap((entry) => {
            const place = shown.get(entry.id);
            return place ? [
              <Name
                key={entry.id}
                ref={entry.id === centre.id ? middle : undefined}
                entry={entry}
                at={place}
                selected={entry.id === centre.id}
                onChoose={() => choose(entry.id)}
                onClick={() => { if (!dragging.current) choose(entry.id); }}
                onReach={() => reveal(entry.id)}
              />,
            ] : [];
          })}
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
function Name({ entry, at, selected, onChoose, onClick, onReach, ref }: {
  entry: GuideEntry;
  at: Point;
  selected: boolean;
  onChoose: () => void;
  onClick: () => void;
  onReach: () => void;
  ref?: React.Ref<SVGGElement>;
}) {
  const inSeries = isSeriesEntry(entry);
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
      className={`map-name${selected ? " is-selected" : ""}${inSeries ? " is-series" : ""}`}
      transform={`translate(${at.x} ${at.y})`}
      role="button"
      tabIndex={0}
      aria-label={`${entry.name}, ${kind.toLowerCase()}`}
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
