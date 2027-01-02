import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { BookLength } from "../../shared/types";
import { api, describeError } from "../api";
import { changeLine, differenceLine, hasGrown, lengthTicks, placeNames, pointLine } from "../bookLength";
import { countOf } from "../bookStructure";
import { recordDay } from "./WritingRecords";

interface Props {
  projectId: string;
  offline: boolean;
  /** The novel's target length, when it has one. */
  target: number | null;
}

/** **How the book grew**: the book's length over time, from the copies in **History**. Read-only. */
export function BookGrowth({ projectId, offline, target }: Props) {
  const [length, setLength] = useState<BookLength | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (offline) return;
    let alive = true;
    setError(null);
    api.bookLength(projectId).then(
      (value) => alive && setLength(value),
      (err) => alive && setError(describeError(err)),
    );
    return () => {
      alive = false;
    };
  }, [projectId, offline]);

  return (
    <section className="book-panel book-growth" aria-labelledby="book-growth">
      <h3 id="book-growth">How the book grew</h3>
      {offline ? <p className="book-note">The book's length over time needs a connection. Reconnect and try again.</p>
        : error ? <p role="alert">The book's length over time didn't load. {error}</p>
        : !length ? <p className="book-note">Working out the book's length…</p>
        : <BookGrowthView length={length} target={target} />}
    </section>
  );
}

export function BookGrowthView({ length, target }: { length: BookLength; target: number | null }) {
  if (!hasGrown(length)) return <p className="book-note">Come back after a few days of writing to see how the book grows.</p>;
  return (
    <>
      <GrowthChart length={length} target={target} />
      <p className="book-growth-change">{changeLine(length)}</p>
      <p className="book-note">Worked out from the copies in <strong>History</strong>, so a day can be out by a few minutes' writing.</p>
      <details className="book-growth-list">
        <summary>As a list</summary>
        {length.milestones.length > 0 && <>
          <h4>Milestones</h4>
          <ul aria-label="Milestones">
            {length.milestones.map((milestone, i) => (
              <li key={milestone.id}>
                <span className="book-growth-name">{milestone.name}</span> · {recordDay(milestone.day)} · {countOf(milestone.words, "word")}
                {i > 0 && ` · ${differenceLine(milestone.words, length.milestones[i - 1].words)}`}
              </li>
            ))}
          </ul>
        </>}
        <h4>At the end of each month</h4>
        <ul aria-label="At the end of each month">
          {length.months.map(({ month, words }, i) => (
            <li key={month}>
              {new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })}
              {i === length.months.length - 1 && " so far"} · {countOf(words, "word")}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

const HEIGHT = 230;
const EDGE = { top: 26, right: 12, bottom: 24, left: 58 };
const KEYS: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 7, PageDown: -7, Home: -Infinity, End: Infinity };
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

function GrowthChart({ length, target }: { length: BookLength; target: number | null }) {
  const { points, milestones } = length;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [chosen, setChosen] = useState<number | null>(null);
  const last = points.length - 1;
  const at = Math.min(chosen ?? last, last);

  // Drawn at its real width, so the text stays readable on a phone.
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      if (el.clientWidth) setWidth(el.clientWidth);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const ticks = lengthTicks(Math.max(target ?? 0, ...points.map((point) => point.words), ...milestones.map((milestone) => milestone.words)));
  const most = ticks[ticks.length - 1];
  const right = width - EDGE.right;
  const floor = HEIGHT - EDGE.bottom;
  const [begin, finish] = [time(points[0].day), time(points[last].day)];
  const x = (day: string) => EDGE.left + Math.max(0, Math.min(1, (time(day) - begin) / (finish - begin))) * (right - EDGE.left);
  const y = (words: number) => floor - (words / most) * (floor - EDGE.top);

  const marks = milestones.map((milestone) => ({ ...milestone, x: x(milestone.day), y: y(milestone.words) }));
  const names = placeNames(marks, EDGE.left, width);
  const line = points.map((point) => `${x(point.day).toFixed(1)},${y(point.words).toFixed(1)}`).join(" ");

  const point = (e: PointerEvent) => {
    const where = e.clientX - box.current!.getBoundingClientRect().left;
    let nearest = 0;
    for (let i = 1; i <= last; i++) {
      if (Math.abs(x(points[i].day) - where) < Math.abs(x(points[nearest].day) - where)) nearest = i;
    }
    setChosen(nearest);
  };
  const press = (e: KeyboardEvent) => {
    const by = KEYS[e.key];
    if (by === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setChosen(Math.max(0, Math.min(last, at + by)));
  };

  return (
    <>
      <p className="book-growth-at">{pointLine(length, at)}</p>
      <div
        ref={box}
        className="book-growth-chart"
        role="slider"
        tabIndex={0}
        aria-label={length.bucket === "week" ? "The book's length by week" : "The book's length by day"}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={pointLine(length, at)}
        onKeyDown={press}
        onPointerDown={point}
        onPointerMove={point}
      >
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {ticks.map((words) => (
            <g key={words}>
              <line className="book-growth-grid" x1={EDGE.left} x2={right} y1={y(words)} y2={y(words)} />
              <text x={EDGE.left - 8} y={y(words)} dy="0.32em" textAnchor="end">{words.toLocaleString("en-US")}</text>
            </g>
          ))}
          <text x={EDGE.left} y={HEIGHT - 6}>{recordDay(points[0].day)}</text>
          <text x={right} y={HEIGHT - 6} textAnchor="end">{recordDay(points[last].day)}</text>
          {target !== null && <line className="book-growth-target" x1={EDGE.left} x2={right} y1={y(target)} y2={y(target)} />}
          {names.map(({ id }) => {
            const mark = marks.find((milestone) => milestone.id === id)!;
            return <line key={id} className="book-growth-stem" x1={mark.x} x2={mark.x} y1={EDGE.top - 8} y2={mark.y} />;
          })}
          <polyline className="book-growth-line" points={line} />
          {marks.map((mark) => (
            <path key={mark.id} className="book-growth-milestone" d={`M${mark.x} ${mark.y - 6}l6 6l-6 6l-6 -6z`}>
              <title>{`${mark.name} · ${recordDay(mark.day)} · ${countOf(mark.words, "word")}`}</title>
            </path>
          ))}
          {names.map(({ id, name, x: middle }) => <text key={id} className="book-growth-label" x={middle} y={12} textAnchor="middle">{name}</text>)}
          {chosen !== null && <>
            <line className="book-growth-cursor" x1={x(points[at].day)} x2={x(points[at].day)} y1={EDGE.top} y2={floor} />
            <circle className="book-growth-dot" cx={x(points[at].day)} cy={y(points[at].words)} r={4} />
          </>}
        </svg>
      </div>
      {(target !== null || milestones.length > 0) && <p className="book-growth-key" aria-hidden="true">
        {target !== null && <span><svg width="18" height="8"><line className="book-growth-target" x1="0" x2="18" y1="4" y2="4" /></svg> Target: {countOf(target, "word")}</span>}
        {milestones.length > 0 && <span><svg width="10" height="10"><path className="book-growth-milestone" d="M5 0l5 5l-5 5l-5 -5z" /></svg> Milestone</span>}
      </p>}
    </>
  );
}
