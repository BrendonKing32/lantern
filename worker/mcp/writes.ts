// Tools that change the novel. Registered only for connections the author
// allowed to edit (the lantern:write scope).
//
// Chapter text: MCP clients never change a chapter directly. Edits go into
// an AI draft of the chapter, kept beside it until the author accepts or
// discards it in the app. Every edit needs the version the client read (the
// chapter's, or the draft's once there is one), so nothing changes unseen.
// AI words don't count toward the author's daily words.
//
// Story guide, scenes, chapter details, chapter order and acts go through the app's own handlers,
// so they follow exactly the same rules as edits made in the app.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_BORN_CHARS } from "../../shared/ages";
import { makeAnchor } from "../../shared/anchors";
import { countWords } from "../../shared/wordcount";
import type { Act, BibleEntry, ChapterMeta, DraftOp, MarginNote, Outline, SceneMeta } from "../../shared/types";
import { BIBLE_KINDS } from "../../shared/types";
import { replayDraft } from "../../shared/draftReplay";
import { linkKey } from "../../shared/wikilinks";
import { assertChapterUnlocked, chapterKey, chapterTextVersion, claudeDraftBaseKey, claudeDraftVersionKey, getChapterRow, insertChapter, MARKDOWN, MAX_CHAPTER_BYTES, readChapter, reconcileChapter, requireProject } from "../db";
import type { Env } from "../env";
import { createAct, getOutline, reorderChapters, updateAct } from "../handlers/acts";
import { insertEntry, updateEntry } from "../handlers/bible";
import { seriesGuideOf, seriesOfEntry } from "../handlers/seriesGuide";
import { logClaudeChange } from "../handlers/claudeChanges";
import { updateChapter } from "../handlers/chapters";
import { commitDraftVersion, draftRow, readClaudeDraft } from "../handlers/claudeDrafts";
import { captureNoteChapter, createChapterNote, updateNote } from "../handlers/notes";
import { arrangeScenes, createSceneCard, moveScene, sceneListing, updateScene } from "../handlers/scenes";
import { insertTask, updateTask } from "../handlers/tasks";
import { threadsOf } from "../handlers/threads";
import { cleanTitle, HttpError, newId, now, type Handler, type Params } from "../http";
import { BORN, bornOf } from "./born";
import { once, operationFor, receiptStatement } from "./operations";
import { DATA_OUTPUT_SCHEMA, dataResult, registerConnectorTool } from "./telemetry";
import { cardThreads, shownScene } from "./threads";

const EDITS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const data = dataResult;

/** Run one of the app's handlers with a JSON body, as if the app had called it. */
async function viaApp<T>(handler: Handler, params: Params, method: string, payload: unknown, env: Env): Promise<T> {
  const req = new Request("https://lantern.internal/", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const res = await handler(req, env, params);
  return (await res.json()) as T;
}

// ---------- chapter text ----------

export class EditError extends Error {}

async function assertEditable(env: Env, chapterId: string): Promise<void> {
  try {
    await assertChapterUnlocked(env, chapterId);
  } catch (e) {
    if (e instanceof HttpError && e.status === 423) {
      const seconds = (e.extra as { retryAfter: number }).retryAfter;
      throw new EditError(`A scene is being moved in this chapter. Try again in ${seconds} seconds.`);
    }
    throw e;
  }
}

// Curly quotes, dashes and non-breaking spaces, mapped one-for-one so that
// positions in the normalized text match the original.
const LOOSE: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'",
  "“": '"', "”": '"', "„": '"', "‟": '"',
  "–": "-", "—": "-", "‒": "-", "―": "-", "−": "-",
  " ": " ", " ": " ", " ": " ",
};
const loosen = (s: string) => s.replace(/[‘-‟‒-―−   ]/g, (c) => LOOSE[c] ?? c);

function occurrences(hay: string, needle: string): number[] {
  const at: number[] = [];
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) at.push(i);
  return at;
}

/**
 * Apply exact replacements in order. Each old_text must appear exactly once in
 * the text as it stands when that edit is applied. All or nothing.
 */
export function applyEdits(
  content: string,
  edits: { old_text: string; new_text: string }[],
  what: "chapter" | "draft" = "chapter",
): string {
  let out = content;
  edits.forEach((edit, i) => {
    const which = edits.length > 1 ? `Edit ${i + 1}: ` : "";
    if (!edit.old_text) throw new EditError(`${which}old_text is empty. To add text at the end, use append_to_chapter.`);
    const found = occurrences(out, edit.old_text);
    if (found.length === 1) {
      out = out.slice(0, found[0]) + edit.new_text + out.slice(found[0] + edit.old_text.length);
      return;
    }
    if (found.length > 1) {
      throw new EditError(
        `${which}old_text appears ${found.length} times in the ${what}. Include more of the surrounding text so it matches exactly once.`,
      );
    }
    const near = occurrences(loosen(out), loosen(edit.old_text));
    if (near.length === 1) {
      const actual = out.slice(near[0], near[0] + edit.old_text.length);
      throw new EditError(
        `${which}old_text wasn't found exactly; the ${what} has it with different quotes or dashes:\n${actual}\nCopy that text exactly and try again.`,
      );
    }
    const reread = what === "draft" ? "Read the draft again with read_draft" : "Read the chapter again";
    throw new EditError(`${which}old_text wasn't found in the ${what}. ${reread} and copy the passage exactly.`);
  });
  return out;
}

/**
 * Change the AI draft of a chapter, starting one from the chapter's text if
 * there isn't one. The chapter itself is left alone. With a draft, baseVersion
 * is the draft's version; without one, the chapter's.
 */
