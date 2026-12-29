import { mapConcurrent } from "../../shared/concurrency";
import { entryNames } from "../../shared/relationships";
import { matchExcerpt, searchPattern, textMatches } from "../../shared/textSearch";
import type { PlanKind, PlanMatch, PlanSearch } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { HttpError, json, type Handler } from "../http";
import { type BibleRow, toEntry } from "./bible";
import { letterText, liveLetters } from "./letters";
import { relationshipsInNovel } from "./relationships";
import { threadsOf } from "./threads";

// Search of a novel's planning (docs/design/search-everything.md): everything but its chapters'
// text, which the app searches itself. SQL picks what each group's own list would show and the
// matching is done here, because LIKE ignores case for A to Z only.
//
// The term and what it matches are private: never log them, or put them in an error.

const MAX_QUERY = 200;
/** The most items sent of each kind. Finding one more stops the search of that kind. */
const MAX_ITEMS = 100;
/** The most rows read at once. Cuts are long, so fewer of them. */
const ROWS_AT_ONCE = 500;
const CUTS_AT_ONCE = 50;
/** The most characters a page adds up to, unless one row alone is longer: 50 of the longest cuts. */
const CHARS_AT_ONCE = 2_500_000;
/** Letters are files, up to 50,000 characters each: held a page at a time, and fetched a few at once. */
const LETTERS_PER_PAGE = 50;
const LETTERS_AT_ONCE = 6;

/** One thing to search, with its fields in the order they're searched. */
interface Item {
  id: string;
  title: string;
  fields: [name: string, text: string][];
  chapter_id?: string | null;
  done?: boolean;
}

interface Listed { id: string; size: number }

/**
 * The rows of one group, a page at a time. `list` gives every row's id and length in the group's own
 * order; `rows` reads the rows whose ids are in the JSON list it's given. Reading the order first
 * means a row added or removed meanwhile can't make another be missed.
 */
async function* read<Row extends { id: string }>(
  env: Env, { list, args, rows, atOnce = ROWS_AT_ONCE }: { list: string; args: (string | null)[]; rows: string; atOnce?: number },
): AsyncGenerator<Row> {
  const { results: listed } = await env.DB.prepare(list).bind(...args).all<Listed>();
  for (let start = 0; start < listed.length;) {
    let end = start;
    let chars = 0;
    do chars += listed[end++].size;
    while (end < listed.length && end - start < atOnce && chars + listed[end].size <= CHARS_AT_ONCE);
    const ids = listed.slice(start, end).map((row) => row.id);
    const { results } = await env.DB.prepare(rows).bind(JSON.stringify(ids)).all<Row>();
    const byId = new Map(results.map((row) => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row) yield row;
    }
    start = end;
  }
}

const IN_PAGE = "IN (SELECT value FROM json_each(?))";

/** Synopses of the chapters in the book. */
async function* synopses(env: Env, projectId: string): AsyncGenerator<Item> {
  for await (const row of read<{ id: string; title: string; synopsis: string }>(env, {
    list: `SELECT id, length(synopsis) AS size FROM chapters
      WHERE project_id = ? AND deleted_at IS NULL AND synopsis <> '' ORDER BY position, id`,
    args: [projectId],
    rows: `SELECT id, title, synopsis FROM chapters WHERE id ${IN_PAGE}`,
  })) yield { id: row.id, title: row.title, fields: [["synopsis", row.synopsis]] };
}

const SCENE_FIELDS = ["title", "summary", "pov", "characters", "location", "story_time"] as const;

/** Scene cards, as **Scenes** lists them: those of a deleted chapter are hidden with it. */
async function* scenes(env: Env, projectId: string): AsyncGenerator<Item> {
  for await (const row of read<{ id: string } & Record<(typeof SCENE_FIELDS)[number], string>>(env, {
    list: `SELECT s.id, ${SCENE_FIELDS.map((f) => `length(s.${f})`).join(" + ")} AS size
      FROM scenes s LEFT JOIN chapters c ON c.id = s.chapter_id
      WHERE s.project_id = ? AND (s.chapter_id IS NULL OR c.deleted_at IS NULL)
      ORDER BY s.chapter_id IS NOT NULL, c.position, s.position, s.id`,
    args: [projectId],
    rows: `SELECT id, ${SCENE_FIELDS.join(", ")} FROM scenes WHERE id ${IN_PAGE}`,
  })) yield { id: row.id, title: row.title, fields: SCENE_FIELDS.map((f) => [f, row[f]]) };
}

type NoteRow = { id: string; body: string; quote: string; resolved_at: string | null; chapter_id: string; chapter_title: string };

/**
 * Margin notes, open or resolved, on chapters in the book. A reader's passage comment is one too, and
 * goes only to the person who made its review link, as in **Private feedback**.
 */
