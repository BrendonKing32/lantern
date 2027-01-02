import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DndContext, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, rectSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";
import type { Act, Attachment, ChapterMeta, Payoff, PlotThread, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { ApiError, attachmentThumbUrl, attachmentUrl } from "../api";
import { firstImage, ownerAttachments } from "../attachments";
import { AttachmentCount, AttachmentStrip } from "./AttachmentStrip";
import { AttachmentViewer } from "./AttachmentViewer";
import { mayLeave, useLeaveGuard } from "../leaveGuard";
import { ScenePayoffsEditor } from "./ScenePayoffs";
import { SceneThreadsEditor } from "./SceneThreads";
import { payoffParts } from "../../shared/payoffs";
import { threadLine } from "../../shared/plotThreads";
import { actRows } from "../acts";
import { formatStoryTime, parseDuration, parseStoryTime } from "../../shared/storyTime";
import { CardNamesLine, NameField, type CardGuide } from "./SceneNames";
import { arrangeTimeline, findClashes } from "../timeline";
import { bySpelling, type NameResolver } from "../../shared/sceneNames";

/** How Lantern reads a story time as it's typed, so the writer knows whether it will be placed. */
function storyHint(text: string): string {
  if (!text.trim()) return "";
  const time = parseStoryTime(text);
  return time ? `Lantern reads this as ${formatStoryTime(time)}.` : "Not placed on the timeline: Lantern reads dates, day numbers and times of day.";
}

type ScenePatch = Partial<Pick<SceneMeta, "title" | "summary" | "pov" | "location" | "characters" | "status" | "chapter_id" | "story_time" | "story_duration" | "threads" | "payoffs">> & {
  link?: { passage_index: number }; unlink?: true; confirm?: true;
};

interface Props {
  chapters: ChapterMeta[];
  acts: Act[];
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
  projectId: string;
  offline: boolean;
  /** Add a scene to a chapter, or with null, a scene that isn't in any chapter yet. */
  onAdd: (chapterId: string | null) => Promise<SceneMeta | null>;
  /** `onSaved` runs once the change is saved, before the cards reload. */
  onUpdate: (scene: SceneMeta, patch: ScenePatch, onSaved?: () => void) => Promise<void>;
  onDelete: (scene: SceneMeta) => void;
  onMove: (chapterId: string | null, sceneIds: string[], movedId: string) => void;
  onMoveAcross: (scene: SceneMeta, chapterId: string, beforePassageIndex: number | null) => void;
  onOpen: (scene: SceneMeta) => void;
  moving?: boolean;
  selectedId?: string | null;
  /** Every attachment in the novel; each card shows its own. */
  attachments?: Attachment[];
  onAttachments?: (sceneId: string, next: Attachment[]) => void;
  /** The novel's plot threads, in order; null when they couldn't be loaded. */
  threads?: PlotThread[] | null;
  /** Make a thread by name. Rejects with the reason when it can't. */
  onAddThread?: (name: string) => Promise<PlotThread>;
  /** The novel's clues, secrets and promises; null when they couldn't be loaded. */
  payoffs?: Payoff[] | null;
  /** Name a new one. Rejects with the reason when it can't. */
  onAddPayoff?: (name: string) => Promise<Payoff>;
  /** Finds the Story Guide entry a name on a card means, for clashes. */
  resolve?: NameResolver;
  /** The Story Guide, for suggesting names and opening their entries. */
  guide?: CardGuide;
}

type BoardItem = { scene: SceneMeta; index: number } | { placeholder: ScenePlaceholder };

export function sceneGroupItems(group: SceneMeta[], placeholders: ScenePlaceholder[]): BoardItem[] {
  const inText = group.filter((scene) => scene.in_text && scene.passage_index !== null)
    .sort((a, b) => a.passage_index! - b.passage_index!);
  let nextInText = 0;
  const display = group.map((scene) => scene.in_text && scene.passage_index !== null ? inText[nextInText++] : scene);
  const remaining = [...placeholders].sort((a, b) => a.passage_index - b.passage_index);
  const items: BoardItem[] = [];
  display.forEach((scene) => {
    while (scene.passage_index !== null && remaining.length && remaining[0].passage_index < scene.passage_index) {
      items.push({ placeholder: remaining.shift()! });
    }
    items.push({ scene, index: group.findIndex((card) => card.id === scene.id) });
  });
  remaining.forEach((placeholder) => items.push({ placeholder }));
  return items;
}

export function passageBeforeTarget(items: BoardItem[], targetId: string): number | null {
  const index = items.findIndex((item) => "scene" in item
    ? item.scene.id === targetId : placeholderId(item.placeholder) === targetId);
  if (index < 0) return null;
  for (const item of items.slice(index)) {
    if ("placeholder" in item) return item.placeholder.passage_index;
    if (item.scene.in_text && item.scene.passage_index !== null) return item.scene.passage_index;
  }
  return null;
}

const groupId = (id: string | null) => `scene-group:${id ?? ""}`;
const placeholderId = (p: ScenePlaceholder) => `scene-placeholder:${p.chapter_id}:${p.passage_index}`;
export function sceneDrop(
  scenes: SceneMeta[], placeholders: ScenePlaceholder[], chapterIds: string[], activeId: string, targetId: string,
): { kind: "unassigned" } | { kind: "reorder"; chapterId: string; sceneIds: string[]; sceneId: string }
  | { kind: "across"; scene: SceneMeta; chapterId: string; beforePassageIndex: number | null } | null {
  const scene = scenes.find((item) => item.id === activeId);
  if (!scene?.in_text || !scene.chapter_id || activeId === targetId) return null;
  const targetScene = scenes.find((item) => item.id === targetId);
  const targetPlaceholder = placeholders.find((item) => placeholderId(item) === targetId);
  const group = [null, ...chapterIds].find((id) => groupId(id) === targetId);
  const chapterId = targetScene ? targetScene.chapter_id : targetPlaceholder ? targetPlaceholder.chapter_id : group;
  if (chapterId === undefined) return null;
  if (chapterId === null) return { kind: "unassigned" };
  const cards = scenes.filter((item) => item.chapter_id === chapterId).sort((a, b) => a.position - b.position);
  if (chapterId === scene.chapter_id) {
    const order = sceneDragOrder(cards, scene.id, targetId);
    return order ? { kind: "reorder", chapterId, sceneIds: order, sceneId: scene.id } : null;
  }
  const items = sceneGroupItems(cards, placeholders.filter((item) => item.chapter_id === chapterId));
  return { kind: "across", scene, chapterId, beforePassageIndex: passageBeforeTarget(items, targetId) };
}

const boardCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.filter((hit) => !String(hit.id).startsWith("scene-group:")).concat(
    hits.filter((hit) => String(hit.id).startsWith("scene-group:")),
  );
};

