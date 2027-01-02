// Worker entry point: route registration, authorization and error handling.
// Handlers live in ./handlers, one module per feature area.
import { AiError } from "./ai";
import { getPublication, savePublication } from "./handlers/publication";
import { getStyleSheet, saveStyleSheet } from "./handlers/styleSheet";
import { accessIdentity } from "./auth";
import { runScheduledBackup } from "./backups";
import { cleanupMcpOperations } from "./mcp/operations";
import { OFFSITE_CRON, runScheduledOffsitePush } from "./offsite";
import { backupStatus, fetchOffsiteNightFiles, getBackup, offsiteNights, restoreBackupFiles } from "./handlers/backups";
import { downloadEverything } from "./handlers/download";
import { ChangelogError } from "./changelog";
import {
  attachmentUsage,
  deleteAttachment,
  getAttachment,
  getAttachmentThumb,
  listAttachments,
  reorderAttachments,
  sweepAttachmentObjects,
  updateAttachment,
  uploadAttachment,
} from "./handlers/attachments";
import type { Env } from "./env";
import { HttpError, json, type Handler, type Params } from "./http";
import {
  checkBook,
  checkChapterHandler,
  draftBibleEntryHandler,
  getAiStatus,
  lastBookCheck,
  testAi,
} from "./handlers/claude";
import { createAct, deleteAct, reorderChapters, updateAct } from "./handlers/acts";
import { createEntry, deleteEntry, listBible, updateEntry } from "./handlers/bible";
import { createCapture } from "./handlers/captures";
import { createCut, deleteCut, listCuts, updateCut } from "./handlers/cuts";
import { deleteNextNote, saveNextNote } from "./handlers/nextNote";
import {
  createRelationship, createSeriesRelationship, deleteRelationship, deleteSeriesRelationship, listRelationships, listSeriesRelationships,
  updateRelationship, updateSeriesRelationship,
} from "./handlers/relationships";
import {
  answerQuestion, copyQuestions, createQuestion, deleteAnswer, deleteQuestion, listQuestions, resolveAnswer, updateQuestion,
} from "./handlers/readerQuestions";
import { searchPlan } from "./handlers/planSearch";
import { createPayoff, deletePayoff, listPayoffs, updatePayoff } from "./handlers/payoffs";
import { createThread, deleteThread, listThreads, reorderThreads, updateThread } from "./handlers/threads";
import { createTask, deleteTask, listTasks, updateTask } from "./handlers/tasks";
import { createLetter, deleteLetter, getLetter, getLetterSnapshot, listLetterHistory, listLetters, saveLetterText, updateLetter } from "./handlers/letters";
import { addReply, createSubmission, deleteReply, deleteSubmission, listSubmissions, submissionsDue, updateSubmission } from "./handlers/submissions";
import { copyRecipients, createRecipient, deleteRecipient, listRecipients, reorderRecipients, updateRecipient } from "./handlers/recipients";
import { getBookLength } from "./handlers/bookLength";
import { getStructure } from "./handlers/structure";
import { listClaudeChanges } from "./handlers/claudeChanges";
import { acceptClaudeDraft, discardClaudeDraft, getClaudeDraft } from "./handlers/claudeDrafts";
import {
  createChapter,
  deleteChapter,
  getChapter,
  getChapterVersion,
  listDeletedChapters,
  restoreChapter,
  saveChapter,
  updateChapter,
} from "./handlers/chapters";
import { getChangelog } from "./handlers/changelog";
import { addLensWord, getLensWords, removeLensWord } from "./handlers/lensWords";
import { addProseIgnored, getProseIgnored, removeProseIgnored } from "./handlers/proseIgnored";
import { deleteSpelling, getSpellings, putSpelling } from "./handlers/spellings";
import { addGrammarEntries, getGrammarLists } from "./handlers/grammar";
import { getSnapshot, listHistory } from "./handlers/history";
import { cleanupIncompleteMilestones, createMilestone, deleteMilestone, getMilestoneChapter, listMilestoneChapters, listMilestones, updateMilestone } from "./handlers/milestones";
import { createNote, deleteNote, listNotes, updateNote } from "./handlers/notes";
import {
  createProject,
  deleteProject,
  getProject,
  listDeletedProjects,
  listProjects,
  restoreProject,
  setDialect,
  setTarget,
  updateProject,
} from "./handlers/projects";
import { createSeriesEntry, deleteSeriesEntry, listSeriesEntries, novelSeriesGuide, updateSeriesEntry } from "./handlers/seriesGuide";
import { searchSeries, seriesTimeline } from "./handlers/seriesViews";
import { seriesEntryMentions } from "./handlers/seriesMentions";
import { createSeries, deleteSeries, listSeries, renameSeries, reorderSeries, reorderSeriesBooks, setProjectSeries } from "./handlers/series";
import { importManuscript } from "./handlers/imports";
import { restoreNovel } from "./handlers/restore";
import { getChapterStops, getShareProgress, recordProgress, recordStop } from "./handlers/readingProgress";
import { splitChapter } from "./handlers/splitChapter";
import { joinChapters } from "./handlers/joinChapters";
import { arrangeScenes, chapterSceneLabels, createProjectScene, createScene, deleteScene, listScenes, moveScene, reorderScenes, updateScene } from "./handlers/scenes";
import {
  createPassageComment,
  createShare,
  createShareComment,
  deleteShareComment,
  getSharedChapter,
  getSharedProject,
  listRevokedShares,
  listShares,
  listShareComments,
  resolveShareComment,
  revokeShare,
  updateShare,
} from "./handlers/sharing";
import { getProjectAnalytics, getStats, setGoal, setStreakRevision } from "./handlers/stats";
import { getRevisionPass, lastChapterCheck, updateRevisionFinding } from "./handlers/revisionPass";
import { deleteRound, listRounds, startRound, tickRoundChapter, updateRound } from "./handlers/revisionRounds";
import { clearLock, getLock, lockActive, lockNow, requireUnlocked, setLock, unlockLock } from "./handlers/lock";
import { handleOAuth, isOAuthPath } from "./mcp/oauth";

