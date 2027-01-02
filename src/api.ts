import type { AnalyticsRange, Attachment, BibleEntry, BibleKind, SeriesEntry, BookCheckEvent, CaptureKind, Dialect, LetterKind, ProjectTaskInput, Publication, RecipientFields, ReplyKind, SceneMeta } from "../shared/types";

/** What the writer chooses when recording a submission. */
export interface SubmissionInput {
  recipient_id: string;
  sent_on: string;
  reply_due?: string | null;
  exclusive?: boolean;
  milestone_id?: string | null;
  sample?: string;
  letter_ids?: string[];
  follows_id?: string | null;
  note?: string;
}
import type { TextAnchor } from "../shared/anchors";
import type { GrammarLists } from "../shared/grammarLists";
import type { IgnoringLens } from "../shared/proseIgnored";
import type { Starter } from "../shared/starters";
import type { StyleSheet } from "../shared/styleSheet";
import * as schema from "./schemas";
import { array, type Check, nullable, ShapeError } from "./validate";
import { localDay } from "./when";
import { trackChapterActivity } from "./chapterActivity";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> | null,
  ) {
    super(message);
  }
}

/** What an ApiError's data.code says when the reply wasn't what this page expects. */
export const INVALID_RESPONSE = "invalid_response";

const INVALID_MESSAGE = "Lantern sent back a reply this page couldn't read. Reload the page and try again.";

// The server answered, but not with the shape this version of the page
// expects (an old tab after a deploy, a proxy's HTML page, a cut-off reply).
// It's an ApiError so callers don't mistake it for being offline.
function invalidResponse(status: number, detail: string): ApiError {
  return new ApiError(status, INVALID_MESSAGE, { error: INVALID_MESSAGE, code: INVALID_RESPONSE, detail });
}

function parse<T>(status: number, text: string, check: Check<T>): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalidResponse(status, "not JSON");
  }
  try {
    return check(value, "");
  } catch (e) {
    if (e instanceof ShapeError) throw invalidResponse(status, e.message);
    throw e;
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  const data: unknown = await res.json().catch(() => null);
  const record = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const message = typeof record?.error === "string" ? record.error : res.statusText || `Request failed (${res.status})`;
  // The Worker refused because this device is locked: show the lock screen (see LockGate).
  if (res.status === 403 && record?.code === LOCKED && typeof window !== "undefined") {
    window.dispatchEvent(new Event("lantern:locked"));
  }
  return new ApiError(res.status, message, record);
}

/** What an ApiError's data.code says when this device is locked. */
export const LOCKED = "locked";

// A network failure (offline, or an expired Access session redirecting to the
// login page) throws a TypeError from fetch; callers treat that as "offline".
async function request<T>(
  check: Check<T>,
  method: string,
  path: string,
  body?: unknown,
  opts: { keepalive?: boolean } = {},
): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    keepalive: opts.keepalive,
  });
  if (!res.ok) throw await errorFrom(res);
  return parse(res.status, await res.text(), check);
}

/** For endpoints that answer 204 with no body, such as a reader's progress. */
async function requestVoid(method: string, path: string, body: unknown, opts: { keepalive?: boolean } = {}): Promise<void> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive: opts.keepalive,
  });
  if (!res.ok) throw await errorFrom(res);
}

/** The first and last chapters a novel's relationship holds in, or null for no limit. */
interface RelationshipChapters { fromChapterId?: string | null; untilChapterId?: string | null }

