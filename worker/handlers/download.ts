// Download everything: one zip of every novel on the shelf, for a copy outside Cloudflare.
//
//   README.txt
//   <novel>/<novel>.md and <novel>/chapters/…   the same Markdown files as Export → Markdown
//   <novel>/story-guide/<kind>/<name>.md         one file per Story Guide entry, with its relationships
//   <novel>/scenes.md, <novel>/margin-notes.md   readable lists
//   <novel>/cuts.md                              passages set aside, with their chapter and date
//   <novel>/letters/NN <name>.md                 query letters, synopses and other letters
//   <novel>/attachments/<file>                   pictures and files, under their own names
//   <novel>/lantern.json                         everything above as data, with the file for each
//   Empty chapters.txt                           only when a chapter came out with no text
//
// The database is read in one batch, so the zip describes one moment. The zip is streamed, so a
// large shelf never sits in the Worker's memory.

import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { markdownBookFiles, partTitles, slug, type BookText } from "../../shared/bookFiles";
import { mapConcurrent } from "../../shared/concurrency";
import { payoffParts } from "../../shared/payoffs";
import type { PayoffRole } from "../../shared/types";
import { threadLine } from "../../shared/plotThreads";
import { chapterPlaces, entryNames, lineText, relationshipLines } from "../../shared/relationships";
import { storedHiddenNames } from "../../shared/styleSheet";
import { attachmentKey, chapterKey, letterKey, letterSnapshotKey } from "../db";
import type { Env } from "../env";
import { liveRelationship } from "./relationships";

/** Bumped when lantern.json changes in a way a reader must know about. */
export const DOWNLOAD_FORMAT = 2;

/** Most chapter texts read from R2 at once while building a novel's files. */
const CHAPTER_READS_AT_ONCE = 8;

type Row = Record<string, unknown>;

const LIVE_PROJECTS = "SELECT id FROM projects WHERE deleted_at IS NULL";
const LIVE_CHAPTERS = `SELECT id FROM chapters WHERE deleted_at IS NULL AND project_id IN (${LIVE_PROJECTS})`;

