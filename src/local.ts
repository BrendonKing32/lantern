// Everything Lantern keeps on this device, in IndexedDB:
//   drafts    unsaved writing, one per chapter, written on every keystroke
//   chapters  the last text and version seen from the server, for offline reading
//   cache     the shelf and each novel's chapter list, for offline browsing
// If IndexedDB is unavailable (some private windows), every call quietly does
// nothing and Lantern behaves as it does online-only.

import type { Attachment, BibleEntry, Letter, LetterWithContent, Recipient, Submission, ChapterWithContent, EntryRelationship, NextNote, NovelSeriesGuide, Payoff, PlotThread, ProjectDetail, ProjectSummary, RevisionRound, SceneListing, Series, SeriesEntry, SeriesTimeline } from "../shared/types";
import type { StyleSheet } from "../shared/styleSheet";
import { movedWordsToSend } from "../shared/wordcount";
import { draftWriteFailed, draftWriteSucceeded, trackChapterActivity } from "./chapterActivity";

export interface Draft {
  chapterId: string;
  content: string;
  /** The server version this draft was written on top of. */
  baseVersion: number;
  savedAt: number;
  /** Missing in drafts saved by older versions. */
  revised?: number;
  /** Words moved out of (negative) or into the chapter and not yet saved. Missing means 0. */
  moved?: number;
  snapshot?: "restore" | "conflict";
  /** Text to save first without revision credit before subsequent author edits. */
  replacementBase?: string;
  generation?: string;
  revisionToken?: string;
}

/** The portion of a draft sent by the next save. */
export function draftToSave(draft: Draft): Draft {
  return draft.snapshot
    ? { ...draft, content: draft.replacementBase ?? draft.content, revised: 0, moved: 0 }
    : draft.moved === undefined || draft.moved === movedWordsToSend(draft.moved)
      ? draft
      : { ...draft, moved: movedWordsToSend(draft.moved) };
}

const DB_NAME = "lantern";
// 2: the chapters store gains an index over (project id, version), to read a novel's versions without its text.
const DB_VERSION = 2;
const CHAPTER_VERSIONS_INDEX = "project_version";
const LEGACY_PREFIX = "lantern:draft:";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  const opening: Promise<IDBDatabase | null> = new Promise<IDBDatabase | null>((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const settle = (db: IDBDatabase | null) => {
      // A request reported as blocked can still succeed later; don't keep that
      // stray connection open, since we've already given up on it.
      if (settled) return db?.close();
      settled = true;
      resolve(db);
    };
    req.onupgradeneeded = (event) => {
      const db = req.result;
      // Each step runs once, from the version this device last opened; existing records are kept.
      if (event.oldVersion < 1) {
        db.createObjectStore("drafts", { keyPath: "chapterId" });
        db.createObjectStore("chapters", { keyPath: "id" });
        db.createObjectStore("cache");
      }
      if (event.oldVersion < 2) {
        req.transaction!.objectStore("chapters").createIndex(CHAPTER_VERSIONS_INDEX, ["project_id", "version"]);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // The browser can close the connection itself (storage cleared, disk
      // trouble). Open a fresh one next time rather than reusing a dead one.
      db.onclose = () => {
        if (dbPromise === opening) dbPromise = null;
      };
      settle(db);
    };
    req.onerror = () => settle(null);
    req.onblocked = () => settle(null);
  }).then(async (db) => {
    if (db) {
      try {
        await migrateLegacyDrafts(db);
      } catch {
        /* the old drafts stay in localStorage for next time */
      }
    }
    return db;
  });
  dbPromise = opening;
  return opening;
}

/**
 * Try opening this device's storage again if the last attempt failed, so a
 * failure (a blocked upgrade, a busy disk) doesn't last until the page reloads.
 * A working connection is left alone.
 */
export async function reopenStorage(): Promise<void> {
  const current = dbPromise;
  if (current && (await current) === null && dbPromise === current) dbPromise = null;
}

type StoreName = "drafts" | "chapters" | "cache";

export class DraftStorageError extends Error {
  constructor(message = "Lantern couldn't save this draft on this device.") {
    super(message);
    this.name = "DraftStorageError";
  }
}

export class DraftOwnershipError extends DraftStorageError {
  constructor() {
    super("This draft is open in another tab. Close that tab, then reload this chapter.");
    this.name = "DraftOwnershipError";
  }
}