export async function draftAsClaude(
  env: Env,
  chapterId: string,
  baseVersion: number,
  change: (current: string, what: "chapter" | "draft") => string,
  ops: DraftOp[],
) {
  await assertEditable(env, chapterId);
  const { row, text: chapterText } = await readChapter(env, await getChapterRow(env, chapterId));
  await assertEditable(env, chapterId);
  // The draft's row and text are read as one version: never a version with another version's text.
  const draft = await readClaudeDraft(env, row.project_id, row.id).catch((e) => {
    if (e instanceof HttpError && e.status === 404) {
      throw new EditError("The text of this chapter's draft is missing, so nothing was changed. Ask the author to discard the draft in Lantern.");
    }
    throw e;
  });
  if (draft && draft.version !== baseVersion) throw draftConflict(draft.version);
  if (!draft && row.version !== baseVersion) throw conflict(row.version);
  const current = draft ? draft.content : chapterText;
  if (!draft) {
    const latest = await reconcileChapter(env, await getChapterRow(env, chapterId));
    await assertEditable(env, chapterId);
    if (latest.version !== row.version) throw conflict(latest.version);
  }
  const content = change(current, draft ? "draft" : "chapter");
  if (content === current) throw new EditError("Those edits don't change the text, so nothing was saved.");
  if (new TextEncoder().encode(content).length > MAX_CHAPTER_BYTES) {
    throw new EditError("That would make the draft larger than 5 MB, so nothing was changed.");
  }
  const words = countWords(content);
  const ts = now();

  // Store this version's text under a key of its own first. The row that names
  // it is committed only once the text is complete, with a version check, so
  // concurrent edits can't overwrite one another and a failed write leaves the
  // previous version, its text and its operations exactly as they were.
  const textKey = claudeDraftVersionKey(row.project_id, row.id, newId());
  const baseTextKey = draft ? null : claudeDraftBaseKey(row.project_id, row.id, newId());
  let committed = false;
  try {
    if (baseTextKey) await env.BUCKET.put(baseTextKey, chapterText, MARKDOWN);
    await env.BUCKET.put(textKey, content, MARKDOWN);
    committed = await commitDraftVersion(env, row, draft, { textKey, baseTextKey, words, ops, ts });
  } finally {
    if (!committed) {
      try {
        await env.BUCKET.delete(textKey);
        if (baseTextKey) await env.BUCKET.delete(baseTextKey);
      } catch (e) {
        console.error("couldn't remove the text of an AI draft write that didn't commit", e);
      }
    }
  }
  if (!committed) throw draftConflict((await draftRow(env, row.id))?.version ?? (draft ? draft.version + 1 : 1));
  return {
    draft_version: draft ? baseVersion + 1 : 1, started: !draft, word_count: words,
    previous_word_count: countWords(current), title: row.title, project_id: row.project_id, chapter_id: row.id,
  };
}

const conflict = (current: number) =>
  new EditError(
    `The chapter has changed since you read it (it's now version ${current}). Nothing was changed. ` +
      "Read it again with read_chapter and redo the edit against the new text.",
  );

const draftConflict = (current: number) =>
  new EditError(
    `This chapter has an AI draft waiting for the author (draft version ${current}), and edits go into ` +
      `that draft. Nothing was changed. Read it with read_draft and redo the edit against its text, with base_version ${current}.`,
  );

const signed = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toLocaleString("en-US")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = (parts: string[]) => {
  const s = parts.join(", ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function saved(r: Awaited<ReturnType<typeof draftAsClaude>>) {
  const diff = r.word_count - r.previous_word_count;
  return text(
    `${r.started ? "Started" : "Updated"} the AI draft of “${r.title}”: draft version ${r.draft_version} ` +
      `(${r.word_count.toLocaleString("en-US")} words, ${diff >= 0 ? "+" : ""}${diff.toLocaleString("en-US")}). ` +
      "The chapter itself is unchanged until the author accepts the draft in Lantern; tell them it's waiting. " +
      `Use base_version ${r.draft_version} for any further edit to this chapter.`,
  );
}

/** Tool errors clients should read and act on, rather than a generic failure. */
async function guarded<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof EditError || e instanceof HttpError) {
      return { content: [{ type: "text" as const, text: e.message }], isError: true };
    }
    throw e;
  }
}

const baseVersion = z
  .number()
  .int()
  .min(0)
  .describe("The chapter's version from read_chapter or, once an AI draft exists, the draft version from read_draft or your last edit");

/** The optional operation_id of create_scene, add_margin_note, create_task and create_story_entry. */
const operationId = (what: string) => z.string().uuid().optional().describe(
  `A new UUID for this call. Send one, and reuse it only to retry this same call after a lost response: ` +
    `the retry then returns the first result instead of adding a second ${what}. Never reuse it for a different call.`,
);

/** The novel a chapter belongs to, even if it has since been deleted, so a retry still finds its receipt. */
async function chapterProject(env: Env, chapterId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT project_id FROM chapters WHERE id = ?").bind(chapterId).first<{ project_id: string }>();
  return row?.project_id ?? null;
}