const QUERIES = {
  projects: `SELECT id, title, archived_at, target_words, target_date, dialect, created_at, updated_at
    FROM projects WHERE deleted_at IS NULL ORDER BY created_at, id`,
  acts: `SELECT id, project_id, title, position, created_at, updated_at
    FROM acts WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY position`,
  chapters: `SELECT id, project_id, act_id, title, synopsis, position, word_count, version, revision_status, created_at, updated_at
    FROM chapters WHERE id IN (${LIVE_CHAPTERS}) ORDER BY position`,
  entries: `SELECT id, project_id, kind, name, aliases, body, born, created_at, updated_at
    FROM bible_entries WHERE deleted_at IS NULL AND project_id IN (${LIVE_PROJECTS}) ORDER BY kind, name COLLATE NOCASE`,
  relationships: `SELECT id, project_id, from_id, to_entry_id, to_series_entry_id, label, back_label, from_chapter_id, until_chapter_id,
      created_at, updated_at,
      (SELECT name FROM series_entries WHERE id = to_series_entry_id) AS series_entry_name
    FROM entry_relationships WHERE ${liveRelationship("entry_relationships")} ORDER BY created_at, rowid`,
  scenes: `SELECT id, project_id, chapter_id, title, summary, pov, location, characters, status, position, in_text, anchor_head, anchor_tail,
      word_count, unlinked_at, unconfirmed, story_time, story_duration, story_kind, story_at, story_precision, story_minutes,
      created_at, updated_at
    FROM scenes WHERE project_id IN (${LIVE_PROJECTS}) AND (chapter_id IS NULL OR chapter_id IN (${LIVE_CHAPTERS}))
    ORDER BY position`,
  threads: `SELECT id, project_id, name, note, position, created_at, updated_at
    FROM plot_threads WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY position, id`,
  scene_threads: `SELECT scene_id, thread_id, resolves FROM scene_threads
    WHERE scene_id IN (SELECT id FROM scenes WHERE project_id IN (${LIVE_PROJECTS}) AND (chapter_id IS NULL OR chapter_id IN (${LIVE_CHAPTERS})))
    ORDER BY scene_id`,
  payoffs: `SELECT id, project_id, name, note, left_open, created_at, updated_at
    FROM payoffs WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY created_at, id`,
  scene_payoffs: `SELECT scene_id, payoff_id, role FROM scene_payoffs
    WHERE scene_id IN (SELECT id FROM scenes WHERE project_id IN (${LIVE_PROJECTS}) AND (chapter_id IS NULL OR chapter_id IN (${LIVE_CHAPTERS})))
    ORDER BY scene_id`,
  tasks: `SELECT id, project_id, title, notes, due_date, priority,
      CASE WHEN chapter_id IN (${LIVE_CHAPTERS}) THEN chapter_id ELSE NULL END AS chapter_id,
      CASE WHEN scene_id IN (SELECT id FROM scenes WHERE project_id IN (${LIVE_PROJECTS}) AND (chapter_id IS NULL OR chapter_id IN (${LIVE_CHAPTERS}))) THEN scene_id ELSE NULL END AS scene_id,
      completed_at, created_at, updated_at
    FROM project_tasks WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY created_at, id`,
  notes: `SELECT id, project_id, chapter_id, quote, prefix, suffix, body, author, reader_name, resolved_at, created_at, updated_at
    FROM margin_notes WHERE chapter_id IN (${LIVE_CHAPTERS}) ORDER BY created_at, id`,
  cuts: `SELECT id, project_id, CASE WHEN chapter_id IN (${LIVE_CHAPTERS}) THEN chapter_id ELSE NULL END AS chapter_id,
      chapter_title, body, word_count, note, put_back_at, created_at, updated_at
    FROM cuts WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY created_at, id`,
  next_notes: `SELECT project_id, CASE WHEN chapter_id IN (${LIVE_CHAPTERS}) THEN chapter_id ELSE NULL END AS chapter_id, body, updated_at
    FROM next_notes WHERE project_id IN (${LIVE_PROJECTS})`,
  spelling_choices: `SELECT project_id, pair, keep, created_at
    FROM spelling_choices WHERE project_id IN (${LIVE_PROJECTS}) ORDER BY pair`,
  attachments: `SELECT id, project_id, entry_id, scene_id, name, caption, content_type, bytes, width, height, position, created_at, updated_at
    FROM attachments WHERE project_id IN (${LIVE_PROJECTS})
      AND (entry_id IS NULL OR entry_id IN (SELECT id FROM bible_entries WHERE deleted_at IS NULL))
      AND (scene_id IS NULL OR scene_id IN (SELECT id FROM scenes WHERE chapter_id IS NULL OR chapter_id IN (${LIVE_CHAPTERS})))
    ORDER BY position`,
  letters: `SELECT id, project_id, kind, name, word_count, version, position, created_at, updated_at
    FROM letters WHERE deleted_at IS NULL AND project_id IN (${LIVE_PROJECTS}) ORDER BY position`,
  recipients: `SELECT id, project_id, kind, name, organisation, submit_at, wants_query, wants_synopsis, sample_unit, sample_amount,
      response_days, no_reply_means_no, exclusive, closed, notes, position, created_at, updated_at
    FROM recipients WHERE deleted_at IS NULL AND project_id IN (${LIVE_PROJECTS}) ORDER BY position`,
  submissions: `SELECT id, project_id, recipient_id, follows_id, sent_on, reply_due, exclusive, milestone_id, milestone_name, sample,
      note, status, query_snapshot_id, synopsis_snapshot_id, other_snapshot_ids, created_at, updated_at
    FROM submissions WHERE deleted_at IS NULL AND project_id IN (${LIVE_PROJECTS}) ORDER BY sent_on, created_at`,
  replies: `SELECT id, submission_id, kind, on_day, note, created_at
    FROM submission_replies WHERE deleted_at IS NULL
      AND submission_id IN (SELECT id FROM submissions WHERE deleted_at IS NULL) ORDER BY on_day, created_at`,
  letter_snapshots: `SELECT s.id, s.letter_id, l.project_id, l.kind, l.name, s.version, s.word_count, s.reason, s.created_at
    FROM letter_snapshots s JOIN letters l ON l.id = s.letter_id
    WHERE s.reason = 'sent' AND l.project_id IN (${LIVE_PROJECTS})
      AND EXISTS (SELECT 1 FROM submissions sub WHERE sub.deleted_at IS NULL AND
        (sub.query_snapshot_id = s.id OR sub.synopsis_snapshot_id = s.id
          OR EXISTS (SELECT 1 FROM json_each(sub.other_snapshot_ids) WHERE value = s.id)))`,
  publications: `SELECT project_id, title_page, copyright, dedication, epigraph, acknowledgements, about_author,
      author, series, language, trim, cover_id
    FROM publications WHERE project_id IN (${LIVE_PROJECTS})`,
  style_sheets: `SELECT project_id, rules, hidden FROM style_sheets WHERE project_id IN (${LIVE_PROJECTS})`,
} as const;