export const api = {
  tasks: (projectId: string) => request(array(schema.projectTask), "GET", `/api/projects/${projectId}/tasks`),
  createTask: (projectId: string, input: ProjectTaskInput) => request(schema.projectTask, "POST", `/api/projects/${projectId}/tasks`, input),
  updateTask: (id: string, input: Partial<ProjectTaskInput> & { completed?: boolean }) => request(schema.projectTask, "PATCH", `/api/tasks/${id}`, input),
  deleteTask: (id: string) => request(schema.ok, "DELETE", `/api/tasks/${id}`),
  lockStatus: () => request(schema.lockStatus, "GET", "/api/lock"),
  unlock: (passcode: string) => request(schema.lockStatus, "POST", "/api/lock/unlock", { passcode }),
  lockNow: (keepalive = false) => request(schema.lockStatus, "POST", "/api/lock/lock", {}, { keepalive }),
  lockActive: () => request(schema.ok, "POST", "/api/lock/active", {}),
  setLock: (input: { current?: string; passcode?: string; pin?: boolean; idle_minutes: number }) =>
    request(schema.lockStatus, "PUT", "/api/lock", input),
  clearLock: (current: string) => request(schema.lockStatus, "DELETE", "/api/lock", { current }),
  listProjects: () => request(array(schema.projectSummary), "GET", "/api/projects"),
  changelog: () => request(array(schema.changelogEntry), "GET", "/api/changelog"),
  /** Make a novel: blank, or from a starter. The page makes `operationId` (a UUID); the same one again finds the same novel. */
  createProject: (title: string, from?: { starter: Starter; operationId: string }) =>
    request(schema.projectRef, "POST", "/api/projects", { title, ...from }),
  importManuscript: (input: import("./import/request").ImportRequest) => request(schema.importResult, "POST", "/api/imports", input),
  restoreNovel: (input: { importId: string; title: string; backup: import("../shared/restore").RestoreBackup }) =>
    request(schema.importResult, "POST", "/api/restores", input),
  getProject: (id: string) => request(schema.projectDetail, "GET", `/api/projects/${id}`),
  publication: (id: string) => request(schema.publication, "GET", `/api/projects/${id}/publication`),
  savePublication: (id: string, value: Publication) =>
    request(schema.publication, "PUT", `/api/projects/${id}/publication`, value),
  styleSheet: (id: string) => request(schema.styleSheet, "GET", `/api/projects/${id}/style-sheet`),
  saveStyleSheet: (id: string, { version, ...sheet }: StyleSheet) =>
    request(schema.styleSheet, "PUT", `/api/projects/${id}/style-sheet`, { ...sheet, baseVersion: version }),
  publicationCover: async (id: string): Promise<{ bytes: Uint8Array; type: "image/jpeg" | "image/png" }> => {
    const res = await fetch(`/api/attachments/${id}`, { credentials: "same-origin" });
    if (!res.ok) throw await errorFrom(res);
    const type = res.headers.get("content-type")?.split(";")[0];
    const bytes = new Uint8Array(await res.arrayBuffer());
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte);
    if ((type === "image/jpeg" && jpeg) || (type === "image/png" && png)) return { bytes, type };
    throw new Error("The cover could not be read as a JPEG or PNG. Choose another cover and try again.");
  },
  milestones: (id: string) => request(array(schema.milestone), "GET", `/api/projects/${id}/milestones`),
  milestoneChapters: (id: string) => request(array(schema.milestoneChapter), "GET", `/api/milestones/${id}/chapters`),
  milestoneChapter: (id: string, chapterId: string) =>
    request(schema.milestoneChapterWithContent, "GET", `/api/milestones/${id}/chapters/${chapterId}`),
  createMilestone: (id: string, name: string, note: string) =>
    request(schema.milestone, "POST", `/api/projects/${id}/milestones`, { name, note }),
  updateMilestone: (id: string, patch: { name?: string; note?: string }) =>
    request(schema.milestone, "PATCH", `/api/milestones/${id}`, patch),
  deleteMilestone: (id: string, confirmedLinks?: string[]) => request(schema.ok, "DELETE", `/api/milestones/${id}${confirmedLinks ? `?confirmedLinks=${encodeURIComponent(JSON.stringify(confirmedLinks))}` : ""}`),
  renameProject: (id: string, title: string) => request(schema.projectRef, "PATCH", `/api/projects/${id}`, { title }),
  setArchived: (id: string, archived: boolean) =>
    request(schema.projectArchived, "PATCH", `/api/projects/${id}`, { archived }),
  deleteProject: (id: string) => request(schema.ok, "DELETE", `/api/projects/${id}`),
  bible: (projectId: string) => request(array(schema.bibleEntry), "GET", `/api/projects/${projectId}/bible`),
  /** Quick capture: one request makes the whole note or card; the same captureId and text again returns it. */
  capture: (projectId: string, input: { captureId: string; kind: CaptureKind; title: string; text: string }) =>
    request(schema.captureResult, "POST", `/api/projects/${projectId}/captures`, input),
  /** The novel's cuts, newest first. */
  cuts: (projectId: string) => request(array(schema.cut), "GET", `/api/projects/${projectId}/cuts`),
  /** Keep a passage as a cut. The page makes the id (a UUID); the same id, chapter and body again returns the same cut. */
  createCut: (projectId: string, input: { id: string; chapterId: string; body: string }) =>
    request(schema.cut, "POST", `/api/projects/${projectId}/cuts`, input),
  updateCut: (id: string, input: { note?: string; putBack?: boolean }) => request(schema.cut, "PATCH", `/api/cuts/${id}`, input),
  deleteCut: (id: string) => request(schema.ok, "DELETE", `/api/cuts/${id}`),
  /** Leave a note for next time. `was` is the `updated_at` of the note on screen, or null for none. */
  saveNextNote: (projectId: string, input: { body: string; chapterId?: string; was: string | null; leftAt?: string }) =>
    request(schema.nextNote, "PUT", `/api/projects/${projectId}/next-note`, input),
  deleteNextNote: (projectId: string, was: string) => request(schema.ok, "DELETE", `/api/projects/${projectId}/next-note`, { was }),
  listAttachments: (projectId: string) =>
    request(array(schema.attachment), "GET", `/api/projects/${projectId}/attachments`),
  attachmentUsage: () => request(schema.attachmentUsage, "GET", "/api/attachments/usage"),
  uploadAttachment: async (
    projectId: string,
    owner: { entry_id?: string; scene_id?: string },
    file: File,
    thumb?: Blob,
    size?: { width: number; height: number },
    caption?: string,
  ): Promise<Attachment> => {
    const form = new FormData();
    form.append("file", file);
    if (thumb) form.append("thumb", thumb);
    if (owner.entry_id) form.append("entry_id", owner.entry_id);
    if (owner.scene_id) form.append("scene_id", owner.scene_id);
    if (size) {
      form.append("width", String(size.width));
      form.append("height", String(size.height));
    }
    if (caption !== undefined) form.append("caption", caption);
    const res = await fetch(`/api/projects/${projectId}/attachments`, {
      method: "POST",
      credentials: "same-origin",
      body: form,
    });
    if (!res.ok) throw await errorFrom(res);
    return parse(res.status, await res.text(), schema.attachment);
  },
  updateAttachment: (id: string, caption: string) =>
    request(schema.attachment, "PATCH", `/api/attachments/${id}`, { caption }),
  reorderAttachments: (owner: { entry_id?: string; scene_id?: string }, ids: string[]) =>
    request(schema.ok, "PUT", "/api/attachments/order", { ...owner, ids }),
  deleteAttachment: (id: string) => request(schema.ok, "DELETE", `/api/attachments/${id}`),
  submissions: (projectId: string) => request(array(schema.submission), "GET", `/api/projects/${projectId}/submissions`),
  checkSubmission: (projectId: string, input: SubmissionInput) =>
    request(schema.submissionWarnings, "POST", `/api/projects/${projectId}/submissions?check=1`, input),
  createSubmission: (projectId: string, input: SubmissionInput) =>
    request(schema.recordedSubmission, "POST", `/api/projects/${projectId}/submissions`, input),
  updateSubmission: (id: string, patch: { sent_on?: string; reply_due?: string | null; exclusive?: boolean; sample?: string; note?: string }) =>
    request(schema.submission, "PATCH", `/api/submissions/${id}`, patch),
  deleteSubmission: (id: string) => request(schema.ok, "DELETE", `/api/submissions/${id}`),
  addReply: (id: string, reply: { kind: ReplyKind; on_day: string; note?: string; reply_due?: string | null }) =>
    request(schema.submission, "POST", `/api/submissions/${id}/replies`, reply),
  deleteReply: (id: string) => request(schema.submission, "DELETE", `/api/replies/${id}`),
  backupStatus: () => request(schema.backupStatus, "GET", "/api/backups/status"),
  submissionsDue: (today: string) => request(array(schema.submissionsDue), "GET", `/api/submissions/due?today=${encodeURIComponent(today)}`),
  letters: (projectId: string) => request(array(schema.letter), "GET", `/api/projects/${projectId}/letters`),
  letter: (id: string) => request(schema.letterWithContent, "GET", `/api/letters/${id}`),
  createLetter: (projectId: string, kind: LetterKind, name: string) =>
    request(schema.letter, "POST", `/api/projects/${projectId}/letters`, { kind, name }),
  updateLetter: (id: string, patch: { name?: string; position?: number }) =>
    request(schema.letter, "PATCH", `/api/letters/${id}`, patch),
  saveLetter: (id: string, content: string, baseVersion: number, snapshot?: "restore" | "conflict") =>
    request(schema.letter, "PUT", `/api/letters/${id}/text`, { content, base_version: baseVersion, ...(snapshot ? { snapshot } : {}) }),
  deleteLetter: (id: string) => request(schema.ok, "DELETE", `/api/letters/${id}`),
  letterHistory: (id: string) => request(array(schema.snapshot), "GET", `/api/letters/${id}/history`),
  letterSnapshot: (id: string, snapshotId: string) =>
    request(schema.snapshotWithContent, "GET", `/api/letters/${id}/history/${snapshotId}`),
  recipients: (projectId: string) => request(array(schema.recipient), "GET", `/api/projects/${projectId}/recipients`),
  createRecipient: (projectId: string, fields: Partial<RecipientFields> & { name: string }) =>
    request(schema.recipient, "POST", `/api/projects/${projectId}/recipients`, fields),
  updateRecipient: (id: string, patch: Partial<RecipientFields>) =>
    request(schema.recipient, "PATCH", `/api/recipients/${id}`, patch),
  reorderRecipients: (projectId: string, ids: string[]) =>
    request(schema.ok, "PUT", `/api/projects/${projectId}/recipients/order`, { ids }),
  deleteRecipient: (id: string) => request(schema.ok, "DELETE", `/api/recipients/${id}`),
  copyRecipients: (projectId: string, fromProjectId: string, ids: string[]) =>
    request(array(schema.recipient), "POST", `/api/projects/${projectId}/recipients/copy`, { from_project_id: fromProjectId, ids }),
  bookStructure: (projectId: string) => request(schema.bookStructure, "GET", `/api/projects/${projectId}/structure`),
  bookLength: (projectId: string) =>
    request(schema.bookLength, "GET", `/api/projects/${projectId}/length?timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`),
  createEntry: (projectId: string, entry: { name: string; kind: BibleKind; aliases?: string[]; body?: string }) =>
    request(schema.bibleEntry, "POST", `/api/projects/${projectId}/bible`, entry),
  updateEntry: (id: string, patch: Partial<Pick<BibleEntry, "name" | "kind" | "aliases" | "body" | "born">>) =>
    request(schema.bibleEntry, "PATCH", `/api/bible/${id}`, patch),
  deleteEntry: (id: string) => request(schema.ok, "DELETE", `/api/bible/${id}`),
  /** How the novel's Story Guide entries relate, in the order they were made, then its series'. */
  relationships: (projectId: string) => request(array(schema.entryRelationship), "GET", `/api/projects/${projectId}/relationships`),
  createRelationship: (projectId: string, input: { from: string; to: string; label: string; backLabel?: string } & RelationshipChapters) =>
    request(schema.entryRelationship, "POST", `/api/projects/${projectId}/relationships`, input),
  updateRelationship: (id: string, patch: { label?: string; backLabel?: string } & RelationshipChapters) =>
    request(schema.entryRelationship, "PATCH", `/api/relationships/${id}`, patch),
  deleteRelationship: (id: string) => request(schema.ok, "DELETE", `/api/relationships/${id}`),
  checkChapter: (chapterId: string, content: string) =>
    request(schema.checkResult, "POST", `/api/chapters/${chapterId}/check`, { content }),
  lastChapterCheck: (chapterId: string) =>
    request(nullable(schema.checkResult), "GET", `/api/chapters/${chapterId}/check`),
  draftBibleEntry: (chapterId: string, content: string, quote: string) =>
    request(schema.bibleEntryDraft, "POST", `/api/chapters/${chapterId}/draft-entry`, { content, quote }),
  lastBookCheck: (projectId: string) =>
    request(nullable(schema.bookCheckResult), "GET", `/api/projects/${projectId}/check-book`),
  aiStatus: () => request(schema.aiStatus, "GET", "/api/ai/status"),
  aiTest: () => request(schema.aiTest, "POST", "/api/ai/test"),
  stats: () => request(schema.stats, "GET", `/api/stats?today=${localDay()}`),
  projectAnalytics: (projectId: string, range: AnalyticsRange = 30) =>
    request(schema.projectAnalytics, "GET", `/api/projects/${projectId}/analytics?today=${localDay()}&range=${range}`),
  revisionPass: (projectId: string) =>
    request(schema.revisionPass, "GET", `/api/projects/${projectId}/revision-pass`),
  updateRevisionFinding: (projectId: string, checkId: string, findingIndex: number, done: boolean) =>
    request(schema.ok, "PATCH", `/api/projects/${projectId}/revision-pass/${checkId}`, { finding_index: findingIndex, done }),
  setGoal: (dailyGoal: number | null) => request(schema.goal, "PUT", "/api/goal", { daily_goal: dailyGoal }),
  /** The novel's revision rounds, newest first. */
  rounds: (projectId: string) => request(array(schema.revisionRound), "GET", `/api/projects/${projectId}/rounds`),
  /** The page makes the id, so sending the same round again finds it rather than starting another. */
  startRound: (projectId: string, input: { id: string; name: string; note: string; cutPercent: number | null; milestoneId: string }) =>
    request(schema.revisionRound, "POST", `/api/projects/${projectId}/rounds`, input),
  updateRound: (id: string, input: { finished?: boolean }) => request(schema.revisionRound, "PATCH", `/api/rounds/${id}`, input),
  /** The round and its ticks. Its milestone stays. */
  deleteRound: (id: string) => request(schema.ok, "DELETE", `/api/rounds/${id}`),
  tickRoundChapter: (id: string, chapterId: string, done: boolean) =>
    request(schema.ok, "PUT", `/api/rounds/${id}/chapters/${chapterId}`, { done }),
  setStreakRevision: (enabled: boolean) => request(schema.streakRevision, "PUT", "/api/streak-revision", { streak_counts_revision: enabled }),
  setTarget: (projectId: string, words: number | null, date: string | null) =>
    request(schema.target, "PUT", `/api/projects/${projectId}/target`, { target_words: words, target_date: date }),
  setDialect: (projectId: string, dialect: Dialect) =>
    request(schema.dialectSetting, "PUT", `/api/projects/${projectId}/dialect`, { dialect }),
  grammarLists: (projectId: string) => request(schema.grammarLists, "GET", `/api/projects/${projectId}/grammar`),
  addGrammarEntries: (projectId: string, entries: Partial<GrammarLists>) =>
    request(schema.grammarLists, "POST", `/api/projects/${projectId}/grammar`, entries),
  proseIgnored: (projectId: string) => request(schema.proseIgnored, "GET", `/api/projects/${projectId}/prose-ignored`),
  ignoreProse: (projectId: string, lens: IgnoringLens, word: string) =>
    request(schema.proseIgnored, "POST", `/api/projects/${projectId}/prose-ignored`, { lens, word }),
  markProseAgain: (projectId: string, lens: IgnoringLens, word: string) =>
    request(schema.proseIgnored, "DELETE", `/api/projects/${projectId}/prose-ignored`, { lens, word }),
  lensWords: () => request(schema.lensWords, "GET", "/api/lens-words"),
  addLensWord: (word: string) => request(schema.lensWords, "POST", "/api/lens-words", { word }),
  removeLensWord: (word: string) => request(schema.lensWords, "DELETE", "/api/lens-words", { word }),
  // Every change answers with the whole list.
  spellings: (projectId: string) => request(schema.spellingChoices, "GET", `/api/projects/${projectId}/spellings`),
  keepSpelling: (projectId: string, pair: string, keep: string | null) =>
    request(schema.spellingChoices, "PUT", `/api/projects/${projectId}/spellings`, { pair, keep }),
  decideSpellingAgain: (projectId: string, pair: string) =>
    request(schema.spellingChoices, "DELETE", `/api/projects/${projectId}/spellings`, { pair }),
  deletedProjects: () => request(array(schema.deletedProject), "GET", "/api/trash/projects"),
  restoreProject: (id: string) => request(schema.projectSummary, "POST", `/api/projects/${id}/restore`),
  // Every series change answers with the whole list, in shelf order.
  listSeries: () => request(array(schema.series), "GET", "/api/series"),
  createSeries: (title: string) => request(array(schema.series), "POST", "/api/series", { title }),
  renameSeries: (id: string, title: string) => request(array(schema.series), "PATCH", `/api/series/${id}`, { title }),
  deleteSeries: (id: string) => request(array(schema.series), "DELETE", `/api/series/${id}`),
  reorderSeries: (ids: string[]) => request(array(schema.series), "PUT", "/api/series/order", { ids }),
  reorderSeriesBooks: (id: string, projectIds: string[]) =>
    request(array(schema.series), "PUT", `/api/series/${id}/books`, { project_ids: projectIds }),
  setProjectSeries: (projectId: string, seriesId: string | null) =>
    request(array(schema.series), "PUT", `/api/projects/${projectId}/series`, { series_id: seriesId }),
  /** The series guide a novel's [[links]] fall back to, for whichever series it's in now. */
  novelSeriesGuide: (projectId: string) => request(schema.novelSeriesGuide, "GET", `/api/projects/${projectId}/series-guide`),
  seriesEntries: (seriesId: string) => request(array(schema.seriesEntry), "GET", `/api/series/${seriesId}/entries`),
  createSeriesEntry: (seriesId: string, entry: { name: string; kind: BibleKind; aliases?: string[]; body?: string }) =>
    request(schema.seriesEntry, "POST", `/api/series/${seriesId}/entries`, entry),
  updateSeriesEntry: (id: string, patch: Partial<Pick<SeriesEntry, "name" | "kind" | "aliases" | "body" | "born">>) =>
    request(schema.seriesEntry, "PATCH", `/api/series-entries/${id}`, patch),
  deleteSeriesEntry: (id: string) => request(schema.ok, "DELETE", `/api/series-entries/${id}`),
  /** How the series' own entries relate. What its novels say about them isn't included. */
  seriesRelationships: (seriesId: string) => request(array(schema.entryRelationship), "GET", `/api/series/${seriesId}/relationships`),
  createSeriesRelationship: (seriesId: string, input: { from: string; to: string; label: string; backLabel?: string }) =>
    request(schema.entryRelationship, "POST", `/api/series/${seriesId}/relationships`, input),
  updateSeriesRelationship: (id: string, patch: { label?: string; backLabel?: string }) =>
    request(schema.entryRelationship, "PATCH", `/api/series-relationships/${id}`, patch),
  deleteSeriesRelationship: (id: string) => request(schema.ok, "DELETE", `/api/series-relationships/${id}`),
  /** Everything in a novel but its chapters' text: cards, notes, the Story Guide, cuts, letters and to-do. */
  searchPlan: (projectId: string, search: { query: string; matchCase?: boolean }) => {
    const query = new URLSearchParams({ q: search.query });
    if (search.matchCase) query.set("case", "1");
    return request(schema.planSearch, "GET", `/api/projects/${projectId}/search?${query}`);
  },
  /** One page of a search through the saved chapter text of a series' novels. */
  searchSeries: (seriesId: string, search: { query: string; matchCase?: boolean; archived?: boolean; cursor?: string }) => {
    const query = new URLSearchParams({ q: search.query });
    if (search.matchCase) query.set("case", "1");
    if (search.archived) query.set("archived", "1");
    if (search.cursor) query.set("cursor", search.cursor);
    return request(schema.seriesSearchPage, "GET", `/api/series/${seriesId}/search?${query}`);
  },
  /** One page of the chapters across a series' novels that mention a series entry. */
  seriesEntryMentions: (entryId: string, page: { archived?: boolean; cursor?: string } = {}) => {
    const query = new URLSearchParams();
    if (page.archived) query.set("archived", "1");
    if (page.cursor) query.set("cursor", page.cursor);
    const text = query.toString();
    return request(schema.seriesEntryMentions, "GET", `/api/series-entries/${entryId}/mentions${text ? `?${text}` : ""}`);
  },
  seriesTimeline: (seriesId: string, archived = false) =>
    request(schema.seriesTimeline, "GET", `/api/series/${seriesId}/timeline${archived ? "?archived=1" : ""}`),
  deletedChapters: (projectId: string) =>
    request(array(schema.deletedChapter), "GET", `/api/projects/${projectId}/trash`),
  restoreChapter: (id: string) => request(schema.chapterMeta, "POST", `/api/chapters/${id}/restore`),
  createChapter: (projectId: string, title: string) =>
    request(schema.chapterMeta, "POST", `/api/projects/${projectId}/chapters`, { title }),
  /** The whole book in order; with `acts`, also every act in order and each chapter's act. */
  reorder: (
    projectId: string,
    chapterIds: string[],
    acts?: { actIds: string[]; chapterActs: Record<string, string | null> },
  ) => request(schema.ok, "PUT", `/api/projects/${projectId}/order`, { chapterIds, ...acts }),
  /** A new act; from `startChapterId` to the end of that chapter's act, or empty at the end. */
  createAct: (projectId: string, title: string | undefined, startChapterId: string | null) =>
    request(schema.outline, "POST", `/api/projects/${projectId}/acts`, { title, startChapterId }),
  renameAct: (id: string, title: string) => request(schema.act, "PATCH", `/api/acts/${id}`, { title }),
  deleteAct: (id: string) => request(schema.outline, "DELETE", `/api/acts/${id}`),
  getChapter: (id: string) => request(schema.chapterWithContent, "GET", `/api/chapters/${id}`),
  /** The chapter's version without its text, so an open editor downloads the text only when it changed. */
  chapterVersion: (id: string) => request(schema.chapterVersion, "GET", `/api/chapters/${id}/version`),
  /** `snapshot` asks the server to keep the text being replaced in history. */
  saveChapter: (
    id: string,
    content: string,
    baseVersion: number,
    opts: {
      keepalive?: boolean;
      snapshot?: "restore" | "conflict" | "replace";
      snapshotContent?: string;
      writtenAt?: number;
      revised?: number;
      /** How much of the change in word count was moved, not written. Negative when words were taken out. */
      moved?: number;
    } = {},
  ) =>
    trackChapterActivity(id, request(
      schema.saveResult,
      "PUT",
      `/api/chapters/${id}`,
      // `day` credits the words to the local date they were written on.
      {
        content,
        baseVersion,
        snapshot: opts.snapshot,
        snapshotContent: opts.snapshotContent,
        revised: opts.revised,
        moved: opts.moved,
        day: localDay(opts.writtenAt),
        writtenAt: opts.writtenAt ?? Date.now(),
        localHour: new Date(opts.writtenAt ?? Date.now()).getHours(),
        localWeekday: new Date(opts.writtenAt ?? Date.now()).getDay(),
      },
      { keepalive: opts.keepalive },
    )),
  updateChapter: (id: string, patch: { title?: string; synopsis?: string; revision_status?: import("../shared/types").ChapterRevisionStatus }) =>
    request(schema.chapterMeta, "PATCH", `/api/chapters/${id}`, patch),
  scenes: (projectId: string) => request(schema.sceneListing, "GET", `/api/projects/${projectId}/scenes`),
  /** One chapter's scene labels with the exact text and version they match (docs/design/performance.md, Step 2). */
  sceneLabels: (chapterId: string) => request(schema.chapterSceneLabels, "GET", `/api/chapters/${chapterId}/scene-labels`),
  createScene: (projectId: string, chapterId: string | null) =>
    request(schema.sceneMeta, "POST", `/api/projects/${projectId}/scenes`, { chapterId }),
  updateScene: (
    id: string,
    patch: Partial<Pick<SceneMeta, "title" | "summary" | "pov" | "location" | "characters" | "status" | "chapter_id" | "story_time" | "story_duration" | "threads" | "payoffs">> & {
      link?: { passage_index: number }; unlink?: true; confirm?: true;
    },
  ) => request(schema.sceneMeta, "PATCH", `/api/scenes/${id}`, patch),
  /** The novel's plot threads, in order. */
  threads: (projectId: string) => request(array(schema.plotThread), "GET", `/api/projects/${projectId}/threads`),
  createThread: (projectId: string, input: { name: string; note?: string }) =>
    request(schema.plotThread, "POST", `/api/projects/${projectId}/threads`, input),
  updateThread: (id: string, input: { name?: string; note?: string }) => request(schema.plotThread, "PATCH", `/api/threads/${id}`, input),
  /** `ids` is every thread of the novel, in its new order. */
  reorderThreads: (projectId: string, ids: string[]) =>
    request(schema.ok, "PUT", `/api/projects/${projectId}/threads/order`, { ids }),
  /** Deletes the thread and its tags; its scene cards stay. */
  deleteThread: (id: string) => request(schema.ok, "DELETE", `/api/threads/${id}`),
  /** The novel's plants and payoffs, oldest first. */
  payoffs: (projectId: string) => request(array(schema.payoff), "GET", `/api/projects/${projectId}/payoffs`),
  createPayoff: (projectId: string, input: { name: string; note?: string }) =>
    request(schema.payoff, "POST", `/api/projects/${projectId}/payoffs`, input),
  updatePayoff: (id: string, input: { name?: string; note?: string; left_open?: boolean }) =>
    request(schema.payoff, "PATCH", `/api/payoffs/${id}`, input),
  /** Deletes the item and its marks; its scene cards stay. */
  deletePayoff: (id: string) => request(schema.ok, "DELETE", `/api/payoffs/${id}`),
  deleteScene: (id: string) => request(schema.ok, "DELETE", `/api/scenes/${id}`),
  reorderScenes: (projectId: string, chapterId: string | null, sceneIds: string[]) =>
    request(schema.ok, "PUT", `/api/projects/${projectId}/scenes/order`, { chapterId, sceneIds }),
  arrangeScenes: (chapterId: string, baseVersion: number, sceneIds: string[]) =>
    request(schema.saveResult, "PUT", `/api/chapters/${chapterId}/scenes/arrangement`, { baseVersion, sceneIds }),
  moveScene: (id: string, toChapterId: string, beforePassageIndex: number | null, baseVersions: { from: number; to: number }, expectedFromChapterId?: string) =>
    request(schema.sceneMoveResult, "POST", `/api/scenes/${id}/move`, { toChapterId, beforePassageIndex, baseVersions, expectedFromChapterId }),
  /** Split a chapter at `at`, an offset into its saved text. The page makes `newId` (a UUID); sent again, it answers with the first result. */
  splitChapter: (id: string, input: { newId: string; at: number; title: string; baseVersion: number }) =>
    request(schema.splitResult, "POST", `/api/chapters/${id}/split`, input),
  /** Join the next chapter to the end of this one. Answers with the joined chapter's details. */
  joinChapters: (id: string, input: { nextId: string; separator: "break" | "blank"; baseVersions: { first: number; next: number } }) =>
    request(schema.chapterMeta, "POST", `/api/chapters/${id}/join`, input),
  deleteChapter: (id: string) => request(schema.ok, "DELETE", `/api/chapters/${id}`),
  notes: (chapterId: string, resolved: boolean) =>
    request(array(schema.marginNote), "GET", `/api/chapters/${chapterId}/notes?resolved=${resolved ? 1 : 0}`),
  createNote: (chapterId: string, note: TextAnchor & { body: string }) =>
    request(schema.marginNote, "POST", `/api/chapters/${chapterId}/notes`, note),
  updateNote: (id: string, patch: { body?: string; resolved?: boolean }) =>
    request(schema.marginNote, "PATCH", `/api/notes/${id}`, patch),
  deleteNote: (id: string) => request(schema.ok, "DELETE", `/api/notes/${id}`),
  listHistory: (chapterId: string) => request(array(schema.snapshot), "GET", `/api/chapters/${chapterId}/history`),
  getSnapshot: (chapterId: string, snapshotId: string) =>
    request(schema.snapshotWithContent, "GET", `/api/chapters/${chapterId}/history/${snapshotId}`),
  claudeDraft: (chapterId: string) =>
    request(nullable(schema.claudeDraft), "GET", `/api/chapters/${chapterId}/claude-draft`),
  /** Put Claude's draft in the chapter; both versions must still be the ones on screen. */
  acceptClaudeDraft: (chapterId: string, baseVersion: number, draftVersion: number, mode: "as-drafted" | "replayed", expectedText?: string) =>
    request(schema.chapterWithContent, "POST", `/api/chapters/${chapterId}/claude-draft/accept`, {
      baseVersion,
      draftVersion,
      mode,
      expectedText,
    }),
  discardClaudeDraft: (chapterId: string) => request(schema.ok, "DELETE", `/api/chapters/${chapterId}/claude-draft`),
  claudeChanges: (projectId: string) =>
    request(array(schema.claudeChange), "GET", `/api/projects/${projectId}/claude-changes`),
  shares: (projectId: string) => request(array(schema.shareLink), "GET", `/api/projects/${projectId}/shares`),
  revokedShares: (projectId: string) => request(array(schema.revokedShareLink), "GET", `/api/projects/${projectId}/shares/revoked`),
  createShare: (projectId: string, input: { label: string; milestoneId?: string; trackProgress: boolean }) =>
    request(schema.shareCreated, "POST", `/api/projects/${projectId}/shares`, input),
  updateShare: (id: string, patch: { label?: string; trackProgress?: boolean }) =>
    request(schema.shareLink, "PATCH", `/api/shares/${id}`, patch),
  revokeShare: (id: string) => request(schema.ok, "DELETE", `/api/shares/${id}`),
  shareComments: (projectId: string, filter: { shareId?: string; chapterId?: string } = {}) => {
    const query = new URLSearchParams();
    if (filter.shareId) query.set("shareId", filter.shareId);
    if (filter.chapterId) query.set("chapterId", filter.chapterId);
    const suffix = query.size ? `?${query}` : "";
    return request(array(schema.shareComment), "GET", `/api/projects/${projectId}/feedback${suffix}`);
  },
  resolveShareComment: (projectId: string, commentId: string, resolved: boolean) =>
    request(schema.ok, "PATCH", `/api/projects/${projectId}/share/comments/${commentId}`, { resolved }),
  shareProgress: (shareId: string) =>
    request(array(schema.chapterReading), "GET", `/api/shares/${shareId}/progress`),
  chapterStops: (chapterId: string) =>
    request(array(schema.chapterStops), "GET", `/api/chapters/${chapterId}/stops`),
  deleteShareComment: (projectId: string, commentId: string) =>
    request(schema.ok, "DELETE", `/api/projects/${projectId}/share/comments/${commentId}`),
  shareQuestions: (shareId: string) => request(array(schema.shareQuestion), "GET", `/api/shares/${shareId}/questions`),
  createShareQuestion: (shareId: string, input: { chapterId: string | null; body: string }) =>
    request(schema.shareQuestion, "POST", `/api/shares/${shareId}/questions`, input),
  copyShareQuestions: (shareId: string, fromShareId: string) =>
    request(array(schema.shareQuestion), "POST", `/api/shares/${shareId}/questions/copy`, { fromShareId }),
  updateShareQuestion: (id: string, patch: { chapterId?: string | null; body?: string }) =>
    request(schema.shareQuestion, "PATCH", `/api/share-questions/${id}`, patch),
  deleteShareQuestion: (id: string) => request(schema.ok, "DELETE", `/api/share-questions/${id}`),
  // The key goes in the body: it tells readers apart, and addresses are logged. `answer` is the words
  // on screen: a 409 (`changed`) means the reader has sent others since.
  resolveShareAnswer: (questionId: string, key: string, answer: string, resolved: boolean) =>
    request(schema.ok, "PATCH", `/api/share-questions/${questionId}/answers`, { key, answer, resolved }),
  deleteShareAnswer: (questionId: string, key: string, answer: string) =>
    request(schema.ok, "DELETE", `/api/share-questions/${questionId}/answers`, { key, answer }),
  getSharedProject: (token: string) =>
    request(schema.sharedProject, "GET", `/api/share/${encodeURIComponent(token)}`),
  getSharedChapter: (token: string, chapterId: string) =>
    request(
      schema.sharedChapter,
      "GET",
      `/api/share/${encodeURIComponent(token)}/chapters/${encodeURIComponent(chapterId)}`,
    ),
  /** `question` is the question as this page showed it. Never send a reading-progress key with an answer. */
  putReaderAnswer: (token: string, questionId: string, input: { key: string; question: string; displayName: string; body: string }) =>
    request(schema.ok, "PUT", `/api/share/${encodeURIComponent(token)}/questions/${encodeURIComponent(questionId)}/answer`, input),
  postShareComment: (token: string, chapterId: string, displayName: string, comment: string) =>
    request(schema.ok, "POST", `/api/share/${encodeURIComponent(token)}/comments`, {
      chapterId,
      displayName,
      body: comment,
    }),
  postReaderProgress: (token: string, input: { readerKey: string; chapterId: string; furthest: number }, keepalive = false) =>
    requestVoid("POST", `/api/share/${encodeURIComponent(token)}/progress`, input, { keepalive }),
  postReaderStop: (token: string, input: { readerKey: string; chapterId: string; offset: number; note?: string }) =>
    requestVoid("POST", `/api/share/${encodeURIComponent(token)}/stop`, input),
  postPassageComment: (token: string, input: TextAnchor & { chapterId: string; displayName: string; body: string }) =>
    request(schema.ok, "POST", `/api/share/${encodeURIComponent(token)}/passages`, input),
};

