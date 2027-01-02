import { hiddenNames, MAX_HIDDEN_NAMES, MAX_STYLE_RULES_CHARS, NO_STYLE_SHEET, storedHiddenNames, type StyleSheet } from "../../shared/styleSheet";
import { requireProject } from "../db";
import { body, HttpError, json, now, type Handler } from "../http";

/** The novel's style rules and the names left out of its style sheet. */
export const getStyleSheet: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const row = await env.DB.prepare("SELECT rules, hidden, version FROM style_sheets WHERE project_id = ?")
    .bind(p.id).first<{ rules: string; hidden: string; version: number }>();
  const sheet: StyleSheet = row ? { ...row, hidden: storedHiddenNames(row.hidden) } : NO_STYLE_SHEET;
  return json(sheet);
};

export const saveStyleSheet: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<unknown>(req, 4 * 1024 * 1024);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Send the style sheet's rules and the names left out as an object.");
  }
  const { rules, hidden: sent, baseVersion } = input as Record<string, unknown>;
  if (typeof rules !== "string" || rules.length > MAX_STYLE_RULES_CHARS) {
    throw new HttpError(400, `Rules must be text of at most ${MAX_STYLE_RULES_CHARS.toLocaleString("en-US")} characters.`);
  }
  const hidden = hiddenNames(sent);
  if (!hidden) {
    throw new HttpError(400, `Send the names left out as a list of at most ${MAX_HIDDEN_NAMES.toLocaleString("en-US")} entries.`);
  }
  if (!Number.isSafeInteger(baseVersion) || (baseVersion as number) < 0) {
    throw new HttpError(400, "Send the style sheet version you read.");
  }
  // As for publication pages: the insert and update each claim the read version in one statement.
  const result = baseVersion === 0
    ? await env.DB.prepare(
      `INSERT INTO style_sheets (project_id, rules, hidden, version, updated_at) VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(project_id) DO NOTHING`,
    ).bind(p.id, rules, JSON.stringify(hidden), now()).run()
    : await env.DB.prepare(
      `UPDATE style_sheets SET rules = ?, hidden = ?, version = version + 1, updated_at = ?
       WHERE project_id = ? AND version = ?`,
    ).bind(rules, JSON.stringify(hidden), now(), p.id, baseVersion).run();
  if (!result.meta.changes) {
    throw new HttpError(409, "The style sheet changed on another device. Keep your text, then reopen the style sheet to load that version.");
  }
  return json({ rules, hidden, version: (baseVersion as number) + 1 } satisfies StyleSheet);
};