type Shelf = Record<keyof typeof QUERIES, Row[]>;

// D1 runs a batch as one transaction, so every table is read from the same state.
async function readShelf(env: Env): Promise<Shelf> {
  const names = Object.keys(QUERIES) as (keyof typeof QUERIES)[];
  const results = await env.DB.batch(names.map((name) => env.DB.prepare(QUERIES[name])));
  return Object.fromEntries(names.map((name, i) => [name, (results[i].results ?? []) as Row[]])) as Shelf;
}

const KIND_FOLDERS: Record<string, string> = { character: "characters", place: "places", thing: "things", note: "notes" };

/** A file name with its extension kept: "harbour map.png" stays readable and openable. */
function fileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).replace(/[^\w]/g, "").slice(0, 10) : "";
  const base = slug(dot > 0 ? name.slice(0, dot) : name);
  return ext ? `${base}.${ext}` : base;
}

/** Names unique within one folder: a second "Notes" becomes "Notes 2". */
function namer() {
  const used = new Set<string>();
  return (wanted: string) => {
    const dot = wanted.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
    let name = wanted;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}${ext}`;
    used.add(name.toLowerCase());
    return name;
  };
}

const byProject = (rows: Row[], id: string) => rows.filter((r) => r.project_id === id);

/** A novel's publication pages and settings, or null. A cover that isn't in this ZIP is left out. */
function publicationFor(row: Row | undefined, attachments: Row[]): Row | null {
  if (!row) return null;
  const { project_id: _project, ...publication } = row;
  const coverIncluded = attachments.some((a) => a.id === publication.cover_id);
  return { ...publication, cover_id: coverIncluded ? publication.cover_id : null };
}

/** The note left for next time, or null. */
function nextNoteFor(row: Row | undefined): Row | null {
  if (!row) return null;
  const { project_id: _project, ...note } = row;
  return note;
}

/** A novel's style rules and the names left out of its style sheet, or null. */
const styleSheetFor = (row: Row | undefined) => (row ? { rules: row.rules, hidden: storedHiddenNames(row.hidden) } : null);

const str = (v: unknown) => (typeof v === "string" ? v : "");
const ensureNewline = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

function aliases(raw: unknown): string[] {
  try {
    const list = JSON.parse(str(raw) || "[]");
    return Array.isArray(list) ? list.filter((a): a is string => typeof a === "string") : [];
  } catch {
    return [];
  }
}

function entryFile(entry: Row, relationships: string[]): string {
  const names = aliases(entry.aliases);
  return ensureNewline([`# ${str(entry.name)}`, names.length ? `Also called: ${names.join(", ")}` : "",
    entry.kind === "character" && entry.born ? `Born: ${str(entry.born)}` : "", str(entry.body).trim(),
    relationships.length ? `## Relationships\n\n${relationships.map((line) => `- ${line}`).join("\n")}` : ""]
    .filter(Boolean)
    .join("\n\n"));
}

/** A novel's threads, each with the cards in this ZIP that carry it. */
type ThreadData = Row & { scenes: { scene_id: string; resolves: number }[] };