// Readwrite transactions on the same store run in the order they're created,
// so a clear() issued after a write() always lands after it.
async function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function writeDraft(chapterId: string, content: string, baseVersion: number, revised: number, snapshot?: Draft["snapshot"], generation?: string, replacementBase?: string, revisionToken?: string, moved = 0): Promise<void> {
  const db = await open();
  if (!db) throw new DraftStorageError();
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction("drafts", "readwrite");
      const store = tx.objectStore("drafts");
      const req = store.get(chapterId);
      let ownershipConflict = false;
      req.onsuccess = () => {
        const current = req.result as Draft | undefined;
        if (generation !== undefined && current && current.generation !== generation) {
          ownershipConflict = true;
        } else {
          store.put({ chapterId, content, baseVersion, revised, snapshot, generation, replacementBase, revisionToken, moved, savedAt: Date.now() });
        }
      };
      tx.oncomplete = () => ownershipConflict ? reject(new DraftOwnershipError()) : resolve();
      tx.onerror = tx.onabort = () => reject(new DraftStorageError());
    } catch {
      reject(new DraftStorageError());
    }
  });
}

async function readDraft(chapterId: string): Promise<Draft | null> {
  const db = await open();
  if (!db) throw new DraftStorageError();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction("drafts", "readonly");
      const request = tx.objectStore("drafts").get(chapterId);
      let draft: Draft | undefined;
      request.onsuccess = () => {
        draft = request.result as Draft | undefined;
      };
      tx.oncomplete = () => resolve(draft ?? null);
      tx.onerror = tx.onabort = () => reject(new DraftStorageError());
    } catch {
      reject(new DraftStorageError());
    }
  });
}

const READ_ALL_FAILED = "Lantern couldn't read the unsaved drafts on this device.";

/** Every draft on this device. Rejects with DraftStorageError if they can't be read, so a failure never looks like "no drafts". */
async function allDrafts(): Promise<Draft[]> {
  const db = await open();
  if (!db) throw new DraftStorageError(READ_ALL_FAILED);
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction("drafts", "readonly");
      const request = tx.objectStore("drafts").getAll();
      let list: Draft[] | undefined;
      request.onsuccess = () => {
        list = request.result as Draft[];
      };
      tx.oncomplete = () => (list ? resolve(list) : reject(new DraftStorageError(READ_ALL_FAILED)));
      tx.onerror = tx.onabort = () => reject(new DraftStorageError(READ_ALL_FAILED));
    } catch {
      reject(new DraftStorageError(READ_ALL_FAILED));
    }
  });
}

// Milestone 1 kept drafts in localStorage. Move any that are still there.
async function migrateLegacyDrafts(db: IDBDatabase) {
  let legacy: Draft[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LEGACY_PREFIX)) continue;
      const d = JSON.parse(localStorage.getItem(k) ?? "null");
      if (d && typeof d.content === "string") legacy.push({ ...d, chapterId: k.slice(LEGACY_PREFIX.length) });
    }
  } catch {
    legacy = [];
  }
  if (!legacy.length) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction("drafts", "readwrite");
    for (const d of legacy) tx.objectStore("drafts").put(d);
    tx.oncomplete = () => {
      try {
        for (const d of legacy) localStorage.removeItem(LEGACY_PREFIX + d.chapterId);
      } catch {
        /* ignore */
      }
      resolve();
    };
    tx.onerror = tx.onabort = () => resolve();
  });
}