export type { Env } from "./env";

// ---------- router ----------

// Everything else behind Access is refused while this device is locked.
const openWhileLocked = new Set(["GET /api/lock", "POST /api/lock/unlock", "POST /api/lock/lock"]);

// The backup restore script signs in with an Access service token, which can never hold an
// unlocked session. It may reach these backup routes, and only these, while Lantern is locked;
// a browser can't, and the token gets no session. See docs/design/restore-while-locked.md.
const restoreWhileLocked = new Set<Handler>([backupStatus, getBackup, restoreBackupFiles, offsiteNights, fetchOffsiteNightFiles]);

const routes: Array<[string, string, Handler]> = [
  ["GET", "/api/lock", getLock],
  ["PUT", "/api/lock", setLock],
  ["DELETE", "/api/lock", clearLock],
  ["POST", "/api/lock/unlock", unlockLock],
  ["POST", "/api/lock/lock", lockNow],
  ["POST", "/api/lock/active", lockActive],
  ["GET", "/api/projects", listProjects],
  ["GET", "/api/projects/:id/publication", getPublication],
  ["PUT", "/api/projects/:id/publication", savePublication],
  ["GET", "/api/projects/:id/style-sheet", getStyleSheet],
  ["PUT", "/api/projects/:id/style-sheet", saveStyleSheet],
  ["GET", "/api/changelog", getChangelog],
  ["GET", "/api/projects/:id/milestones", listMilestones],
  ["GET", "/api/projects/:id/attachments", listAttachments],
  ["POST", "/api/projects/:id/attachments", uploadAttachment],
  ["GET", "/api/attachments/usage", attachmentUsage],
  ["GET", "/api/attachments/:id/thumb", getAttachmentThumb],
  ["GET", "/api/attachments/:id", getAttachment],
  ["PATCH", "/api/attachments/:id", updateAttachment],
  ["PUT", "/api/attachments/order", reorderAttachments],
  ["DELETE", "/api/attachments/:id", deleteAttachment],
  ["POST", "/api/projects/:id/milestones", createMilestone],
  ["GET", "/api/milestones/:id/chapters", listMilestoneChapters],
  ["GET", "/api/milestones/:id/chapters/:chapterId", getMilestoneChapter],
  ["PATCH", "/api/milestones/:id", updateMilestone],
  ["DELETE", "/api/milestones/:id", deleteMilestone],
  ["GET", "/api/stats", getStats],
  ["GET", "/api/projects/:id/analytics", getProjectAnalytics],
  ["GET", "/api/projects/:id/revision-pass", getRevisionPass],
  ["PATCH", "/api/projects/:id/revision-pass/:checkId", updateRevisionFinding],
  ["GET", "/api/projects/:id/rounds", listRounds],
  ["POST", "/api/projects/:id/rounds", startRound],
  ["PATCH", "/api/rounds/:id", updateRound],
  ["PUT", "/api/rounds/:id/chapters/:chapterId", tickRoundChapter],
  ["DELETE", "/api/rounds/:id", deleteRound],
  ["GET", "/api/ai/status", getAiStatus],
  ["POST", "/api/ai/test", testAi],
  ["POST", "/api/chapters/:id/check", checkChapterHandler],
  ["GET", "/api/chapters/:id/check", lastChapterCheck],
  ["POST", "/api/chapters/:id/draft-entry", draftBibleEntryHandler],
  ["POST", "/api/projects/:id/check-book", checkBook],
  ["GET", "/api/projects/:id/check-book", lastBookCheck],
  ["GET", "/api/projects/:id/bible", listBible],
  ["GET", "/api/projects/:id/structure", getStructure],
  ["GET", "/api/projects/:id/length", getBookLength],
  ["GET", "/api/projects/:id/claude-changes", listClaudeChanges],
  ["GET", "/api/projects/:id/scenes", listScenes],
  ["POST", "/api/projects/:id/scenes", createProjectScene],
  ["PUT", "/api/projects/:id/scenes/order", reorderScenes],
  ["POST", "/api/chapters/:id/scenes", createScene],
  ["GET", "/api/chapters/:id/scene-labels", chapterSceneLabels],
  ["PUT", "/api/chapters/:id/scenes/arrangement", arrangeScenes],
  ["PATCH", "/api/scenes/:id", updateScene],
  ["POST", "/api/scenes/:id/move", moveScene],
  ["DELETE", "/api/scenes/:id", deleteScene],
  ["POST", "/api/projects/:id/bible", createEntry],
  ["PATCH", "/api/bible/:id", updateEntry],
  ["DELETE", "/api/bible/:id", deleteEntry],
  ["GET", "/api/projects/:id/relationships", listRelationships],
  ["POST", "/api/projects/:id/relationships", createRelationship],
  ["PATCH", "/api/relationships/:id", updateRelationship],
  ["DELETE", "/api/relationships/:id", deleteRelationship],
  ["POST", "/api/projects/:id/captures", createCapture],
  ["GET", "/api/projects/:id/cuts", listCuts],
  ["POST", "/api/projects/:id/cuts", createCut],
  ["PATCH", "/api/cuts/:id", updateCut],
  ["DELETE", "/api/cuts/:id", deleteCut],
  ["PUT", "/api/projects/:id/next-note", saveNextNote],
  ["DELETE", "/api/projects/:id/next-note", deleteNextNote],
  ["GET", "/api/projects/:id/search", searchPlan],
  ["GET", "/api/projects/:id/threads", listThreads],
  ["POST", "/api/projects/:id/threads", createThread],
  ["PUT", "/api/projects/:id/threads/order", reorderThreads],
  ["PATCH", "/api/threads/:id", updateThread],
  ["DELETE", "/api/threads/:id", deleteThread],
  ["GET", "/api/projects/:id/payoffs", listPayoffs],
  ["POST", "/api/projects/:id/payoffs", createPayoff],
  ["PATCH", "/api/payoffs/:id", updatePayoff],
  ["DELETE", "/api/payoffs/:id", deletePayoff],
  ["GET", "/api/projects/:id/tasks", listTasks],
  ["POST", "/api/projects/:id/tasks", createTask],
  ["PATCH", "/api/tasks/:id", updateTask],
  ["DELETE", "/api/tasks/:id", deleteTask],
  ["GET", "/api/projects/:id/recipients", listRecipients],
  ["POST", "/api/projects/:id/recipients", createRecipient],
  ["PUT", "/api/projects/:id/recipients/order", reorderRecipients],
  ["POST", "/api/projects/:id/recipients/copy", copyRecipients],
  ["PATCH", "/api/recipients/:id", updateRecipient],
  ["DELETE", "/api/recipients/:id", deleteRecipient],
  ["GET", "/api/projects/:id/submissions", listSubmissions],
  ["POST", "/api/projects/:id/submissions", createSubmission],
  ["GET", "/api/submissions/due", submissionsDue],
  ["GET", "/api/backups/status", backupStatus],
  ["GET", "/api/download", downloadEverything],
  // Before /api/backups/:id, which would otherwise take "offsite" as a backup id.
  ["GET", "/api/backups/offsite", offsiteNights],
  ["POST", "/api/backups/offsite/:id/fetch", fetchOffsiteNightFiles],
  ["GET", "/api/backups/:id", getBackup],
  ["POST", "/api/backups/:id/restore-files", restoreBackupFiles],
  ["PATCH", "/api/submissions/:id", updateSubmission],
  ["DELETE", "/api/submissions/:id", deleteSubmission],
  ["POST", "/api/submissions/:id/replies", addReply],
  ["DELETE", "/api/replies/:id", deleteReply],
  ["GET", "/api/projects/:id/letters", listLetters],
  ["POST", "/api/projects/:id/letters", createLetter],
  ["GET", "/api/letters/:id/history/:snapshotId", getLetterSnapshot],
  ["GET", "/api/letters/:id/history", listLetterHistory],
  ["PUT", "/api/letters/:id/text", saveLetterText],
  ["GET", "/api/letters/:id", getLetter],
  ["PATCH", "/api/letters/:id", updateLetter],
  ["DELETE", "/api/letters/:id", deleteLetter],
  ["PUT", "/api/goal", setGoal],
  ["PUT", "/api/streak-revision", setStreakRevision],
  ["PUT", "/api/projects/:id/target", setTarget],
  ["PUT", "/api/projects/:id/dialect", setDialect],
  ["GET", "/api/projects/:id/grammar", getGrammarLists],
  ["POST", "/api/projects/:id/grammar", addGrammarEntries],
  ["GET", "/api/projects/:id/prose-ignored", getProseIgnored],
  ["POST", "/api/projects/:id/prose-ignored", addProseIgnored],
  ["DELETE", "/api/projects/:id/prose-ignored", removeProseIgnored],
  ["GET", "/api/lens-words", getLensWords],
  ["POST", "/api/lens-words", addLensWord],
  ["DELETE", "/api/lens-words", removeLensWord],
  ["GET", "/api/projects/:id/spellings", getSpellings],
  ["PUT", "/api/projects/:id/spellings", putSpelling],
  ["DELETE", "/api/projects/:id/spellings", deleteSpelling],
  ["GET", "/api/series", listSeries],
  ["POST", "/api/series", createSeries],
  ["PUT", "/api/series/order", reorderSeries],
  ["PATCH", "/api/series/:id", renameSeries],
  ["DELETE", "/api/series/:id", deleteSeries],
  ["PUT", "/api/series/:id/books", reorderSeriesBooks],
  ["PUT", "/api/projects/:id/series", setProjectSeries],
  ["GET", "/api/series/:id/entries", listSeriesEntries],
  ["POST", "/api/series/:id/entries", createSeriesEntry],
  ["PATCH", "/api/series-entries/:id", updateSeriesEntry],
  ["DELETE", "/api/series-entries/:id", deleteSeriesEntry],
  ["GET", "/api/series-entries/:id/mentions", seriesEntryMentions],
  ["GET", "/api/series/:id/relationships", listSeriesRelationships],
  ["POST", "/api/series/:id/relationships", createSeriesRelationship],
  ["PATCH", "/api/series-relationships/:id", updateSeriesRelationship],
  ["DELETE", "/api/series-relationships/:id", deleteSeriesRelationship],
  ["GET", "/api/projects/:id/series-guide", novelSeriesGuide],
  ["GET", "/api/series/:id/search", searchSeries],
  ["GET", "/api/series/:id/timeline", seriesTimeline],
  ["GET", "/api/trash/projects", listDeletedProjects],
  ["POST", "/api/projects/:id/restore", restoreProject],
  ["GET", "/api/projects/:id/trash", listDeletedChapters],
  ["POST", "/api/chapters/:id/restore", restoreChapter],
  ["POST", "/api/projects", createProject],
  ["POST", "/api/imports", importManuscript],
  ["POST", "/api/restores", restoreNovel],
  ["GET", "/api/projects/:id", getProject],
  ["PATCH", "/api/projects/:id", updateProject],
  ["DELETE", "/api/projects/:id", deleteProject],
  ["POST", "/api/projects/:id/chapters", createChapter],
  ["PUT", "/api/projects/:id/order", reorderChapters],
  ["POST", "/api/projects/:id/acts", createAct],
  ["PATCH", "/api/acts/:id", updateAct],
  ["DELETE", "/api/acts/:id", deleteAct],
  ["GET", "/api/chapters/:id", getChapter],
  ["GET", "/api/chapters/:id/version", getChapterVersion],
  ["POST", "/api/chapters/:id/split", splitChapter],
  ["POST", "/api/chapters/:id/join", joinChapters],
  ["PUT", "/api/chapters/:id", saveChapter],
  ["PATCH", "/api/chapters/:id", updateChapter],
  ["DELETE", "/api/chapters/:id", deleteChapter],
  ["GET", "/api/chapters/:id/claude-draft", getClaudeDraft],
  ["POST", "/api/chapters/:id/claude-draft/accept", acceptClaudeDraft],
  ["DELETE", "/api/chapters/:id/claude-draft", discardClaudeDraft],
  ["GET", "/api/chapters/:id/history", listHistory],
  ["GET", "/api/chapters/:id/history/:snapshotId", getSnapshot],
  ["GET", "/api/chapters/:id/notes", listNotes],
  ["POST", "/api/chapters/:id/notes", createNote],
  ["PATCH", "/api/notes/:id", updateNote],
  ["DELETE", "/api/notes/:id", deleteNote],
  ["GET", "/api/projects/:id/shares", listShares],
  ["GET", "/api/projects/:id/shares/revoked", listRevokedShares],
  ["POST", "/api/projects/:id/shares", createShare],
  ["PATCH", "/api/shares/:id", updateShare],
  ["DELETE", "/api/shares/:id", revokeShare],
  ["GET", "/api/projects/:id/feedback", listShareComments],
  ["GET", "/api/shares/:id/progress", getShareProgress],
  ["GET", "/api/chapters/:id/stops", getChapterStops],
  ["GET", "/api/shares/:id/questions", listQuestions],
  ["POST", "/api/shares/:id/questions", createQuestion],
  ["POST", "/api/shares/:id/questions/copy", copyQuestions],
  ["PATCH", "/api/share-questions/:id", updateQuestion],
  ["DELETE", "/api/share-questions/:id", deleteQuestion],
  ["PATCH", "/api/share-questions/:id/answers", resolveAnswer],
  ["DELETE", "/api/share-questions/:id/answers", deleteAnswer],
  ["PATCH", "/api/projects/:id/share/comments/:commentId", resolveShareComment],
  ["DELETE", "/api/projects/:id/share/comments/:commentId", deleteShareComment],
];