/** The same for its plants and payoffs. */
type PayoffData = Row & { scenes: { scene_id: string; role: PayoffRole }[] };

function scenesFile(title: string, chapters: Row[], scenes: Row[], threads: ThreadData[], payoffs: PayoffData[]): string {
  const out = [`# Scenes in ${title}`];
  const scene = (s: Row) => {
    const facts = [
      ["Point of view", s.pov],
      ["Location", s.location],
      ["Story time", s.story_time],
      ["Lasts", s.story_duration],
      ["Status", s.status],
      ["Threads", threadLine(
        threads.map((t) => ({ id: str(t.id), name: str(t.name) })),
        threads.flatMap((t) => t.scenes.filter((tag) => tag.scene_id === s.id).map((tag) => ({ id: str(t.id), resolves: !!tag.resolves }))),
      )],
      ...payoffParts(
        payoffs.map((t) => ({ id: str(t.id), name: str(t.name) })),
        payoffs.flatMap((t) => t.scenes.filter((mark) => mark.scene_id === s.id).map((mark) => ({ id: str(t.id), role: mark.role }))),
      ).map(({ label, names }) => [label, names]),
    ].filter(([, v]) => str(v)).map(([k, v]) => `- ${k}: ${str(v)}`);
    out.push(`### ${str(s.title) || "Untitled scene"}`, ...(facts.length ? [facts.join("\n")] : []), ...(str(s.summary).trim() ? [str(s.summary).trim()] : []));
  };
  for (const chapter of chapters) {
    const inChapter = scenes.filter((s) => s.chapter_id === chapter.id);
    if (!inChapter.length) continue;
    out.push(`## ${str(chapter.title)}`);
    inChapter.forEach(scene);
  }
  const loose = scenes.filter((s) => !s.chapter_id);
  if (loose.length) {
    out.push("## Not in a chapter");
    loose.forEach(scene);
  }
  if (out.length === 1) out.push("No scene cards.");
  return `${out.join("\n\n")}\n`;
}

function notesFile(title: string, chapters: Row[], notes: Row[]): string {
  const out = [`# Margin notes in ${title}`];
  const who = (n: Row) => (n.author === "claude" ? "Claude" : str(n.reader_name) ? `${str(n.reader_name)} (reader)` : "You");
  for (const chapter of chapters) {
    const inChapter = notes.filter((n) => n.chapter_id === chapter.id);
    if (!inChapter.length) continue;
    out.push(`## ${str(chapter.title)}`);
    for (const n of inChapter) {
      const quote = str(n.quote).split("\n").map((line) => `> ${line}`).join("\n");
      out.push(`${quote}\n\n**${who(n)}**${n.resolved_at ? " (resolved)" : ""}: ${str(n.body).trim()}`);
    }
  }
  if (out.length === 1) out.push("No margin notes.");
  return `${out.join("\n\n")}\n`;
}

function cutsFile(title: string, cuts: Row[]): string {
  const out = [`# Cuts from ${title}`];
  const day = (at: unknown) => str(at).slice(0, 10);
  for (const cut of cuts) {
    out.push(`## ${str(cut.chapter_title)}, ${day(cut.created_at)}`);
    if (cut.put_back_at) out.push(`**Put back:** ${day(cut.put_back_at)}`);
    if (str(cut.note).trim()) out.push(`**Note:** ${str(cut.note).trim()}`);
    out.push(str(cut.body));
  }
  if (out.length === 1) out.push("No cuts.");
  return `${out.join("\n\n")}\n`;
}

