// Reads that fall back to this device when the network is gone, and the queue
// that sends unsaved drafts to the server once it's back.

import { api, ApiError } from "./api";
import { cache, chapters, draftToSave, DraftStorageError, drafts, reopenStorage } from "./local";
import type { Draft } from "./local";
import type { BibleEntry, ChapterWithContent, EntryRelationship, NovelSeriesGuide, Payoff, PlotThread, ProjectDetail, ProjectSummary, SaveResult, SceneListing, Series, SeriesEntry, SeriesTimeline } from "../shared/types";
import { trackChapterActivity } from "./chapterActivity";
import { mapConcurrent } from "../shared/concurrency";
import type { StyleSheet } from "../shared/styleSheet";

export interface Loaded<T> {
  data: T;
  /** True when this came from the device because the server couldn't be reached. */
  offline: boolean;
}

// ApiError means the server answered; anything else (TypeError from fetch,
// or an expired Access session redirecting) means we couldn't reach it.
export const isNetworkError = (e: unknown) => !(e instanceof ApiError);

async function withFallback<T>(fetcher: () => Promise<T>, remember: (v: T) => unknown, local: () => Promise<T | null>): Promise<Loaded<T>> {
  try {
    const data = await fetcher();
    void remember(data);
    return { data, offline: false };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const saved = await local();
    if (saved === null) throw e;
    return { data: saved, offline: true };
  }
}

export const loadShelf = (): Promise<Loaded<ProjectSummary[]>> =>
  withFallback(api.listProjects, cache.setShelf, cache.shelf);

/** The series on the shelf, kept on this device so the shelf groups them offline too. */
export const loadSeries = (): Promise<Loaded<Series[]>> =>
  withFallback(api.listSeries, cache.setSeries, cache.series);

export async function loadProject(id: string): Promise<Loaded<ProjectDetail>> {
  const res = await withFallback(() => api.getProject(id), cache.setProject, () => cache.project(id));
  if (!res.offline) {
    void addToShelf(res.data);
    void prefetchChapters(res.data);
  }
  return res;
}

