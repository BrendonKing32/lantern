import { useEffect, useMemo, useState } from "react";
import { namesUnborn, type DatedCard } from "../../shared/ages";
import { bySpelling, nameResolver, type NameResolver } from "../../shared/sceneNames";
import type { Series, SeriesEntry, SeriesTimeline } from "../../shared/types";
import { guideIndex, linkKey } from "../../shared/wikilinks";
import { describeError } from "../api";
import { seriesTimelineHash, type SeriesTimelineRoute } from "../router";
import { arrangeSeriesTimeline, type SeriesEvent } from "../../shared/seriesTimeline";
import { loadSeries, loadSeriesEntries, loadSeriesTimeline } from "../sync";
import { CharacterAges, SceneAge, unbornLine } from "./SceneAge";
import { SeriesNav } from "./SeriesNav";

// The series timeline: scene cards from every novel in a series, in story order where their
// story times can be compared. Read-only: a card opens in its own novel's Scenes.

type Loading = { state: "loading" } | { state: "ready"; timeline: SeriesTimeline; entries: SeriesEntry[] | null; offline: boolean } | { state: "missing"; detail: string };

const sceneHref = ({ scene }: SeriesEvent) => `#/p/${scene.project_id}/scenes/${encodeURIComponent(scene.id)}`;

/** A card as an age needs it. A timeline kept on the device from before ages has no characters. */
const datedCard = ({ scene, time }: SeriesEvent): DatedCard =>
  ({ pov: scene.pov, location: scene.location, characters: scene.characters ?? "", story_kind: time?.kind ?? null, story_at: time?.at ?? null });

/** Finds the series entry a name on one novel's card means, unless that novel has its own entry of that name. */
function seriesNames(entries: SeriesEntry[], own: SeriesTimeline["own_names"] = []): (projectId: string) => NameResolver {
  const resolve = nameResolver(guideIndex([], entries));
  const hidden = new Set(own.map(({ project_id, name }) => `${project_id}:${linkKey(name)}`));
  return (projectId) => (typed) => (hidden.has(`${projectId}:${linkKey(typed)}`) ? bySpelling : resolve)(typed);
}

function Event({ event, resolve, showBook = true }: { event: SeriesEvent; resolve: NameResolver; showBook?: boolean }) {
  const card = datedCard(event);
  const { scene, book, chapter, sceneNumber, normalized } = event;
  const written = scene.story_time.trim();
  return (
    <li className="scene-card series-event">
      {normalized ? (
        <p className="scene-meta">
          <strong>{normalized}</strong>
          {written && <span className="series-written"> · as written: “{written}”</span>}
        </p>
      ) : (
        <p className="scene-meta">{written ? `Lantern can't read “${written}”` : "No story time"}</p>
      )}
      <h3>
        <a href={sceneHref(event)}>{scene.title || "Untitled scene"}</a>
      </h3>
      {scene.summary && <p className="scene-summary">{scene.summary}</p>}
      <p className="scene-meta">
        {showBook && <>Book {book.book} · {book.title}{book.archived ? " (archived)" : ""} · </>}
        {chapter ? (
          <a href={`#/p/${scene.project_id}/${chapter.id}`}>Chapter {chapter.number}: {chapter.title}</a>
        ) : "Not in a chapter"}
        {sceneNumber ? ` · scene ${sceneNumber}` : ""}
      </p>
      {(scene.pov || scene.location) && (
        <p className="scene-meta">
          {scene.pov && <>POV: {scene.pov}<SceneAge entry={resolve(scene.pov).entry} scene={card} /></>}
          {scene.pov && scene.location && " · "}{scene.location}
        </p>
      )}
      <CharacterAges scene={card} resolve={resolve} />
    </li>
  );
}