async function createChapterWithOperation(
  env: Env,
  input: { novel_id: string; operation_id: string; title: string; synopsis?: string; opening?: string },
) {
  const { novel_id, operation_id, title, synopsis, opening } = input;
  if (opening && new TextEncoder().encode(opening).length > MAX_CHAPTER_BYTES) {
    throw new EditError("That opening text is larger than 5 MB, so no chapter was created.");
  }
  await requireProject(env, novel_id);
  const inputJson = JSON.stringify({ title, synopsis: synopsis ?? null, text: opening ?? null });
  const inputHash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inputJson))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const leaseUntil = new Date(Date.now() + 60_000).toISOString();
  const readOperation = () => env.DB.prepare(
    `SELECT input_hash, chapter_id, status, result_json, lease_until
       FROM mcp_chapter_creations WHERE project_id = ? AND operation_id = ?`,
  ).bind(novel_id, operation_id).first<{
    input_hash: string;
    chapter_id: string;
    status: "pending" | "complete";
    result_json: string | null;
    lease_until: string;
  }>();
  let operation = await readOperation();
  let chapterId: string;
  if (operation) {
    if (operation.input_hash !== inputHash) {
      throw new EditError("That operation_id was already used with different chapter details. Use a new ID.");
    }
    if (operation.status === "complete") return JSON.parse(operation.result_json!);
    if (operation.lease_until > now()) {
      throw new EditError("Chapter creation is still in progress. Retry with the same operation_id in up to a minute.");
    }
    const claimed = await env.DB.prepare(
      `UPDATE mcp_chapter_creations SET lease_until = ?, updated_at = ?
        WHERE project_id = ? AND operation_id = ? AND status = 'pending' AND lease_until <= ?`,
    ).bind(leaseUntil, now(), novel_id, operation_id, now()).run();
    if (!claimed.meta.changes) {
      throw new EditError("Chapter creation is still in progress. Retry with the same operation_id in up to a minute.");
    }
    chapterId = operation.chapter_id;
  } else {
    try {
      const chapter = await insertChapter(env, novel_id, cleanTitle(title, "Untitled chapter"), {
        id: operation_id,
        inputHash,
        leaseUntil,
      });
      chapterId = chapter.id;
    } catch (error) {
      operation = await readOperation();
      if (!operation) throw error;
      if (operation.input_hash !== inputHash) {
        throw new EditError("That operation_id was already used with different chapter details. Use a new ID.");
      }
      if (operation.status === "complete") return JSON.parse(operation.result_json!);
      throw new EditError("Chapter creation is still in progress. Retry with the same operation_id in up to a minute.");
    }
  }

  try {
    let chapter = await getChapterRow(env, chapterId);
    if (synopsis !== undefined) {
      await viaApp(updateChapter, { id: chapter.id }, "PATCH", { synopsis }, env);
      chapter = await getChapterRow(env, chapter.id);
    }
    let draft: { draft_version: number; word_count: number } | null = null;
    if (opening?.trim()) {
      const expected = opening.endsWith("\n") ? opening : `${opening}\n`;
      const existing = await readClaudeDraft(env, chapter.project_id, chapter.id).catch(() => null);
      if (existing || await draftRow(env, chapter.id)) {
        if (!existing || existing.content !== expected) {
          throw new EditError("This operation's chapter already has a different AI draft. Review it in Lantern before retrying.");
        }
        draft = { draft_version: existing.version, word_count: existing.word_count };
      } else {
        const created = await draftAsClaude(env, chapter.id, chapter.version, () => expected,
          [{ kind: "set", text: expected }]);
        draft = { draft_version: created.draft_version, word_count: created.word_count };
      }
    }
    const result = {
      operation_id,
      chapter_id: chapter.id,
      title: chapter.title,
      position: chapter.position + 1,
      version: chapter.version,
      ...(draft ? {
        draft_version: draft.draft_version,
        draft_word_count: draft.word_count,
        note: "The opening text is in an AI draft of the new chapter, waiting for the author to accept it.",
      } : {}),
    };
    const completed = await env.DB.prepare(
      `UPDATE mcp_chapter_creations SET status = 'complete', result_json = ?, lease_until = '', updated_at = ?
        WHERE project_id = ? AND operation_id = ? AND chapter_id = ? AND status = 'pending'`,
    ).bind(JSON.stringify(result), now(), novel_id, operation_id, chapter.id).run();
    if (!completed.meta.changes) {
      const latest = await readOperation();
      if (latest?.status === "complete") return JSON.parse(latest.result_json!);
      throw new EditError("The operation lease expired before it could finish. Retry with the same operation_id.");
    }
    await logClaudeChange(env, {
      project_id: chapter.project_id, action: "create_chapter", target_kind: "chapter", target_id: chapter.id,
      chapter_id: chapter.id, summary: `Added the chapter “${chapter.title}”`,
      detail: listed([
        `chapter ${chapter.position + 1}`,
        ...(draft ? [`${plural(draft.word_count, "word")} drafted`] : []),
        ...(synopsis ? ["with a synopsis"] : []),
      ]),
    });
    return result;
  } catch (error) {
    await env.DB.prepare(
      `UPDATE mcp_chapter_creations SET lease_until = '', updated_at = ?
        WHERE project_id = ? AND operation_id = ? AND status = 'pending'`,
    ).bind(now(), novel_id, operation_id).run();
    throw error;
  }
}

