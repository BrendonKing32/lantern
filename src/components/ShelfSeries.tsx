import { useState, type FormEvent, type ReactNode } from "react";
import { api, describeError } from "../api";
import type { ProjectSummary, Series } from "../../shared/types";
import { nudge, nudgeBook, SERIES_OFFLINE, type SeriesGroup } from "../series";
import { seriesGuideHash, seriesSearchHash, seriesTimelineHash } from "../router";

interface Change {
  offline: boolean;
  onSeries: (list: Series[]) => void;
  onError: (message: string) => void;
}

/** Run a series change, which always needs the server; offline it only says so. */
function useSeriesChange({ offline, onSeries, onError }: Change) {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<Series[]>): Promise<boolean> => {
    if (offline || !navigator.onLine) {
      onError(SERIES_OFFLINE);
      return false;
    }
    if (busy) return false;
    setBusy(true);
    try {
      onSeries(await action());
      return true;
    } catch (e) {
      onError(describeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

interface ShelfSeriesProps extends Change {
  groups: SeriesGroup[];
  /** Every novel on the shelf, archived included, for adding to a series. */
  projects: ProjectSummary[];
  renderBook: (project: ProjectSummary, note: string, tools: ReactNode) => ReactNode;
}

export function ShelfSeries({ groups, projects, renderBook, ...change }: ShelfSeriesProps) {
  const { busy, run } = useSeriesChange(change);
  const order = groups.map((g) => g.series.id);
  const seriesOf = new Map(groups.flatMap((g) => g.series.project_ids.map((id) => [id, g.series] as const)));

  return (
    <>
      {groups.map((group, index) => (
        <SeriesSection
          key={group.series.id}
          group={group}
          first={index === 0}
          last={index === groups.length - 1}
          busy={busy}
          run={run}
          onMove={(by) => run(() => api.reorderSeries(nudge(order, group.series.id, by)))}
          candidates={projects.filter((p) => seriesOf.get(p.id)?.id !== group.series.id)}
          seriesOf={seriesOf}
          renderBook={renderBook}
        />
      ))}
    </>
  );
}

interface SectionProps {
  group: SeriesGroup;
  first: boolean;
  last: boolean;
  busy: boolean;
  run: (action: () => Promise<Series[]>) => Promise<boolean>;
  onMove: (by: -1 | 1) => void;
  candidates: ProjectSummary[];
  seriesOf: Map<string, Series>;
  renderBook: ShelfSeriesProps["renderBook"];
}

function SeriesSection({ group, first, last, busy, run, onMove, candidates, seriesOf, renderBook }: SectionProps) {
  const { series, books, archived } = group;
  const [renaming, setRenaming] = useState<string | null>(null);
  const visible = books.map((b) => b.id);
  const headingId = `series-${series.id}`;
  const count = [
    `${books.length} ${books.length === 1 ? "novel" : "novels"}`,
    archived ? `${archived} archived` : "",
  ].filter(Boolean).join(" · ");

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (renaming === null) return;
    if (await run(() => api.renameSeries(series.id, renaming.trim() || "Untitled series"))) setRenaming(null);
  };

  const remove = () => {
    const members = series.project_ids.length;
    const novels = members === 1 ? "Its novel stays" : members ? `Its ${members} novels stay` : "Nothing else changes";
    if (!confirm(
      `Remove the series “${series.title}”? ${novels}${members ? " on the shelf, outside any series" : ""}. ` +
      "The series and its own Story Guide entries are deleted, with every relationship to those entries.",
    )) return;
    void run(() => api.deleteSeries(series.id));
  };

  const moveBook = (id: string, by: -1 | 1) =>
    run(() => api.reorderSeriesBooks(series.id, nudgeBook(series.project_ids, visible, id, by)));

  return (
    <section className="series-group" aria-labelledby={headingId}>
      <div className="series-head">
        {renaming === null ? (
          <h2 className="series-name" id={headingId}>{series.title}</h2>
        ) : (
          <form className="series-rename" onSubmit={rename}>
            <input
              id={headingId}
              aria-label="Series name"
              value={renaming}
              maxLength={200}
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); }}
            />
            <button className="btn" type="submit" disabled={busy}>Save</button>
            <button className="btn btn-quiet" type="button" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        )}
        <span className="series-count">{count}</span>
        {renaming === null && (
          <span className="series-tools">
            <a className="btn btn-quiet" href={seriesGuideHash({ seriesId: series.id })} aria-label={`Story Guide for ${series.title}`}>
              Story Guide
            </a>
            <a className="btn btn-quiet" href={seriesSearchHash({ seriesId: series.id })} aria-label={`Search ${series.title}`}>
              Search series
            </a>
            <a className="btn btn-quiet" href={seriesTimelineHash({ seriesId: series.id })} aria-label={`Timeline for ${series.title}`}>
              Timeline
            </a>
            <button className="btn btn-quiet" type="button" onClick={() => setRenaming(series.title)}>Rename</button>
            {!first && (
              <button className="icon-btn" type="button" aria-label={`Move ${series.title} up the shelf`} title="Move up" disabled={busy} onClick={() => onMove(-1)}>
                <UpIcon />
              </button>
            )}
            {!last && (
              <button className="icon-btn" type="button" aria-label={`Move ${series.title} down the shelf`} title="Move down" disabled={busy} onClick={() => onMove(1)}>
                <DownIcon />
              </button>
            )}
            <button className="btn btn-quiet" type="button" onClick={remove} disabled={busy}>Remove series</button>
          </span>
        )}
      </div>

      {books.length > 0 ? (
        <ul className="books">
          {books.map((p, i) => renderBook(
            p,
            `Book ${series.project_ids.indexOf(p.id) + 1}`,
            <>
              {i > 0 && (
                <button className="icon-btn" type="button" aria-label={`Move ${p.title} earlier in ${series.title}`} title="Earlier in the series" disabled={busy} onClick={() => moveBook(p.id, -1)}>
                  <UpIcon />
                </button>
              )}
              {i < books.length - 1 && (
                <button className="icon-btn" type="button" aria-label={`Move ${p.title} later in ${series.title}`} title="Later in the series" disabled={busy} onClick={() => moveBook(p.id, 1)}>
                  <DownIcon />
                </button>
              )}
              <button className="icon-btn" type="button" aria-label={`Take ${p.title} out of ${series.title}`} title="Take out of the series" disabled={busy} onClick={() => run(() => api.setProjectSeries(p.id, null))}>
                <OutIcon />
              </button>
            </>,
          ))}
        </ul>
      ) : (
        <p className="series-empty">
          {archived ? "Every novel in this series is archived." : "No novels in this series yet."}
        </p>
      )}

      {candidates.length > 0 && (
        <label className="series-add">
          <span>Add a novel</span>
          <select
            value=""
            disabled={busy}
            onChange={(e) => {
              const id = e.target.value;
              if (id) void run(() => api.setProjectSeries(id, series.id));
            }}
          >
            <option value="">Choose a novel…</option>
            {candidates.map((p) => {
              const other = seriesOf.get(p.id);
              const where = [p.archived_at ? "archived" : "", other ? `moves from ${other.title}` : ""].filter(Boolean).join(", ");
              return <option key={p.id} value={p.id}>{where ? `${p.title} (${where})` : p.title}</option>;
            })}
          </select>
        </label>
      )}
    </section>
  );
}

/** "Start a series" beside the new novel form: a name, then the empty series on the shelf. */
export function NewSeries(change: Change) {
  const { busy, run } = useSeriesChange(change);
  const [title, setTitle] = useState<string | null>(null);

  if (title === null) {
    return (
      <button type="button" className="btn btn-quiet series-start" onClick={() => setTitle("")}>
        Start a series
      </button>
    );
  }
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.createSeries(title.trim() || "Untitled series"))) setTitle(null);
  };
  return (
    <form className="series-new" onSubmit={create}>
      <input
        aria-label="Series name"
        value={title}
        placeholder="Untitled series"
        maxLength={200}
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") setTitle(null); }}
      />
      <button className="btn" type="submit" disabled={busy}>Create series</button>
      <button className="btn btn-quiet" type="button" onClick={() => setTitle(null)}>Cancel</button>
    </form>
  );
}

function UpIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" /></svg>;
}

function DownIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" /></svg>;
}

function OutIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3.5h3v9h-3M3 8h7M5.5 5.5 3 8l2.5 2.5" /></svg>;
}
