import { useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { api, describeError } from "../api";
import { chapterText } from "../sync";
import { guideIndex, linkKey } from "../../shared/wikilinks";
import { mentionCounter, mentionSummary, type MentionCount } from "../../shared/mentions";
import { formatBorn, MAX_BORN_CHARS, parseBorn } from "../../shared/ages";
import { BIBLE_KINDS, type Attachment, type BibleEntry, type BibleKind, type ChapterMeta, type EntryRelationship, type GuideEntry, type NovelSeriesGuide, type SeriesEntry } from "../../shared/types";
import { attachmentCounts, deleteConfirm, ownerAttachments } from "../attachments";
import { AttachmentCount, AttachmentStrip } from "./AttachmentStrip";
import { Relationships } from "./Relationships";
import type { RelationshipActions } from "./useRelationships";
import { chapterPlaces, entryNames, relationshipLines } from "../../shared/relationships";
import { mayLeave } from "../leaveGuard";
import { EntryScenes, OldNames, type GuideScenes } from "./EntryScenes";
import { lostNames } from "../entryScenes";
import { DeferredBoundary } from "../deferred";
import { RelationshipMap } from "../deferredViews";
import { useMapMoves, type GuideMap } from "./useGuideMap";
import { SeriesEntryMentions, type CurrentNovel } from "./SeriesEntryMentions";

export const KIND_LABEL: Record<BibleKind, string> = {
  character: "Characters",
  place: "Places",
  thing: "Things",
  note: "Notes",
};
export const KIND_ONE: Record<BibleKind, string> = {
  character: "Character",
  place: "Place",
  thing: "Thing",
  note: "Note",
};

interface Props {
  projectId: string;
  entries: BibleEntry[];
  onEntries: (update: (list: BibleEntry[]) => BibleEntry[]) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  chapters: ChapterMeta[];
  onOpenChapter: (id: string) => void;
  /** The chapter being written, to go straight back to. */
  returnChapter: ChapterMeta | null;
  onReturn: () => void;
  offline: boolean;
  /** Every attachment in the novel; the view shows each entry's own. */
  attachments: Attachment[];
  onAttachments: (entryId: string, next: Attachment[]) => void;
  /** How the entries relate, the series' included, and changes to the novel's own. */
  relationships: EntryRelationship[];
  relationshipActions: RelationshipActions;
  /** Null until it's known whether the guide and its relationships could be read. */
  relationshipsLoaded: boolean | null;
  /** **List** or **Map**, and what the map shows. */
  map: GuideMap;
  onMap: (change: Partial<GuideMap>) => void;
  /** The novel's scene cards, for the scenes each entry is in. */
  sceneCards: GuideScenes;
  /** No connection now, though the guide may have loaded with one. */
  disconnected: boolean;
  /** The guide of the series this novel is in, shown read-only below the novel's own entries. */
  series?: NovelSeriesGuide;
  /** Open the series guide, at one of its entries, to edit it there. */
  onOpenSeriesEntry?: (entryId: string) => void;
  /** Whether this novel is archived, so a series entry's mentions include archived novels. */
  archived?: boolean;
}

/** **List** and **Map**, at the top of a novel's or a series' guide. */
export function MapSwitch({ on, onList, onMap }: { on: boolean; onList: () => void; onMap: () => void }) {
  return (
    <div className="bible-switch" role="group" aria-label="Show the guide as">
      <button className={`btn btn-quiet${on ? "" : " is-on"}`} aria-pressed={!on} onClick={onList}>List</button>
      <button className={`btn btn-quiet${on ? " is-on" : ""}`} aria-pressed={on} onClick={onMap}>Map</button>
    </div>
  );
}

/** The map in a guide's place, loaded on demand. */
export function GuideMapPane(props: ComponentProps<typeof RelationshipMap>) {
  return (
    <div className="bible-map">
      <DeferredBoundary name="The map" loading="Opening the map…" leave={<button className="btn" onClick={() => props.onMap({ on: false })}>Back to the list</button>}>
        <RelationshipMap {...props} />
      </DeferredBoundary>
    </div>
  );
}

/** The story guide: characters, places, things and notes for this novel. */
export function BibleView({ projectId, entries, onEntries, selectedId, onSelect, chapters, onOpenChapter, returnChapter, onReturn, offline, attachments, onAttachments, relationships, relationshipActions, relationshipsLoaded, map, onMap, sceneCards, disconnected, series, onOpenSeriesEntry, archived = false }: Props) {
  const [query, setQuery] = useState("");
  const counts = useMemo(() => attachmentCounts(attachments), [attachments]);
  const [error, setError] = useState<string | null>(null);
  const selected = entries.find((e) => e.id === selectedId) ?? null;
  // The entry open now, for a delete that is answered after another was chosen.
  const openNow = useRef(selectedId);
  openNow.current = selectedId;
  const seriesEntries = series?.series ? series.entries : [];
  const selectedSeries = selected ? null : seriesEntries.find((e) => e.id === selectedId) ?? null;

  const shown = useMemo(() => matching(entries, query), [entries, query]);
  const shownSeries = useMemo(() => matching(seriesEntries, query), [seriesEntries, query]);

  /** Another entry, unless the writer stays with a relationship they haven't saved. */
  const select = (id: string | null) => {
    if (id === selectedId || mayLeave()) onSelect(id);
  };

  const { detail, fromEntry, showMap, showEntry } = useMapMoves(map, onMap);

  const create = async (kind: BibleKind) => {
    if (!mayLeave()) return;
    // A unique placeholder name, renamed straight away in the editor.
    const base = `New ${KIND_ONE[kind].toLowerCase()}`;
    const taken = new Set(entries.flatMap((e) => [e.name, ...e.aliases].map(linkKey)));
    let name = base;
    for (let n = 2; taken.has(linkKey(name)); n++) name = `${base} ${n}`;
    try {
      const e = await api.createEntry(projectId, { name, kind });
      onEntries((list) => [...list, e]);
      onSelect(e.id);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  };

  const places = useMemo(() => chapterPlaces(chapters), [chapters]);
  const related = (entry: GuideEntry, canAdd: boolean) => (
    <Relationships
      key={entry.id}
      entry={entry}
      guide="novel"
      relationships={relationships}
      actions={relationshipActions}
      entries={entries}
      seriesEntries={seriesEntries}
      seriesTitle={series?.series?.title}
      chapters={places}
      canAdd={canAdd}
      offline={offline || disconnected}
      onShow={select}
      onMap={() => showMap(entry.id)}
    />
  );

  return (
    <section className={`bible view-page${!map.on && (selected || selectedSeries) ? " has-selection" : ""}`} aria-label="Story Guide">
      <div className="bible-top">
        <h2 className="view-title">Story Guide</h2>
        <MapSwitch on={map.on} onList={() => onMap({ on: false })} onMap={() => showMap()} />
        {returnChapter && (
          <div className="bible-return">
            <button className="btn btn-quiet" onClick={onReturn} title="Back to where you were writing">
              ← Back to <span className="bible-return-title">{returnChapter.title}</span>
            </button>
          </div>
        )}
      </div>
      {map.on ? (
        <GuideMapPane
          guide="novel"
          entries={entries}
          seriesEntries={seriesEntries}
          seriesTitle={series?.series?.title}
          relationships={relationships}
          chapters={places}
          loaded={relationshipsLoaded}
          map={map}
          onMap={onMap}
          onOpenEntry={(id) => { onSelect(id); showEntry(); }}
          focusOnOpen={fromEntry}
        />
      ) : <>
      <div className="bible-list">
        <input
          className="bible-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the story guide"
          aria-label="Search the story guide"
        />
        <div className="bible-new" role="group" aria-label="New entry">
          {BIBLE_KINDS.map((k) => (
            <button key={k} className="btn btn-quiet" onClick={() => create(k)} disabled={offline}>
              + {KIND_ONE[k]}
            </button>
          ))}
        </div>
        {offline && <p className="bible-note">Offline: entries can be read but not changed.</p>}
        {error && (
          <p className="bible-note bible-error" role="alert">
            {error}
          </p>
        )}
        {entries.length === 0 && (
          <p className="bible-note">
            Nothing here yet. Add the people, places and things in your novel, then link to them from a chapter
            by typing <code>[[</code> and a name.
          </p>
        )}
        <EntryGroups entries={shown} selectedId={selectedId} onSelect={select} counts={counts} />
        {series?.series && shownSeries.length > 0 && (
          <div className="bible-group series-guide-group" role="group" aria-label={`From the series ${series.series.title}`}>
            <h3>From the series “{series.series.title}”</h3>
            <ul>
              {shownSeries.map((e) => (
                <li key={e.id}>
                  <button
                    className={`bible-item${e.id === selectedId ? " is-selected" : ""}`}
                    aria-current={e.id === selectedId ? "true" : undefined}
                    onClick={() => select(e.id)}
                  >
                    <span className="bible-item-name">{e.name}</span>
                    <span className="bible-item-aka">{[KIND_ONE[e.kind], ...e.aliases].join(", ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {query && shown.length === 0 && shownSeries.length === 0 && <p className="bible-note">No entries match “{query}”.</p>}
      </div>

      <div className="bible-detail" ref={detail} tabIndex={-1}>
        {(selected || selectedSeries) && (
          <button className="btn btn-quiet bible-back" onClick={() => select(null)}>
            ← All entries
          </button>
        )}
        {selectedSeries && series?.series ? (
          <SeriesEntryCard
            key={selectedSeries.id}
            entry={selectedSeries}
            seriesTitle={series.series.title}
            local={entries}
            series={seriesEntries}
            onEdit={onOpenSeriesEntry ? () => onOpenSeriesEntry(selectedSeries.id) : undefined}
            offline={offline}
            current={{ projectId, archived, onOpenChapter }}
            extras={
              <>
                {related(selectedSeries, false)}
                <EntryScenes entry={selectedSeries} chapters={chapters} guide={sceneCards} />
              </>
            }
          />
        ) : selected ? (
          <EntryEditor
            key={selected.id}
            entry={selected}
            offline={offline}
            save={api.updateEntry}
            remove={api.deleteEntry}
            confirmDelete={(n) => entryDeleteConfirm(n, ownerAttachments(attachments, { entry_id: selected.id }).length,
              relationshipLines(selected.id, relationships, entryNames([...entries, ...seriesEntries])).length)}
            onSaved={(e) => onEntries((list) => list.map((x) => (x.id === e.id ? e : x)))}
            onDeleted={() => {
              onEntries((list) => list.filter((x) => x.id !== selected.id));
              onAttachments(selected.id, []); // the Worker deleted them with the entry
              if (openNow.current === selected.id) onSelect(null);
            }}
            oldNames={(names, onKeep) => (
              <OldNames
                names={lostNames(names, sceneCards.resolve)}
                aliases={selected.aliases}
                chapters={chapters}
                scenes={sceneCards.scenes ?? (sceneCards.error ? [] : null)}
                offline={offline || disconnected}
                onKeep={onKeep}
              />
            )}
            extras={
              <>
                {related(selected, true)}
                <EntryScenes entry={selected} chapters={chapters} guide={sceneCards} />
                <section className="entry-attachments" aria-label="Attachments">
                  <h3>Attachments</h3>
                  <AttachmentStrip
                    projectId={projectId}
                    owner={{ entry_id: selected.id }}
                    attachments={ownerAttachments(attachments, { entry_id: selected.id })}
                    offline={offline}
                    onChange={(next) => onAttachments(selected.id, next)}
                  />
                </section>
                <Mentions entry={selected} chapters={chapters} onOpenChapter={onOpenChapter} />
              </>
            }
          />
        ) : (
          <p className="bible-empty">
            {entries.length ? "Choose an entry to read or edit it." : "Your story guide keeps track of who and what is in the book."}
          </p>
        )}
      </div>
      </>}
    </section>
  );
}

/** Entries whose names, aliases or notes contain the search, ignoring case. */
function matching<E extends GuideEntry>(entries: E[], query: string): E[] {
  const q = query.trim().toLowerCase();
  return q
    ? entries.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(q)) || e.body.toLowerCase().includes(q))
    : entries;
}

/** Entries grouped by kind, as buttons that select one. */
export function EntryGroups({ entries, selectedId, onSelect, counts }: {
  entries: GuideEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  counts?: Map<string, number>;
}) {
  return (
    <>
      {BIBLE_KINDS.map((k) => {
        const group = entries.filter((e) => e.kind === k);
        if (!group.length) return null;
        return (
          <div key={k} className="bible-group">
            <h3>{KIND_LABEL[k]}</h3>
            <ul>
              {group.map((e) => (
                <li key={e.id}>
                  <button
                    className={`bible-item${e.id === selectedId ? " is-selected" : ""}`}
                    aria-current={e.id === selectedId ? "true" : undefined}
                    onClick={() => onSelect(e.id)}
                  >
                    <span className="bible-item-name">
                      {e.name}
                      {counts?.get(e.id) ? <AttachmentCount count={counts.get(e.id)!} /> : null}
                    </span>
                    {e.aliases.length > 0 && <span className="bible-item-aka">{e.aliases.join(", ")}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

/**
 * A series entry seen from a novel in the series: read-only here, edited in the series guide.
 * Names the novel's own entries use are pointed out, since those links go to the novel's entry.
 */
function SeriesEntryCard({ entry, seriesTitle, local, series, onEdit, offline, current, extras }: {
  entry: SeriesEntry;
  seriesTitle: string;
  local: BibleEntry[];
  series: SeriesEntry[];
  onEdit?: () => void;
  offline: boolean;
  /** This novel, for the entry's Mentioned in across the series. */
  current: CurrentNovel;
  /** Its Relationships and this novel's Scenes, under its notes. */
  extras: ReactNode;
}) {
  const index = guideIndex(local, series);
  const hidden = [entry.name, ...entry.aliases]
    .map((n) => ({ name: n, by: index.get(linkKey(n)) }))
    .filter((h): h is { name: string; by: GuideEntry } => !!h.by && h.by.id !== entry.id);
  return (
    <article className="entry series-entry" aria-label={`Series entry ${entry.name}`}>
      <header className="entry-head">
        <span className="entry-kind">{KIND_ONE[entry.kind]}</span>
        <span className="entry-status">From the series “{seriesTitle}”</span>
        <span className="desk-spacer" />
        {onEdit && (
          <button className="btn btn-quiet" onClick={onEdit}>
            Edit in the series guide
          </button>
        )}
      </header>
      <h3 className="entry-name">{entry.name}</h3>
      {entry.aliases.length > 0 && <p className="entry-hint">Also called {entry.aliases.join(", ")}</p>}
      {entry.kind === "character" && entry.born && <p className="entry-hint">Born {entry.born}</p>}
      {hidden.length > 0 && (
        <p className="bible-note">
          {hidden.map((h, i) => (
            <span key={h.name}>
              {i > 0 ? " " : ""}
              <code>[[{h.name}]]</code> links to this novel's own entry “{h.by.name}” instead.
            </span>
          ))}
        </p>
      )}
      <div className="peek-body series-entry-body">{entry.body.trim() || <span className="peek-empty">No notes yet.</span>}</div>
      {extras}
      <p className="entry-hint">This entry belongs to the whole series. Change it from the series guide.</p>
      <SeriesEntryMentions entry={entry} offline={offline} current={current} />
    </article>
  );
}

type EntryPatch = Partial<Pick<BibleEntry, "name" | "kind" | "aliases" | "body" | "born">>;

interface EditorProps<E extends GuideEntry> {
  entry: E;
  offline: boolean;
  /** Saves a change to the entry and answers with it as saved. */
  save: (id: string, patch: EntryPatch) => Promise<E>;
  remove: (id: string) => Promise<unknown>;
  /** The question asked before deleting the entry with this name. */
  confirmDelete: (name: string) => string;
  onSaved: (e: E) => void;
  onDeleted: () => void;
  /** Shown under the notes: a novel entry's attachments and mentions. */
  extras?: ReactNode;
  /** Shown under the name: the names it had until they were changed here, and a way to keep one as another name. */
  oldNames?: (names: string[], onKeep: (name: string) => void) => ReactNode;
}

const SAVE_DELAY = 800;

/** The confirm before deleting an entry, naming its attachments and relationships when it has any. */
export const entryDeleteConfirm = (name: string, attachments: number, relationships = 0) =>
  deleteConfirm(`Delete “${name}” from the story guide? Links to it in chapters stay as plain [[text]].`, attachments) +
  relationshipsGo(relationships);

/** What a delete question adds for an entry's relationships. */
const relationshipsGo = (count: number) =>
  count === 0 ? "" : count === 1 ? " Its relationship goes with it." : ` Its ${count} relationships go with it.`;

/**
 * The confirm before deleting a series entry. The series guide doesn't show what the novels say about
 * it, so the question can't count those, but they go out of sight too. `relationships` is null when
 * the series' own couldn't be read.
 */
export const seriesEntryDeleteConfirm = (name: string, relationships: number | null) =>
  `Delete “${name}” from the series Story Guide? Links to it in the series' novels stay as plain [[text]], ` +
  "or reach a novel's own entry of that name." +
  (relationships ? `${relationshipsGo(relationships)} So does any relationship made to it in a novel.`
    : relationships === 0 ? " Any relationship made to it in a novel goes with it." : " Any relationships it has go with it.");

/** How Lantern reads **Born** as it's typed. */
function bornHint(text: string): string {
  if (!text.trim()) return "";
  const born = parseBorn(text);
  return born ? `Read as ${formatBorn(born)}` : "Lantern can't place this, so it won't work out ages.";
}

type EntryField = keyof EntryPatch;
type EntryStatus = { state: "saved" | "saving" | "editing" } | { state: "error"; detail: string };

const parseAliases = (text: string) => text.split(",").map((a) => a.trim()).filter(Boolean);
const sameList = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

/** One entry's fields, saved as they're edited. Serves a novel's guide and a series' alike. */
export function EntryEditor<E extends GuideEntry>({ entry, offline, save: saveEntry, remove: removeEntry, confirmDelete, onSaved, onDeleted, extras, oldNames }: EditorProps<E>) {
  const [name, setName] = useState(entry.name);
  const [aliases, setAliases] = useState(entry.aliases.join(", "));
  const [body, setBody] = useState(entry.body);
  // A copy kept on the device from before there was a Born has none.
  const [born, setBorn] = useState(entry.born ?? "");
  const bornHintId = useId();
  const [kind, setKind] = useState(entry.kind);
  const [status, setStatus] = useState<EntryStatus>({ state: "saved" });
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Every name the entry was saved under since it was opened, forgotten on leaving it.
  const [formerNames, setFormerNames] = useState<string[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(entry);
  latest.current = entry;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const saveRef = useRef(saveEntry);
  saveRef.current = saveEntry;
  const fields = useRef({ name, aliases, body, born, kind });
  fields.current = { name, aliases, body, born, kind };
  // What was typed in Notes or Born and waits for the timer.
  const typed = useRef<EntryPatch>({});
  // Saves waiting or under way. They go one at a time, so each answer is the entry as stored after
  // every earlier save, and an older answer never lands after a newer one.
  const inFlight = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Fields whose last save failed, and why. They stay as typed until a save works.
  const failed = useRef<{ fields: Set<EntryField>; detail: string }>({ fields: new Set(), detail: "" });
  const alive = useRef(true);

  /** What's on screen but not yet on the server. */
  const unsaved = (): EntryPatch => {
    const e = latest.current;
    const f = fields.current;
    const patch: EntryPatch = {};
    const n = f.name.trim();
    if (n && n !== e.name) patch.name = n;
    const list = parseAliases(f.aliases);
    if (!sameList(list, e.aliases)) patch.aliases = list;
    if (f.body !== e.body) patch.body = f.body;
    // Only a character's is saved. On another kind it's out of sight.
    if (f.kind === "character" && f.born.trim() !== (e.born ?? "")) patch.born = f.born;
    if (f.kind !== e.kind) patch.kind = f.kind;
    return patch;
  };

  const refresh = () => {
    if (!alive.current) return;
    if (inFlight.current > 0) setStatus({ state: "saving" });
    else if (failed.current.fields.size > 0) setStatus({ state: "error", detail: failed.current.detail });
    else if (timer.current !== undefined) setStatus({ state: "editing" });
    else setStatus({ state: "saved" });
  };

  const save = async (patch: EntryPatch) => {
    const keys = Object.keys(patch) as EntryField[];
    if (!keys.length) return refresh();
    inFlight.current++;
    refresh();
    await enqueue(async () => {
      try {
        const e = await saveRef.current(entry.id, patch);
        const before = latest.current.name;
        if (e.name !== before) setFormerNames((list) => [...list.filter((n) => linkKey(n) !== linkKey(before)), before]);
        onSavedRef.current(e);
        latest.current = e;
        for (const k of keys) failed.current.fields.delete(k);
      } catch (err) {
        for (const k of keys) failed.current.fields.add(k);
        failed.current.detail = describeError(err);
      } finally {
        inFlight.current--;
        refresh();
      }
    });
  };

  /** Runs a save once every earlier one has finished. */
  const enqueue = (run: () => Promise<void>) => (queue.current = queue.current.then(run));

  const cancelTimer = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    typed.current = {};
  };

  /** Save what's waiting for the timer now. */
  const saveTyped = () => {
    const patch = typed.current;
    cancelTimer();
    if (Object.keys(patch).length) void save(patch);
  };

  /** Save a field shortly after the writer stops typing. */
  const saveSoon = (patch: EntryPatch) => {
    const waiting = { ...typed.current, ...patch };
    cancelTimer();
    typed.current = waiting;
    timer.current = window.setTimeout(saveTyped, SAVE_DELAY);
    refresh();
  };

  /** Try every unsaved change again, exactly as it's typed now. */
  const retry = () => {
    cancelTimer();
    const patch = unsaved();
    if (!Object.keys(patch).length) failed.current.fields.clear();
    void save(patch);
  };

  // Changes save on leaving the entry. Warn before closing the page with any unsaved.
  useEffect(() => {
    alive.current = true;
    const warn = (ev: BeforeUnloadEvent) => {
      if (Object.keys(unsaved()).length) ev.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      alive.current = false;
      window.removeEventListener("beforeunload", warn);
      cancelTimer();
      // Whatever is still unsaved once the earlier saves have finished.
      void enqueue(async () => {
        const patch = unsaved();
        if (Object.keys(patch).length) await saveRef.current(entry.id, patch).then((e) => onSavedRef.current(e), () => {});
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitName = () => {
    const n = name.trim();
    if (!n) {
      setName(entry.name);
      failed.current.fields.delete("name");
      return refresh();
    }
    setName(n);
    if (n !== entry.name) void save({ name: n });
  };
  const commitAliases = () => {
    const list = parseAliases(aliases);
    if (!sameList(list, entry.aliases)) void save({ aliases: list });
  };

  const answersTo = new Set([entry.name, ...entry.aliases].map(linkKey));
  const keepName = (old: string) => {
    // With what's typed in Also called. The new name may still be there if it was another name before.
    const list = [...parseAliases(aliases).filter((a) => ![name, old].some((n) => linkKey(n) === linkKey(a))), old];
    setAliases(list.join(", "));
    void save({ aliases: list });
  };

  const remove = async () => {
    if (!confirm(confirmDelete(entry.name))) return;
    try {
      await removeEntry(entry.id);
      onDeleted();
    } catch (err) {
      setDeleteError(describeError(err));
    }
  };

  return (
    <article className="entry">
      <header className="entry-head">
        <select
          className="entry-kind"
          value={kind}
          disabled={offline}
          aria-label="Kind"
          onChange={(e) => {
            const next = e.target.value as BibleKind;
            setKind(next);
            // Born goes first, while this is still a character: other kinds can't have one.
            saveTyped();
            void save({ kind: next });
          }}
        >
          {BIBLE_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_ONE[k]}
            </option>
          ))}
        </select>
        <span
          className={`entry-status${status.state === "error" ? " is-error" : ""}`}
          role={status.state === "error" ? "alert" : undefined}
          aria-live="polite"
        >
          {status.state === "error"
            ? `Not saved: ${status.detail}`
            : status.state === "saving"
              ? "Saving"
              : status.state === "editing"
                ? "Editing"
                : "Saved"}
        </span>
        {status.state === "error" && !offline && (
          <button className="btn btn-quiet" onClick={retry}>
            Try again
          </button>
        )}
        <span className="desk-spacer" />
        <button className="btn btn-quiet" onClick={remove} disabled={offline}>
          Delete
        </button>
      </header>
      {deleteError && (
        <p className="bible-note bible-error" role="alert">
          Not deleted: {deleteError}
        </p>
      )}

      <input
        className="entry-name"
        value={name}
        readOnly={offline}
        aria-label="Name"
        maxLength={120}
        onChange={(e) => setName(e.target.value.replace(/[[\]|]/g, ""))}
        onBlur={commitName}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      {oldNames?.(formerNames.filter((n) => !answersTo.has(linkKey(n))), keepName)}
      <label className="entry-aliases">
        Also called
        <input
          value={aliases}
          readOnly={offline}
          placeholder="Other names, separated by commas"
          onChange={(e) => setAliases(e.target.value.replace(/[[\]|]/g, ""))}
          onBlur={commitAliases}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </label>
      {kind === "character" && <>
        <label className="entry-aliases">
          Born
          <input
            value={born}
            readOnly={offline}
            maxLength={MAX_BORN_CHARS}
            placeholder="14 June 1862, 1862, or 34 on Day 1"
            aria-describedby={bornHintId}
            onChange={(e) => {
              setBorn(e.target.value);
              saveSoon({ born: e.target.value });
            }}
          />
        </label>
        <p className="entry-hint" id={bornHintId} aria-live="polite">{bornHint(born)}</p>
      </>}
      <p className="entry-hint">
        Link to this entry from a chapter with <code>[[{entry.name}]]</code>
        {entry.aliases[0] ? (
          <>
            {" "}or <code>[[{entry.aliases[0]}]]</code>
          </>
        ) : null}
        .
      </p>

      <textarea
        className="entry-body"
        value={body}
        readOnly={offline}
        aria-label="Notes"
        placeholder={
          entry.kind === "character"
            ? "Appearance, age, voice, what they want, what they're hiding…"
            : entry.kind === "place"
              ? "What it looks like, smells like, who's there, how far from where…"
              : "Everything worth remembering about this."
        }
        onChange={(e) => {
          setBody(e.target.value);
          saveSoon({ body: e.target.value });
        }}
      />

      {extras}
    </article>
  );
}

interface Mention extends MentionCount {
  chapter: ChapterMeta;
}

/** Chapters that link to the entry, and those that name it without a link. */
function Mentions({ entry, chapters, onOpenChapter }: { entry: BibleEntry; chapters: ChapterMeta[]; onOpenChapter: (id: string) => void }) {
  const [found, setFound] = useState<Mention[] | null>(null);
  const [missing, setMissing] = useState(0);
  const names = [entry.name, ...entry.aliases];
  const key = names.join("\n");

  useEffect(() => {
    let live = true;
    setFound(null);
    const count = mentionCounter(names);
    void (async () => {
      const out: Mention[] = [];
      let unavailable = 0;
      for (const c of chapters) {
        const text = await chapterText(c.id);
        if (text === null) {
          unavailable++;
          continue;
        }
        const { links, plain } = count(text);
        if (links || plain) out.push({ chapter: c, links, plain });
      }
      if (live) {
        setFound(out);
        setMissing(unavailable);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, chapters]);

  return (
    <section className="mentions" aria-label="Mentioned in">
      <h3>Mentioned in</h3>
      {!found && <p className="bible-note">Looking through the chapters…</p>}
      {found && found.length === 0 && <p className="bible-note">No chapter mentions {entry.name} yet.</p>}
      {found && found.length > 0 && (
        <ul>
          {found.map((m) => (
            <li key={m.chapter.id}>
              <button className="mention" onClick={() => onOpenChapter(m.chapter.id)}>
                <span className="mention-title">{m.chapter.title}</span>
                <span className="mention-count">{mentionSummary(m)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {missing > 0 && (
        <p className="bible-note">
          {missing} {missing === 1 ? "chapter isn't" : "chapters aren't"} on this device yet, so {missing === 1 ? "it wasn't" : "they weren't"} searched.
        </p>
      )}
    </section>
  );
}