export function registerWriteTools(server: McpServer, env: Env) {
  const taskFields = {
    notes: z.string().max(4000).optional(),
    due_date: z.string().nullable().optional().describe("Calendar date in YYYY-MM-DD, or null to clear"),
    priority: z.enum(["low", "normal", "high"]).optional(),
    chapter_id: z.string().nullable().optional().describe("Chapter in this novel, or null"),
    scene_id: z.string().nullable().optional().describe("Scene in this novel, or null; choose at most one chapter or scene"),
  };
  registerConnectorTool(server, "create_task", {
    title: "Add a project task",
    description: "Add a task to the novel's to-do list. This does not change manuscript text. " +
      "Send an operation_id so a retry doesn't add the task twice.",
    inputSchema: { novel_id: z.string(), operation_id: operationId("task"), title: z.string().min(1).max(200), ...taskFields },
    outputSchema: DATA_OUTPUT_SCHEMA, annotations: ADDS,
  }, async (args) => guarded(async () => {
    const { novel_id, operation_id: _o, ...fields } = args;
    const op = await operationFor("create_task", novel_id, args);
    const { result } = await once(env, op, () => insertTask(env, novel_id, fields,
      op ? (task) => receiptStatement(env, op, "project_tasks", task.id, task) : undefined));
    return data(result);
  }));
  registerConnectorTool(server, "update_task", {
    title: "Change a project task",
    description: "Edit, complete or reopen a task. When switching between chapter and scene, clear the old link with null.",
    inputSchema: { task_id: z.string(), title: z.string().min(1).max(200).optional(), ...taskFields, completed: z.boolean().optional() },
    outputSchema: DATA_OUTPUT_SCHEMA, annotations: EDITS,
  }, async ({ task_id, ...fields }) => guarded(async () => data(await viaApp(updateTask, { id: task_id }, "PATCH", fields, env))));
  registerConnectorTool(
    server,
    "add_margin_note",
    {
      title: "Add a margin note",
      description:
        "Add a private suggestion on a passage in the saved chapter. Copy a quote that appears exactly once in the " +
        "chapter as read_chapter gives it, not from a pending AI draft: text that is only in a draft can't be noted. " +
        "Send an operation_id so a retry doesn't add the note twice.",
      inputSchema: {
        chapter_id: z.string(),
        operation_id: operationId("note"),
        quote: z.string().min(1).max(2000),
        body: z.string().max(4000),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async (args) =>
      guarded(async () => {
        const { chapter_id, quote, body } = args;
        const owner = args.operation_id === undefined ? null : await chapterProject(env, chapter_id);
        const op = owner ? await operationFor("add_margin_note", owner, args) : null;
        const { result } = await once(env, op, async () => {
          const guard = await captureNoteChapter(env, chapter_id);
          const { chapter } = guard;
          const obj = await env.BUCKET.get(chapterKey(chapter.project_id, chapter.id));
          if (chapterTextVersion(obj, chapter.version) !== chapter.version) {
            throw new EditError("The chapter changed while adding the note. Read it again and try again.");
          }
          const content = obj ? await obj.text() : "";
          const found = occurrences(content, quote);
          if (found.length !== 1) {
            throw new EditError(found.length
              ? `The quote appears ${found.length} times in the chapter. Include more surrounding text so it matches exactly once.`
              : "The quote wasn't found in the chapter. Read it again and copy the passage exactly.");
          }
          const anchor = makeAnchor(content, found[0], found[0] + quote.length);
          const note = await createChapterNote(env, chapter_id, { ...anchor, body }, "claude", guard, undefined,
            op ? (expected) => receiptStatement(env, op, "margin_notes", expected.id, expected) : undefined);
          await logClaudeChange(env, {
            project_id: chapter.project_id, action: "add_margin_note", target_kind: "chapter", target_id: chapter.id,
            chapter_id: chapter.id, summary: `Added a margin note to “${chapter.title}”`, detail: "",
          });
          return note;
        });
        return data(result);
      }),
  );

  registerConnectorTool(
    server,
    "update_margin_note",
    {
      title: "Change an AI margin note",
      description:
        "Change the text of a margin note added through this connection, or resolve or reopen it. Only notes with " +
        "author \"claude\" in list_margin_notes can be changed; the writer's notes and readers' comments are refused. " +
        "This does not change manuscript text.",
      inputSchema: {
        note_id: z.string().describe("From list_margin_notes"),
        body: z.string().max(4000).optional().describe("New note text, up to 4,000 characters"),
        resolved: z.boolean().optional().describe("true resolves the note, false reopens it"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ note_id, body, resolved }) =>
      guarded(async () => {
        if (body === undefined && resolved === undefined) {
          throw new EditError("Give body, resolved or both.");
        }
        const existing = await env.DB.prepare(
          `SELECT n.author FROM margin_notes n
             JOIN chapters c ON c.id = n.chapter_id JOIN projects p ON p.id = n.project_id
            WHERE n.id = ? AND c.deleted_at IS NULL AND p.deleted_at IS NULL`,
        ).bind(note_id).first<{ author: string }>();
        if (!existing) throw new HttpError(404, "That note wasn't found. List the notes again with list_margin_notes.");
        if (existing.author !== "claude") {
          throw new EditError("Only notes Claude added can be changed through this connection. " +
            (existing.author === "reader" ? "This one is a reader's." : "This one is the writer's."));
        }
        const note = await viaApp<MarginNote>(updateNote, { id: note_id }, "PATCH", { body, resolved }, env);
        const chapter = await getChapterRow(env, note.chapter_id);
        const state = resolved === undefined ? "" : resolved ? "resolved" : "reopened";
        const verb = body === undefined ? state.charAt(0).toUpperCase() + state.slice(1) : state ? `Changed and ${state}` : "Changed";
        await logClaudeChange(env, {
          project_id: note.project_id, action: "update_margin_note", target_kind: "chapter", target_id: chapter.id,
          chapter_id: chapter.id, summary: `${verb} a margin note in “${chapter.title}”`, detail: "",
        });
        return data(note);
      }),
  );

  registerConnectorTool(
    server,
    "edit_chapter",
    {
      title: "Edit a chapter",
      description:
        "Replace exact passages in a chapter's text. The change goes into an AI draft of the chapter, which " +
        "the author accepts or discards in Lantern; the chapter itself doesn't change. The first edit starts the " +
        "draft from the chapter; later edits change the draft, so copy old_text from read_draft. Each old_text " +
        "must be copied exactly (same quotes, dashes and line breaks) and appear exactly once; new_text replaces " +
        "it (empty deletes it). Edits apply in order and all or none. Keep each old_text short but unique, and " +
        "change only what the author asked for.",
      inputSchema: {
        chapter_id: z.string(),
        base_version: baseVersion,
        edits: z
          .array(z.object({ old_text: z.string(), new_text: z.string() }))
          .min(1)
          .max(50),
      },
      annotations: EDITS,
    },
    async ({ chapter_id, base_version, edits }) =>
      guarded(async () => {
        const r = await draftAsClaude(env, chapter_id, base_version, (content, what) => applyEdits(content, edits, what),
          edits.map((edit) => ({ kind: "replace", ...edit })));
        await logClaudeChange(env, {
          project_id: r.project_id, action: "edit_chapter", target_kind: "chapter", target_id: r.chapter_id,
          chapter_id: r.chapter_id, summary: `Drafted edits to “${r.title}”`,
          detail: `${plural(edits.length, "passage")} · ${signed(r.word_count - r.previous_word_count)} words`,
        });
        return saved(r);
      }),
  );

  registerConnectorTool(
    server,
    "append_to_chapter",
    {
      title: "Add to the end of a chapter",
      description:
        "Add text to the end of a chapter, after a blank line. Start the text with *** on its own line to " +
        "begin a new scene. Like edit_chapter, it goes into an AI draft of the chapter for the author to accept.",
      inputSchema: { chapter_id: z.string(), base_version: baseVersion, text: z.string().min(1) },
      annotations: ADDS,
    },
    async ({ chapter_id, base_version, text: addition }) =>
      guarded(async () => {
        const ops: DraftOp[] = [{ kind: "append", text: addition }];
        const r = await draftAsClaude(env, chapter_id, base_version, (content) => replayDraft(content, ops).text, ops);
        await logClaudeChange(env, {
          project_id: r.project_id, action: "append_to_chapter", target_kind: "chapter", target_id: r.chapter_id,
          chapter_id: r.chapter_id, summary: `Drafted an addition to the end of “${r.title}”`,
          detail: `${signed(r.word_count - r.previous_word_count)} words`,
        });
        return saved(r);
      }),
  );

  registerConnectorTool(
    server,
    "create_chapter",
    {
      title: "Add a chapter",
      description:
        "Add a chapter at the end of a novel, optionally with its synopsis and opening text. The opening text " +
        "goes into an AI draft of the new chapter, for the author to accept.",
      inputSchema: {
        novel_id: z.string(),
        operation_id: z.string().uuid().describe("Stable unique ID for this creation; reuse it if the call needs to be retried"),
        title: z.string().min(1).max(200),
        synopsis: z.string().max(2000).optional(),
        text: z.string().max(5 * 1024 * 1024).optional(),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async ({ novel_id, operation_id, title, synopsis, text: opening }) =>
      guarded(async () => {
        return data(await createChapterWithOperation(env, {
          novel_id,
          operation_id,
          title,
          synopsis,
          opening,
        }));
      }),
  );

  registerConnectorTool(
    server,
    "update_chapter_details",
    {
      title: "Change chapter details",
      description: "Change a chapter's title, synopsis or revision status. Doesn't touch the chapter's text.",
      inputSchema: {
        chapter_id: z.string(),
        title: z.string().min(1).max(200).optional(),
        synopsis: z.string().max(2000).optional(),
        revision_status: z.enum(["drafting", "revising", "done"]).optional(),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ chapter_id, title, synopsis, revision_status }) =>
      guarded(async () => {
        if (title === undefined && synopsis === undefined && revision_status === undefined) throw new EditError("Give a title, synopsis or revision status.");
        const r = await viaApp<ChapterMeta>(updateChapter, { id: chapter_id }, "PATCH", { title, synopsis, revision_status }, env);
        await logClaudeChange(env, {
          project_id: r.project_id, action: "update_chapter_details", target_kind: "chapter", target_id: r.id,
          chapter_id: r.id, summary: `Changed the details of “${r.title}”`,
          detail: listed([...(title !== undefined ? ["title"] : []), ...(synopsis !== undefined ? ["synopsis"] : []), ...(revision_status !== undefined ? ["revision status"] : [])]),
        });
        return data({ chapter_id: r.id, title: r.title, synopsis: r.synopsis, revision_status: r.revision_status });
      }),
  );

  registerChapterOrderTools(server, env);

  registerConnectorTool(
    server,
    "create_story_entry",
    {
      title: "Add a story guide entry",
      description:
        "Add a character, place, thing or note to the novel's own story guide. Names and other names must not already " +
        "be used by another of the novel's entries. Chapters can then link to it with [[Name]]. It never goes into a " +
        "series' guide; a novel entry that shares a name with a series entry hides that series entry from this novel's links. " +
        "Send an operation_id so a retry returns the entry instead of failing on its own name.",
      inputSchema: {
        novel_id: z.string(),
        operation_id: operationId("entry"),
        kind: z.enum(BIBLE_KINDS as [string, ...string[]]),
        name: z.string().min(1).max(120),
        aliases: z.array(z.string()).max(30).optional().describe("Other names it goes by"),
        notes: z.string().optional().describe("Markdown notes"),
        born: z.string().max(MAX_BORN_CHARS).optional().describe(BORN),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async (args) =>
      guarded(async () => {
        const { novel_id, kind, name, aliases, notes, born } = args;
        const op = await operationFor("create_story_entry", novel_id, args);
        const { result } = await once(env, op, async () => {
          const { series, entries } = await seriesGuideOf(env, novel_id);
          const shown = (e: BibleEntry) => {
            const names = new Set([e.name, ...e.aliases].map(linkKey));
            const hidden = entries.filter((s) => [s.name, ...s.aliases].some((n) => names.has(linkKey(n))));
            return {
              id: e.id, kind: e.kind, name: e.name, aliases: e.aliases, ...bornOf(e),
              ...(hidden.length
                ? { hides_series_entries: hidden.map((s) => ({ id: s.id, name: s.name, series_title: series!.title })) }
                : {}),
            };
          };
          const e = await insertEntry(env, novel_id, { kind, name, aliases: aliases ?? [], body: notes ?? "", born },
            op ? (entry) => receiptStatement(env, op, "bible_entries", entry.id, shown(entry)) : undefined);
          await logClaudeChange(env, {
            project_id: e.project_id, action: "create_story_entry", target_kind: "entry", target_id: e.id,
            chapter_id: null, summary: `Added “${e.name}” to the story guide`,
            detail: listed([e.kind, ...(e.aliases.length ? [`also ${e.aliases.join(", ")}`] : []), ...(e.born ? [`born ${e.born}`] : [])]),
          });
          return shown(e);
        });
        return data(result);
      }),
  );

  registerConnectorTool(
    server,
    "update_story_entry",
    {
      title: "Change a story guide entry",
      description:
        "Change one of the novel's own story guide entries. Fields you leave out stay as they are. notes replaces the notes; " +
        "add_to_notes appends a paragraph to them instead. aliases replaces the whole list of other names. " +
        "Entries whose source is \"series\" are read-only here: the author edits them in the series' Story Guide.",
      inputSchema: {
        entry_id: z.string().describe("From get_story_guide or get_story_entry"),
        kind: z.enum(BIBLE_KINDS as [string, ...string[]]).optional(),
        name: z.string().min(1).max(120).optional(),
        aliases: z.array(z.string()).max(30).optional(),
        notes: z.string().optional(),
        add_to_notes: z.string().optional(),
        born: z.string().max(MAX_BORN_CHARS).optional().describe(`${BORN} Empty clears it.`),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ entry_id, kind, name, aliases, notes, add_to_notes, born }) =>
      guarded(async () => {
        if (notes !== undefined && add_to_notes !== undefined) throw new EditError("Use notes or add_to_notes, not both.");
        const series = await seriesOfEntry(env, entry_id);
        if (series) {
          throw new EditError(
            `That entry belongs to the series “${series.title}”, not to a novel. Series entries can't be changed ` +
              "through this connection: the author edits them in the series' Story Guide in Lantern. " +
              "Suggest the change to the author instead.",
          );
        }
        let body = notes;
        if (add_to_notes !== undefined) {
          const current = await env.DB.prepare(
            "SELECT body FROM bible_entries WHERE id = ? AND deleted_at IS NULL",
          )
            .bind(entry_id)
            .first<{ body: string }>();
          if (!current) throw new HttpError(404, "That entry wasn't found");
          body = current.body.trim() ? `${current.body.replace(/\s+$/, "")}\n\n${add_to_notes}` : add_to_notes;
        }
        const e = await viaApp<BibleEntry>(updateEntry, { id: entry_id }, "PATCH", { kind, name, aliases, body, born }, env);
        await logClaudeChange(env, {
          project_id: e.project_id, action: "update_story_entry", target_kind: "entry", target_id: e.id,
          chapter_id: null, summary: `Changed the story guide entry “${e.name}”`,
          detail: listed([
            ...(name !== undefined ? ["name"] : []),
            ...(kind !== undefined ? ["kind"] : []),
            ...(aliases !== undefined ? ["other names"] : []),
            ...(notes !== undefined ? ["notes"] : []),
            ...(add_to_notes !== undefined ? ["added to the notes"] : []),
            ...(born !== undefined ? ["born"] : []),
          ]),
        });
        return data({ id: e.id, kind: e.kind, name: e.name, aliases: e.aliases, notes: e.body, ...bornOf(e) });
      }),
  );

  const sceneFields = {
    title: z.string().min(1).max(200).optional(),
    summary: z.string().max(2000).optional(),
    pov: z.string().max(120).optional().describe("Whose point of view"),
    location: z.string().max(120).optional(),
    characters: z.string().max(1000).optional()
      .describe("Who appears in the scene, names separated by commas. Replaces the card's whole list"),
    status: z.enum(["planned", "drafted", "revising", "done"]).optional(),
    story_time: z.string().max(80).optional()
      .describe("When this scene happens in the story, as the writer would write it (a date, 'Day 3, evening', or any words)"),
    story_duration: z.string().max(80).optional().describe("How long it lasts, such as '2 hours'"),
  };

  registerConnectorTool(
    server,
    "create_scene",
    {
      title: "Add a scene card",
      description:
        "Add a scene planning card. Scenes stand on their own: give chapter_id to put it at the end of " +
        "that chapter's scenes, or leave it out to add an unassigned scene the author can place later. " +
        "Cards can be tied to passages between scene breaks. move_scene moves their text with them, keeping a History copy. " +
        "Send an operation_id so a retry doesn't add the card twice.",
      inputSchema: {
        operation_id: operationId("scene card"),
        novel_id: z.string().optional().describe("From list_novels. Needed when chapter_id is left out"),
        chapter_id: z.string().optional().describe("From get_outline. Leave out for an unassigned scene"),
        ...sceneFields,
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async (args) =>
      guarded(async () => {
        const { novel_id, chapter_id, operation_id, ...fields } = args;
        const projectId = chapter_id
          ? (operation_id === undefined ? null : await chapterProject(env, chapter_id)) ?? (await getChapterRow(env, chapter_id)).project_id
          : novel_id;
        if (!projectId) throw new HttpError(400, "Give novel_id, or chapter_id to add the scene to a chapter");
        if (novel_id && novel_id !== projectId) throw new HttpError(400, "That chapter isn't in that novel");
        const op = await operationFor("create_scene", projectId, args);
        const { result } = await once(env, op, async () => {
          const scene = await createSceneCard(env, projectId, chapter_id ?? null, fields,
            op ? (created) => receiptStatement(env, op, "scenes", created.id, shownScene(created, [])) : undefined);
          const chapter = scene.chapter_id ? await getChapterRow(env, scene.chapter_id) : null;
          await logClaudeChange(env, {
            project_id: scene.project_id, action: "create_scene", target_kind: "scene", target_id: scene.id,
            chapter_id: scene.chapter_id, summary: `Added the scene “${scene.title}”`,
            detail: chapter ? `In “${chapter.title}”` : "Not in a chapter yet",
          });
          // A new card carries no threads.
          return shownScene(scene, []);
        });
        return data(result);
      }),
  );

  registerConnectorTool(
    server,
    "move_scene",
    {
      title: "Move a scene",
      description: "Move an in-text scene and its passage, keeping a History copy. Give the chapter version and " +
        "passage_index from read_chapter with scene_id. " +
        "Within a chapter, uncarded passages stay attached to the preceding scene.",
      inputSchema: {
        scene_id: z.string(),
        from_chapter_id: z.string().describe("The chapter containing the scene when you read it"),
        from_passage_index: z.number().int().min(0)
          .describe("The scene's passage_index from read_chapter with scene_id"),
        to_chapter_id: z.string().optional(),
        before_passage_index: z.number().int().min(0).nullable().optional().describe("Destination passage index, or null for the end"),
        base_versions: z.object({ from: baseVersion, to: baseVersion.optional() }),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ scene_id, from_chapter_id, from_passage_index, to_chapter_id, before_passage_index, base_versions }) =>
      guarded(async () => {
        try {
          const found = await env.DB.prepare("SELECT project_id FROM scenes WHERE id = ?").bind(scene_id).first<{ project_id: string }>();
          if (!found) throw new HttpError(404, "Scene not found");
          const { listing, chapters: snapshots } = await sceneListing(env, found.project_id);
          const scene = listing.scenes.find((s) => s.id === scene_id);
          if (scene && scene.chapter_id !== from_chapter_id) throw new HttpError(409, "Scene moved");
          if (!scene?.in_text || !scene.chapter_id || scene.passage_index === null) {
            throw new HttpError(400, "Only scenes in the text can be moved this way");
          }
          if (scene.passage_index !== from_passage_index) {
            throw new EditError("That scene's passage has changed since you read it. Read it again with read_chapter and redo the move.");
          }
          const from = snapshots.find((c) => c.chapter.id === from_chapter_id);
          if (!from) throw new HttpError(404, "Chapter not found");
          if (await draftRow(env, from_chapter_id) || (to_chapter_id && await draftRow(env, to_chapter_id))) {
            throw new EditError("This chapter has an AI draft waiting for the author. Ask them to accept or discard it first.");
          }
          if (from.chapter.version !== base_versions.from || from.textVersion !== base_versions.from) {
            throw conflict(from.chapter.version);
          }
          let result: unknown;
          let destination = from.chapter.id;
          if (to_chapter_id !== undefined) {
            if (base_versions.to === undefined) throw new HttpError(400, "Give the destination chapter version");
            destination = to_chapter_id;
            // Read before the move, so nothing can fail between the move and its answer.
            const threads = await threadsOf(env, found.project_id);
            const moved = await viaApp<{ scene: SceneMeta }>(moveScene, { id: scene_id }, "POST", {
              toChapterId: destination, expectedFromChapterId: from_chapter_id,
              expectedFromPassageIndex: from_passage_index,
              beforePassageIndex: before_passage_index ?? null, baseVersions: base_versions,
            }, env);
            const { threads: tags, payoffs: _marks, ...card } = moved.scene;
            result = { ...moved, scene: { ...card, ...cardThreads(threads, tags) } };
          } else {
            const cards = listing.scenes.filter((s) => s.chapter_id === from.chapter.id).sort((a, b) => a.position - b.position);
            const before = before_passage_index ?? null;
            if (before !== null && !from.passages[before]) throw new HttpError(400, "Passage not found");
            const target = before === null ? undefined : cards.find((s) => s.in_text && s.passage_index === before);
            if (before !== null && !target) {
              throw new HttpError(400, "Uncarded passages stay with the scene before them. Choose a scene or the end.");
            }
            const ids = cards.map((s) => s.id);
            if (target?.id !== scene_id) {
              ids.splice(ids.indexOf(scene_id), 1);
              ids.splice(target ? ids.indexOf(target.id) : ids.length, 0, scene_id);
            }
            const expectedPassages = cards.filter((s) => s.in_text && s.passage_index !== null)
              .map((s) => [s.id, s.passage_index]);
            result = await viaApp(arrangeScenes, { id: from.chapter.id }, "PUT", {
              baseVersion: base_versions.from, sceneIds: ids, expectedPassages,
            }, env);
          }
          await logClaudeChange(env, {
            project_id: found.project_id, action: "move_scene", target_kind: "scene", target_id: scene.id,
            chapter_id: destination, summary: `Moved the scene “${scene.title}”`,
            detail: `From “${from.chapter.title}”`,
          });
          return data(result);
        } catch (e) {
          if (e instanceof HttpError && e.status === 409) {
            throw new EditError("The chapter has changed since you read it. Nothing was changed. Read it again with read_chapter and redo the move.");
          }
          if (e instanceof HttpError && e.status === 423) {
            throw new EditError("A scene is being moved in this chapter; try again in a few seconds.");
          }
          throw e;
        }
      }),
  );

  registerConnectorTool(
    server,
    "link_scene",
    {
      title: "Tie a scene card to a passage",
      description:
        "Tie a scene card that isn't in the text yet to an uncarded passage in its own chapter (one of the chapter's " +
        "uncarded_passages from get_outline). Give the chapter version from read_chapter or get_outline's chapter and " +
        "the passage_index. Doesn't change the chapter's text, and never moves a card to another chapter or re-ties a " +
        "card already in the text: put the card in the chapter first with update_scene, and use move_scene to move an " +
        "in-text scene.",
      inputSchema: {
        scene_id: z.string().describe("A card in this chapter that isn't in the text, from get_outline"),
        chapter_id: z.string().describe("The card's chapter"),
        passage_index: z.number().int().min(0).describe("An uncarded passage's passage_index from get_outline"),
        base_version: z.number().int().min(0).describe("The chapter's version from read_chapter"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async ({ scene_id, chapter_id, passage_index, base_version }) =>
      guarded(async () => {
        const card = await env.DB.prepare("SELECT project_id, chapter_id, in_text, title FROM scenes WHERE id = ?")
          .bind(scene_id).first<{ project_id: string; chapter_id: string | null; in_text: number; title: string }>();
        if (!card) throw new HttpError(404, "Scene not found");
        const chapter = await getChapterRow(env, chapter_id);
        if (card.chapter_id !== chapter.id) {
          throw new EditError(`The scene “${card.title}” isn't in “${chapter.title}”, so nothing was changed. ` +
            "Put it in that chapter with update_scene first if the author wants it there.");
        }
        if (card.in_text) {
          throw new EditError(`The scene “${card.title}” is already tied to a passage. Nothing was changed; ` +
            "use move_scene to move an in-text scene.");
        }
        if (chapter.version !== base_version) throw conflict(chapter.version);
        const threads = await threadsOf(env, card.project_id);
        let linked: SceneMeta;
        try {
          linked = await viaApp<SceneMeta>(updateScene, { id: scene_id }, "PATCH",
            { link: { passage_index, base_version } }, env);
        } catch (e) {
          if (e instanceof HttpError) {
            if (e.message === "Passage not found") {
              throw new EditError(`“${chapter.title}” has no passage ${passage_index}. Nothing was changed; read get_outline again.`);
            }
            if (e.message === "That passage already has a card") {
              throw new EditError("That passage already has a scene card. Nothing was changed; choose one of the chapter's uncarded_passages from get_outline.");
            }
            if (e.message === "That card is already in the text") {
              throw new EditError(`The scene “${card.title}” is already tied to a passage. Nothing was changed.`);
            }
            if (e.status === 409) throw conflict((await getChapterRow(env, chapter.id)).version);
            if (e.status === 423) throw new EditError("A scene is being moved in this chapter; try again in a few seconds.");
          }
          throw e;
        }
        await logClaudeChange(env, {
          project_id: linked.project_id, action: "link_scene", target_kind: "scene", target_id: linked.id,
          chapter_id: chapter.id, summary: `Tied the scene “${linked.title}” to a passage`,
          detail: `In “${chapter.title}”, passage ${passage_index + 1}`,
        });
        return data(shownScene(linked, threads));
      }),
  );

  registerConnectorTool(
    server,
    "update_scene",
    {
      title: "Change a scene card",
      description:
        "Change a scene card's title, summary, point of view, location, characters, status, story time or duration, or which chapter it's in " +
        "(chapter_id null takes it out of its chapter). Fields you leave out stay as they are.",
      inputSchema: {
        scene_id: z.string().describe("From get_outline"),
        chapter_id: z.string().nullable().optional()
          .describe("Move the scene to the end of this chapter's scenes, or null to unassign it"),
        ...sceneFields,
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ scene_id, ...fields }) =>
      guarded(async () => {
        const s = await viaApp<SceneMeta>(updateScene, { id: scene_id }, "PATCH", fields, env);
        const names: Record<string, string> = {
          title: "title", summary: "summary", pov: "point of view", location: "location", characters: "characters",
          status: "status", story_time: "when it happens", story_duration: "how long it lasts",
        };
        const moved = fields.chapter_id === undefined
          ? []
          : [s.chapter_id ? `moved to “${(await getChapterRow(env, s.chapter_id)).title}”` : "taken out of its chapter"];
        await logClaudeChange(env, {
          project_id: s.project_id, action: "update_scene", target_kind: "scene", target_id: s.id,
          chapter_id: s.chapter_id, summary: `Changed the scene “${s.title}”`,
          detail: listed([
            ...Object.entries(fields).filter(([k, v]) => v !== undefined && k !== "chapter_id").map(([k]) => names[k] ?? k),
            ...moved,
          ]),
        });
        return data(shownScene(s, s.threads.length ? await threadsOf(env, s.project_id) : []));
      }),
  );
}

// ---------- chapter order and acts ----------
// Order and acts are not chapter text: these tools never touch a chapter's
// text, version, History or daily words, and take no move lock, like the
// app's own reordering.

const ORDER_CHANGED =
  "The chapters changed while moving this one. Read the outline again with get_outline and try again.";

const actName = (acts: Act[], id: string | null) =>
  id === null ? "no act" : `“${acts.find((a) => a.id === id)?.title ?? "an act"}”`;

/**
 * The whole book's chapter ids with `chapterId` moved, and the act it ends up
 * in. With `actId` left out, the chapter joins the act of the chapter it now
 * follows (or, at the very front, the act of the chapter after it), as a drag
 * in the app does. With `actId` given, `beforeId` must be in that act, or null
 * for the end of that act.
 */
export function placeChapter(
  outline: Outline,
  chapterId: string,
  beforeId: string | null,
  actId: string | null | undefined,
): { chapterIds: string[]; actId: string | null } {
  const rest = outline.chapters.filter((c) => c.id !== chapterId);
  let at = rest.length;
  if (beforeId !== null) {
    at = rest.findIndex((c) => c.id === beforeId);
    if (at < 0) throw new HttpError(404, "before_chapter_id isn't a chapter in this novel. Read get_outline for its chapter ids.");
  }
  let target: string | null;
  if (actId !== undefined) {
    if (actId !== null && !outline.acts.some((a) => a.id === actId)) {
      throw new HttpError(404, "act_id isn't an act in this novel. Read get_outline for its acts.");
    }
    if (beforeId !== null && (rest[at].act_id ?? null) !== actId) {
      throw new EditError(
        `before_chapter_id is in ${actName(outline.acts, rest[at].act_id)}, not ${actName(outline.acts, actId)}. ` +
          "Nothing was changed. Choose a chapter in that act, or null for the end of the act.",
      );
    }
    target = actId;
  } else {
    const neighbour = at > 0 ? rest[at - 1] : rest[at];
    target = neighbour?.act_id ?? null;
  }
  const ids = rest.map((c) => c.id);
  ids.splice(at, 0, chapterId);
  return { chapterIds: ids, actId: target };
}

function registerChapterOrderTools(server: McpServer, env: Env) {
  registerConnectorTool(
    server,
    "move_chapter",
    {
      title: "Move a chapter",
      description:
        "Move a chapter to another place in the book, or into another act. Only the order and acts change: the " +
        "chapter's text, version and History stay as they are. Chapters with no act always come first, then each " +
        "act's chapters in act order. With act_id left out, the chapter joins the act of the chapter it now follows, " +
        "as dragging it in Lantern does. With act_id, before_chapter_id must be a chapter in that act (or null for " +
        "the end of that act).",
      inputSchema: {
        chapter_id: z.string().describe("The chapter to move, from get_outline"),
        before_chapter_id: z.string().nullable()
          .describe("The chapter it goes in front of, or null for the end (of the book, or of act_id's act)"),
        act_id: z.string().nullable().optional()
          .describe("The act it ends up in, from get_outline, or null for no act. Leave out to use the act of the chapter it follows"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ chapter_id, before_chapter_id, act_id }) =>
      guarded(async () => {
        const chapter = await getChapterRow(env, chapter_id);
        if (before_chapter_id === chapter_id) throw new EditError("A chapter can't go in front of itself. Nothing was changed.");
        const outline = await getOutline(env, chapter.project_id);
        const from = outline.chapters.findIndex((c) => c.id === chapter.id);
        const { chapterIds, actId } = placeChapter(outline, chapter.id, before_chapter_id, act_id);
        try {
          await viaApp(reorderChapters, { id: chapter.project_id }, "PUT", {
            chapterIds,
            actIds: outline.acts.map((a) => a.id),
            chapterActs: { [chapter.id]: actId },
          }, env);
        } catch (e) {
          if (e instanceof HttpError && e.status === 409) throw new EditError(ORDER_CHANGED);
          throw e;
        }
        const after = await getOutline(env, chapter.project_id);
        const to = after.chapters.findIndex((c) => c.id === chapter.id);
        await logClaudeChange(env, {
          project_id: chapter.project_id, action: "move_chapter", target_kind: "chapter", target_id: chapter.id,
          chapter_id: chapter.id, summary: `Moved “${chapter.title}”`,
          detail: `From chapter ${from + 1} to chapter ${to + 1}` +
            ((chapter.act_id ?? null) !== actId ? `, into ${actName(after.acts, actId)}` : ""),
        });
        return data({
          chapter_id: chapter.id, number: to + 1, act_id: actId,
          order: after.chapters.map((c) => ({ id: c.id, title: c.title, act_id: c.act_id })),
        });
      }),
  );

  registerConnectorTool(
    server,
    "create_act",
    {
      title: "Start an act",
      description:
        "Add an act to group chapters, as Lantern's Start an act here does. With start_chapter_id, the new act " +
        "begins at that chapter and takes it and the chapters after it in the same act. Without it, the new act is " +
        "empty and goes at the end. Doesn't touch any chapter's text. Acts can't be removed through this connection.",
      inputSchema: {
        novel_id: z.string().describe("From list_novels"),
        title: z.string().min(1).max(200).optional().describe("Defaults to “Act N”"),
        start_chapter_id: z.string().optional().describe("The chapter the act begins at, from get_outline"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: ADDS,
    },
    async ({ novel_id, title, start_chapter_id }) =>
      guarded(async () => {
        const before = new Set((await getOutline(env, novel_id)).acts.map((a) => a.id));
        const outline = await viaApp<Outline>(createAct, { id: novel_id }, "POST", { title, startChapterId: start_chapter_id ?? null }, env);
        const act = outline.acts.find((a) => !before.has(a.id))!;
        const chapters = outline.chapters.filter((c) => c.act_id === act.id);
        await logClaudeChange(env, {
          project_id: novel_id, action: "create_act", target_kind: "act", target_id: act.id,
          chapter_id: chapters[0]?.id ?? null, summary: `Started the act “${act.title}”`,
          detail: chapters.length ? `From “${chapters[0].title}”, ${plural(chapters.length, "chapter")}` : "No chapters yet",
        });
        return data({
          act: { id: act.id, title: act.title, position: act.position },
          chapters: chapters.map((c) => ({ id: c.id, title: c.title })),
          acts: outline.acts.map((a) => ({ id: a.id, title: a.title, position: a.position })),
        });
      }),
  );

  registerConnectorTool(
    server,
    "rename_act",
    {
      title: "Rename an act",
      description: "Change an act's title. Doesn't touch its chapters.",
      inputSchema: {
        act_id: z.string().describe("From get_outline"),
        title: z.string().min(1).max(200),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: EDITS,
    },
    async ({ act_id, title }) =>
      guarded(async () => {
        if (!title.trim()) throw new EditError("Give the act a title.");
        const old = await env.DB.prepare(
          "SELECT title FROM acts WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)",
        ).bind(act_id).first<{ title: string }>();
        if (!old) throw new HttpError(404, "Act not found");
        const act = await viaApp<Act>(updateAct, { id: act_id }, "PATCH", { title }, env);
        await logClaudeChange(env, {
          project_id: act.project_id, action: "rename_act", target_kind: "act", target_id: act.id,
          chapter_id: null, summary: `Renamed the act “${old.title}”`, detail: `Now “${act.title}”`,
        });
        return data({ id: act.id, title: act.title, position: act.position });
      }),
  );
}