const publicRoutes: Array<[string, string, Handler]> = [
  ["GET", "/api/share/:token", getSharedProject],
  ["GET", "/api/share/:token/chapters/:chapterId", getSharedChapter],
  ["POST", "/api/share/:token/comments", createShareComment],
  ["POST", "/api/share/:token/progress", recordProgress],
  ["POST", "/api/share/:token/stop", recordStop],
  ["POST", "/api/share/:token/passages", createPassageComment],
  ["PUT", "/api/share/:token/questions/:id/answer", answerQuestion],
];

function compileRoutes(routesToCompile: Array<[string, string, Handler]>) {
  return routesToCompile.map(([method, path, handler]) => {
    const names: string[] = [];
    const pattern = path.replace(/:(\w+)/g, (_, n) => {
      names.push(n);
      return "([^/]+)";
    });
    return { method, re: new RegExp(`^${pattern}$`), names, handler };
  });
}

const compiled = compileRoutes(routes);
const compiledPublic = compileRoutes(publicRoutes);

function matchRoute(
  routesToMatch: ReturnType<typeof compileRoutes>,
  req: Request,
  pathname: string,
) {
  for (const route of routesToMatch) {
    if (route.method !== req.method) continue;
    const match = pathname.match(route.re);
    if (!match) continue;
    const params: Params = {};
    route.names.forEach((name, i) => (params[name] = decodeURIComponent(match[i + 1])));
    return { route, params };
  }
  return null;
}

