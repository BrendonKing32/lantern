import { Fragment, useState } from "react";
import type { ChapterMeta, SceneMeta } from "../../shared/types";
import { AttachmentCount } from "./AttachmentStrip";
import { DAY } from "../../shared/storyTime";
import { arrangeTimeline, findClashes } from "../timeline";

interface Props {
  scenes: SceneMeta[];
  chapters: ChapterMeta[];
  offline: boolean;
  onCard: (scene: SceneMeta) => void;
  onOpen: (scene: SceneMeta) => void;
  /** How many attachments each scene card has. */
  attachmentCounts?: Map<string, number>;
}

function gapLabel(minutes: number): string {
  const days = Math.floor(minutes / DAY);
  const years = Math.floor(days / 365.2425);
  return years >= 2 ? `${years} years later` : `${days} ${days === 1 ? "day" : "days"} later`;
}

export function TimelineView({ scenes, chapters, offline, onCard, onOpen, attachmentCounts }: Props) {
  const [byPov, setByPov] = useState(false);
  const timeline = arrangeTimeline(scenes, chapters.map((chapter) => chapter.id));
  const clashes = findClashes(timeline);
  const clashing = new Set(clashes.flatMap(({ a, b }) => [a.scene.id, b.scene.id]));
  const chapterNumber = (scene: SceneMeta) => chapters.findIndex((chapter) => chapter.id === scene.chapter_id) + 1;
  const sceneNumber = (scene: SceneMeta) => scenes.filter((card) => card.chapter_id === scene.chapter_id)
    .sort((a, b) => a.position - b.position).findIndex((card) => card.id === scene.id) + 1;
  return <section className={`timeline-view${byPov ? " timeline-by-pov" : ""}`} aria-label="Story timeline">
    <header className="scene-group-head">
      <h2>Timeline</h2>
      <button className="btn btn-quiet timeline-layout" aria-pressed={byPov} onClick={() => setByPov(!byPov)}>By point of view</button>
    </header>
    {offline && <p className="board-hint">Offline: showing scene cards kept on this device. Reconnect to edit them.</p>}
    {clashes.length > 0 && <aside className="timeline-clashes" aria-label="Timeline clashes">
      <h2>Clashes</h2>
      {clashes.map(({ pov, a, b }) => <div key={`${a.scene.id}:${b.scene.id}`}>
        <p>{pov} is at the {a.scene.location.trim()} and at the {b.scene.location.trim()} on {b.scene.story_time}</p>
        <button className="btn btn-quiet" onClick={() => onCard(a.scene)}>{a.scene.title}</button>
        <button className="btn btn-quiet" onClick={() => onCard(b.scene)}>{b.scene.title}</button>
      </div>)}
    </aside>}
    {timeline.rows.length === 0 && <p>Give scene cards a story time in <strong>Scenes</strong> (<strong>When</strong>) to see them here in story order.</p>}
    <div className="timeline-grid" style={{ "--timeline-lanes": Math.max(1, timeline.lanes.length) } as React.CSSProperties}>
      {byPov && timeline.lanes.map((lane) => <h3 className="timeline-lane" key={lane}>{lane || "No point of view"}</h3>)}
      {timeline.rows.map((row, i) => {
        const scene = row.scene;
        const previous = timeline.rows[i - 1];
        const gap = previous ? row.start - previous.end : 0;
        return <Fragment key={scene.id}>
          {gap > DAY && <p className="timeline-gap">{gapLabel(gap)}</p>}
          <div className="timeline-slot"><article className={`scene-card timeline-row${clashing.has(scene.id) ? " timeline-clash" : ""}`} style={{ gridColumn: byPov ? timeline.lanes.indexOf(scene.pov.trim()) + 1 : undefined }}>
            <p className="scene-meta">{scene.story_time}</p>
            {clashing.has(scene.id) && <p className="scene-meta">Timeline clash</p>}
            <h3><button className="btn btn-quiet" onClick={() => onCard(scene)}>{scene.title}</button>{attachmentCounts?.get(scene.id) ? <AttachmentCount count={attachmentCounts.get(scene.id)!} /> : null}</h3>
            {scene.summary && <p className="scene-summary">{scene.summary}</p>}
            <p className="scene-meta">{chapterNumber(scene) ? `Ch ${chapterNumber(scene)} \u00b7 scene ${sceneNumber(scene)}` : "Not in a chapter"}</p>
            <p className="scene-meta">{[scene.pov ? `POV: ${scene.pov}` : "No point of view", scene.location].filter(Boolean).join(" \u00b7 ")}</p>
            {timeline.jumps.has(scene.id) && <p className="scene-meta">Told earlier, in chapter {chapterNumber(scene)}</p>}
            {scene.in_text && scene.chapter_id && scene.passage_index !== null &&
              <button className="btn btn-quiet" onClick={() => onOpen(scene)}>Show in chapter</button>}
          </article></div>
        </Fragment>;
      })}
    </div>
    {timeline.unplaced.length > 0 && <section aria-label="Unplaced">
      <h2>Unplaced</h2>
      <ul className="timeline-unplaced">{timeline.unplaced.map(({ scene, reason }) => <li key={scene.id}>
        <button className="btn btn-quiet" onClick={() => onCard(scene)}>{scene.title}</button>
        <p className="scene-meta">{reason === "none" ? "No story time" : reason === "unread" ? `Lantern can't read '${scene.story_time}'` :
          timeline.kind === "day" ? "This card uses a date; the rest of the book uses day numbers" : "This card uses day numbers; the rest of the book uses dates"}</p>
      </li>)}</ul>
    </section>}
  </section>;
}
