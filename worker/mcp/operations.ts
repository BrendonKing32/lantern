// Receipts for connector writes that take an operation_id (create_scene, add_margin_note,
// create_task and create_story_entry). The receipt is written in the same D1 batch as the row it
// records, as quick capture does (worker/handlers/captures.ts), so a retry after a lost response
// returns the first result instead of making a second copy, and a failed create leaves no receipt.
// create_chapter keeps its own receipts in mcp_chapter_creations.
import type { Env } from "../env";
import { HttpError } from "../http";

export const OPERATION_REUSED = "That operation_id was already used for something else. Use a new ID.";
/** How long a receipt is kept; the daily cron removes older ones. */
export const RECEIPT_DAYS = 30;

export type OperationTool = "create_scene" | "add_margin_note" | "create_task" | "create_story_entry";
/** The tables a receipt can point at: the row must exist in the same batch for the receipt to land. */
export type OperationTable = "scenes" | "margin_notes" | "project_tasks" | "bible_entries";

export interface Operation {
  projectId: string;
  operationId: string;
  tool: OperationTool;
  hash: string;
}

/** Plain JSON with object keys sorted and undefined left out, so equal input always hashes alike. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/**
 * The operation for a call, or null without an operation_id. The hash covers the tool name and
 * every argument except operation_id.
 */
export async function operationFor(
  tool: OperationTool, projectId: string, args: { operation_id?: string } & Record<string, unknown>,
): Promise<Operation | null> {
  const { operation_id: operationId, ...rest } = args;
  if (operationId === undefined) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([tool, canonical(rest)])));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { projectId, operationId: operationId.toLowerCase(), tool, hash };
}

/** The result of an earlier call with this operation, or null if none landed. */
async function earlier(env: Env, op: Operation): Promise<{ result: unknown } | null> {
  const row = await env.DB.prepare(
    "SELECT tool, input_hash, result_json FROM mcp_operations WHERE project_id = ? AND operation_id = ?",
  ).bind(op.projectId, op.operationId).first<{ tool: string; input_hash: string; result_json: string }>();
  if (!row) return null;
  if (row.tool !== op.tool || row.input_hash !== op.hash) throw new HttpError(409, OPERATION_REUSED, { code: "operation_reused" });
  return { result: JSON.parse(row.result_json) };
}

/** The receipt, to go in the same batch as the row it records. It lands only if that row exists. */
export function receiptStatement(env: Env, op: Operation, table: OperationTable, targetId: string, result: unknown) {
  return env.DB.prepare(
    `INSERT INTO mcp_operations (project_id, operation_id, tool, input_hash, target_id, result_json, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE id = ?)`,
  ).bind(op.projectId, op.operationId, op.tool, op.hash, targetId, JSON.stringify(result), new Date().toISOString(), targetId);
}

/**
 * Run a create once per operation. Without an operation it just runs. With one, an earlier result
 * is returned unchanged (created: false), so the caller makes and logs nothing.
 */
export async function once<R>(env: Env, op: Operation | null, create: () => Promise<R>): Promise<{ result: R; created: boolean }> {
  if (!op) return { result: await create(), created: true };
  const done = await earlier(env, op);
  if (done) return { result: done.result as R, created: false };
  try {
    return { result: await create(), created: true };
  } catch (e) {
    // A simultaneous call with this operation may have landed first: its result is this one's.
    const landed = await earlier(env, op);
    if (landed) return { result: landed.result as R, created: false };
    throw e;
  }
}

/** Remove receipts older than RECEIPT_DAYS. Run by the daily cron. */
export async function cleanupMcpOperations(env: Env, at = Date.now()): Promise<number> {
  const cutoff = new Date(at - RECEIPT_DAYS * 86_400_000).toISOString();
  const result = await env.DB.prepare("DELETE FROM mcp_operations WHERE created_at < ?").bind(cutoff).run();
  return result.meta.changes ?? 0;
}
