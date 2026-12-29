import { useEffect, useState } from "react";
import type { BookStructure as Structure, ShareRow, StructureChapter } from "../../shared/types";
import { api, describeError } from "../api";
import {
  STATUS_NAMES,
  absenceLine,
  actGroups,
  countOf,
  coverage,
  dialogueShare,
  littleDialogue,
  shareLine,
  markLabel,
  minimumNote,
  sceneCardLine,
  sceneCount,
  sceneName,
  share,
  statusLine,
} from "../bookStructure";

interface Props {
  projectId: string;
  offline: boolean;
  onOpenChapter: (chapterId: string) => void;
  onOpenPassage: (chapterId: string, passageIndex: number) => void;
  /** Open a Story Guide entry, the novel's or its series'. */
  onOpenEntry: (entryId: string) => void;
}

/** The Book tab of Analytics: the manuscript measured as it stands. Read-only. */
export function BookStructure({ projectId, offline, onOpenChapter, onOpenPassage, onOpenEntry }: Props) {
  const [structure, setStructure] = useState<Structure | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (offline) return;
    let alive = true;
    setError(null);
    api.bookStructure(projectId).then(
      (value) => alive && setStructure(value),
      (err) => alive && setError(describeError(err)),
    );
    return () => {
      alive = false;
    };
  }, [projectId, offline]);

  if (offline) return <div className="screen-message">The Book page needs a connection.</div>;
  if (error) {
    return (
      <div className="screen-message" role="alert">
        <p>The Book page didn't load.</p>
        <p className="screen-message-detail">{error}</p>
      </div>
    );
  }
  if (!structure) return <div className="screen-message">Measuring the book…</div>;
  return <BookStructureView structure={structure} onOpenChapter={onOpenChapter} onOpenPassage={onOpenPassage} onOpenEntry={onOpenEntry} />;
}

interface ViewProps {
  structure: Structure;
  onOpenChapter: (chapterId: string) => void;
  onOpenPassage: (chapterId: string, passageIndex: number) => void;
  onOpenEntry: (entryId: string) => void;
  /** Chapters shown expanded at first (for tests). */
  initiallyOpen?: string[];
}

export function BookStructureView({ structure: s, onOpenChapter, onOpenPassage, onOpenEntry, initiallyOpen = [] }: ViewProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(initiallyOpen));
  if (!s.chapters.some((c) => c.words > 0)) {
    return <p className="book-empty">Write a chapter to see the book's shape here.</p>;
  }
  const longest = Math.max(1, ...s.chapters.map((c) => c.words));
  const note = minimumNote(s);
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="book-structure">
      <p className="book-summary">
        <strong>{s.words.toLocaleString("en-US")}</strong> words in <strong>{s.chapters.length}</strong>{" "}
        {s.chapters.length === 1 ? "chapter" : "chapters"} and <strong>{sceneCount(s)}</strong> {sceneCount(s) === 1 ? "scene" : "scenes"} · Based on saved text
      </p>

      <section className="book-panel" aria-labelledby="book-lengths">
        <h3 id="book-lengths">Lengths</h3>
        {note && <p className="book-note">{note}</p>}
        <div className="book-lengths">
          {s.median_chapter !== null && (
            <div className="book-median" style={{ left: `${(s.median_chapter / longest) * 100}%` }} aria-hidden="true" />
          )}
          {s.median_chapter !== null && (
            <p className="book-median-label">Typical chapter: {countOf(s.median_chapter, "word")}</p>
          )}
          {actGroups(s).map((group, g) => (
            <div key={group.act?.id ?? `none-${g}`} className="book-act">
              {group.act && (
                <h4 className="book-act-head">
                  {group.act.title} · {countOf(group.act.words, "word")} · {share(group.act.words, s.words)}%
                </h4>
              )}
              <ol className="book-rows">
                {group.chapters.map((c) => (
                  <ChapterRow
                    key={c.id}
                    chapter={c}
                    structure={s}
                    longest={longest}
                    open={open.has(c.id)}
                    onToggle={() => toggle(c.id)}
                    onOpenChapter={onOpenChapter}
                    onOpenPassage={onOpenPassage}
                  />
                ))}
              </ol>
            </div>
          ))}
        </div>
      </section>

      <section className="book-panel" aria-labelledby="book-status">
        <h3 id="book-status">Revision status</h3>
        <div className="book-strip" role="list" aria-label="Chapters by revision status, sized by words">
          {s.chapters.map((c) => (
            <button
              key={c.id}
              role="listitem"
              className={`book-strip-part is-${c.revision_status}${c.words ? "" : " is-empty"}`}
              style={{ flexGrow: c.words || 0, flexBasis: c.words ? 0 : "2px" }}
              title={`${c.title} · ${STATUS_NAMES[c.revision_status]} · ${countOf(c.words, "word")}`}
              aria-label={`${c.title}: ${STATUS_NAMES[c.revision_status]}`}
              onClick={() => onOpenChapter(c.id)}
            />
          ))}
        </div>
        <ul className="book-totals">
          {(["done", "revising", "drafting"] as const).map((status) => (
            <li key={status}>
              <span className={`book-key is-${status}`} aria-hidden="true" />
              {statusLine(s, status)}
            </li>
          ))}
        </ul>
        <p className="book-note">{sceneCardLine(s)}</p>
      </section>

      <SharePanel structure={s} kind="pov" onOpenChapter={onOpenChapter} onOpenEntry={onOpenEntry} />
      <CharacterPanel structure={s} onOpenPassage={onOpenPassage} onOpenEntry={onOpenEntry} />
      <SharePanel structure={s} kind="location" onOpenChapter={onOpenChapter} onOpenEntry={onOpenEntry} />
      <DialoguePanel structure={s} onOpenPassage={onOpenPassage} initiallyOpen={initiallyOpen} />
    </div>
  );
}