function DropGroup({ id, label, children }: { id: string | null; label: string; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: groupId(id) });
  return <section ref={setNodeRef} className={id === null ? "scene-group scene-group-unassigned" : "scene-group"} aria-label={label}>{children}</section>;
}

function PlaceholderTarget({ placeholder, children }: { placeholder: ScenePlaceholder; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: placeholderId(placeholder) });
  return <li ref={setNodeRef} className="scene-card scene-placeholder">{children}</li>;
}

export function sceneDragOrder(group: SceneMeta[], activeId: string, overId: string | null): string[] | null {
  const from = group.findIndex((scene) => scene.id === activeId);
  const to = group.findIndex((scene) => scene.id === overId);
  if (from < 0 || to < 0 || from === to || !group[from].in_text) return null;
  return arrayMove(group, from, to).map((scene) => scene.id);
}

/** What the card editor starts with. The threads and payoffs stay out until one is changed. */
const cardDraft = (scene: SceneMeta): ScenePatch => ({
  title: scene.title,
  summary: scene.summary,
  pov: scene.pov,
  location: scene.location,
  characters: scene.characters ?? "",
  story_time: scene.story_time,
  story_duration: scene.story_duration,
  status: scene.status,
  chapter_id: scene.chapter_id,
});

/** Whether the card editor holds anything the card doesn't. The order threads or payoffs were added in doesn't count. */
export function cardEdited(scene: SceneMeta, draft: ScenePatch): boolean {
  const saved = cardDraft(scene);
  if ((Object.keys(saved) as (keyof typeof saved)[]).some((key) => draft[key] !== saved[key])) return true;
  const tags = draft.threads ?? scene.threads;
  const marks = draft.payoffs ?? scene.payoffs;
  return tags.length !== scene.threads.length
    || tags.some((tag) => !scene.threads.some((kept) => kept.id === tag.id && kept.resolves === tag.resolves))
    || marks.length !== scene.payoffs.length
    || marks.some((mark) => !scene.payoffs.some((kept) => kept.id === mark.id && kept.role === mark.role));
}