export const attachmentUrl = (id: string) => `/api/attachments/${encodeURIComponent(id)}`;
export const attachmentThumbUrl = (id: string) => `${attachmentUrl(id)}/thumb`;

export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "You're signed out. Reload the page to sign in again.";
    if (e.status === 503) return e.message;
    return e.message;
  }
  return "Can't reach Lantern. Check your connection and try again.";
}

/**
 * Run a whole-book check, calling onEvent for each line the server streams
 * back. Refusals before the check starts (limits, too long, not set up) throw
 * an ApiError like any other request.
 */
export async function streamBookCheck(
  projectId: string,
  overrides: Record<string, string>,
  onEvent: (e: BookCheckEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/projects/${projectId}/check-book`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ overrides }),
    signal,
  });
  if (!res.ok || !res.body) throw await errorFrom(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  // Each line is checked before onEvent sees it. A bad line ends the check
  // with an ApiError and stops reading the rest of the reply.
  const deliver = async (line: string) => {
    let event: BookCheckEvent;
    try {
      event = parse(res.status, line, schema.bookCheckEvent);
    } catch (e) {
      await reader.cancel().catch(() => {});
      throw e;
    }
    onEvent(event);
  };
  let buffered = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffered += value;
    let nl: number;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, nl).trim();
      buffered = buffered.slice(nl + 1);
      if (line) await deliver(line);
    }
    if (done) break;
  }
  // The server ends every line with a newline, so anything left was cut off.
  if (buffered.trim()) await deliver(buffered.trim());
}