// Built files under /assets/ are cached for a year (public/_headers). A file that isn't in
// this deploy — an old page asking for a chunk from before it, or a hash from a deploy that
// was rolled back — would otherwise get the app page instead, and the browser would keep that
// page under the file's name for a year. Say it's missing, and don't let it be kept.
async function serveAsset(req: Request, env: Env, pathname: string): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (!pathname.startsWith("/assets/") || !res.headers.get("content-type")?.startsWith("text/html")) return res;
  return new Response("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // The MCP connector: /mcp, /authorize and the OAuth endpoints.
    if (isOAuthPath(url.pathname) && ctx) return handleOAuth(req, env, ctx);
    if (!url.pathname.startsWith("/api/")) return serveAsset(req, env, url.pathname);

    try {
      const publicMatch = matchRoute(compiledPublic, req, url.pathname);
      if (publicMatch) return await publicMatch.route.handler(req, env, publicMatch.params);
      const identity = await accessIdentity(req, env);
      const match = matchRoute(compiled, req, url.pathname);
      if (match) {
        const restoring = identity.serviceToken && restoreWhileLocked.has(match.route.handler);
        if (!restoring && !openWhileLocked.has(`${req.method} ${url.pathname}`)) await requireUnlocked(req, env);
        return await match.route.handler(req, env, match.params, identity.email);
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      if (e instanceof AiError) return json({ error: e.message, code: e.code }, e.status);
      if (e instanceof ChangelogError) return json({ error: e.message }, 502);
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === OFFSITE_CRON) {
      ctx.waitUntil(runScheduledOffsitePush(env));
      return;
    }
    ctx.waitUntil(
      cleanupIncompleteMilestones(env).catch((e) => {
        console.error("scheduled milestone cleanup failed", e);
      }).then(() => cleanupMcpOperations(env).catch((e) => {
        console.error("scheduled connector receipt cleanup failed", e);
      })).then(() => sweepAttachmentObjects(env).catch((e) => {
        console.error("scheduled attachment cleanup failed", e);
      })).then(() => runScheduledBackup(env)).catch((e) => {
        console.error("scheduled backup failed", e);
        throw e;
      }),
    );
  },
} satisfies ExportedHandler<Env>;