function SortableScene({ scene, disabled, selected, children }: { scene: SceneMeta; disabled: boolean; selected: boolean; children: (handle: ReactNode) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: scene.id, disabled: { draggable: disabled || !scene.in_text, droppable: false },
  });
  const cardRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => { if (selected) cardRef.current?.focus(); }, [selected]);
  return <li ref={(node) => { setNodeRef(node); cardRef.current = node; }} tabIndex={selected ? -1 : undefined}
    className={`scene-card${selected ? " scene-selected" : ""}`} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : undefined }}>
    {children(scene.in_text && <button className="btn btn-quiet scene-drag" type="button" disabled={disabled}
      aria-label={`Drag ${scene.title}`} {...attributes} {...listeners}>Drag</button>)}
  </li>;
}

export function SceneBoard({ chapters, acts, scenes, placeholders, projectId, offline, onAdd, onUpdate, onDelete, onMove, onMoveAcross, onOpen, moving = false, selectedId, attachments = [], onAttachments, threads = [], onAddThread, payoffs = [], onAddPayoff, resolve = bySpelling, guide }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ sceneId: string; id: string } | null>(null);
  const cardAttachments = (scene: SceneMeta) => ownerAttachments(attachments, { scene_id: scene.id });
  const [draft, setDraft] = useState<ScenePatch>({});
  // What the form holds now, for a save that is answered after more was typed.
  const draftNow = useRef(draft);
  useLayoutEffect(() => { draftNow.current = draft; }, [draft]);
  const [busy, setBusy] = useState(false);
  const [moveHint, setMoveHint] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(`lantern.scene-check.${projectId}`) === "1");
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const clashes = findClashes(arrangeTimeline(scenes, chapters.map((chapter) => chapter.id), resolve), resolve);
  // The card being edited now, for an answer that arrives after it was closed.
  const editingNow = useRef<string | null>(null);
  useEffect(() => { editingNow.current = editing; }, [editing]);
  const edited = scenes.find((scene) => scene.id === editing);
  useLeaveGuard(edited && cardEdited(edited, draft)
    ? `Leave without saving? Your changes to the scene card “${edited.title}” will be lost.` : null);
  const begin = (scene: SceneMeta) => {
    setDraft(cardDraft(scene));
    setEditing(scene.id);
  };

  const save = async (scene: SceneMeta) => {
    setBusy(true);
    try {
      // Close the form as soon as the card is saved, so leaving while the cards reload doesn't ask.
      // Anything typed since Save was pressed isn't in the card yet, so then the form stays open.
      await onUpdate(scene, draft, () => {
        if (draftNow.current === draft) setEditing((current) => current === scene.id ? null : current);
      });
    } catch {
      // The parent surfaces the API error; keep the draft open for correction or retry.
    } finally {
      setBusy(false);
    }
  };

  /** Make a thread and tick it on the card being edited. Saving waits for it. */
  const addThread = async (scene: SceneMeta, name: string) => {
    setBusy(true);
    try {
      const { id } = await onAddThread!(name);
      if (editingNow.current !== scene.id) return;
      setDraft((current) => ({ ...current, threads: [...(current.threads ?? scene.threads), { id, resolves: false }] }));
    } finally {
      setBusy(false);
    }
  };

  /** Name a clue, secret or promise and plant it on the card being edited. A name the novel has already is that one. */
  const addPayoff = async (scene: SceneMeta, name: string) => {
    const kept = payoffs?.find((item) => item.name.toLowerCase() === name.replace(/\s+/g, " ").toLowerCase());
    if (kept && (draft.payoffs ?? scene.payoffs).some((mark) => mark.id === kept.id)) throw new ApiError(409, `“${kept.name}” is already on this card.`, null);
    setBusy(true);
    try {
      const { id } = kept ?? await onAddPayoff!(name);
      if (editingNow.current !== scene.id) return;
      const role = plantedElsewhere(scene).has(id) ? "remind" : "plant";
      setDraft((current) => ({ ...current, payoffs: [...(current.payoffs ?? scene.payoffs), { id, role }] }));
    } finally {
      setBusy(false);
    }
  };
  const plantedElsewhere = (scene: SceneMeta) => new Set(scenes.flatMap((card) =>
    card.id === scene.id ? [] : card.payoffs.filter(({ role }) => role === "plant").map(({ id }) => id)));

  const place = async (scene: SceneMeta, chapterId: string | null) => {
    if (chapterId === scene.chapter_id) return;
    try {
      await onUpdate(scene, { chapter_id: chapterId });
    } catch {
      // The parent surfaces the API error.
    }
  };

  const chapterPicker = (value: string | null, onChange: (chapterId: string | null) => void, disabled: boolean) => (
    <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Not in a chapter</option>
      {chapters.map((chapter, n) => (
        <option key={chapter.id} value={chapter.id}>{n + 1}. {chapter.title}</option>
      ))}
    </select>
  );

  const groups: { id: string | null; heading: string; label: string; empty: string; addLabel: string }[] = [
    {
      id: null,
      heading: "Unassigned",
      label: "Scenes not in a chapter",
      empty: "No unassigned scenes. New scenes start here until you place them in a chapter.",
      addLabel: "New scene",
    },
    ...chapters.map((chapter, chapterIndex) => ({
      id: chapter.id,
      heading: `${chapterIndex + 1}. ${chapter.title}`,
      label: `Scenes in ${chapter.title}`,
      empty: "No scenes in this chapter yet.",
      addLabel: "Add scene",
    })),
  ];

  const needsCheck = chapters.filter((chapter) =>
    scenes.some((scene) => scene.chapter_id === chapter.id && scene.unconfirmed));
  const rows = actRows(chapters, acts);
  const groupOrder = [groups[0], ...rows.filter((row) => row.kind === "chapter").map((row) => groups.find((group) => group.id === row.chapter.id)!)];
  const addCard = async (placeholder: ScenePlaceholder) => {
    const scene = await onAdd(placeholder.chapter_id);
    if (!scene) return;
    const title = placeholder.excerpt.split(/\s+/).filter(Boolean).slice(0, 6).join(" ") || "New scene";
    try { await onUpdate(scene, { title, link: { passage_index: placeholder.passage_index } }); } catch { /* parent reports the error */ }
  };
  const dragEnd = ({ active, over }: DragEndEvent) => {
    if (offline || moving || !over) return;
    const action = sceneDrop(scenes, placeholders, chapters.map((chapter) => chapter.id), String(active.id), String(over.id));
    if (!action) return;
    if (action.kind === "unassigned") {
      setMoveHint("To take this scene out of the chapter, cut its text in the editor.");
      return;
    }
    setMoveHint(null);
    if (action.kind === "reorder") onMove(action.chapterId, action.sceneIds, action.sceneId);
    else onMoveAcross(action.scene, action.chapterId, action.beforePassageIndex);
  };

  return (
    <section className="scene-board view-page" aria-label="Scene planning board">
      <p className="board-hint">
        Cards can be planned or linked to passages in the text. Drag an in-text card to move its passage, including to another chapter.
        {offline && " Reconnect to edit scene plans."}
      </p>
      {moveHint && <p role="status" className="board-hint">{moveHint}</p>}
      {!dismissed && needsCheck.length > 0 && (
        <aside className="scene-check">
          <p>Check how your scene cards line up with the text.</p>
          <p>{needsCheck.map((chapter) => chapter.title).join(", ")}</p>
          <button className="btn btn-quiet" onClick={() => { localStorage.setItem(`lantern.scene-check.${projectId}`, "1"); setDismissed(true); }}>Dismiss</button>
        </aside>
      )}
      <DndContext sensors={sensors} collisionDetection={boardCollision} onDragEnd={dragEnd}>
      {groupOrder.map((g) => {
        const group = scenes.filter((scene) => scene.chapter_id === g.id).sort((a, b) => a.position - b.position);
        const items = sceneGroupItems(group, placeholders.filter((placeholder) => placeholder.chapter_id === g.id));
        const chapter = chapters.find((item) => item.id === g.id);
        const act = chapter && acts.find((item) => item.id === chapter.act_id);
        const firstInAct = act && rows.find((row) => row.kind === "chapter" && row.chapter.act_id === act.id);
        return (
          <DropGroup id={g.id} label={g.label} key={g.id ?? "unassigned"}>
            {act && firstInAct?.kind === "chapter" && firstInAct.chapter.id === g.id && <h3 className="act-name">{act.title}</h3>}
            <header className="scene-group-head">
              <h3>{g.heading}</h3>
              <button className="btn btn-quiet" disabled={offline || moving} onClick={async () => {
                if (!mayLeave()) return;
                const scene = await onAdd(g.id);
                if (scene) begin(scene);
              }}>{g.addLabel}</button>
            </header>
            {items.length === 0 ? <p className="scene-empty">{g.empty}</p> : (
              <SortableContext items={group.map((scene) => scene.id)} strategy={rectSortingStrategy}>
              <ol className="scene-cards">
                {items.map((item) => "placeholder" in item ? (
                  <PlaceholderTarget placeholder={item.placeholder} key={`passage-${item.placeholder.passage_index}`}>
                    <span className="scene-status">No card</span>
                    <p className="scene-excerpt">{item.placeholder.excerpt || "Empty passage"}</p>
                    <p className="scene-meta">{item.placeholder.words.toLocaleString()} words</p>
                    <div className="scene-actions">
                      <button className="btn btn-quiet" disabled={offline || moving} onClick={() => void addCard(item.placeholder)}>Add card</button>
                      {group.some((card) => !card.in_text) && (
                        <label className="scene-choose">This is… <select disabled={offline || moving} value="" onChange={(e) => {
                          const scene = group.find((card) => card.id === e.target.value);
                          if (scene) void onUpdate(scene, { link: { passage_index: item.placeholder.passage_index } }).catch(() => {});
                        }}>
                          <option value="">Choose a planned card</option>
                          {group.filter((card) => !card.in_text).map((card) => <option value={card.id} key={card.id}>{card.title}</option>)}
                        </select></label>
                      )}
                    </div>
                  </PlaceholderTarget>
                ) : (({ scene, index: i }) => (
                  <SortableScene scene={scene} selected={scene.id === selectedId} disabled={offline || moving || editing !== null} key={scene.id}>{(handle) => <>
                    {editing === scene.id ? (
                      <div className="scene-edit">
                        <label>Scene title
                          <input maxLength={200} value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                        </label>
                        <label>Summary
                          <textarea maxLength={2000} value={draft.summary ?? ""} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} />
                        </label>
                        <div className="scene-fields">
                          <NameField label="POV" maxLength={120} kind="character" guide={guide} offline={offline}
                            value={draft.pov ?? ""} onChange={(pov) => setDraft((current) => ({ ...current, pov }))} />
                          <NameField label="Location" maxLength={120} kind="place" guide={guide} offline={offline}
                            value={draft.location ?? ""} onChange={(location) => setDraft((current) => ({ ...current, location }))} />
                        </div>
                        <NameField label="Characters (separate names with commas)" maxLength={1000} many kind="character" guide={guide} offline={offline}
                          value={draft.characters ?? ""} onChange={(characters) => setDraft((current) => ({ ...current, characters }))} />
                        <div className="scene-fields">
                          <label>When
                            <input maxLength={80} placeholder="14 June 1888, Day 3, evening…" value={draft.story_time ?? ""}
                              onChange={(e) => setDraft({ ...draft, story_time: e.target.value })} />
                          </label>
                          <label>How long
                            <input maxLength={80} placeholder="2 hours" value={draft.story_duration ?? ""}
                              onChange={(e) => setDraft({ ...draft, story_duration: e.target.value })} />
                          </label>
                        </div>
                        {(draft.story_time?.trim() || draft.story_duration?.trim()) && (
                          <p className="scene-meta scene-story-hint" aria-live="polite">
                            {storyHint(draft.story_time ?? "")}
                            {draft.story_duration?.trim() && parseDuration(draft.story_duration) === null ? " Lantern can't read that length; try “2 hours” or “3 days”." : ""}
                          </p>
                        )}
                        <label>Status
                          <select value={draft.status ?? "planned"} onChange={(e) => setDraft({ ...draft, status: e.target.value as SceneMeta["status"] })}>
                            <option value="planned">Planned</option>
                            <option value="drafted">Drafted</option>
                            <option value="revising">Revising</option>
                            <option value="done">Done</option>
                          </select>
                        </label>
                        <label>Chapter
                          {chapterPicker(draft.chapter_id ?? null, (chapterId) => setDraft({ ...draft, chapter_id: chapterId }), scene.in_text)}
                        </label>
                        {onAddThread && (
                          <SceneThreadsEditor
                            threads={threads}
                            tags={draft.threads ?? scene.threads}
                            offline={offline}
                            busy={busy}
                            onChange={(next) => setDraft({ ...draft, threads: next })}
                            onAdd={(name) => addThread(scene, name)}
                          />
                        )}
                        {onAddPayoff && (
                          <ScenePayoffsEditor
                            payoffs={payoffs}
                            marks={draft.payoffs ?? scene.payoffs}
                            planted={plantedElsewhere(scene)}
                            offline={offline}
                            busy={busy}
                            onChange={(next) => setDraft({ ...draft, payoffs: next })}
                            onAdd={(name) => addPayoff(scene, name)}
                          />
                        )}
                        {onAttachments && (
                          <section className="entry-attachments" aria-label="Attachments">
                            <h4>Attachments</h4>
                            <AttachmentStrip
                              projectId={projectId}
                              owner={{ scene_id: scene.id }}
                              attachments={cardAttachments(scene)}
                              offline={offline}
                              onChange={(next) => onAttachments(scene.id, next)}
                            />
                          </section>
                        )}
                        <div className="scene-actions">
                          <button className="btn btn-lamp" disabled={busy || offline || !draft.title?.trim()} onClick={() => void save(scene)}>Save</button>
                          <button className="btn btn-quiet" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="scene-card-head">
                          {handle}
                          <span className={`scene-status ${scene.in_text ? "scene-drafted" : "scene-planned"}`}>{scene.in_text ? "In the text" : "Planned"}</span>
                          <span className={`scene-status scene-${scene.status}`}>{scene.status}</span>
                          <h4>{scene.title}</h4>
                          <CardAttachment attachments={cardAttachments(scene)} onView={(id) => setViewing({ sceneId: scene.id, id })} />
                        </div>
                        {scene.in_text && <><p className="scene-meta">{scene.word_count.toLocaleString()} words</p><p className="scene-excerpt">{scene.excerpt}</p></>}
                        {scene.merged_into && <p className="scene-meta">Merged into {scene.merged_into}</p>}
                        <p className={scene.summary ? "scene-summary" : "scene-summary scene-empty"}>
                          {scene.summary || "Add a summary"}
                        </p>
                        <CardNamesLine scene={scene} guide={guide} />
                        {threadLine(threads ?? [], scene.threads) && (
                          <p className="scene-meta">Threads: {threadLine(threads ?? [], scene.threads)}</p>
                        )}
                        <PayoffsLine payoffs={payoffs ?? []} scene={scene} />
                        {clashes.filter(({ a, b }) => a.scene.id === scene.id || b.scene.id === scene.id).map(({ a, b }) => {
                          const other = a.scene.id === scene.id ? b.scene : a.scene;
                          return <p className="scene-meta" key={other.id}>Clashes with {other.title}</p>;
                        })}
                        <label className="scene-place">
                          <span>Chapter</span>
                          {chapterPicker(scene.chapter_id, (chapterId) => void place(scene, chapterId), offline || moving || scene.in_text)}
                        </label>
                        <footer className="scene-actions">
                          {scene.in_text && <button className="btn btn-quiet" onClick={() => onOpen(scene)}>Open</button>}
                          {scene.unconfirmed && <><button className="btn btn-quiet" disabled={offline || moving} onClick={() => void onUpdate(scene, { confirm: true }).catch(() => {})}>Looks right</button><button className="btn btn-quiet" disabled={offline || moving} onClick={() => void onUpdate(scene, { unlink: true }).catch(() => {})}>Not this one</button></>}
                          <button className="btn btn-quiet" disabled={offline || moving} onClick={() => { if (mayLeave()) begin(scene); }}>Edit</button>
                          <button className="btn btn-quiet" disabled={offline || moving || i === 0} aria-label={`Move ${scene.title} up`} onClick={() => onMove(g.id, group.map((s, n) => n === i ? group[i - 1].id : n === i - 1 ? scene.id : s.id), scene.id)}>Up</button>
                          <button className="btn btn-quiet" disabled={offline || moving || i === group.length - 1} aria-label={`Move ${scene.title} down`} onClick={() => onMove(g.id, group.map((s, n) => n === i ? group[i + 1].id : n === i + 1 ? scene.id : s.id), scene.id)}>Down</button>
                          <button className="btn btn-quiet scene-delete" disabled={offline || moving} onClick={() => onDelete(scene)}>Delete</button>
                        </footer>
                      </>
                    )}
                  </>}</SortableScene>
                ))(item))}
              </ol>
              </SortableContext>
            )}
          </DropGroup>
        );
      })}
      </DndContext>
      {viewing && (
        <AttachmentViewer
          attachments={attachments.filter((a) => a.scene_id === viewing.sceneId && a.kind === "image").sort((a, b) => a.position - b.position)}
          startId={viewing.id}
          onClose={() => setViewing(null)}
        />
      )}
    </section>
  );
}

/** "Plants: The key. Pays off: Tom's lie" */
function PayoffsLine({ payoffs, scene }: { payoffs: Payoff[]; scene: SceneMeta }) {
  const parts = payoffParts(payoffs, scene.payoffs);
  return parts.length ? <p className="scene-meta">{parts.map(({ label, names }) => `${label}: ${names}`).join(". ")}</p> : null;
}

/** A card's first image as a small thumbnail, or a paperclip and count when it has only PDFs. */
function CardAttachment({ attachments, onView }: { attachments: Attachment[]; onView: (id: string) => void }) {
  if (!attachments.length) return null;
  const image = firstImage(attachments);
  if (!image) return <AttachmentCount count={attachments.length} />;
  return (
    <button type="button" className="scene-thumb" title="View attachments" aria-label="View attachments" onClick={() => onView(image.id)}>
      <img src={image.has_thumb ? attachmentThumbUrl(image.id) : attachmentUrl(image.id)} alt="" loading="lazy" />
    </button>
  );
}