export function SeriesTimelineView({ seriesId, archived = false }: SeriesTimelineRoute) {
  const [series, setSeries] = useState<Series | null>(null);
  const [loading, setLoading] = useState<Loading>({ state: "loading" });

  useEffect(() => {
    let live = true;
    setLoading({ state: "loading" });
    void (async () => {
      try {
        const list = await loadSeries();
        const found = list.data.find((s) => s.id === seriesId) ?? null;
        if (!live) return;
        setSeries(found);
        if (!found) {
          setLoading({ state: "missing", detail: "This series isn't on the shelf any more. It may have been removed." });
          return;
        }
        const [loaded, guide] = await Promise.all([
          loadSeriesTimeline(seriesId, archived),
          // Only for ages, so the timeline opens without it.
          loadSeriesEntries(seriesId).then(({ data }) => data, () => null),
        ]);
        if (live) setLoading({ state: "ready", timeline: loaded.data, entries: guide, offline: loaded.offline || list.offline });
      } catch (e) {
        if (live) {
          setLoading({
            state: "missing",
            detail: navigator.onLine
              ? describeError(e)
              : "This series timeline isn't on this device yet. Connect to the internet to open it.",
          });
        }
      }
    })();
    return () => { live = false; };
  }, [seriesId, archived]);

  const timeline = loading.state === "ready" ? loading.timeline : null;
  const arranged = useMemo(() => timeline && arrangeSeriesTimeline(timeline), [timeline]);
  const entries = loading.state === "ready" ? loading.entries : null;
  const namesIn = useMemo(() => seriesNames(entries ?? [], timeline?.own_names), [entries, timeline]);
  const unborn = arranged
    ? [...arranged.dated, ...arranged.days.flatMap(({ events }) => events)].filter((e) => namesUnborn(datedCard(e), namesIn(e.scene.project_id)))
    : [];
  const show = (e: SeriesEvent, showBook = true) =>
    <Event key={e.scene.id} event={e} resolve={namesIn(e.scene.project_id)} showBook={showBook} />;

  return (
    <div className="series-guide-page">
      <SeriesNav seriesId={seriesId} current="timeline" />
      {loading.state === "missing" ? (
        <div className="screen-message" role="alert">
          <p>The series timeline didn't open.</p>
          <p className="screen-message-detail">{loading.detail}</p>
        </div>
      ) : (
        <section className="series-view" aria-label="Series timeline">
          <div className="series-guide-intro">
          <h1>{series ? `${series.title}: Timeline` : "Series timeline"}</h1>
          <p className="series-rule">
            Scene cards from every novel in the series, by the story time on each card (<strong>When</strong> in{" "}
            <strong>Scenes</strong>). Calendar dates are sorted together across the series. Day numbers count from
            each novel's own Day 1, so each novel's are listed on their own and never matched against another
            novel's. Cards at the same time follow book order, then chapter and scene order. Each card shows its
            story time as Lantern reads it and as you wrote it.
          </p>
          </div>
          <label className="search-case series-archived">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => { window.location.hash = seriesTimelineHash({ seriesId, archived: e.target.checked }); }}
            />
            Include archived novels
          </label>
          {loading.state === "loading" && <p className="board-hint">Opening the series timeline…</p>}
          {loading.state === "ready" && loading.offline && (
            <p className="board-hint">Offline: showing the timeline last saved on this device.</p>
          )}
          {timeline && arranged && (
            <>
              {timeline.archived_left_out > 0 && (
                <p className="board-hint">
                  {timeline.archived_left_out === 1 ? "1 archived novel is" : `${timeline.archived_left_out} archived novels are`} left out.
                </p>
              )}
              {timeline.books.length === 0 ? (
                <p className="series-empty">
                  {timeline.archived_left_out ? "Every novel in this series is archived. Tick Include archived novels to see them." :
                    "This series has no novels yet. Add one from the shelf."}
                </p>
              ) : timeline.scenes.length === 0 ? (
                <p className="series-empty">None of these novels has scene cards yet. Add them in each novel's <strong>Scenes</strong>.</p>
              ) : (
                <>
                  {!entries && <p className="board-hint">The series' Story Guide didn't load, so ages aren't shown. Connect to the internet and open this timeline again.</p>}
                  {unborn.length > 0 && (
                    <aside className="timeline-clashes" aria-label="Before someone was born">
                      <p>{unbornLine(unborn.length)}</p>
                      {unborn.map((e) => <a className="btn btn-quiet" key={e.scene.id} href={sceneHref(e)}>{e.scene.title || "Untitled scene"}</a>)}
                    </aside>
                  )}
                  {arranged.dated.length > 0 && (
                    <section aria-label="Calendar dates">
                      <h2>Calendar dates</h2>
                      <ol className="series-events">{arranged.dated.map((e) => show(e))}</ol>
                    </section>
                  )}
                  {arranged.days.map(({ book, events }) => (
                    <section key={book.id} aria-label={`Day numbers in ${book.title}`}>
                      <h2>Day numbers in Book {book.book}: {book.title}</h2>
                      <ol className="series-events">{events.map((e) => show(e, false))}</ol>
                    </section>
                  ))}
                  {arranged.unknown.length > 0 && (
                    <section aria-label="No story time">
                      <h2>No story time</h2>
                      <p className="board-hint">Cards with no story time, or one Lantern can't read, in book and reading order.</p>
                      <ol className="series-events">{arranged.unknown.map((e) => show(e))}</ol>
                    </section>
                  )}
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