export const drafts = {
  read: readDraft,
  all: allDrafts,
  write: (id: string, content: string, baseVersion: number, revised = 0, snapshot?: Draft["snapshot"], generation?: string, replacementBase?: string, revisionToken?: string, moved = 0) => trackChapterActivity(id, writeDraft(id, content, baseVersion, revised, snapshot, generation, replacementBase, revisionToken, moved).then(
    () => draftWriteSucceeded(id),
    (error) => { draftWriteFailed(id, content); throw error; },
  )),
  /** Acknowledge only the saved portion, retaining edits made while the save ran. */
  acknowledge: (sent: Draft, newVersion: number) =>
    trackChapterActivity(sent.chapterId, run("drafts", "readwrite", (s) => {
      const req = s.get(sent.chapterId);
      req.onsuccess = () => {
        const current = req.result as Draft | undefined;
        if (!current || current.baseVersion !== sent.baseVersion || current.generation !== sent.generation || current.revisionToken !== sent.revisionToken) return;
        const remaining = Math.max(0, (current.revised ?? 0) - (sent.revised ?? 0));
        // Moved words can be negative, so what's left isn't held at 0.
        const moved = (current.moved ?? 0) - (sent.moved ?? 0);
        if (current.content === sent.content && remaining === 0 && moved === 0) s.delete(sent.chapterId);
        else s.put({ ...current, baseVersion: newVersion, revised: remaining, moved, snapshot: undefined, replacementBase: undefined });
      };
    })),
  /** Claim an unchanged recovered draft for this editor, without taking a newer tab's work. */
  adopt: async (draft: Draft, generation: string): Promise<boolean> => {
    const db = await open();
    if (!db) throw new DraftStorageError();
    return trackChapterActivity(draft.chapterId, new Promise<boolean>((resolve, reject) => {
      try {
        const tx = db.transaction("drafts", "readwrite");
        const store = tx.objectStore("drafts");
        const req = store.get(draft.chapterId);
        let adopted = false;
        req.onsuccess = () => {
          const current = req.result as Draft | undefined;
          if (current && current.content === draft.content && current.baseVersion === draft.baseVersion &&
            current.savedAt === draft.savedAt && current.revised === draft.revised && current.moved === draft.moved &&
            current.snapshot === draft.snapshot && current.replacementBase === draft.replacementBase &&
            current.generation === draft.generation && current.revisionToken === draft.revisionToken) {
            store.put({ ...current, generation });
            adopted = true;
          }
        };
        tx.oncomplete = () => resolve(adopted);
        tx.onerror = tx.onabort = () => reject(new DraftStorageError());
      } catch {
        reject(new DraftStorageError());
      }
    }));
  },
  clearOwned: (chapterId: string, generation: string) =>
    trackChapterActivity(chapterId, run("drafts", "readwrite", (s) => {
      const req = s.get(chapterId);
      req.onsuccess = () => {
        if (req.result?.generation === generation) s.delete(chapterId);
      };
    })),
  /** Remove the draft, but only if it still holds `content` (a newer keystroke wins). */
  clearIf: (chapterId: string, content: string) =>
    trackChapterActivity(chapterId, run("drafts", "readwrite", (s) => {
      const req = s.get(chapterId);
      req.onsuccess = () => {
        if (req.result && req.result.content === content) s.delete(chapterId);
      };
    })),
  clear: (chapterId: string) => run("drafts", "readwrite", (s) => s.delete(chapterId)),
};

// A moved chapter has no trustworthy cached text until it is fetched again.
const chapterFloors = new Map<string, number>();
export const chapters = {
  read: (id: string) =>
    run<ChapterWithContent | undefined>("chapters", "readonly", (s) => s.get(id)).then((c) => c ?? null),
  write: (chapter: ChapterWithContent) => run("chapters", "readwrite", (s) => {
    if (chapter.version < (chapterFloors.get(chapter.id) ?? 0)) return;
    const request = s.get(chapter.id);
    request.onsuccess = () => {
      if (chapter.version >= (chapterFloors.get(chapter.id) ?? 0) && (!request.result || request.result.version <= chapter.version)) s.put(chapter);
    };
  }),
  invalidate: (id: string) => {
    chapterFloors.set(id, Infinity);
    return run("chapters", "readwrite", (s) => s.delete(id));
  },
  restore: (chapter: ChapterWithContent) => {
    const floor = chapterFloors.get(chapter.id);
    if (floor !== undefined && floor !== Infinity && chapter.version < floor) return Promise.resolve(undefined);
    chapterFloors.set(chapter.id, chapter.version);
    return chapters.write(chapter);
  },
  /**
   * Which of one novel's chapters (id → version) are already stored, to skip re-downloading them.
   * A key cursor over the index reads each record's key, never its text.
   */
  versions: async (projectId: string) => {
    const found = new Map<string, number>();
    await run("chapters", "readonly", (s) => {
      const range = IDBKeyRange.bound([projectId, -Infinity], [projectId, Infinity]);
      const request = s.index(CHAPTER_VERSIONS_INDEX).openKeyCursor(range);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        found.set(cursor.primaryKey as string, (cursor.key as [string, number])[1]);
        cursor.continue();
      };
    });
    return found;
  },
};

