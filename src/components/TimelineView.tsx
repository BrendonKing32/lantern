import { Fragment, useMemo, useState } from "react";
import { entryAge, namesUnborn } from "../../shared/ages";
import { bySpelling, cardNames, type NameResolver } from "../../shared/sceneNames";
import type { ChapterMeta, SceneMeta } from "../../shared/types";
import { AttachmentCount } from "./AttachmentStrip";
import { DAY } from "../../shared/storyTime";
import { arrangeTimeline, findClashes, sceneOrderNumbers } from "../timeline";
import { SceneAge } from "./SceneAge";

interface Props {
  scenes: SceneMeta[];
  chapters: ChapterMeta[];
  offline: boolean;
  onCard: (scene: SceneMeta) => void;
  onOpen: (scene: SceneMeta) => void;
  onOpenScenes: () => void;
  /** How many attachments each scene card has. */
  attachmentCounts?: Map<string, number>;
  /** Finds the Story Guide entry a name on a card means. */
  resolve?: NameResolver;
}

function gapLabel(minutes: number): string {
  const days = Math.floor(minutes / DAY);
  const years = Math.floor(days / 365.2425);
  return years >= 2 ? `${years} years later` : `${days} ${days === 1 ? "day" : "days"} later`;
}

/** A card's characters and their ages, or nothing when no age can be worked out. */
function CharacterAges({ scene, resolve }: { scene: SceneMeta; resolve: NameResolver }) {
  const people = cardNames(scene).characters.map((typed) => ({ typed, entry: resolve(typed).entry }));
  if (!people.some(({ entry }) => entryAge(entry, scene))) return null;
  return <p className="scene-meta">Characters: {people.map(({ typed, entry }, i) =>
    <Fragment key={typed}>{i > 0 && ", "}{typed}<SceneAge entry={entry} scene={scene} /></Fragment>)}</p>;
}

export function TimelineView({ scenes, chapters, offline, onCard, onOpen, onOpenScenes, attachmentCounts, resolve = bySpelling }: Props) {
  const [byPov, setByPov] = useState(false);
  const timeline = arrangeTimeline(scenes, chapters.map((chapter) => chapter.id), resolve);
  const clashes = findClashes(timeline, resolve);
  const clashing = new Set(clashes.flatMap(({ a, b }) => [a.scene.id, b.scene.id]));
  const unborn = timeline.rows.filter(({ scene }) => namesUnborn(scene, resolve));
  const chapterNumbers = useMemo(() => new Map(chapters.map((chapter, index) => [chapter.id, index + 1])), [chapters]);
  const sceneNumbers = useMemo(() => sceneOrderNumbers(scenes), [scenes]);
  return <section className={`timeline-view view-page${byPov ? " timeline-by-pov" : ""}`} aria-label="Story timeline">
    <header className="view-head">
      <h2 className="view-title">Timeline</h2>
      <button className="btn btn-quiet timeline-layout" aria-pressed={byPov} onClick={() => setByPov(!byPov)}>By point of view</button>
    </header>
    {offline && <p className="board-hint">Offline: showing scene cards kept on this device. Reconnect to edit them.</p>}
    {clashes.length > 0 && <aside className="timeline-clashes" aria-label="Timeline clashes">
      <h3>Clashes</h3>
      {clashes.map(({ pov, a, b }) => <div key={`${a.scene.id}:${b.scene.id}`}>
        <p>{pov} is at the {a.scene.location.trim()} and at the {b.scene.location.trim()} on {b.scene.story_time}</p>
        <button className="btn btn-quiet" onClick={() => onCard(a.scene)}>{a.scene.title}</button>
        <button className="btn btn-quiet" onClick={() => onCard(b.scene)}>{b.scene.title}</button>
      </div>)}
    </aside>}
    {unborn.length > 0 && <aside className="timeline-clashes" aria-label="Before someone was born">
      <p>{unborn.length.toLocaleString()} {unborn.length === 1 ? "scene" : "scenes"} before someone was born.</p>
      {unborn.map(({ scene }) => <button className="btn btn-quiet" key={scene.id} onClick={() => onCard(scene)}>{scene.title}</button>)}
    </aside>}
    {timeline.rows.length === 0 && <div className="timeline-empty">
      <p>Give scene cards a story time in <strong>Scenes</strong> (<strong>When</strong>) to see them here in story order.</p>
      <button className="btn btn-lamp" onClick={onOpenScenes}>Open Scenes</button>
    </div>}
    <div className="timeline-grid" style={{ "--timeline-lanes": Math.max(1, timeline.lanes.length) } as React.CSSProperties}>
      {byPov && timeline.lanes.map((lane) => <h3 className="timeline-lane" key={lane.key}>{lane.name || "No point of view"}</h3>)}
      {timeline.rows.map((row, i) => {
        const scene = row.scene;
        const chapterNo = chapterNumbers.get(scene.chapter_id ?? "") ?? 0;
        const sceneNo = sceneNumbers.get(scene.id) ?? 0;
        const previous = timeline.rows[i - 1];
        const gap = previous ? row.start - previous.end : 0;
        return <Fragment key={scene.id}>
          {gap > DAY && <p className="timeline-gap">{gapLabel(gap)}</p>}
          <div className="timeline-slot"><article className={`scene-card timeline-row${clashing.has(scene.id) ? " timeline-clash" : ""}`} style={{ gridColumn: byPov ? timeline.lanes.findIndex(({ key }) => key === resolve(scene.pov).key) + 1 : undefined }}>
            <p className="scene-meta">{scene.story_time}</p>
            {clashing.has(scene.id) && <p className="scene-meta">Timeline clash</p>}
            <h3><button className="btn btn-quiet" onClick={() => onCard(scene)}>{scene.title}</button>{attachmentCounts?.get(scene.id) ? <AttachmentCount count={attachmentCounts.get(scene.id)!} /> : null}</h3>
            {scene.summary && <p className="scene-summary">{scene.summary}</p>}
            <p className="scene-meta">{chapterNo ? `Ch ${chapterNo} \u00b7 scene ${sceneNo}` : "Not in a chapter"}</p>
            <p className="scene-meta">{scene.pov ? <>POV: {scene.pov}<SceneAge entry={resolve(scene.pov).entry} scene={scene} /></> : "No point of view"}{scene.location && ` \u00b7 ${scene.location}`}</p>
            <CharacterAges scene={scene} resolve={resolve} />
            {timeline.jumps.has(scene.id) && <p className="scene-meta">Told earlier, in chapter {chapterNo}</p>}
            {scene.in_text && scene.chapter_id && scene.passage_index !== null &&
              <button className="btn btn-quiet" onClick={() => onOpen(scene)}>Show in chapter</button>}
          </article></div>
        </Fragment>;
      })}
    </div>
    {timeline.unplaced.length > 0 && <section aria-label="Unplaced">
      <h3>Unplaced</h3>
      <ul className="timeline-unplaced">{timeline.unplaced.map(({ scene, reason }) => <li key={scene.id}>
        <button className="btn btn-quiet" onClick={() => onCard(scene)}>{scene.title}</button>
        <p className="scene-meta">{reason === "none" ? "No story time" : reason === "unread" ? `Lantern can't read '${scene.story_time}'` :
          timeline.kind === "day" ? "This card uses a date; the rest of the book uses day numbers" : "This card uses day numbers; the rest of the book uses dates"}</p>
      </li>)}</ul>
    </section>}
  </section>;
}