const README = (day: string) => `Lantern: everything on the shelf, downloaded ${day}

Each folder is one novel:

- <novel>.md is the whole book in one Markdown file.
- chapters/ has one Markdown file per chapter, in act folders when the novel has acts.
- story-guide/ has one file per Story Guide entry: characters, places, things and notes, each with its
  relationships to other entries.
- scenes.md lists the scene cards, chapter by chapter, with the plot threads each one carries and what it
  plants, repeats and pays off.
- margin-notes.md lists the margin notes, with the passage each one is on.
- cuts.md has the passages set aside from the book, each with its chapter and date.
- letters/ has query letters, synopses and other letters.
- attachments/ has the pictures and files attached to entries and scenes.
- lantern.json holds all of it as data, with the file each chapter, letter and attachment is in, and
  the note you left for next time.

If any chapter came out with no text, Empty chapters.txt lists it, and says which ones Lantern last
counted words in: their text is missing, so look in History or the nightly backup.

To restore a novel as a new copy, choose Import a manuscript on the shelf and pick this
zip. History, milestones, review links and AI drafts aren't included: the nightly backup keeps those.
Sent-letter copies are included with the submissions they belong to, and publication pages and
settings and style sheet rules from Export are in lantern.json. Restore keeps originals of
attachments; thumbnails aren't included. Relationships to entries in a series' Story Guide are listed
in the story-guide files but aren't restored, as the series guide isn't in this zip.
`;

interface ZipSink {
  text(path: string, text: string): Promise<void>;
  stream(path: string, body: ReadableStream<Uint8Array>): Promise<void>;
  end(): Promise<void>;
}

function zipTo(writer: WritableStreamDefaultWriter<Uint8Array>): ZipSink {
  let failed: unknown = null;
  const zip = new Zip((err, chunk, final) => {
    if (err) {
      failed = err;
      return;
    }
    // Writes queue in order; backpressure is awaited below, before each new piece.
    writer.write(chunk).catch((e) => { failed ??= e; });
    if (final) writer.close().catch((e) => { failed ??= e; });
  });
  const ready = async () => {
    await writer.ready;
    if (failed) throw failed;
  };
  return {
    async text(path, text) {
      await ready();
      const file = new ZipDeflate(path, { level: 6 });
      zip.add(file);
      file.push(strToU8(text), true);
    },
    async stream(path, body) {
      await ready();
      const file = new ZipPassThrough(path);
      zip.add(file);
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        file.push(value);
        await ready();
      }
      file.push(new Uint8Array(0), true);
    },
    async end() {
      await ready();
      zip.end();
      if (failed) throw failed;
    },
  };
}

async function readText(env: Env, key: string): Promise<string> {
  return (await (await env.BUCKET.get(key))?.text()) ?? "";
}

/** A chapter that came out with no text. `words` is Lantern's last count: above 0, the text is missing. */
interface EmptyChapter {
  /** The chapter's path in the zip, starting with its novel's folder. */
  file: string;
  words: number;
}

function emptyChaptersFile(day: string, empty: EmptyChapter[]): string {
  const missing = empty.filter((c) => c.words > 0);
  const blank = empty.filter((c) => c.words <= 0);
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const out = [`Lantern: empty chapters in the download of ${day}`];
  if (missing.length) {
    out.push(
      "Text missing. Lantern last counted words in these chapters, but no text was found for them, so\n" +
        "their files are empty. Open each one in Lantern: if it's empty there too, restore it from\n" +
        "History or from the nightly backup.",
      missing.map((c) => `- ${c.file} (last counted ${plural(c.words, "word")})`).join("\n"),
    );
  }
  if (blank.length) {
    out.push("No text yet. These chapters have nothing written in them.", blank.map((c) => `- ${c.file}`).join("\n"));
  }
  return `${out.join("\n\n")}\n`;
}