export const cache = {
  shelf: () => run<ProjectSummary[]>("cache", "readonly", (s) => s.get("shelf")).then((v) => v ?? null),
  setShelf: (list: ProjectSummary[]) => run("cache", "readwrite", (s) => s.put(list, "shelf")),
  series: () => run<Series[]>("cache", "readonly", (s) => s.get("series")).then((v) => v ?? null),
  setSeries: (list: Series[]) => run("cache", "readwrite", (s) => s.put(list, "series")),
  project: (id: string) =>
    run<ProjectDetail>("cache", "readonly", (s) => s.get(`project:${id}`)).then((v) => v ?? null),
  setProject: (d: ProjectDetail) => run("cache", "readwrite", (s) => s.put(d, `project:${d.project.id}`)),
  setChapterStatus: (projectId: string, chapterId: string, revisionStatus: import("../shared/types").ChapterRevisionStatus) =>
    run("cache", "readwrite", (s) => {
      const key = `project:${projectId}`;
      const req = s.get(key);
      req.onsuccess = () => {
        const project = req.result as ProjectDetail | undefined;
        if (project) s.put({ ...project, chapters: project.chapters.map((c) => c.id === chapterId ? { ...c, revision_status: revisionStatus } : c) }, key);
      };
    }),
  setNextNote: (projectId: string, note: NextNote | null) =>
    run("cache", "readwrite", (s) => {
      const key = `project:${projectId}`;
      const req = s.get(key);
      req.onsuccess = () => {
        const project = req.result as ProjectDetail | undefined;
        if (project) s.put({ ...project, next_note: note }, key);
      };
    }),
  lastChapter: (projectId: string) =>
    run<string>("cache", "readonly", (s) => s.get(`lastChapter:${projectId}`)).then((v) => typeof v === "string" ? v : null),
  setLastChapter: (projectId: string, chapterId: string) =>
    run("cache", "readwrite", (s) => s.put(chapterId, `lastChapter:${projectId}`)),
  bible: (projectId: string) =>
    run<BibleEntry[]>("cache", "readonly", (s) => s.get(`bible:${projectId}`)).then((v) => v ?? null),
  setBible: (projectId: string, list: BibleEntry[]) => run("cache", "readwrite", (s) => s.put(list, `bible:${projectId}`)),
  /** How the novel's Story Guide entries relate, for reading beside them offline. */
  relationships: (projectId: string) =>
    run<EntryRelationship[]>("cache", "readonly", (s) => s.get(`relationships:${projectId}`)).then((v) => v ?? null),
  setRelationships: (projectId: string, list: EntryRelationship[]) =>
    run("cache", "readwrite", (s) => s.put(list, `relationships:${projectId}`)),
  /** The series guide a novel's links last fell back to, for reading offline. */
  novelSeriesGuide: (projectId: string) =>
    run<NovelSeriesGuide>("cache", "readonly", (s) => s.get(`seriesGuide:${projectId}`)).then((v) => v ?? null),
  setNovelSeriesGuide: (projectId: string, guide: NovelSeriesGuide) =>
    run("cache", "readwrite", (s) => s.put(guide, `seriesGuide:${projectId}`)),
  /** The novel's style rules and the names left out of its style sheet, so a sheet made offline leaves them out too. */
  styleSheet: (projectId: string) =>
    run<StyleSheet>("cache", "readonly", (s) => s.get(`styleSheet:${projectId}`)).then((v) => v ?? null),
  setStyleSheet: (projectId: string, sheet: StyleSheet) =>
    run("cache", "readwrite", (s) => s.put(sheet, `styleSheet:${projectId}`)),
  seriesEntries: (seriesId: string) =>
    run<SeriesEntry[]>("cache", "readonly", (s) => s.get(`seriesEntries:${seriesId}`)).then((v) => v ?? null),
  setSeriesEntries: (seriesId: string, list: SeriesEntry[]) =>
    run("cache", "readwrite", (s) => s.put(list, `seriesEntries:${seriesId}`)),
  seriesRelationships: (seriesId: string) =>
    run<EntryRelationship[]>("cache", "readonly", (s) => s.get(`seriesRelationships:${seriesId}`)).then((v) => v ?? null),
  setSeriesRelationships: (seriesId: string, list: EntryRelationship[]) =>
    run("cache", "readwrite", (s) => s.put(list, `seriesRelationships:${seriesId}`)),
  /** A series timeline as last loaded, with or without archived novels, for reading offline. */
  seriesTimeline: (seriesId: string, archived: boolean) =>
    run<SeriesTimeline>("cache", "readonly", (s) => s.get(`seriesTimeline:${seriesId}:${archived ? 1 : 0}`)).then((v) => v ?? null),
  setSeriesTimeline: (seriesId: string, archived: boolean, timeline: SeriesTimeline) =>
    run("cache", "readwrite", (s) => s.put(timeline, `seriesTimeline:${seriesId}:${archived ? 1 : 0}`)),
  attachments: (projectId: string) =>
    run<Attachment[]>("cache", "readonly", (s) => s.get(`attachments:${projectId}`)).then((v) => v ?? null),
  setAttachments: (projectId: string, list: Attachment[]) =>
    run("cache", "readwrite", (s) => s.put(list, `attachments:${projectId}`)),
  submissions: (projectId: string) =>
    run<Submission[]>("cache", "readonly", (s) => s.get(`submissions:${projectId}`)).then((v) => v ?? null),
  setSubmissions: (projectId: string, list: Submission[]) => run("cache", "readwrite", (s) => s.put(list, `submissions:${projectId}`)),
  letters: (projectId: string) =>
    run<Letter[]>("cache", "readonly", (s) => s.get(`letters:${projectId}`)).then((v) => v ?? null),
  setLetters: (projectId: string, list: Letter[]) => run("cache", "readwrite", (s) => s.put(list, `letters:${projectId}`)),
  letter: (id: string) =>
    run<LetterWithContent>("cache", "readonly", (s) => s.get(`letter:${id}`)).then((v) => v ?? null),
  setLetter: (letter: LetterWithContent) => run("cache", "readwrite", (s) => s.put(letter, `letter:${letter.id}`)),
  recipients: (projectId: string) =>
    run<Recipient[]>("cache", "readonly", (s) => s.get(`recipients:${projectId}`)).then((v) => v ?? null),
  setRecipients: (projectId: string, list: Recipient[]) =>
    run("cache", "readwrite", (s) => s.put(list, `recipients:${projectId}`)),
  scenes: (projectId: string) =>
    // A list kept before plot threads, or plants and payoffs, existed has cards without them.
    run<SceneListing>("cache", "readonly", (s) => s.get(`scenes:${projectId}`))
      .then((v) => v ? { ...v, scenes: v.scenes.map((scene) => ({ ...scene, threads: scene.threads ?? [], payoffs: scene.payoffs ?? [] })) } : null),
  setScenes: (projectId: string, list: SceneListing) => run("cache", "readwrite", (s) => s.put(list, `scenes:${projectId}`)),
  /** The novel's plot threads, whose names the scene cards' tags need. */
  threads: (projectId: string) =>
    run<PlotThread[]>("cache", "readonly", (s) => s.get(`threads:${projectId}`)).then((v) => v ?? null),
  setThreads: (projectId: string, list: PlotThread[]) => run("cache", "readwrite", (s) => s.put(list, `threads:${projectId}`)),
  /** The novel's plants and payoffs, whose names the scene cards' marks need. */
  payoffs: (projectId: string) =>
    run<Payoff[]>("cache", "readonly", (s) => s.get(`payoffs:${projectId}`)).then((v) => v ?? null),
  setPayoffs: (projectId: string, list: Payoff[]) => run("cache", "readwrite", (s) => s.put(list, `payoffs:${projectId}`)),
  /** The novel's revision rounds, and how long each chapter was when the open one began. */
  rounds: (projectId: string) =>
    run<RevisionRound[]>("cache", "readonly", (s) => s.get(`rounds:${projectId}`)).then((v) => v ?? null),
  setRounds: (projectId: string, list: RevisionRound[]) => run("cache", "readwrite", (s) => s.put(list, `rounds:${projectId}`)),
  roundStart: (projectId: string) =>
    run<{ milestoneId: string; words: Record<string, number> }>("cache", "readonly", (s) => s.get(`roundStart:${projectId}`)).then((v) => v ?? null),
  setRoundStart: (projectId: string, start: { milestoneId: string; words: Record<string, number> }) =>
    run("cache", "readwrite", (s) => s.put(start, `roundStart:${projectId}`)),
  /** Drop a novel's saved Story Guide or scene list, so an offline read can't show an older one as current. */
  forgetList: (kind: "bible" | "scenes", projectId: string) => run("cache", "readwrite", (s) => s.delete(`${kind}:${projectId}`)),
};