// Keep the saved shelf in step with a novel opened since the shelf was last
// seen, so it's there to pick offline.
async function addToShelf(d: ProjectDetail) {
  const shelf = (await cache.shelf()) ?? [];
  const old = shelf.find((p) => p.id === d.project.id);
  const entry: ProjectSummary = {
    ...d.project,
    archived_at: old?.archived_at ?? null,
    chapter_count: d.chapters.length,
    word_count: d.chapters.reduce((n, c) => n + c.word_count, 0),
  };
  const rest = shelf.filter((p) => p.id !== d.project.id);
  await cache.setShelf([entry, ...rest].sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
}

export const loadBible = (projectId: string): Promise<Loaded<BibleEntry[]>> =>
  withFallback(
    () => api.bible(projectId),
    (list) => cache.setBible(projectId, list),
    () => cache.bible(projectId),
  );

/** How the novel's Story Guide entries relate, kept on this device beside them. */
export const loadRelationships = (projectId: string): Promise<Loaded<EntryRelationship[]>> =>
  withFallback(
    () => api.relationships(projectId),
    (list) => cache.setRelationships(projectId, list),
    () => cache.relationships(projectId),
  );

/** The series guide behind a novel's [[links]], kept on this device for offline reading. */
export const loadNovelSeriesGuide = (projectId: string): Promise<Loaded<NovelSeriesGuide>> =>
  withFallback(
    () => api.novelSeriesGuide(projectId),
    async (guide) => {
      await cache.setNovelSeriesGuide(projectId, guide);
      // The series guide page can then open offline at an entry a link points to.
      if (guide.series) await cache.setSeriesEntries(guide.series.id, guide.entries);
    },
    () => cache.novelSeriesGuide(projectId),
  );

/** The novel's style rules and the names left out of its style sheet, kept on this device for offline use. */
export const loadStyleSheet = (projectId: string): Promise<Loaded<StyleSheet>> =>
  withFallback(
    () => api.styleSheet(projectId),
    (sheet) => cache.setStyleSheet(projectId, sheet),
    () => cache.styleSheet(projectId),
  );

/** One series' Story Guide entries, for the series guide page, kept for offline reading. */
export const loadSeriesEntries = (seriesId: string): Promise<Loaded<SeriesEntry[]>> =>
  withFallback(
    () => api.seriesEntries(seriesId),
    (list) => cache.setSeriesEntries(seriesId, list),
    () => cache.seriesEntries(seriesId),
  );

/** How a series' own entries relate, kept on this device beside them. */
export const loadSeriesRelationships = (seriesId: string): Promise<Loaded<EntryRelationship[]>> =>
  withFallback(
    () => api.seriesRelationships(seriesId),
    (list) => cache.setSeriesRelationships(seriesId, list),
    () => cache.seriesRelationships(seriesId),
  );

/** A series timeline, kept on this device so it can be read offline like a novel's. */
export const loadSeriesTimeline = (seriesId: string, archived: boolean): Promise<Loaded<SeriesTimeline>> =>
  withFallback(
    () => api.seriesTimeline(seriesId, archived),
    (timeline) => cache.setSeriesTimeline(seriesId, archived, timeline),
    () => cache.seriesTimeline(seriesId, archived),
  );

export const loadScenes = (projectId: string): Promise<Loaded<SceneListing>> =>
  withFallback(
    () => api.scenes(projectId),
    (list) => cache.setScenes(projectId, list),
    () => cache.scenes(projectId),
  );

/** The novel's plot threads, kept on this device so cards can name theirs offline. */
export const loadThreads = (projectId: string): Promise<Loaded<PlotThread[]>> =>
  withFallback(
    () => api.threads(projectId),
    (list) => cache.setThreads(projectId, list),
    () => cache.threads(projectId),
  );

/** The novel's plants and payoffs, kept on this device so cards can name theirs offline. */
export const loadPayoffs = (projectId: string): Promise<Loaded<Payoff[]>> =>
  withFallback(
    () => api.payoffs(projectId),
    (list) => cache.setPayoffs(projectId, list),
    () => cache.payoffs(projectId),
  );

/**
 * A chapter's current text on this device: an unsaved draft first, then the
 * saved copy, then the server. Null if none of those can be had.
 */
export async function chapterText(id: string): Promise<string | null> {
  const draft = await drafts.read(id);
  if (draft) return draft.content;
  const known = await chapters.read(id);
  if (known) return known.content;
  try {
    return (await loadChapter(id)).data.content;
  } catch {
    return null;
  }
}

export const loadChapter = (id: string, knownVersion = 0): Promise<Loaded<ChapterWithContent>> => {
  const epoch = chapterCacheEpoch.get(id) ?? 0;
  return withFallback(() => readChapter(id, epoch, knownVersion), (chapter) => {
    if ((chapterCacheEpoch.get(id) ?? 0) === epoch) return chapters.restore(chapter);
  }, () => chapters.read(id));
};

/** Update this device's copy of a chapter after a successful save. */
export async function rememberSaved(chapterId: string, content: string, res: SaveResult) {
  const epoch = chapterCacheEpoch.get(chapterId) ?? 0;
  const known = await chapters.read(chapterId);
  if (known && (chapterCacheEpoch.get(chapterId) ?? 0) === epoch) await chapters.write({ ...known, ...res, content });
}

// Download every chapter whose text this device doesn't have at the current
// version, so the whole novel opens offline. In the background, with a small
// request limit so opening a large novel doesn't flood the API.
const prefetching = new Set<string>();
const chapterCacheEpoch = new Map<string, number>();
const chapterReads = new Map<string, { epoch: number; promise: Promise<ChapterWithContent> }>();
const PREFETCH_CONCURRENCY = 4;

async function readChapter(id: string, epoch: number, knownVersion = 0): Promise<ChapterWithContent> {
  const pending = chapterReads.get(id);
  if (pending?.epoch === epoch) {
    const chapter = await pending.promise;
    // A prefetch may have read before the editor learned of a newer save.
    if (chapter.version >= knownVersion) return chapter;
    return readChapter(id, epoch);
  }
  const request = { epoch, promise: api.getChapter(id) };
  chapterReads.set(id, request);
  try {
    return await request.promise;
  } finally {
    // An invalidation can start a new read before this one finishes.
    if (chapterReads.get(id) === request) chapterReads.delete(id);
  }
}

/** Discard cached text and prevent an older in-flight prefetch from restoring it. */
export async function forgetChapter(id: string) {
  chapterCacheEpoch.set(id, (chapterCacheEpoch.get(id) ?? 0) + 1);
  await chapters.invalidate(id);
}

async function prefetchChapters(detail: ProjectDetail) {
  const projectId = detail.project.id;
  if (prefetching.has(projectId)) return;
  prefetching.add(projectId);
  try {
    const have = await chapters.versions(projectId);
    const missing = detail.chapters.filter((c) => have.get(c.id) !== c.version);
    await mapConcurrent(missing, PREFETCH_CONCURRENCY, async (c) => {
      try {
        const epoch = chapterCacheEpoch.get(c.id) ?? 0;
        const chapter = await readChapter(c.id, epoch);
        if ((chapterCacheEpoch.get(c.id) ?? 0) === epoch) await chapters.restore(chapter);
      } catch (e) {
        if (isNetworkError(e)) throw e;
      }
    });
  } catch (e) {
    if (!isNetworkError(e)) throw e;
  } finally {
    prefetching.delete(projectId);
  }
}

// ---------- sync queue ----------

// Tabs share this device's drafts, so an open editor also holds a shared lock on its
// chapter: a sync pass in any tab leaves that draft to the editor. Without Web Locks
// (older browsers, tests) only this tab's editors are known.
const chapterLock = (id: string) => `lantern:chapter:${id}`;
const locks = (): LockManager | undefined =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

function holdChapter(id: string): () => void {
  const manager = locks();
  if (!manager) return () => {};
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  manager.request(chapterLock(id), { mode: "shared" }, () => held).catch(() => {});
  return release;
}

/** Runs `send` unless the chapter is open in an editor in some tab on this device. */
async function unlessOpenElsewhere(id: string, send: () => Promise<void>): Promise<void> {
  const manager = locks();
  if (!manager) return send();
  await manager.request(chapterLock(id), { ifAvailable: true }, async (lock) => {
    if (lock) await send();
  });
}

class OpenEditors extends Set<string> {
  private releases = new Map<string, () => void>();
  override add(id: string) {
    if (!this.has(id)) this.releases.set(id, holdChapter(id));
    return super.add(id);
  }
  override delete(id: string) {
    this.releases.get(id)?.();
    this.releases.delete(id);
    return super.delete(id);
  }
  override clear() {
    for (const release of this.releases.values()) release();
    this.releases.clear();
    super.clear();
  }
}

/** Chapters open in an editor right now; the editor saves those itself. */
export const openEditors: Set<string> = new OpenEditors();

/**
 * How a sync pass ended:
 *   done           every draft that could be sent was (some may wait for the writer)
 *   offline        the server couldn't be reached; drafts stay queued
 *   storage-error  the drafts on this device couldn't be read, so nothing was sent
 *   busy           another pass was already running
 */
export type SyncOutcome = "done" | "offline" | "storage-error" | "busy";

let syncing = false;
const DRAFT_UPLOAD_CONCURRENCY = 4;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryAt = Infinity;

export function moveRetryDelay(error: ApiError): number {
  const seconds = error.data?.retryAfter;
  return typeof seconds === "number" && Number.isFinite(seconds)
    ? Math.max(1000, Math.min(60_000, Math.ceil(seconds * 1000)))
    : 5000;
}

function retryDraftsAfter(delay: number) {
  const when = Date.now() + delay;
  if (when >= retryAt) return;
  clearTimeout(retryTimer);
  retryAt = when;
  retryTimer = setTimeout(async () => {
    retryAt = Infinity;
    retryTimer = undefined;
    if (await syncDrafts() === "busy") retryDraftsAfter(1000);
  }, delay);
}

// Whether the last sync pass couldn't read this device's drafts, for the
// notice that tells the writer (see SyncNotice). Clears on the next good read.
let draftsUnreadable = false;
const listeners = new Set<() => void>();

function setDraftsUnreadable(value: boolean) {
  if (draftsUnreadable === value) return;
  draftsUnreadable = value;
  for (const l of listeners) l();
}

export const draftReadProblem = {
  get: () => draftsUnreadable,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/**
 * Send every draft left on this device (from chapters that aren't open) to the
 * server. A draft that conflicts with a newer save elsewhere is left alone:
 * opening that chapter shows the usual "which version" choice.
 */
export async function syncDrafts(): Promise<SyncOutcome> {
  if (syncing) return "busy";
  syncing = true;
  let offline = false;
  try {
    let queue: Draft[];
    try {
      // If storage failed to open earlier, try again rather than waiting for a reload.
      await reopenStorage();
      queue = await drafts.all();
    } catch (e) {
      // Not knowing what's queued is not the same as an empty queue.
      if (e instanceof DraftStorageError) {
        console.warn(e.message);
        setDraftsUnreadable(true);
        return "storage-error";
      }
      throw e;
    }
    setDraftsUnreadable(false);
    // Storage holds one draft per chapter; keep both saves of a replacement
    // in one worker, and drain started saves before releasing the sync lock.
    await mapConcurrent(queue, DRAFT_UPLOAD_CONCURRENCY, async (d) => {
      if (offline || openEditors.has(d.chapterId)) return;
      try {
        await unlessOpenElsewhere(d.chapterId, () => trackChapterActivity(d.chapterId, (async () => {
          let pending: Draft | null = d;
          // A replacement is saved first; writing made after it is a separate author save.
          for (let pass = 0; pending && pass < 2; pass++) {
            if (offline || openEditors.has(pending.chapterId)) break;
            const sent: Draft = draftToSave(pending);
            const res = await api.saveChapter(sent.chapterId, sent.content, sent.baseVersion, { writtenAt: sent.savedAt, revised: sent.revised ?? 0, ...(sent.moved ? { moved: sent.moved } : {}), ...(sent.snapshot ? { snapshot: sent.snapshot } : {}) });
            await drafts.acknowledge(sent, res.version);
            await rememberSaved(sent.chapterId, sent.content, res);
            if (!sent.snapshot) break;
            const next: Draft | null = await drafts.read(sent.chapterId);
            pending = next && next.generation === sent.generation && next.baseVersion === res.version ? next : null;
          }
        })()));
      } catch (e) {
        if (isNetworkError(e)) {
          offline = true;
          throw e;
        }
        if (e instanceof ApiError && e.status === 423) retryDraftsAfter(moveRetryDelay(e));
        // 409 (saved elsewhere), 404 (chapter deleted) and the like wait for the writer.
      }
    });
    return "done";
  } catch (e) {
    if (offline) return "offline"; // started saves have finished; try again later
    throw e;
  } finally {
    syncing = false;
  }
}

export function startSync() {
  const kick = () => void syncDrafts();
  kick();
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") kick();
  });
  window.setInterval(kick, 60_000);
}