const LOCATIONS_SHOWN = 10;

function CharacterPanel({ structure: s, onOpenPassage, onOpenEntry }: Pick<ViewProps, "structure" | "onOpenPassage" | "onOpenEntry">) {
  const chapters = new Map(s.chapters.map((chapter) => [chapter.id, chapter]));
  return (
    <section className="book-panel" aria-labelledby="book-characters">
      <h3 id="book-characters">Character appearances</h3>
      <p className="book-note">Based on the names you enter under <strong>Characters</strong> on scene cards tied to the text. Untagged scenes can make a gap look longer. Names in the <strong>Story Guide</strong>, and their other names, are matched for you.</p>
      {s.characters.length === 0 ? <p className="book-note">Add character names to scene cards in <strong>Scenes</strong> to see where they appear.</p> : (
        <ul className="book-shares">
          {s.characters.map(({ name, entry_id, scenes, longest_gap: gap }) => (
            <li key={entry_id ?? name} className="book-share">
              <details>
                <summary>{name} · {countOf(scenes.length, "scene")}</summary>
                <ol className="book-scenes">
                  {scenes.map(({ chapter_id, passage_index }) => {
                    const chapter = chapters.get(chapter_id)!;
                    const scene = chapter.scenes.find((item) => item.passage_index === passage_index)!;
                    return <li key={`${chapter_id}:${passage_index}`}>
                      <button className="book-scene" onClick={() => onOpenPassage(chapter_id, passage_index)}>
                        {chapter.title} · {sceneName(scene)}
                      </button>
                    </li>;
                  })}
                </ol>
              </details>
              {entry_id && <button className="btn btn-quiet book-absence" aria-label={`Open ${name} in the Story Guide`} onClick={() => onOpenEntry(entry_id)}>
                Open in Story Guide
              </button>}
              {gap && <button className="btn btn-quiet book-absence" onClick={() => onOpenPassage(gap.next.chapter_id, gap.next.passage_index)}>
                Longest gap: {countOf(gap.words, "word")} · Returns in {chapters.get(gap.next.chapter_id)?.title}
              </button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CoverageLine({ structure: s }: { structure: Structure }) {
  const covered = coverage(s);
  if (covered >= 100) return null;
  return (
    <p className="book-note">
      Scene cards cover {covered}% of the book. Tie cards to passages in <strong>Scenes</strong> to measure the rest.
    </p>
  );
}

interface ShareProps {
  structure: Structure;
  kind: "pov" | "location";
  onOpenChapter: (chapterId: string) => void;
  onOpenEntry: (entryId: string) => void;
}

/** Each point of view's (or location's) share of the carded words. */
function SharePanel({ structure: s, kind, onOpenChapter, onOpenEntry }: ShareProps) {
  const [all, setAll] = useState(false);
  const rows = kind === "pov" ? s.pov : s.locations;
  const heading = kind === "pov" ? "Point of view" : "Locations";
  const none = kind === "pov" ? s.no_pov_words : s.no_location_words;
  const shown = kind === "location" && !all ? rows.slice(0, LOCATIONS_SHOWN) : rows;
  const id = `book-${kind}`;
  return (
    <section className="book-panel" aria-labelledby={id}>
      <h3 id={id}>{heading}</h3>
      {rows.length === 0 ? (
        <p className="book-note">
          Give scene cards {kind === "pov" ? "a point of view" : "a location"} in <strong>Scenes</strong> to see each one's share of the book.
        </p>
      ) : (
        <>
          <CoverageLine structure={s} />
          <ul className="book-shares">
            {shown.map((row) => (
              <ShareRowView key={row.entry_id ?? row.name} row={row} structure={s} presence={kind === "pov"} onOpenChapter={onOpenChapter} onOpenEntry={onOpenEntry} />
            ))}
            {none > 0 && (
              <li className="book-share">
                <span className="book-share-line">
                  {kind === "pov" ? "No point of view" : "No location"} · {countOf(none, "word")} · {Math.round((none / Math.max(1, s.carded_words)) * 100)}%
                </span>
              </li>
            )}
          </ul>
          {kind === "location" && rows.length > LOCATIONS_SHOWN && !all && (
            <button className="btn btn-quiet" onClick={() => setAll(true)}>
              Show all {rows.length}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function ShareRowView({ row, structure: s, presence, onOpenChapter, onOpenEntry }: { row: ShareRow; presence: boolean } & Omit<ShareProps, "kind">) {
  const absence = presence ? absenceLine(s, row.absence) : "";
  const inChapter = new Set(row.chapters);
  return (
    <li className="book-share">
      <span className="book-share-line">
        {row.entry_id
          ? <button className="book-entry" title="Open in the Story Guide" onClick={() => onOpenEntry(row.entry_id!)}>{row.name}</button>
          : row.name}
        {` · ${shareLine(row, s.carded_words)}`}
        {row.not_in_text > 0 && <span className="book-note-inline"> · +{row.not_in_text} not in the text</span>}
      </span>
      {presence && (
        <span className="book-presence" role="img" aria-label={`${row.name} appears in ${row.chapters.length} of ${s.chapters.length} chapters`}>
          {s.chapters.map((c) => (
            <span
              key={c.id}
              className={`book-presence-cell${inChapter.has(c.id) ? " is-on" : ""}`}
              style={{ flexGrow: c.words || 0, flexBasis: c.words ? 0 : "1px" }}
              title={`${c.title}${inChapter.has(c.id) ? "" : `: no ${row.name}`}`}
            />
          ))}
        </span>
      )}
      {absence && row.absence && (
        <button
          className="btn btn-quiet book-absence"
          onClick={() => onOpenChapter(row.absence!.before_chapter ?? row.absence!.after_chapter!)}
        >
          {absence}
        </button>
      )}
    </li>
  );
}

/** How much of each chapter is inside quotation marks. */
function DialoguePanel({ structure: s, onOpenPassage, initiallyOpen }: { structure: Structure; onOpenPassage: (chapterId: string, index: number) => void; initiallyOpen: string[] }) {
  const [open, setOpen] = useState<string | null>(initiallyOpen[0] ?? null);
  const book = dialogueShare(s.dialogue_words, s.words);
  return (
    <section className="book-panel" aria-labelledby="book-dialogue">
      <h3 id="book-dialogue">Dialogue</h3>
      <p className="book-note">Dialogue is text inside quotation marks.</p>
      {littleDialogue(s) && (
        <p className="book-note">
          Lantern finds dialogue by quotation marks. If your book marks speech another way, this panel won't see it.
        </p>
      )}
      <div className="book-lengths">
        <div className="book-median" style={{ left: `${book}%` }} aria-hidden="true" />
        <p className="book-median-label">Book: {book}%</p>
        <ol className="book-rows">
          {s.chapters.map((c) => {
            const pct = dialogueShare(c.dialogue_words, c.words);
            return (
              <li key={c.id} className="book-row">
                <div className="book-row-head">
                  <button className="book-row-toggle" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <span className="book-row-title">{c.title}</span>
                    <span className="book-row-words">{c.words ? `${pct}% dialogue` : "No text"}</span>
                  </button>
                </div>
                <div className="book-bar book-dialogue-bar" aria-hidden="true">
                  <span className="book-seg is-dialogue" style={{ flexGrow: pct }} />
                  <span className="book-seg is-narration" style={{ flexGrow: 100 - pct }} />
                </div>
                {open === c.id && (
                  <ol className="book-scenes">
                    {c.scenes.map((scene) => (
                      <li key={scene.passage_index}>
                        <button className="book-scene" onClick={() => onOpenPassage(c.id, scene.passage_index)}>
                          <span className="book-row-title">{sceneName(scene)}</span>
                          <span className="book-row-words">{dialogueShare(scene.dialogue_words, scene.words)}% dialogue</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

interface RowProps {
  chapter: StructureChapter;
  structure: Structure;
  longest: number;
  open: boolean;
  onToggle: () => void;
  onOpenChapter: (chapterId: string) => void;
  onOpenPassage: (chapterId: string, passageIndex: number) => void;
}

function ChapterRow({ chapter: c, structure: s, longest, open, onToggle, onOpenChapter, onOpenPassage }: RowProps) {
  const mark = markLabel(c.words, s.median_chapter, c.length, "chapter");
  const sceneTotal = Math.max(1, c.scenes.reduce((n, scene) => n + scene.words, 0));
  return (
    <li className={`book-row${c.length ? ` is-${c.length}` : ""}`}>
      <div className="book-row-head">
        <button className="book-row-toggle" aria-expanded={open} onClick={onToggle}>
          <span className="book-row-title">{c.title}</span>
          <span className="book-row-words">{c.words.toLocaleString("en-US")}</span>
          {mark && <span className="book-mark">{mark}</span>}
        </button>
        <button className="btn btn-quiet book-open" onClick={() => onOpenChapter(c.id)}>
          Open
        </button>
      </div>
      <div className="book-bar" style={{ width: `${(c.words / longest) * 100}%` }} aria-hidden="true">
        {c.scenes.map((scene) => (
          <span
            key={scene.passage_index}
            className={`book-seg${scene.length ? ` is-${scene.length}` : ""}`}
            style={{ flexGrow: scene.words }}
            title={[sceneName(scene), countOf(scene.words, "word"), markLabel(scene.words, s.median_scene, scene.length, "scene")].filter(Boolean).join(" · ")}
          />
        ))}
      </div>
      {open && (
        <ol className="book-scenes">
          {c.scenes.map((scene) => {
            const sceneMark = markLabel(scene.words, s.median_scene, scene.length, "scene");
            return (
              <li key={scene.passage_index}>
                <button className="book-scene" onClick={() => onOpenPassage(c.id, scene.passage_index)}>
                  <span className="book-row-title">{sceneName(scene)}</span>
                  <span className="book-row-words">{scene.words.toLocaleString("en-US")}</span>
                  {sceneMark && <span className="book-mark">{sceneMark}</span>}
                  {scene.status && <span className="book-scene-status">{scene.status}</span>}
                  <span className="visually-hidden"> ({share(scene.words, sceneTotal)}% of the chapter)</span>
                </button>
              </li>
            );
          })}
          {c.not_in_text > 0 && <li className="book-note">+{c.not_in_text} not in the text</li>}
        </ol>
      )}
    </li>
  );
}
