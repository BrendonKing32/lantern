import { Fragment, useMemo, useState } from "react";
import type { ChapterMeta, Payoff, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { knownBy, MAX_PAYOFF_NAME_CHARS, MAX_PAYOFF_NOTE_CHARS, PAYOFF_GROUPS, payoffRows, type PayoffRow } from "../../shared/payoffs";
import { sceneColumns, type SceneColumn } from "../../shared/plotThreads";
import { joint, payoffState, placeRuns, startingScene } from "../payoffSummary";
import { deleteThreadConfirm } from "../threadSummary";
import { useItemEditor } from "./useItemEditor";

/** Each rejects with the reason when it can't. */
export interface PayoffActions {
  /** `onSaved` runs once the change is saved, before the list reloads. */
  onEditPayoff: (id: string, patch: { name?: string; note?: string; left_open?: boolean }, onSaved?: () => void) => Promise<void>;
  onDeletePayoff: (id: string) => Promise<void>;
}

interface Props extends PayoffActions {
  payoffs: Payoff[];
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
  /** In book order. */
  chapters: ChapterMeta[];
  /** The chapter open in Write. */
  openChapterId?: string;
  offline: boolean;
  onCard: (sceneId: string) => void;
}

/** Payoffs in Scenes: every clue, secret and promise by how it stands, and what the reader knows by a scene. */
export function PayoffList({ payoffs, scenes, placeholders, chapters, openChapterId, offline, onCard, onEditPayoff, onDeletePayoff }: Props) {
  const { section, busy, error, strayError, editingId, change, begin, form } = useItemEditor<HTMLDivElement>({
    items: payoffs, what: "", offline, onEdit: onEditPayoff,
  });
  const { rows, columns, cards } = useMemo(() => {
    const numbers = new Map(chapters.map((chapter, i) => [chapter.id, i + 1]));
    return {
      rows: payoffRows(payoffs, scenes, placeholders, chapters),
      columns: sceneColumns(scenes, placeholders, chapters),
      cards: new Map(scenes.map((scene) => [scene.id, { title: scene.title, chapter: numbers.get(scene.chapter_id ?? "") }])),
    };
  }, [payoffs, scenes, placeholders, chapters]);
  const items = new Map(payoffs.map((payoff) => [payoff.id, payoff]));
  const groups = PAYOFF_GROUPS.map(({ group, heading }) => ({ group, heading, rows: rows.filter((row) => row.group === group) }))
    .filter((group) => group.rows.length);
  const shown = groups.flatMap((group) => group.rows);

  const remove = ({ id, places, loose }: PayoffRow) => {
    if (!confirm(deleteThreadConfirm(items.get(id)!.name, places.length + loose.length, "it"))) return;
    const index = shown.findIndex((row) => row.id === id);
    const next = shown[index + 1] ?? shown[index - 1];
    void change(id, () => onDeletePayoff(id), [next ? `${next.id}:edit` : "empty"]);
  };
  const sceneLink = (id: string) => <button type="button" className="scene-name" onClick={() => onCard(id)}>{cards.get(id)!.title}</button>;

  return (
    <div className="payoff-view" ref={section}>
      {strayError && <p className="scene-meta" role="alert">{strayError}</p>}
      {payoffs.length === 0
        ? <p tabIndex={-1} data-control="empty">Nothing to pay off yet. Add a clue, a secret or a promise on the scene card that plants it.</p>
        : <ReaderKnows rows={rows} columns={columns} items={items} chapters={chapters} openChapterId={openChapterId} />}
      {groups.map(({ group, heading, rows }) => (
        <section key={group} aria-labelledby={`payoffs-${group}`}>
          <h3 id={`payoffs-${group}`}>{heading}</h3>
          <ul className="thread-list" role="list">
            {rows.map((row) => {
              const item = items.get(row.id)!;
              const state = payoffState(row);
              return (
                <li key={row.id}>
                  {editingId === row.id ? form(
                    item, { name: MAX_PAYOFF_NAME_CHARS, note: MAX_PAYOFF_NOTE_CHARS }, "What it means, or how it should pay off (optional)",
                  ) : <>
                    <h4>{item.name}</h4>
                    <button type="button" className="btn btn-quiet" data-control={`${row.id}:edit`} disabled={offline || busy} aria-label={`Edit ${item.name}`}
                      onClick={() => begin(item)}>Edit</button>
                    <button type="button" className="btn btn-quiet" data-control={`${row.id}:open`} disabled={offline || busy} aria-pressed={item.left_open}
                      aria-label={`Leave open on purpose: ${item.name}`}
                      onClick={() => void change(row.id, () => onEditPayoff(row.id, { left_open: !item.left_open }), [`${row.id}:open`])}>Leave open on purpose</button>
                    <button type="button" className="btn btn-quiet" disabled={offline || busy} aria-label={`Delete ${item.name}`} onClick={() => remove(row)}>Delete</button>
                    {item.note && <p className="thread-note">{item.note}</p>}
                  </>}
                  {error?.id === row.id && <p className="scene-meta" role="alert">{error.message}</p>}
                  <p className="payoff-places">
                    {placeRuns(row.places).map(({ verb, places }) => (
                      <Fragment key={places[0].scene_id}>
                        {verb} in {places.map(({ scene_id, at }, i) => (
                          <Fragment key={scene_id}>
                            {i > 0 && (i === places.length - 1 ? ", and " : ", ")}
                            {sceneLink(scene_id)}, chapter {cards.get(scene_id)!.chapter}{at === null && " (planned)"}
                          </Fragment>
                        ))}.{" "}
                      </Fragment>
                    ))}
                    {state}
                    {row.loose.length > 0 && <>
                      {state && " "}{row.places.length ? "Also on " : "On "}
                      {row.loose.map((id, i) => <Fragment key={id}>{joint(i, row.loose.length)}{sceneLink(id)}</Fragment>)}
                      , not in a chapter yet.
                    </>}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

interface ReaderKnowsProps {
  rows: PayoffRow[];
  columns: SceneColumn<SceneMeta>[];
  items: Map<string, Payoff>;
  chapters: ChapterMeta[];
  openChapterId?: string;
}

/** What does the reader know by…: the items planted by the end of a scene, with the paid off ones apart. */
function ReaderKnows({ rows, columns, items, chapters, openChapterId }: ReaderKnowsProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const orders = new Map(columns.flatMap(({ scene, chapter_id }, order) => scene && chapter_id ? [[scene.id, order] as const] : []));
  const sceneId = chosen !== null && orders.has(chosen) ? chosen : startingScene(columns, chapters, openChapterId);
  if (sceneId === null) return null;
  const known = knownBy(rows, orders.get(sceneId)!);
  const names = (ids: string[]) => ids.map((id) => <li key={id}>{items.get(id)!.name}</li>);
  return (
    <section className="reader-knows" aria-label="What does the reader know by…">
      <label>
        <span>What does the reader know by…</span>
        <select value={sceneId} onChange={(e) => setChosen(e.target.value)}>
          {chapters.map((chapter, i) => {
            const group = columns.filter(({ scene, chapter_id }) => scene && chapter_id === chapter.id);
            return group.length > 0 && (
              <optgroup key={chapter.id} label={`${i + 1}. ${chapter.title}`}>
                {group.map(({ scene, at }) => <option key={scene!.id} value={scene!.id}>{scene!.title}{at === null && " (planned)"}</option>)}
              </optgroup>
            );
          })}
        </select>
      </label>
      <div aria-live="polite">
        {!known.waiting.length && !known.paid.length && <p>Nothing is planted by then.</p>}
        {known.waiting.length > 0 && <><h4>Planted</h4><ul aria-label="Planted by then">{names(known.waiting)}</ul></>}
        {known.paid.length > 0 && <><h4>Already paid off</h4><ul aria-label="Already paid off by then">{names(known.paid)}</ul></>}
      </div>
    </section>
  );
}
