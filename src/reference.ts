// What's kept open beside the page (docs/design/reference-pane.md): a chapter or a guide entry,
// read-only, remembered for each novel in this tab.

import { actRows } from "./acts";
import { chapters, drafts, type Draft } from "./local";
import { loadChapter } from "./sync";
import type { Act, ChapterMeta, GuideEntry } from "../shared/types";

export interface Reference {
  kind: "chapter" | "entry";
  id: string;
}

export interface KeptReference {
  open: boolean;
  /** The last one used in this tab, kept while the pane is closed. Null until one is chosen. */
  reference: Reference | null;
}

const NONE: KeptReference = { open: false, reference: null };
const storageKey = (projectId: string) => `lantern:reference:${projectId}`;

/** A reference written as text, for the picker's options and for storage. */
export const referenceValue = (r: Reference) => `${r.kind}:${r.id}`;

export function parseReference(value: unknown): Reference | null {
  const [, kind, id] = (typeof value === "string" && /^(chapter|entry):(.+)$/.exec(value)) || [];
  return id ? { kind: kind as Reference["kind"], id } : null;
}

export function readKeptReference(projectId: string): KeptReference {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(projectId)) ?? "null") as { open?: unknown; reference?: unknown } | null;
    return saved ? { open: saved.open === true, reference: parseReference(saved.reference) } : NONE;
  } catch {
    return NONE;
  }
}

export function keepReference(projectId: string, { open, reference }: KeptReference): void {
  try {
    sessionStorage.setItem(storageKey(projectId), JSON.stringify({ open, reference: reference && referenceValue(reference) }));
  } catch {
    // Only a convenience: the pane still works until the page reloads.
  }
}

// ---------- choosing ----------

export interface OutlineChapter {
  id: string;
  title: string;
  /** Its place in the whole book, as the chapter list numbers it. */
  number: number;
}

export interface OutlineGroup {
  id: string;
  label: string;
  chapters: OutlineChapter[];
}

/** The novel's chapters by act, for the picker. Acts with no chapters are left out. */
export function referenceOutline(list: ChapterMeta[], acts: Act[]): OutlineGroup[] {
  const groups: OutlineGroup[] = [{ id: "", label: "Chapters", chapters: [] }];
  let number = 0;
  for (const row of actRows(list, acts)) {
    if (row.kind === "act") groups.push({ id: row.id, label: row.act.title, chapters: [] });
    else groups[groups.length - 1].chapters.push({ id: row.chapter.id, title: row.chapter.title, number: ++number });
  }
  return groups.filter((g) => g.chapters.length > 0);
}

export type FoundReference =
  | { state: "none" }
  | { state: "chapter"; chapter: OutlineChapter }
  | { state: "entry"; entry: GuideEntry }
  /** An entry that isn't in the guides, while a guide is still loading. */
  | { state: "waiting" }
  | { state: "deleted"; kind: Reference["kind"] };

/** What the reference points at now. A deleted one stays chosen, so restoring it brings it back. */
export function findReference(
  reference: Reference | null,
  outline: OutlineGroup[],
  entries: GuideEntry[],
  entriesLoaded: boolean,
): FoundReference {
  if (!reference) return { state: "none" };
  if (reference.kind === "chapter") {
    const chapter = outline.flatMap((g) => g.chapters).find((c) => c.id === reference.id);
    return chapter ? { state: "chapter", chapter } : { state: "deleted", kind: "chapter" };
  }
  const entry = entries.find((e) => e.id === reference.id);
  if (entry) return { state: "entry", entry };
  return entriesLoaded ? { state: "deleted", kind: "entry" } : { state: "waiting" };
}

/** The pane's name for screen readers: "Reference: Chapter 3, The house". */
export function referenceLabel(found: FoundReference): string {
  if (found.state === "entry") return `Reference: ${found.entry.name}`;
  if (found.state !== "chapter") return "Reference";
  const { number, title } = found.chapter;
  const numbered = `Chapter ${number}`;
  return title.trim().toLowerCase() === numbered.toLowerCase() ? `Reference: ${numbered}` : `Reference: ${numbered}, ${title}`;
}

// ---------- reading a chapter ----------

export interface ReferenceText {
  content: string;
  /** Includes writing on this device that the server doesn't have yet. */
  unsaved: boolean;
}

/** As the editor holds it, so comparing the two never trips over line endings. */
const lines = (text: string) => text.replace(/\r\n?/g, "\n");

/**
 * The draft's text when it has writing the saved copy doesn't, else null: a draft that says the
 * same as the saved copy only has word counts left to send.
 */
export function unsavedText(draft: Pick<Draft, "content"> | null, saved: { content: string } | null): string | null {
  return draft && draft.content !== saved?.content ? draft.content : null;
}

/**
 * A chapter as this device knows it: unsaved writing here first, then the server's text (the copy
 * on this device when offline). The chapter being written in shows its last saved copy instead,
 * since its draft changes with every keystroke.
 *
 * The draft is read first. If its save finishes meanwhile, the text read after it has that writing.
 */
export async function readReferenceChapter(id: string, version: number, writing: boolean): Promise<ReferenceText> {
  // Drafts that can't be read are the editor's to report; here there's nothing to lose.
  const draft = writing ? null : await drafts.read(id).catch(() => null);
  if (draft) {
    const unsaved = unsavedText(draft, await chapters.read(id));
    if (unsaved !== null) return { content: lines(unsaved), unsaved: true };
  }
  const { data } = await loadChapter(id, version);
  return { content: lines(data.content), unsaved: false };
}

/** Whether the unsaved writing on screen is no longer what's waiting here: it was saved, or changed in another tab. */
export async function unsavedMoved(id: string, shown: string): Promise<boolean> {
  try {
    const draft = await drafts.read(id);
    return !draft || lines(draft.content) !== shown;
  } catch {
    return false;
  }
}