async function* notes(env: Env, projectId: string, email: string | null): AsyncGenerator<Item> {
  for await (const row of read<NoteRow>(env, {
    list: `SELECT n.id, length(n.body) + length(n.quote) AS size
      FROM margin_notes n JOIN chapters c ON c.id = n.chapter_id
      WHERE n.project_id = ? AND c.deleted_at IS NULL
        AND (n.share_id IS NULL OR EXISTS (SELECT 1 FROM project_shares s WHERE s.id = n.share_id AND s.owner_email = ?))
      ORDER BY c.position, n.created_at, n.id`,
    args: [projectId, email],
    rows: `SELECT n.id, n.body, n.quote, n.resolved_at, n.chapter_id, c.title AS chapter_title
      FROM margin_notes n JOIN chapters c ON c.id = n.chapter_id WHERE n.id ${IN_PAGE}`,
  })) {
    yield {
      id: row.id, title: row.chapter_title, fields: [["body", row.body], ["quote", row.quote]],
      chapter_id: row.chapter_id, done: row.resolved_at !== null,
    };
  }
}

type FeedbackRow = { id: string; body: string; resolved_at: string | null; chapter_id: string | null; chapter_title: string };

/**
 * Readers' feedback on whole chapters, as listShareComments lists it: only for the person who made the
 * link, newest first, and kept when its chapter is deleted.
 */
async function* feedback(env: Env, projectId: string, email: string | null): AsyncGenerator<Item> {
  for await (const row of read<FeedbackRow>(env, {
    list: `SELECT f.id, length(f.body) AS size
      FROM share_comments f JOIN project_shares s ON s.id = f.share_id
      WHERE s.project_id = ? AND s.owner_email = ? ORDER BY f.created_at DESC, f.rowid DESC`,
    args: [projectId, email],
    rows: `SELECT f.id, f.body, f.resolved_at, CASE WHEN c.deleted_at IS NULL THEN c.id END AS chapter_id, c.title AS chapter_title
      FROM share_comments f JOIN chapters c ON c.id = f.chapter_id WHERE f.id ${IN_PAGE}`,
  })) {
    yield {
      id: row.id, title: row.chapter_title, fields: [["body", row.body]],
      chapter_id: row.chapter_id, done: row.resolved_at !== null,
    };
  }
}

/** The series the novel `?` is in now, as seriesGuideOf finds it. */
const SERIES_OF_NOVEL = "(SELECT b.series_id FROM series_books b JOIN series s ON s.id = b.series_id WHERE b.project_id = ?)";

/** Entries of the novel's **Story Guide**, or of its series', which it shows whole below its own. */
async function* entries(env: Env, projectId: string, table: "bible_entries" | "series_entries"): AsyncGenerator<Item> {
  for await (const row of read<Pick<BibleRow, "id" | "name" | "aliases" | "body">>(env, {
    list: `SELECT id, length(name) + length(aliases) + length(body) AS size FROM ${table}
      WHERE ${table === "bible_entries" ? "project_id = ?" : `series_id = ${SERIES_OF_NOVEL}`} AND deleted_at IS NULL
      ORDER BY name COLLATE NOCASE, id`,
    args: [projectId],
    rows: `SELECT id, name, aliases, body FROM ${table} WHERE id ${IN_PAGE}`,
  })) {
    const { id, name, aliases, body } = toEntry(row);
    // Each other name on its own, so a match never runs from one into the next.
    yield { id, title: name, fields: [["name", name], ...aliases.map((a): [string, string] => ["aliases", a]), ["body", body]] };
  }
}

/** The words of the relationships the novel's **Story Guide** shows, its series' included. */
async function* relationships(env: Env, projectId: string): AsyncGenerator<Item> {
  const list = await relationshipsInNovel(env, projectId);
  if (!list.length) return;
  const { results } = await env.DB.prepare(
    `SELECT id, name FROM bible_entries WHERE project_id = ? AND deleted_at IS NULL
     UNION ALL SELECT id, name FROM series_entries WHERE series_id = ${SERIES_OF_NOVEL} AND deleted_at IS NULL`,
  ).bind(projectId, projectId).all<{ id: string; name: string }>();
  const names = entryNames(results);
  for (const r of list) {
    const [from, to] = [names.get(r.from), names.get(r.to)];
    // As in the guide, one whose entry has just gone isn't shown.
    if (from === undefined || to === undefined) continue;
    yield { id: r.id, title: `${from} and ${to}`, fields: [["label", r.label], ["back_label", r.back_label]] };
  }
}

async function* threads(env: Env, projectId: string): AsyncGenerator<Item> {
  for (const t of await threadsOf(env, projectId)) yield { id: t.id, title: t.name, fields: [["name", t.name], ["note", t.note]] };
}

type CutRow = { id: string; body: string; note: string; chapter_title: string; chapter_id: string | null };

