import { useEffect, useMemo, useRef, useState } from "react";
import { entryAge } from "../../shared/ages";
import type { NameResolver } from "../../shared/sceneNames";
import type { ChapterMeta, GuideEntry, SceneMeta } from "../../shared/types";
import { cannotKeep, cardsWithName, entryScenes, entryScenesLine, linksToName, stillSay } from "../entryScenes";
import { chapterText } from "../sync";
import { AgeText } from "./SceneAge";

/** The novel's scene cards as an entry uses them. */
export interface GuideScenes {
  /** Null until they load, or when they can't be had. */
  scenes: SceneMeta[] | null;
  error: string | null;
  /** Finds the entry a name on a card means. */
  resolve: NameResolver;
  onOpen: (sceneId: string) => void;
}

/** An entry's **Scenes**: the cards that name it, each a button that opens the card. */
export function EntryScenes({ entry, chapters, guide: { scenes, error, resolve, onOpen } }: {
  entry: GuideEntry; chapters: ChapterMeta[]; guide: GuideScenes;
}) {
  const found = useMemo(() => scenes && entryScenes(entry.id, scenes, chapters, resolve), [entry.id, scenes, chapters, resolve]);
  return (
    <section className="mentions entry-scenes" aria-label="Scenes">
      <h3>Scenes</h3>
      {error ? <p className="bible-note" role="alert">Scene cards didn't load. {error}</p>
        : !found ? <p className="bible-note">Looking through the scene cards…</p>
        : found.scenes.length === 0 ? <p className="bible-note">No scene card names {entry.name} yet.</p>
        : <>
          <p className="bible-note">{entryScenesLine(found)}</p>
          <ul>
            {found.scenes.map(({ scene, chapter, planned, present }) => {
              const age = present ? entryAge(entry, scene) : null;
              const place = [chapter?.title, planned && "planned"].filter(Boolean).join(" · ");
              return <li key={scene.id}>
                <button type="button" className="mention" onClick={() => onOpen(scene.id)}>
                  <span className="mention-title">{scene.title}</span>
                  <span className="mention-count">{place}{age && <>{place && " · "}<AgeText age={age} prefix="age " /></>}</span>
                </button>
              </li>;
            })}
          </ul>
        </>}
    </section>
  );
}

/**
 * Names the entry had until it was renamed here, while scene cards or [[links]] still use them.
 * Keeping one as another name lets those find the entry again.
 */
export function OldNames({ names, aliases, chapters, scenes, offline, onKeep }: {
  names: string[];
  aliases: string[];
  chapters: ChapterMeta[];
  /** Null while they load; empty when they can't be had. */
  scenes: SceneMeta[] | null;
  offline: boolean;
  onKeep: (name: string) => void;
}) {
  const [links, setLinks] = useState<Map<string, number> | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const key = names.join("\n");
  useEffect(() => {
    let live = true;
    setLinks(null);
    if (!names.length) return;
    void (async () => {
      const found = new Map(names.map((name) => [name, 0]));
      for (const chapter of chapters) {
        const text = await chapterText(chapter.id);
        if (!live) return;
        if (text) for (const name of names) found.set(name, found.get(name)! + linksToName(text, name));
      }
      setLinks(found);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, chapters]);

  const lines = links && scenes ? names.flatMap((name) => {
    const text = stillSay(name, cardsWithName(scenes, name), links.get(name) ?? 0);
    return text ? [{ name, text, blocked: cannotKeep(name, aliases) }] : [];
  }) : [];
  return (
    <div className="entry-old-names" role="status" ref={region} tabIndex={-1}>
      {lines.map(({ name, text, blocked }) => (
        <p key={name}>
          {text}{" "}
          {blocked || (
            <button type="button" className="btn btn-quiet" disabled={offline} onClick={() => {
              // The button goes once the name is kept, so the keyboard stays here.
              region.current?.focus({ preventScroll: true });
              onKeep(name);
            }}>Keep “{name}” as another name</button>
          )}
        </p>
      ))}
    </div>
  );
}
