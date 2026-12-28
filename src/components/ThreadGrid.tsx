import { memo, useMemo, type CSSProperties } from "react";
import type { ChapterMeta, PlotThread, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { sceneColumns, threadRows, type SceneColumn } from "../../shared/plotThreads";
import { countOf } from "../bookStructure";
import { dotName, threadSummary, type NamedScene } from "../threadSummary";

interface Props {
  threads: PlotThread[];
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
  /** In book order. */
  chapters: ChapterMeta[];
  onCard: (sceneId: string) => void;
}

interface Group { id: string; heading: string; start: number; columns: SceneColumn<SceneMeta>[] }

/** Neighbouring columns under one chapter heading. */
function columnGroups(columns: SceneColumn<SceneMeta>[], chapters: ChapterMeta[]): Group[] {
  const headings = new Map(chapters.map((chapter, i) => [chapter.id, `${i + 1}. ${chapter.title}`]));
  const groups: Group[] = [];
  columns.forEach((column, start) => {
    const id = column.chapter_id ?? "";
    const last = groups.at(-1);
    if (last?.id === id) last.columns.push(column);
    else groups.push({ id, heading: headings.get(id) ?? "Unassigned", start, columns: [column] });
  });
  return groups;
}

/** CSS places things in the grid by their column number, so no cell is drawn for an empty column. */
const place = (column: number, span = 1) => ({ "--column": column, "--span": span }) as CSSProperties;

/**
 * Threads down the side, scenes across the top in reading order. Each thread is a list of its scenes:
 * wide screens lay the list out as dots on a line, and a phone and a screen reader get it as a list.
 * Memoized, so changes elsewhere in the novel view don't draw it again.
 */
export const ThreadGrid = memo(function ThreadGrid({ threads, scenes, placeholders, chapters, onCard }: Props) {
  const { rows, columns, groups, named, columnOf } = useMemo(() => {
    const columns = sceneColumns(scenes, placeholders, chapters);
    const numbers = new Map(chapters.map((chapter, i) => [chapter.id, i + 1]));
    const named = new Map<string, NamedScene>();
    const columnOf = new Map<string, number>();
    columns.forEach(({ scene, chapter_id }, i) => {
      if (!scene) return;
      named.set(scene.id, { title: scene.title, chapter: numbers.get(chapter_id ?? "") ?? null });
      columnOf.set(scene.id, i);
    });
    return { rows: threadRows(threads, scenes, placeholders, chapters), columns, groups: columnGroups(columns, chapters), named, columnOf };
  }, [threads, scenes, placeholders, chapters]);

  return (
    <div className="thread-scroll">
      <div className="thread-grid" style={{ "--columns": columns.length } as CSSProperties}>
        <div className="thread-head" aria-hidden="true">
          {groups.map((group) => (
            <div className="thread-chapter" key={group.id} style={place(group.start, group.columns.length)}>
              <p title={group.heading}>{group.heading}</p>
              <div className="thread-scene-names">
                {group.columns.map(({ scene }, i) => scene
                  ? <span key={scene.id} title={scene.title}>{scene.title}</span>
                  : <span key={i} className="thread-no-card" title="A passage with no card">No card</span>)}
              </div>
            </div>
          ))}
        </div>
        <ul className="thread-rows" role="list">
          {rows.map((row, r) => {
            const { name, note } = threads[r];
            const first = row.places.length ? columnOf.get(row.places[0].scene_id)! : 0;
            const last = row.places.length ? columnOf.get(row.places.at(-1)!.scene_id)! : 0;
            let end: number | null = null;
            return (
              <li className="thread-row" key={row.id}>
                <div className="thread-name">
                  <h3 title={note || undefined}>{name}</h3>
                  <p>{threadSummary(row, named)}</p>
                </div>
                {row.places.length > 0 && <div className="thread-track">
                  {last > first && <span className="thread-line" style={place(first, last - first)} />}
                  <ol role="list" aria-label={`Scenes in ${name}`}>
                    {row.places.map((spot) => {
                      const scene = named.get(spot.scene_id)!;
                      const column = columnOf.get(spot.scene_id)!;
                      const gap = spot.at !== null && end !== null ? spot.at - end : 0;
                      if (spot.at !== null) end = spot.at + columns[column].words;
                      const label = dotName(name, scene, spot);
                      return (
                        <li key={spot.scene_id} style={place(column)}>
                          {gap > 0 && <p className="thread-gap">{countOf(gap, "word")} between</p>}
                          <button type="button" className={`thread-dot${spot.resolves ? " thread-dot-resolves" : ""}`} aria-label={label} title={label}
                            onClick={() => onCard(spot.scene_id)}>
                            <span className="thread-mark" />
                            <span className="thread-dot-text">
                              <span>{scene.title}</span>
                              <small>{[scene.chapter ? `Chapter ${scene.chapter}` : "Not in a chapter", scene.chapter && spot.at === null && "Not in the text", spot.resolves && "Resolved here"].filter(Boolean).join(" · ")}</small>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>}
              </li>
            );
          })}
        </ul>
        <div className="thread-dividers" aria-hidden="true">
          {groups.map((group) => <span key={group.id} style={place(group.start)} />)}
        </div>
      </div>
    </div>
  );
});
