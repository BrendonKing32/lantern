import { useEffect, useMemo, useState } from "react";
import type { Series, SeriesTimeline } from "../../shared/types";
import { describeError } from "../api";
import { seriesTimelineHash, type SeriesTimelineRoute } from "../router";
import { arrangeSeriesTimeline, type SeriesEvent } from "../../shared/seriesTimeline";
import { loadSeries, loadSeriesTimeline } from "../sync";
import { SeriesNav } from "./SeriesNav";

// The series timeline: scene cards from every novel in a series, in story order where their
// story times can be compared. Read-only: a card opens in its own novel's Scenes.

type Loading = { state: "loading" } | { state: "ready"; timeline: SeriesTimeline; offline: boolean } | { state: "missing"; detail: string };

function Event({ event, showBook = true }: { event: SeriesEvent; showBook?: boolean }) {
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
        <a href={`#/p/${scene.project_id}/scenes/${encodeURIComponent(scene.id)}`}>{scene.title || "Untitled scene"}</a>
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
        <p className="scene-meta">{[scene.pov ? `POV: ${scene.pov}` : "", scene.location].filter(Boolean).join(" · ")}</p>
      )}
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
        const loaded = await loadSeriesTimeline(seriesId, archived);
        if (live) setLoading({ state: "ready", timeline: loaded.data, offline: loaded.offline || list.offline });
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
                  {arranged.dated.length > 0 && (
                    <section aria-label="Calendar dates">
                      <h2>Calendar dates</h2>
                      <ol className="series-events">{arranged.dated.map((e) => <Event key={e.scene.id} event={e} />)}</ol>
                    </section>
                  )}
                  {arranged.days.map(({ book, events }) => (
                    <section key={book.id} aria-label={`Day numbers in ${book.title}`}>
                      <h2>Day numbers in Book {book.book}: {book.title}</h2>
                      <ol className="series-events">{events.map((e) => <Event key={e.scene.id} event={e} showBook={false} />)}</ol>
                    </section>
                  ))}
                  {arranged.unknown.length > 0 && (
                    <section aria-label="No story time">
                      <h2>No story time</h2>
                      <p className="board-hint">Cards with no story time, or one Lantern can't read, in book and reading order.</p>
                      <ol className="series-events">{arranged.unknown.map((e) => <Event key={e.scene.id} event={e} />)}</ol>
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
