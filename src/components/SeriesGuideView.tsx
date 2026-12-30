import { useEffect, useMemo, useState } from "react";
import { api, describeError } from "../api";
import { loadSeries, loadSeriesEntries, loadShelf } from "../sync";
import { linkKey } from "../../shared/wikilinks";
import { BIBLE_KINDS, type BibleKind, type Series, type SeriesEntry } from "../../shared/types";
import type { SeriesGuideRoute } from "../router";
import { mayLeave } from "../leaveGuard";
import { entryNames, relationshipLines } from "../../shared/relationships";
import { EntryEditor, EntryGroups, GuideMapPane, KIND_ONE, MapSwitch, seriesEntryDeleteConfirm } from "./BibleView";
import { Relationships } from "./Relationships";
import { useGuideMap, useMapMoves } from "./useGuideMap";
import { useRelationships } from "./useRelationships";
import { SeriesEntryMentions } from "./SeriesEntryMentions";
import { SeriesNav } from "./SeriesNav";

// A series' own Story Guide: the one place its entries are created, edited and deleted.
// It opens from the series on the shelf, or from a series entry seen in one of its novels.
// Like a novel's guide, it can be read offline once loaded here, but changes need a connection.

const byName = (a: SeriesEntry, b: SeriesEntry) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

type Loading = { state: "loading" } | { state: "ready" } | { state: "missing"; detail: string };