async function writeNovel(
  env: Env, sink: ZipSink, shelf: Shelf, project: Row, dir: string, exportedAt: string,
): Promise<EmptyChapter[]> {
  const id = str(project.id);
  const title = str(project.title);
  const acts = byProject(shelf.acts, id);
  const chapters = byProject(shelf.chapters, id);
  const entries = byProject(shelf.entries, id);
  const relationships = byProject(shelf.relationships, id);
  // Names for both kinds of far end; only the novel's own entries get a file.
  const names = entryNames([
    ...entries.map((e) => ({ id: str(e.id), name: str(e.name) })),
    ...relationships.filter((r) => r.to_series_entry_id).map((r) => ({ id: str(r.to_series_entry_id), name: str(r.series_entry_name) })),
  ]);
  const joined = relationships.map((r) => ({
    owner: "novel" as const, from: str(r.from_id), to: str(r.to_entry_id ?? r.to_series_entry_id), label: str(r.label), back_label: str(r.back_label),
    from_chapter_id: r.from_chapter_id as string | null, until_chapter_id: r.until_chapter_id as string | null,
  }));
  const places = chapterPlaces(chapters.map((c) => ({ id: str(c.id), title: str(c.title) })));
  const scenes = byProject(shelf.scenes, id);
  const threads: ThreadData[] = byProject(shelf.threads, id).map((t) => ({
    ...t,
    scenes: shelf.scene_threads.filter((tag) => tag.thread_id === t.id)
      .map((tag) => ({ scene_id: str(tag.scene_id), resolves: Number(tag.resolves) })),
  }));
  const payoffs: PayoffData[] = byProject(shelf.payoffs, id).map((t) => ({
    ...t,
    scenes: shelf.scene_payoffs.filter((mark) => mark.payoff_id === t.id)
      .map((mark) => ({ scene_id: str(mark.scene_id), role: mark.role as PayoffRole })),
  }));
  const notes = byProject(shelf.notes, id);
  const cuts = byProject(shelf.cuts, id);
  const attachments = byProject(shelf.attachments, id);
  const letters = byProject(shelf.letters, id);
  const recipients = byProject(shelf.recipients, id);
  const submissions = byProject(shelf.submissions, id);

  const parts = partTitles(chapters as { act_id?: string | null }[], acts as { id: string; title: string }[]);
  // Reads run a few at a time; results keep the chapters' order.
  const texts: BookText[] = await mapConcurrent(chapters, CHAPTER_READS_AT_ONCE, async (chapter, i) => ({
    title: str(chapter.title), part: parts[i], content: await readText(env, chapterKey(id, str(chapter.id))),
  }));
  const book = markdownBookFiles(title, texts, dir);
  for (const [path, text] of Object.entries(book.files)) await sink.text(path, text);
  const words = (chapter: Row) => (typeof chapter.word_count === "number" ? chapter.word_count : 0);
  const empty = chapters.flatMap((chapter, i) =>
    texts[i].content.trim() ? [] : [{ file: book.chapters[i], words: words(chapter) }]);
  const isEmpty = new Set(empty.map((c) => c.file));

  const entryName = new Map(Object.keys(KIND_FOLDERS).map((kind) => [kind, namer()]));
  const entryFiles = new Map<unknown, string>();
  for (const entry of entries) {
    const folder = KIND_FOLDERS[str(entry.kind)] ?? "notes";
    const path = `${dir}/story-guide/${folder}/${(entryName.get(str(entry.kind)) ?? entryName.get("note")!)(`${slug(str(entry.name))}.md`)}`;
    entryFiles.set(entry.id, path);
    await sink.text(path, entryFile(entry, relationshipLines(str(entry.id), joined, names, places).map(lineText)));
  }

  await sink.text(`${dir}/scenes.md`, scenesFile(title, chapters, scenes, threads, payoffs));
  await sink.text(`${dir}/margin-notes.md`, notesFile(title, chapters, notes));
  await sink.text(`${dir}/cuts.md`, cutsFile(title, cuts));

  const letterFiles = new Map<unknown, string>();
  const letterLengths = new Map<unknown, number>();
  const missingLetters = new Set<unknown>();
  const letterWidth = Math.max(2, String(letters.length).length);
  for (const [i, letter] of letters.entries()) {
    const path = `${dir}/letters/${String(i + 1).padStart(letterWidth, "0")} ${slug(str(letter.name))}.md`;
    letterFiles.set(letter.id, path);
    const object = await env.BUCKET.get(letterKey(id, str(letter.id)));
    const content = object ? await object.text() : "";
    if (!object && Number(letter.word_count) > 0) missingLetters.add(letter.id);
    letterLengths.set(letter.id, content.length);
    await sink.text(path, ensureNewline(content));
  }

  const sentCopies = [];
  for (const snapshot of byProject(shelf.letter_snapshots, id)) {
    const path = `${dir}/sent-letters/${str(snapshot.id)}.md`;
    const object = await env.BUCKET.get(letterSnapshotKey(id, str(snapshot.letter_id), str(snapshot.id)));
    const content = object ? await object.text() : "";
    await sink.text(path, ensureNewline(content));
    sentCopies.push({ ...snapshot, file: path.slice(dir.length + 1), content_length: content.length, text_missing: !object });
  }
  const attachmentName = namer();
  const attachmentFiles = new Map<unknown, string | null>();
  for (const attachment of attachments) {
    const object = await env.BUCKET.get(attachmentKey(id, str(attachment.id)));
    if (!object?.body) {
      attachmentFiles.set(attachment.id, null);
      continue;
    }
    const path = `${dir}/attachments/${attachmentName(fileName(str(attachment.name)))}`;
    attachmentFiles.set(attachment.id, path);
    await sink.stream(path, object.body);
  }

  const inDir = (path: string | null | undefined) => (path ? path.slice(dir.length + 1) : null);
  const data = {
    format: "lantern-novel",
    format_version: DOWNLOAD_FORMAT,
    exported_at: exportedAt,
    project,
    acts,
    chapters: chapters.map((c, i) => {
      const blank = isEmpty.has(book.chapters[i]);
      return { ...c, file: inDir(book.chapters[i]), content_length: texts[i].content.length, empty: blank, text_missing: blank && words(c) > 0 };
    }),
    story_guide: entries.map((e) => ({ ...e, aliases: aliases(e.aliases), file: inDir(entryFiles.get(e.id)) })),
    // A restored novel has no series, so only those between two of its own entries can come back.
    relationships: relationships.filter((r) => r.to_entry_id)
      .map(({ to_series_entry_id: _series, series_entry_name: _name, ...r }) => r),
    scenes,
    threads,
    payoffs,
    tasks: byProject(shelf.tasks, id),
    margin_notes: notes,
    cuts,
    next_note: nextNoteFor(byProject(shelf.next_notes, id)[0]),
    spelling_choices: byProject(shelf.spelling_choices, id).map(({ project_id: _project, ...choice }) => choice),
    letters: letters.map((l) => ({
      ...l, file: inDir(letterFiles.get(l.id)), content_length: letterLengths.get(l.id), text_missing: missingLetters.has(l.id),
    })),
    letter_snapshots: sentCopies,
    attachments: attachments.map((a) => ({ ...a, file: inDir(attachmentFiles.get(a.id)) })),
    recipients,
    submissions: submissions.map((s) => ({ ...s, replies: shelf.replies.filter((r) => r.submission_id === s.id) })),
    publication: publicationFor(byProject(shelf.publications, id)[0], attachments),
    style_sheet: styleSheetFor(byProject(shelf.style_sheets, id)[0]),
  };
  await sink.text(`${dir}/lantern.json`, `${JSON.stringify(data, null, 2)}\n`);
  return empty;
}

export async function downloadEverything(_req: Request, env: Env): Promise<Response> {
  const shelf = await readShelf(env);
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  void (async () => {
    try {
      const sink = zipTo(writer);
      await sink.text("README.txt", README(day));
      const folder = namer();
      const empty: EmptyChapter[] = [];
      for (const project of shelf.projects) {
        empty.push(...await writeNovel(env, sink, shelf, project, folder(slug(str(project.title))), now.toISOString()));
      }
      if (empty.length) {
        await sink.text("Empty chapters.txt", emptyChaptersFile(day, empty));
        // Counts only: never titles or text.
        console.warn(JSON.stringify({
          event: "download_empty_chapters", empty: empty.length, missing: empty.filter((c) => c.words > 0).length,
        }));
      }
      await sink.end();
    } catch (e) {
      // A cut-short zip has no directory at its end, so it won't open as a finished download.
      console.error(JSON.stringify({ event: "download_failed", error: e instanceof Error ? e.name : "unknown" }));
      await writer.abort(e).catch(() => {});
    }
  })();

  return new Response(readable, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="Lantern ${day}.zip"`,
      "cache-control": "no-store",
    },
  });
}