/** Cuts, put back or not, newest first. They stay when their chapter is deleted. */
async function* cuts(env: Env, projectId: string): AsyncGenerator<Item> {
  for await (const row of read<CutRow>(env, {
    list: `SELECT id, length(body) + length(note) + length(chapter_title) AS size FROM cuts
      WHERE project_id = ? ORDER BY created_at DESC, id DESC`,
    args: [projectId],
    rows: `SELECT id, body, note, chapter_title,
        (SELECT c.id FROM chapters c WHERE c.id = cuts.chapter_id AND c.deleted_at IS NULL) AS chapter_id
      FROM cuts WHERE id ${IN_PAGE}`,
    atOnce: CUTS_AT_ONCE,
  })) {
    yield {
      id: row.id, title: row.chapter_title, chapter_id: row.chapter_id,
      fields: [["body", row.body], ["note", row.note], ["chapter_title", row.chapter_title]],
    };
  }
}

/** Letters, by name and the text each one shows now. */
async function* letters(env: Env, projectId: string): AsyncGenerator<Item> {
  const list = await liveLetters(env, projectId);
  for (let start = 0; start < list.length; start += LETTERS_PER_PAGE) {
    const page = list.slice(start, start + LETTERS_PER_PAGE);
    let texts: string[];
    try {
      texts = await mapConcurrent(page, LETTERS_AT_ONCE, (letter) => letterText(env, letter));
    } catch {
      // Leaving the letter out would look like nothing was found in it.
      console.error("planning search couldn't read a letter");
      throw new HttpError(503, "Lantern couldn't read one of this novel's letters, so it couldn't finish the search. Search again.");
    }
    for (const [i, { id, name }] of page.entries()) yield { id, title: name, fields: [["name", name], ["content", texts[i]]] };
  }
}

type TaskRow = { id: string; title: string; notes: string; completed_at: string | null };

/** To-do items, open ones first. One linked to a deleted chapter stays on the list. */
async function* tasks(env: Env, projectId: string): AsyncGenerator<Item> {
  for await (const row of read<TaskRow>(env, {
    list: `SELECT id, length(title) + length(notes) AS size FROM project_tasks
      WHERE project_id = ? ORDER BY completed_at IS NOT NULL, created_at, id`,
    args: [projectId],
    rows: `SELECT id, title, notes, completed_at FROM project_tasks WHERE id ${IN_PAGE}`,
  })) yield { id: row.id, title: row.title, fields: [["title", row.title], ["notes", row.notes]], done: row.completed_at !== null };
}

/** The item as a result showing its first match, or null when nothing in it matches. */
function matchItem(kind: PlanKind, item: Item, pattern: RegExp): PlanMatch | null {
  let first: Pick<PlanMatch, "field" | "excerpt"> | null = null;
  let matches = 0;
  for (const [field, text] of item.fields) {
    for (const match of textMatches(text, pattern)) {
      first ??= { field, excerpt: matchExcerpt(text, match) };
      matches++;
    }
  }
  return first && { kind, id: item.id, title: item.title, ...first, matches, chapter_id: item.chapter_id ?? null, done: item.done ?? false };
}

/** GET /api/projects/:id/search?q=&case=1 — a novel's cards, notes, guide, threads, cuts, letters and to-do. */
export const searchPlan: Handler = async (req, env, p, email = "") => {
  await requireProject(env, p.id);
  const params = new URL(req.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  if (!query) throw new HttpError(400, "Enter a word or phrase to search.");
  if (query.length > MAX_QUERY) throw new HttpError(400, `Search for ${MAX_QUERY} characters or fewer.`);
  const pattern = searchPattern(query, params.get("case") === "1");
  // Without a verified email no feedback is anyone's; the rest can still be searched.
  const owner = email && email !== "unknown" ? email : null;

  // In the order of PLAN_KINDS, and read one group at a time.
  const groups: [PlanKind, AsyncGenerator<Item>][] = [
    ["synopsis", synopses(env, p.id)],
    ["scene", scenes(env, p.id)],
    ["note", notes(env, p.id, owner)],
    ["feedback", feedback(env, p.id, owner)],
    ["entry", entries(env, p.id, "bible_entries")],
    ["series_entry", entries(env, p.id, "series_entries")],
    ["relationship", relationships(env, p.id)],
    ["thread", threads(env, p.id)],
    ["cut", cuts(env, p.id)],
    ["letter", letters(env, p.id)],
    ["task", tasks(env, p.id)],
  ];
  const answer: PlanSearch = { results: [], more: [] };
  for (const [kind, items] of groups) {
    let found = 0;
    for await (const item of items) {
      const result = matchItem(kind, item, pattern);
      if (!result) continue;
      if (++found > MAX_ITEMS) {
        answer.more.push(kind);
        break;
      }
      answer.results.push(result);
    }
  }
  return json(answer);
};