function useOffline(fromCache: boolean) {
  const [disconnected, setDisconnected] = useState(() => !navigator.onLine);
  useEffect(() => {
    const on = () => setDisconnected(false);
    const off = () => setDisconnected(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return disconnected || fromCache;
}

export function SeriesGuideView({ seriesId, entryId, fromProjectId }: SeriesGuideRoute) {
  const [series, setSeries] = useState<Series | null>(null);
  const [entries, setEntriesState] = useState<SeriesEntry[]>([]);
  const [loading, setLoading] = useState<Loading>({ state: "loading" });
  const [fromCache, setFromCache] = useState(false);
  const [fromTitle, setFromTitle] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(entryId ?? null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const offline = useOffline(fromCache);
  const { relationships, loaded: relationshipsLoaded, actions } = useRelationships("series", seriesId);
  const { map, changeMap } = useGuideMap(`series:${seriesId}`, !!entryId);
  const { detail, fromEntry, showMap, showEntry } = useMapMoves(map, changeMap);

  useEffect(() => {
    let live = true;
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
        const loaded = await loadSeriesEntries(seriesId);
        if (!live) return;
        setEntriesState([...loaded.data].sort(byName));
        setFromCache(loaded.offline || list.offline);
        setLoading({ state: "ready" });
      } catch (e) {
        if (live) {
          setLoading({
            state: "missing",
            detail: navigator.onLine
              ? describeError(e)
              : "This series guide isn't on this device yet. Connect to the internet to open it.",
          });
        }
      }
    })();
    if (fromProjectId) {
      loadShelf()
        .then(({ data }) => { if (live) setFromTitle(data.find((p) => p.id === fromProjectId)?.title ?? null); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, [seriesId, fromProjectId]);

  const setEntries = (update: (list: SeriesEntry[]) => SeriesEntry[]) => setEntriesState((list) => update(list).sort(byName));

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? entries.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(q)) || e.body.toLowerCase().includes(q))
      : entries;
  }, [entries, query]);
  const selected = entries.find((e) => e.id === selectedId) ?? null;

  /** Another entry, unless the writer stays with a relationship they haven't saved. */
  const select = (id: string | null) => {
    if (id === selectedId || mayLeave()) setSelectedId(id);
  };

  const create = async (kind: BibleKind) => {
    if (offline) {
      setError("Changing the series guide needs a connection. Go online and try again.");
      return;
    }
    if (!mayLeave()) return;
    const base = `New ${KIND_ONE[kind].toLowerCase()}`;
    const taken = new Set(entries.flatMap((e) => [e.name, ...e.aliases].map(linkKey)));
    let name = base;
    for (let n = 2; taken.has(linkKey(name)); n++) name = `${base} ${n}`;
    try {
      const e = await api.createSeriesEntry(seriesId, { name, kind });
      setEntries((list) => [...list, e]);
      setSelectedId(e.id);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <div className="series-guide-page">
      <SeriesNav seriesId={seriesId} current="guide">
        {fromProjectId && (
          <a className="btn btn-quiet" href={`#/p/${fromProjectId}`}>
            ← Back to {fromTitle ? <span className="bible-return-title">{fromTitle}</span> : "the novel"}
          </a>
        )}
      </SeriesNav>
      {loading.state === "missing" ? (
        <div className="screen-message" role="alert">
          <p>The series guide didn't open.</p>
          <p className="screen-message-detail">{loading.detail}</p>
        </div>
      ) : (
        <>
          <div className="series-guide-intro">
            <h1>{series ? `${series.title}: Story Guide` : "Series Story Guide"}</h1>
            <p>
              Entries here are shared by every novel in the series. In a novel, <code>[[Name]]</code> finds the
              novel's own entry first, then one here. They never appear in review links, exports or checks.
            </p>
          </div>
          <section className={`bible${!map.on && selected ? " has-selection" : ""}`} aria-label="Series Story Guide">
            <div className="bible-top">
              <MapSwitch on={map.on} onList={() => changeMap({ on: false })} onMap={() => showMap()} />
            </div>
            {map.on ? (
              <GuideMapPane
                guide="series"
                entries={entries}
                relationships={relationships}
                loaded={loading.state === "ready" ? relationshipsLoaded : null}
                map={map}
                onMap={changeMap}
                onOpenEntry={(id) => { setSelectedId(id); showEntry(); }}
                focusOnOpen={fromEntry}
              />
            ) : <>
            <div className="bible-list">
              <input
                className="bible-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search the series guide"
                aria-label="Search the series guide"
              />
              <div className="bible-new" role="group" aria-label="New series entry">
                {BIBLE_KINDS.map((k) => (
                  <button key={k} className="btn btn-quiet" onClick={() => create(k)} disabled={offline || loading.state !== "ready"}>
                    + {KIND_ONE[k]}
                  </button>
                ))}
              </div>
              {offline && <p className="bible-note">Offline: series entries can be read but not changed.</p>}
              {error && (
                <p className="bible-note bible-error" role="alert">
                  {error}
                </p>
              )}
              {loading.state === "loading" && <p className="bible-note">Opening the series guide…</p>}
              {loading.state === "ready" && entries.length === 0 && (
                <p className="bible-note">
                  Nothing here yet. Add the people, places and things the whole series shares. Any novel in the
                  series can link to them by typing <code>[[</code> and a name.
                </p>
              )}
              <EntryGroups entries={shown} selectedId={selectedId} onSelect={select} />
              {query && shown.length === 0 && <p className="bible-note">No entries match “{query}”.</p>}
            </div>

            <div className="bible-detail" ref={detail} tabIndex={-1}>
              {selected && (
                <button className="btn btn-quiet bible-back" onClick={() => select(null)}>
                  ← All entries
                </button>
              )}
              {selected ? (
                <EntryEditor
                  key={selected.id}
                  entry={selected}
                  offline={offline}
                  save={api.updateSeriesEntry}
                  remove={api.deleteSeriesEntry}
                  confirmDelete={(name) => seriesEntryDeleteConfirm(name,
                    relationshipsLoaded ? relationshipLines(selected.id, relationships, entryNames(entries)).length : null)}
                  onSaved={(e) => setEntries((list) => list.map((x) => (x.id === e.id ? e : x)))}
                  onDeleted={() => {
                    setEntries((list) => list.filter((x) => x.id !== selected.id));
                    setSelectedId(null);
                  }}
                  extras={
                    <>
                      {relationshipsLoaded === false ? (
                        <p className="bible-note">
                          {offline
                            ? "Relationships in this series guide aren't on this device yet. Connect to the internet to read them."
                            : "The relationships in this series guide didn't load. Reload the page to try again."}
                        </p>
                      ) : (
                        <Relationships
                          key={selected.id}
                          entry={selected}
                          guide="series"
                          relationships={relationships}
                          actions={actions}
                          entries={entries}
                          offline={offline}
                          onShow={select}
                          onMap={() => showMap(selected.id)}
                        />
                      )}
                      <SeriesEntryMentions entry={selected} offline={offline} />
                    </>
                  }
                />
              ) : (
                <p className="bible-empty">
                  {entries.length ? "Choose an entry to read or edit it." : "The series guide keeps track of who and what runs through every book."}
                </p>
              )}
            </div>
            </>}
          </section>
        </>
      )}
    </div>
  );
}
