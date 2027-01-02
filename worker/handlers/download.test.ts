import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import { readImportFile } from "../../src/import/read";
import type { RestoreBackup } from "../../shared/restore";
import { chapterKey, letterKey, letterSnapshotKey, attachmentKey } from "../db";
import { MAX_RESTORE_BYTES, MAX_ZIP_EXPANSION_BYTES } from "../../shared/restore";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-12-01T00:00:00.000Z";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 255]);

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    INSERT INTO projects (id, title, created_at, updated_at) VALUES
      ('p', 'The Lamplighter', '${ts}', '${ts}'),
      ('q', 'The Lamplighter', '2026-12-02T00:00:00.000Z', '${ts}'),
      ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';
    UPDATE projects SET archived_at = '${ts}' WHERE id = 'q';
    INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('a1', 'p', 'Act One: Dusk', 0, '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, act_id, title, synopsis, position, version, created_at, updated_at, deleted_at) VALUES
      ('c1', 'p', 'a1', 'The Harbour?', 'Mara arrives.', 0, 3, '${ts}', '${ts}', NULL),
      ('c2', 'p', 'a1', 'Oil', '', 1, 1, '${ts}', '${ts}', NULL),
      ('cx', 'p', NULL, 'Cut', '', 2, 1, '${ts}', '${ts}', '${ts}'),
      ('q1', 'q', NULL, 'Only', '', 0, 1, '${ts}', '${ts}', NULL),
      ('g1', 'gone', NULL, 'Lost', '', 0, 1, '${ts}', '${ts}', NULL);
    INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES
      ('e1', 'p', 'character', 'Mara Vell', '["Mara"]', 'Keeps the lamps.', '${ts}', '${ts}'),
      ('e2', 'p', 'place', 'The Harbour', '[]', 'Cold.', '${ts}', '${ts}');
    INSERT INTO scenes (id, project_id, chapter_id, title, summary, pov, location, position, created_at, updated_at) VALUES
      ('s1', 'p', 'c1', 'Arrival', 'She steps off the boat.', 'Mara', 'The Harbour', 0, '${ts}', '${ts}'),
      ('s2', 'p', NULL, 'Someday', '', '', '', 1, '${ts}', '${ts}'),
      ('sx', 'p', 'cx', 'In a cut chapter', '', '', '', 2, '${ts}', '${ts}');
    INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, reader_name, created_at, updated_at) VALUES
      ('n1', 'p', 'c1', 'dark night', '', '', 'Too plain?', 'writer', '', '${ts}', '${ts}');
    INSERT INTO attachments (id, project_id, entry_id, name, content_type, bytes, position, created_at, updated_at) VALUES
      ('at1', 'p', 'e2', 'harbour map.png', 'image/png', 9, 0, '${ts}', '${ts}');
    INSERT INTO letters (id, project_id, kind, name, position, created_at, updated_at) VALUES
      ('l1', 'p', 'query', 'Query letter', 0, '${ts}', '${ts}');
    INSERT INTO recipients (id, project_id, kind, name, position, created_at, updated_at) VALUES
      ('r1', 'p', 'agent', 'A. Agent', 0, '${ts}', '${ts}');
    INSERT INTO submissions (id, project_id, recipient_id, sent_on, created_at, updated_at) VALUES
      ('sub1', 'p', 'r1', '2026-11-01', '${ts}', '${ts}');
    INSERT INTO submission_replies (id, submission_id, kind, on_day, note, created_at) VALUES
      ('rep1', 'sub1', 'request', '2026-11-20', 'Asked for the full', '${ts}');
  `);
  bucket.objects.set("projects/p/chapters/c1.md", "It was a dark night.\n\n***\n\nThe lamps were out.");
  bucket.objects.set("projects/p/chapters/c2.md", "Oil, and more oil.\n");
  bucket.objects.set("projects/p/chapters/cx.md", "Cut words.");
  bucket.objects.set("projects/q/chapters/q1.md", "Another book.");
  bucket.objects.set("projects/gone/chapters/g1.md", "Trashed words.");
  (bucket.objects as Map<string, unknown>).set("projects/p/attachments/at1", PNG);
  bucket.objects.set("projects/p/letters/l1.md", "Dear Agent,");
});

const download = () => worker.fetch(new Request("https://lantern.test/api/download"), env);

async function files(res: Response) {
  return unzipSync(new Uint8Array(await res.arrayBuffer()));
}

describe("Download everything", () => {
  it("zips every novel on the shelf, readable and as data", async () => {
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="Lantern \d{4}-\d{2}-\d{2}\.zip"$/);
    const zip = await files(res);
    const text = (path: string) => strFromU8(zip[path]);

    expect(Object.keys(zip).sort()).toEqual([
      "README.txt",
      "The Lamplighter 2/The Lamplighter 2.md",
      "The Lamplighter 2/chapters/01 Only.md",
      "The Lamplighter 2/cuts.md",
      "The Lamplighter 2/lantern.json",
      "The Lamplighter 2/margin-notes.md",
      "The Lamplighter 2/scenes.md",
      "The Lamplighter/The Lamplighter.md",
      "The Lamplighter/attachments/harbour map.png",
      "The Lamplighter/chapters/01 Act One Dusk/01 The Harbour.md",
      "The Lamplighter/chapters/01 Act One Dusk/02 Oil.md",
      "The Lamplighter/cuts.md",
      "The Lamplighter/lantern.json",
      "The Lamplighter/letters/01 Query letter.md",
      "The Lamplighter/margin-notes.md",
      "The Lamplighter/scenes.md",
      "The Lamplighter/story-guide/characters/Mara Vell.md",
      "The Lamplighter/story-guide/places/The Harbour.md",
    ]);
    // Chapter text is copied as written.
    expect(text("The Lamplighter/chapters/01 Act One Dusk/01 The Harbour.md")).toBe("It was a dark night.\n\n***\n\nThe lamps were out.\n");
    expect(zip["The Lamplighter/attachments/harbour map.png"]).toEqual(PNG);
    expect(text("The Lamplighter/story-guide/characters/Mara Vell.md")).toBe("# Mara Vell\n\nAlso called: Mara\n\nKeeps the lamps.\n");
    expect(text("The Lamplighter/scenes.md")).toContain("## The Harbour?\n\n### Arrival\n\n- Point of view: Mara\n- Location: The Harbour\n- Status: planned\n\nShe steps off the boat.");
    expect(text("The Lamplighter/scenes.md")).toContain("## Not in a chapter\n\n### Someday");
    expect(text("The Lamplighter/scenes.md")).not.toContain("In a cut chapter");
    expect(text("The Lamplighter/margin-notes.md")).toContain("> dark night\n\n**You**: Too plain?");
    expect(text("The Lamplighter/letters/01 Query letter.md")).toBe("Dear Agent,\n");
    expect(text("README.txt")).toContain("Import a manuscript");

    const data = JSON.parse(text("The Lamplighter/lantern.json"));
    expect(data).toMatchObject({ format: "lantern-novel", format_version: 2, project: { id: "p", title: "The Lamplighter" } });
    expect(data.chapters.map((c: { id: string; file: string; synopsis: string }) => [c.id, c.file, c.synopsis])).toEqual([
      ["c1", "chapters/01 Act One Dusk/01 The Harbour.md", "Mara arrives."],
      ["c2", "chapters/01 Act One Dusk/02 Oil.md", ""],
    ]);
    expect(data.story_guide[0]).toMatchObject({ name: "Mara Vell", aliases: ["Mara"], file: "story-guide/characters/Mara Vell.md" });
    expect(data.scenes.map((s: { id: string }) => s.id)).toEqual(["s1", "s2"]);
    expect(data.attachments[0]).toMatchObject({ entry_id: "e2", name: "harbour map.png", file: "attachments/harbour map.png" });
    expect(data.letters[0]).toMatchObject({ name: "Query letter", file: "letters/01 Query letter.md" });
    expect(data.submissions[0]).toMatchObject({ recipient_id: "r1", replies: [{ kind: "request", note: "Asked for the full" }] });
    expect(JSON.parse(text("The Lamplighter 2/lantern.json")).project.archived_at).toBe(ts);
    expect(Object.values(zip).some((bytes) => strFromU8(bytes).includes("Trashed words") || strFromU8(bytes).includes("Cut words"))).toBe(false);
  });

  it("imports back: each novel's chapters, acts and exact titles", async () => {
    const parsed = readImportFile("Lantern 2026-12-06.zip", new Uint8Array(await (await download()).arrayBuffer()));
    expect(parsed.kind).toBe("split");
    if (parsed.kind !== "split") return;
    expect(parsed.novels?.map((n) => n.title)).toEqual(["The Lamplighter", "The Lamplighter"]);
    expect(parsed.title).toBe("The Lamplighter");
    expect(parsed.acts).toEqual([{
      title: "Act One: Dusk",
      chapters: [
        { title: "The Harbour?", content: "It was a dark night.\n\n***\n\nThe lamps were out." },
        { title: "Oil", content: "Oil, and more oil.\n" },
      ],
    }]);
    expect(parsed.novels?.[1].acts).toEqual([{ title: "", chapters: [{ title: "Only", content: "Another book." }] }]);
  });

  const importId = "00000000-0000-4000-8000-000000000099";
  async function backup(): Promise<RestoreBackup> {
    const parsed = readImportFile("backup.zip", new Uint8Array(await (await download()).arrayBuffer()));
    if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore plan");
    return parsed.restore;
  }
  const restore = (b: RestoreBackup, id = importId) => worker.fetch(new Request("https://lantern.test/api/restores", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ importId: id, title: "Restored novel", backup: b }),
  }), env);
  const readRow = (table: string, project: string) => db.raw.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY position`).get(project) as Record<string, unknown>;

  describe("restoring a whole novel", () => {
    it("round-trips exact text and every linked record into a new novel", async () => {
      db.raw.exec(`PRAGMA foreign_keys = ON;
        UPDATE projects SET target_words = 90000, target_date = '2027-01-01', dialect = 'british' WHERE id = 'p';
        INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('empty', 'p', 'Empty act', 1, '${ts}', '${ts}');
        UPDATE scenes SET in_text = 1, anchor_head = 'It was a dark night.', anchor_tail = 'It was a dark night.',
          characters = 'Mara Vell, Captain', story_time = 'Day 2', story_kind = 'day', story_at = 1440, story_precision = 'day' WHERE id = 's1';
        UPDATE margin_notes SET author = 'reader', reader_name = 'An editor', resolved_at = '${ts}' WHERE id = 'n1';
        INSERT INTO attachments (id, project_id, scene_id, name, caption, content_type, bytes, position, created_at, updated_at)
          VALUES ('at2', 'p', 's2', 'Another map.png', 'A caption', 'image/png', 9, 0, '${ts}', '${ts}');
        INSERT INTO letter_snapshots (id, letter_id, version, word_count, reason, created_at)
          VALUES ('sent', 'l1', 2, 3, 'sent', '${ts}');
        UPDATE submissions SET query_snapshot_id = 'sent', milestone_id = 'lost', milestone_name = 'First draft', status = 'answered' WHERE id = 'sub1';
        INSERT INTO submissions (id, project_id, recipient_id, follows_id, sent_on, created_at, updated_at)
          VALUES ('sub2', 'p', 'r1', 'sub1', '2026-11-25', '${ts}', '${ts}');
        INSERT INTO project_tasks (id, project_id, title, notes, due_date, priority, chapter_id, created_at, updated_at)
          VALUES ('t1', 'p', 'Revise', 'Keep the voice', '2027-01-02', 'high', 'c1', '${ts}', '${ts}');
        INSERT INTO project_tasks (id, project_id, title, scene_id, completed_at, created_at, updated_at)
          VALUES ('t2', 'p', 'Check scene', 's1', '${ts}', '${ts}', '${ts}'),
                 ('t3', 'p', 'Check cut scene', 'sx', NULL, '${ts}', '${ts}');`);
      const manuscript = "\uFEFF  First.\r\n\r\n***\r\n\r\nLast.  \n\n";
      bucket.objects.set("projects/p/chapters/c1.md", manuscript);
      bucket.objects.set("projects/p/letters/l1.md", " \r\nDear Agent,\n\n");
      bucket.objects.set("projects/p/letters/l1/history/sent.md", "The actual sent copy.\r\n");
      (bucket.objects as Map<string, unknown>).set("projects/p/attachments/at2", PNG);
      const b = await backup();
      const response = await restore(b);
      expect(response.status).toBe(201);
      const result = await response.json() as { projectId: string; firstChapterId: string };
      const p = result.projectId;
      expect(p).not.toBe("p");
      expect(readRow("chapters", p)).toMatchObject({ id: result.firstChapterId, synopsis: "Mara arrives.", version: 0 });
      expect(bucket.objects.get(chapterKey(p, result.firstChapterId))).toBe(manuscript);
      expect(db.raw.prepare("SELECT title, target_words, target_date, dialect FROM projects WHERE id = ?").get(p))
        .toEqual({ title: "Restored novel", target_words: 90000, target_date: "2027-01-01", dialect: "british" });
      expect(db.raw.prepare("SELECT title FROM acts WHERE project_id = ? ORDER BY position").all(p))
        .toEqual([{ title: "Act One: Dusk" }, { title: "Empty act" }]);
      const scene = readRow("scenes", p);
      expect(scene).toMatchObject({ chapter_id: result.firstChapterId, in_text: 1, anchor_head: "It was a dark night.", characters: "Mara Vell, Captain", story_at: 1440 });
      expect(scene.id).not.toBe("s1");
      const restoredTasks = db.raw.prepare("SELECT title, notes, due_date, priority, chapter_id, scene_id, completed_at FROM project_tasks WHERE project_id = ? ORDER BY title").all(p);
      expect(restoredTasks).toEqual([
        { title: "Check cut scene", notes: "", due_date: null, priority: "normal", chapter_id: null, scene_id: null, completed_at: null },
        { title: "Check scene", notes: "", due_date: null, priority: "normal", chapter_id: null, scene_id: scene.id, completed_at: ts },
        { title: "Revise", notes: "Keep the voice", due_date: "2027-01-02", priority: "high", chapter_id: result.firstChapterId, scene_id: null, completed_at: null },
      ]);
      expect(db.raw.prepare("SELECT chapter_id FROM scenes WHERE project_id = ? AND title = 'Someday'").get(p)).toEqual({ chapter_id: null });
      const note = db.raw.prepare("SELECT * FROM margin_notes WHERE project_id = ?").get(p);
      expect(note).toMatchObject({ chapter_id: result.firstChapterId, quote: "dark night", body: "Too plain?", author: "reader", reader_name: "An editor", share_id: null, resolved_at: ts });
      const entry = db.raw.prepare("SELECT * FROM bible_entries WHERE project_id = ? AND kind = 'character'").get(p);
      expect(entry).toMatchObject({ name: "Mara Vell", aliases: '["Mara"]', body: "Keeps the lamps." });
      const attachments = db.raw.prepare(`SELECT a.*, b.name AS entry_name, s.title AS scene_title FROM attachments a
        LEFT JOIN bible_entries b ON b.id = a.entry_id LEFT JOIN scenes s ON s.id = a.scene_id WHERE a.project_id = ? ORDER BY a.name`).all(p) as Record<string, unknown>[];
      expect(attachments).toHaveLength(2);
      expect(attachments[0]).toMatchObject({ scene_title: "Someday", has_thumb: 0, caption: "A caption" });
      expect(attachments[1]).toMatchObject({ entry_name: "The Harbour", has_thumb: 0 });
      for (const a of attachments) expect(bucket.objects.get(attachmentKey(p, String(a.id)))).toEqual(PNG);
      const l = readRow("letters", p);
      expect(bucket.objects.get(letterKey(p, String(l.id)))).toBe(" \r\nDear Agent,\n\n");
      const sub = db.raw.prepare("SELECT * FROM submissions WHERE project_id = ? ORDER BY sent_on").all(p) as Record<string, unknown>[];
      const r = readRow("recipients", p);
      expect(sub[0]).toMatchObject({ recipient_id: r.id, milestone_id: null, milestone_name: "First draft", status: "answered" });
      expect(sub[1].follows_id).toBe(sub[0].id);
      expect(db.raw.prepare("SELECT * FROM submission_replies WHERE submission_id = ?").get(String(sub[0].id)))
        .toMatchObject({ kind: "request", note: "Asked for the full" });
      expect(bucket.objects.get(letterSnapshotKey(p, String(l.id), String(sub[0].query_snapshot_id)))).toBe("The actual sent copy.\r\n");
      for (const table of ["daily_words", "writing_activity", "chapter_snapshots"]) {
        expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      }
      expect(bucket.objects.get("projects/p/chapters/c1.md")).toBe(manuscript);
      const again = await restore(b);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(result);
      expect((await restore({ ...b, project: { ...b.project, title: "Different data" } })).status).toBe(409);
    });

    describe("with a note for next time", () => {
      const left = "2026-12-05T00:00:00.000Z";
      const addNote = (project: string, chapter: string | null, text: string) =>
        db.raw.prepare("INSERT INTO next_notes (project_id, chapter_id, body, updated_at) VALUES (?, ?, ?, ?)").run(project, chapter, text, left);
      const noteIn = (zip: Record<string, Uint8Array>, folder = "The Lamplighter") => JSON.parse(strFromU8(zip[`${folder}/lantern.json`])).next_note;

      it("goes out in lantern.json alone and comes back tied to the new copy's chapter", async () => {
        db.raw.exec("PRAGMA foreign_keys = ON");
        addNote("p", "c2", "Mara finds\nthe zanzibar key");
        const zip = await files(await download());
        expect(noteIn(zip)).toEqual({ chapter_id: "c2", body: "Mara finds\nthe zanzibar key", updated_at: left });
        expect(noteIn(zip, "The Lamplighter 2")).toBeNull();
        for (const [path, bytes] of Object.entries(zip)) {
          if (path !== "The Lamplighter/lantern.json") expect(strFromU8(bytes), path).not.toContain("zanzibar");
        }
        const response = await restore(await backup());
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        const second = db.raw.prepare("SELECT id FROM chapters WHERE project_id = ? AND title = 'Oil'").get(projectId) as { id: string };
        expect(second.id).not.toBe("c2");
        expect({ ...db.raw.prepare("SELECT * FROM next_notes WHERE project_id = ?").get(projectId) })
          .toEqual({ project_id: projectId, chapter_id: second.id, body: "Mara finds\nthe zanzibar key", updated_at: left });
      });

      it("keeps the note when its chapter is deleted, and leaves out a deleted novel's", async () => {
        addNote("p", "cx", "Still here");
        addNote("gone", "g1", "From a deleted novel");
        const zip = await files(await download());
        expect(noteIn(zip)).toEqual({ chapter_id: null, body: "Still here", updated_at: left });
        expect(Object.values(zip).some((bytes) => strFromU8(bytes).includes("From a deleted novel"))).toBe(false);
        expect((await restore(await backup())).status).toBe(201);
      });

      it("still opens a ZIP from before there was one, and refuses a damaged note", async () => {
        addNote("p", "c1", "Here");
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { next_note: _note, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.next_note).toBeNull();
        const { next_note: _none, ...request } = parsed.restore;
        expect((await restore(request as RestoreBackup)).status).toBe(201);
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM next_notes").get()).toEqual({ n: 1 });

        const b = await backup();
        expect((await restore({ ...b, next_note: { ...b.next_note!, chapter_id: "elsewhere" } }, crypto.randomUUID())).status).toBe(400);
        expect((await restore({ ...b, next_note: { ...b.next_note!, body: "" } }, crypto.randomUUID())).status).toBe(400);
        expect((await restore({ ...b, next_note: { ...b.next_note!, body: "x".repeat(501) } }, crypto.randomUUID())).status).toBe(413);
      });
    });

    describe("with spellings decided", () => {
      const grey = { pair: "gray\ngrey", keep: "grey", created_at: "2026-12-01T00:00:00.000Z" };
      const cafe = { pair: "cafe\ncafé", keep: null, created_at: "2026-12-02T00:00:00.000Z" };
      beforeEach(() => {
        const add = db.raw.prepare("INSERT INTO spelling_choices (project_id, pair, keep, created_at) VALUES (?, ?, ?, ?)");
        for (const { pair, keep, created_at } of [grey, cafe]) add.run("p", pair, keep, created_at);
        add.run("gone", "color\ncolour", "color", grey.created_at);
      });

      it("brings them back exactly, and leaves out a deleted novel's", async () => {
        const b = await backup();
        expect(b.spelling_choices).toEqual([cafe, grey]);
        const response = await restore(b);
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        const rows = db.raw.prepare("SELECT pair, keep, created_at FROM spelling_choices WHERE project_id = ? ORDER BY pair").all(projectId);
        expect(rows.map((r) => ({ ...r }))).toEqual([cafe, grey]);
      });

      it("still opens a ZIP from before there were any, and refuses a damaged list", async () => {
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { spelling_choices: _choices, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.spelling_choices).toEqual([]);
        const { spelling_choices: _none, ...request } = parsed.restore;
        expect((await restore(request as RestoreBackup)).status).toBe(201);

        const b = await backup();
        for (const choices of [[grey, grey], [{ ...grey, keep: "blue" }], [{ ...grey, pair: "grey" }], [{ ...grey, pair: "grey\ngray" }]]) {
          expect((await restore({ ...b, spelling_choices: choices }, crypto.randomUUID())).status).toBe(400);
        }
      });
    });

    it("keeps when a character was born, and opens a ZIP from before that was there", async () => {
      db.raw.exec("UPDATE bible_entries SET born = '14 June 1862' WHERE id = 'e1'; UPDATE bible_entries SET born = 'left from a character' WHERE id = 'e2'");
      const zip = await files(await download());
      expect(strFromU8(zip["The Lamplighter/story-guide/characters/Mara Vell.md"])).toBe("# Mara Vell\n\nAlso called: Mara\n\nBorn: 14 June 1862\n\nKeeps the lamps.\n");
      // Out of sight on a place, but not lost.
      expect(strFromU8(zip["The Lamplighter/story-guide/places/The Harbour.md"])).not.toContain("Born");
      const born = (id: string) => db.raw.prepare("SELECT name, born FROM bible_entries WHERE project_id = ? ORDER BY name").all(id).map((r) => ({ ...r }));
      const response = await restore(await backup());
      expect(response.status).toBe(201);
      expect(born((await response.json() as { projectId: string }).projectId))
        .toEqual([{ name: "Mara Vell", born: "14 June 1862" }, { name: "The Harbour", born: "left from a character" }]);

      const path = "The Lamplighter/lantern.json";
      const older = JSON.parse(strFromU8(zip[path]));
      for (const entry of older.story_guide) delete entry.born;
      zip[path] = strToU8(JSON.stringify(older));
      const parsed = readImportFile("older.zip", zipSync(zip));
      if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
      const again = await restore(parsed.restore, crypto.randomUUID());
      expect(again.status).toBe(201);
      expect(born((await again.json() as { projectId: string }).projectId)).toEqual([{ name: "Mara Vell", born: "" }, { name: "The Harbour", born: "" }]);
    });

    describe("with cuts", () => {
      const passage = "  She never\r\n\r\nlit the *last* lamp.  \n";
      beforeEach(() => {
        const add = db.raw.prepare(`INSERT INTO cuts
          (id, project_id, chapter_id, chapter_title, body, word_count, note, put_back_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 6, ?, ?, ?, ?)`);
        const day = (n: number) => `2026-12-0${n}T00:00:00.000Z`;
        add.run("k1", "p", "c1", "The Harbour, then", passage, "Keep for the end", day(5), day(1), day(5));
        add.run("k2", "p", "cx", "Cut", "From a deleted chapter.", "", null, day(2), day(2));
        add.run("k3", "p", null, "Long gone", "From a chapter gone for good.", "", null, day(3), day(3));
        add.run("k4", "gone", "g1", "Lost", "From a deleted novel.", "", null, day(4), day(4));
      });

      it("lists them in cuts.md and lantern.json, leaving out deleted chapters and novels", async () => {
        const zip = await files(await download());
        expect(strFromU8(zip["The Lamplighter/cuts.md"])).toBe([
          "# Cuts from The Lamplighter",
          "## The Harbour, then, 2026-12-01", "**Put back:** 2026-12-05", "**Note:** Keep for the end", passage,
          "## Cut, 2026-12-02", "From a deleted chapter.",
          "## Long gone, 2026-12-03", "From a chapter gone for good.",
        ].join("\n\n") + "\n");
        expect(strFromU8(zip["The Lamplighter 2/cuts.md"])).toBe("# Cuts from The Lamplighter\n\nNo cuts.\n");
        const data = JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"]));
        expect(data.format_version).toBe(2);
        expect(data.cuts.map((c: { id: string; chapter_id: string | null }) => [c.id, c.chapter_id])).toEqual([["k1", "c1"], ["k2", null], ["k3", null]]);
        // In the book's own files and everything else readable, a cut never appears.
        for (const [path, bytes] of Object.entries(zip)) {
          expect(strFromU8(bytes)).not.toContain("From a deleted novel");
          if (!/(cuts\.md|lantern\.json)$/.test(path)) expect(strFromU8(bytes)).not.toContain("From a chapter gone");
        }
      });

      it("brings them back exactly, tied to the new copy's chapters", async () => {
        db.raw.exec("PRAGMA foreign_keys = ON");
        const b = await backup();
        const response = await restore(b);
        expect(response.status).toBe(201);
        const { projectId, firstChapterId } = await response.json() as { projectId: string; firstChapterId: string };
        const rows = db.raw.prepare("SELECT * FROM cuts WHERE project_id = ? ORDER BY created_at").all(projectId) as Record<string, unknown>[];
        expect(rows).toHaveLength(3);
        expect(rows[0]).toMatchObject({
          chapter_id: firstChapterId, chapter_title: "The Harbour, then", body: passage, word_count: 6, note: "Keep for the end",
          put_back_at: "2026-12-05T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-05T00:00:00.000Z",
        });
        expect(rows[1]).toMatchObject({ chapter_id: null, chapter_title: "Cut", body: "From a deleted chapter.", word_count: 4, put_back_at: null });
        expect(rows[2]).toMatchObject({ chapter_id: null, chapter_title: "Long gone" });
        expect(rows.map((r) => r.id)).not.toContain("k1");
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM cuts WHERE project_id = 'p'").get()).toEqual({ n: 3 });
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM daily_words").get()).toEqual({ n: 0 });
      });

      it("still opens a ZIP from before there were cuts, and refuses a damaged list", async () => {
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { cuts: _cuts, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        delete zip["The Lamplighter/cuts.md"];
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.cuts).toEqual([]);
        // The Worker accepts the request without the list too, as from a page opened before the update.
        const { cuts: _none, ...request } = parsed.restore;
        const response = await restore(request as RestoreBackup);
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM cuts WHERE project_id = ?").get(projectId)).toEqual({ n: 0 });

        const b = await backup();
        expect((await restore({ ...b, cuts: [{ ...b.cuts[0], chapter_id: "elsewhere" }] }, crypto.randomUUID())).status).toBe(400);
        expect((await restore({ ...b, cuts: [b.cuts[0], b.cuts[0]] }, crypto.randomUUID())).status).toBe(400);
        expect((await restore({ ...b, cuts: [{ ...b.cuts[0], body: "x".repeat(50_001) }] }, crypto.randomUUID())).status).toBe(413);
      });
    });

    describe("with plot threads", () => {
      beforeEach(() => {
        db.raw.exec(`
          INSERT INTO plot_threads (id, project_id, name, note, position, created_at, updated_at) VALUES
            ('t1', 'p', 'The debt', 'Owed to Tom.', 1, '${ts}', '${ts}'), ('t2', 'p', 'Mara and Tom', '', 0, '${ts}', '${ts}'),
            ('t3', 'p', 'Only in a cut chapter', '', 2, '${ts}', '${ts}'), ('tq', 'q', 'The debt', '', 0, '${ts}', '${ts}'),
            ('tg', 'gone', 'Trashed thread', '', 0, '${ts}', '${ts}');
          INSERT INTO scene_threads (scene_id, thread_id, resolves) VALUES
            ('s1', 't1', 1), ('s1', 't2', 0), ('s2', 't1', 0), ('sx', 't1', 1), ('sx', 't3', 0);
        `);
      });

      it("lists them in lantern.json and names each card's in scenes.md, leaving out cards the ZIP leaves out", async () => {
        const zip = await files(await download());
        const data = JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"]));
        expect(data.format_version).toBe(2);
        const times = { project_id: "p", created_at: ts, updated_at: ts };
        expect(data.threads).toEqual([
          { id: "t2", name: "Mara and Tom", note: "", position: 0, ...times, scenes: [{ scene_id: "s1", resolves: 0 }] },
          { id: "t1", name: "The debt", note: "Owed to Tom.", position: 1, ...times, scenes: [{ scene_id: "s1", resolves: 1 }, { scene_id: "s2", resolves: 0 }] },
          { id: "t3", name: "Only in a cut chapter", note: "", position: 2, ...times, scenes: [] },
        ]);
        const scenes = strFromU8(zip["The Lamplighter/scenes.md"]);
        expect(scenes).toContain("- Status: planned\n- Threads: Mara and Tom, The debt (resolved here)\n\nShe steps off the boat.");
        expect(scenes).toContain("### Someday\n\n- Status: planned\n- Threads: The debt\n");
        // In the book's own files, a thread never appears.
        for (const [path, bytes] of Object.entries(zip)) {
          expect(strFromU8(bytes)).not.toContain("Trashed thread");
          if (!/(scenes\.md|lantern\.json)$/.test(path)) expect(strFromU8(bytes), path).not.toContain("The debt");
        }
      });

      it("brings them back on the new copy's cards", async () => {
        db.raw.exec("PRAGMA foreign_keys = ON");
        const response = await restore(await backup());
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT name, note, position, created_at, updated_at FROM plot_threads WHERE project_id = ? ORDER BY position").all(projectId)).toEqual([
          { name: "Mara and Tom", note: "", position: 0, created_at: ts, updated_at: ts },
          { name: "The debt", note: "Owed to Tom.", position: 1, created_at: ts, updated_at: ts },
          { name: "Only in a cut chapter", note: "", position: 2, created_at: ts, updated_at: ts },
        ]);
        expect(db.raw.prepare(`SELECT s.title, t.name, st.resolves FROM scene_threads st
          JOIN scenes s ON s.id = st.scene_id JOIN plot_threads t ON t.id = st.thread_id
          WHERE s.project_id = ? AND t.project_id = s.project_id ORDER BY s.title, t.position`).all(projectId)).toEqual([
          { title: "Arrival", name: "Mara and Tom", resolves: 0 }, { title: "Arrival", name: "The debt", resolves: 1 },
          { title: "Someday", name: "The debt", resolves: 0 },
        ]);
        // The novel it was copied from keeps its own.
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM scene_threads WHERE thread_id IN ('t1', 't2', 't3')").get()).toEqual({ n: 5 });
      });

      it("still opens a ZIP from before there were threads, and refuses a damaged list", async () => {
        const b = await backup();
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { threads: _threads, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.threads).toEqual([]);
        const { threads: _none, ...request } = parsed.restore;
        const response = await restore(request as RestoreBackup);
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM plot_threads WHERE project_id = ?").get(projectId)).toEqual({ n: 0 });

        const [first, second] = b.threads;
        for (const threads of [
          [{ ...first, scenes: [{ scene_id: "elsewhere", resolves: 0 }] }],
          [{ ...first, scenes: [first.scenes[0], first.scenes[0]] }],
          [first, first],
          [first, { ...second, name: first.name.toUpperCase() }],
        ]) expect((await restore({ ...b, threads } as RestoreBackup, crypto.randomUUID())).status).toBe(400);
      });
    });

    describe("with plants and payoffs", () => {
      beforeEach(() => {
        db.raw.exec(`
          INSERT INTO payoffs (id, project_id, name, note, left_open, created_at, updated_at) VALUES
            ('k1', 'p', 'The brass key', 'In the lamp.', 1, '${ts}', '${ts}'), ('k2', 'p', 'Tom''s lie', '', 0, '${ts}', '${ts}'),
            ('k3', 'p', 'Only in a cut chapter', '', 0, '${ts}', '${ts}'), ('kq', 'q', 'The brass key', '', 0, '${ts}', '${ts}'),
            ('kg', 'gone', 'Trashed secret', '', 0, '${ts}', '${ts}');
          INSERT INTO scene_payoffs (scene_id, payoff_id, role) VALUES
            ('s1', 'k1', 'plant'), ('s1', 'k2', 'pay'), ('s2', 'k1', 'remind'), ('sx', 'k1', 'pay'), ('sx', 'k3', 'plant');
        `);
      });

      it("lists them in lantern.json and each card's in scenes.md, leaving out cards the ZIP leaves out", async () => {
        const zip = await files(await download());
        const data = JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"]));
        expect(data.format_version).toBe(2);
        const times = { project_id: "p", created_at: ts, updated_at: ts };
        expect(data.payoffs).toEqual([
          { id: "k1", name: "The brass key", note: "In the lamp.", left_open: 1, ...times, scenes: [{ scene_id: "s1", role: "plant" }, { scene_id: "s2", role: "remind" }] },
          { id: "k2", name: "Tom's lie", note: "", left_open: 0, ...times, scenes: [{ scene_id: "s1", role: "pay" }] },
          { id: "k3", name: "Only in a cut chapter", note: "", left_open: 0, ...times, scenes: [] },
        ]);
        const scenes = strFromU8(zip["The Lamplighter/scenes.md"]);
        expect(scenes).toContain("- Status: planned\n- Plants: The brass key\n- Pays off: Tom's lie\n\nShe steps off the boat.");
        expect(scenes).toContain("### Someday\n\n- Status: planned\n- Reminds: The brass key\n");
        // In the book's own files, none of them ever appears.
        for (const [path, bytes] of Object.entries(zip)) {
          expect(strFromU8(bytes)).not.toContain("Trashed secret");
          if (!/(scenes\.md|lantern\.json)$/.test(path)) expect(strFromU8(bytes), path).not.toContain("The brass key");
        }
      });

      it("brings them back on the new copy's cards", async () => {
        db.raw.exec("PRAGMA foreign_keys = ON");
        const response = await restore(await backup());
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT name, note, left_open, created_at, updated_at FROM payoffs WHERE project_id = ? ORDER BY name").all(projectId)).toEqual([
          { name: "Only in a cut chapter", note: "", left_open: 0, created_at: ts, updated_at: ts },
          { name: "The brass key", note: "In the lamp.", left_open: 1, created_at: ts, updated_at: ts },
          { name: "Tom's lie", note: "", left_open: 0, created_at: ts, updated_at: ts },
        ]);
        expect(db.raw.prepare(`SELECT s.title, k.name, sp.role FROM scene_payoffs sp
          JOIN scenes s ON s.id = sp.scene_id JOIN payoffs k ON k.id = sp.payoff_id
          WHERE s.project_id = ? AND k.project_id = s.project_id ORDER BY s.title, k.name`).all(projectId)).toEqual([
          { title: "Arrival", name: "The brass key", role: "plant" }, { title: "Arrival", name: "Tom's lie", role: "pay" },
          { title: "Someday", name: "The brass key", role: "remind" },
        ]);
        // The novel it was copied from keeps its own.
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM scene_payoffs WHERE payoff_id IN ('k1', 'k2', 'k3')").get()).toEqual({ n: 5 });
      });

      it("still opens a ZIP from before there were any, and refuses a damaged list", async () => {
        const b = await backup();
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { payoffs: _payoffs, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.payoffs).toEqual([]);
        const { payoffs: _none, ...request } = parsed.restore;
        const response = await restore(request as RestoreBackup);
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM payoffs WHERE project_id = ?").get(projectId)).toEqual({ n: 0 });

        const [first, second] = b.payoffs;
        for (const payoffs of [
          [{ ...first, scenes: [{ scene_id: "elsewhere", role: "plant" }] }],
          [{ ...first, scenes: [{ ...first.scenes[0], role: "hint" }] }],
          [{ ...first, scenes: [first.scenes[0], first.scenes[0]] }],
          [first, first],
          [first, { ...second, name: first.name.toUpperCase() }],
        ]) expect((await restore({ ...b, payoffs } as RestoreBackup, crypto.randomUUID())).status).toBe(400);
      });
    });

    describe("with relationships", () => {
      beforeEach(() => {
        db.raw.exec(`
          INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at, deleted_at) VALUES
            ('e3', 'p', 'character', 'Tom Hale', '${ts}', '${ts}', NULL), ('ex', 'p', 'character', 'Deleted', '${ts}', '${ts}', '${ts}');
          INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '${ts}', '${ts}'), ('left', 'Left', 1, '${ts}', '${ts}');
          INSERT INTO series_books (project_id, series_id, position, added_at) VALUES ('p', 's', 0, '${ts}');
          INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES
            ('sea', 's', 'place', 'The Sea', '${ts}', '${ts}'), ('far', 'left', 'place', 'Far Away', '${ts}', '${ts}');
          INSERT INTO entry_relationships (id, project_id, from_id, to_entry_id, to_series_entry_id, label, back_label, created_at, updated_at) VALUES
            ('r1', 'p', 'e1', 'e3', NULL, 'sister of', 'brother of', '2026-12-01', '${ts}'),
            ('r2', 'p', 'e1', 'e2', NULL, 'lives at', '', '2026-12-02', '${ts}'),
            ('r3', 'p', 'e1', NULL, 'sea', 'afraid of', '', '2026-12-03', '${ts}'),
            ('r4', 'p', 'e1', 'ex', NULL, 'enemy of', '', '2026-12-04', '${ts}'),
            ('r5', 'p', 'e1', NULL, 'far', 'exile from', '', '2026-12-05', '${ts}');
        `);
      });

      it("lists them all by name in each entry's file, and those between the novel's entries in lantern.json", async () => {
        const zip = await files(await download());
        const file = (path: string) => strFromU8(zip[`The Lamplighter/story-guide/${path}`]);
        expect(file("characters/Mara Vell.md")).toBe(
          "# Mara Vell\n\nAlso called: Mara\n\nKeeps the lamps.\n\n## Relationships\n\n- sister of Tom Hale\n- lives at The Harbour\n- afraid of The Sea\n",
        );
        expect(file("characters/Tom Hale.md")).toBe("# Tom Hale\n\n## Relationships\n\n- brother of Mara Vell\n");
        expect(file("places/The Harbour.md")).toBe("# The Harbour\n\nCold.\n\n## Relationships\n\n- Mara Vell: lives at The Harbour\n");
        const data = JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"]));
        expect(data.format_version).toBe(2);
        expect(data.relationships).toEqual([
          { id: "r1", project_id: "p", from_id: "e1", to_entry_id: "e3", label: "sister of", back_label: "brother of", from_chapter_id: null, until_chapter_id: null, created_at: "2026-12-01", updated_at: ts },
          { id: "r2", project_id: "p", from_id: "e1", to_entry_id: "e2", label: "lives at", back_label: "", from_chapter_id: null, until_chapter_id: null, created_at: "2026-12-02", updated_at: ts },
        ]);
        // Nowhere in the book's own files.
        for (const [path, bytes] of Object.entries(zip)) {
          if (!/(story-guide\/.*|lantern\.json)$/.test(path)) expect(strFromU8(bytes), path).not.toContain("sister of");
        }
      });

      it("brings those between the novel's entries back on the new copy's entries", async () => {
        db.raw.exec("PRAGMA foreign_keys = ON");
        const response = await restore(await backup());
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare(`SELECT f.name AS "from", t.name AS "to", r.label, r.back_label, r.created_at, f.project_id = r.project_id AND t.project_id = r.project_id AS own
          FROM entry_relationships r JOIN bible_entries f ON f.id = r.from_id JOIN bible_entries t ON t.id = r.to_entry_id
          WHERE r.project_id = ? ORDER BY r.created_at`).all(projectId)).toEqual([
          { from: "Mara Vell", to: "Tom Hale", label: "sister of", back_label: "brother of", created_at: "2026-12-01", own: 1 },
          { from: "Mara Vell", to: "The Harbour", label: "lives at", back_label: "", created_at: "2026-12-02", own: 1 },
        ]);
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM entry_relationships WHERE project_id = 'p'").get()).toEqual({ n: 5 });
      });

      it("says which chapters they hold in, and brings those back on the new copy's chapters", async () => {
        db.raw.exec(`PRAGMA foreign_keys = ON;
          UPDATE entry_relationships SET from_chapter_id = 'c1', until_chapter_id = 'c2' WHERE id = 'r1';
          UPDATE entry_relationships SET from_chapter_id = 'cx', until_chapter_id = 'c2' WHERE id = 'r2';
          UPDATE entry_relationships SET from_chapter_id = 'c2' WHERE id = 'r3'`);
        const zip = await files(await download());
        const title = (db.raw.prepare("SELECT title FROM chapters WHERE id = 'c1'").get() as { title: string }).title;
        expect(strFromU8(zip["The Lamplighter/story-guide/characters/Mara Vell.md"])).toContain(
          `- sister of Tom Hale, from chapter 1, ${title}, until chapter 2, Oil\n- lives at The Harbour, from a deleted chapter, until chapter 2, Oil\n- afraid of The Sea, from chapter 2, Oil\n`);
        const response = await restore(await backup());
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        // The deleted chapter isn't in the ZIP, so that side is left out.
        expect(db.raw.prepare(`SELECT r.label, f.title AS "from", u.title AS until, r.from_chapter_id IS NULL AS open
          FROM entry_relationships r LEFT JOIN chapters f ON f.id = r.from_chapter_id AND f.project_id = r.project_id
          LEFT JOIN chapters u ON u.id = r.until_chapter_id AND u.project_id = r.project_id
          WHERE r.project_id = ? ORDER BY r.created_at`).all(projectId)).toEqual([
          { label: "sister of", from: title, until: "Oil", open: 0 }, { label: "lives at", from: null, until: "Oil", open: 1 },
        ]);
      });

      it("opens a ZIP from before relationships had chapters", async () => {
        const b = await backup();
        const relationships = b.relationships.map(({ from_chapter_id: _from, until_chapter_id: _until, ...r }) => r);
        const response = await restore({ ...b, relationships } as RestoreBackup);
        expect(response.status).toBe(201);
        const { projectId } = await response.json() as { projectId: string };
        expect(db.raw.prepare("SELECT DISTINCT from_chapter_id AS f, until_chapter_id AS u FROM entry_relationships WHERE project_id = ?").all(projectId))
          .toEqual([{ f: null, u: null }]);
      });

      it("still opens a ZIP from before there were relationships, and refuses a damaged list", async () => {
        const b = await backup();
        const zip = await files(await download());
        const path = "The Lamplighter/lantern.json";
        const { relationships: _relationships, ...older } = JSON.parse(strFromU8(zip[path]));
        zip[path] = strToU8(JSON.stringify(older));
        const parsed = readImportFile("older.zip", zipSync(zip));
        if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
        expect(parsed.restore.relationships).toEqual([]);
        const { relationships: _none, ...request } = parsed.restore;
        expect((await restore(request as RestoreBackup)).status).toBe(201);

        const [first] = b.relationships;
        for (const relationships of [
          [{ ...first, to_entry_id: "elsewhere" }], [{ ...first, from_id: "elsewhere" }], [{ ...first, to_entry_id: first.from_id }],
          [first, first], [{ ...first, label: "" }],
        ]) expect((await restore({ ...b, relationships } as RestoreBackup, crypto.randomUUID())).status).toBe(400);
      });
    });

    it("carries publication pages and settings, pointing the cover at the restored image", async () => {
      db.raw.exec(`PRAGMA foreign_keys = ON;
        INSERT INTO attachments (id, project_id, scene_id, name, caption, content_type, bytes, position, created_at, updated_at)
          VALUES ('at2', 'p', 's2', 'Cover.png', '', 'image/png', 9, 0, '${ts}', '${ts}');
        INSERT INTO publications (project_id, dedication, author, series, language, trim, cover_id, version)
          VALUES ('p', 'For M.', 'A. Writer', 'Harbour Lights', 'en-GB', 'a5', 'at2', 4);`);
      (bucket.objects as Map<string, unknown>).set("projects/p/attachments/at2", PNG);
      const b = await backup();
      expect(b.publication).toMatchObject({ dedication: "For M.", trim: "a5", cover_id: "at2" });
      const response = await restore(b);
      expect(response.status).toBe(201);
      const { projectId } = await response.json() as { projectId: string };
      const cover = db.raw.prepare("SELECT id FROM attachments WHERE project_id = ? AND name = 'Cover.png'").get(projectId) as { id: string };
      expect(db.raw.prepare("SELECT * FROM publications WHERE project_id = ?").get(projectId)).toMatchObject({
        dedication: "For M.", author: "A. Writer", series: "Harbour Lights", language: "en-GB", trim: "a5", cover_id: cover.id, version: 1,
      });
      // A ZIP from before publication pages existed still restores, without a row.
      const { publication: _publication, ...older } = b;
      const restoredOlder = await restore(older as RestoreBackup, crypto.randomUUID());
      expect(restoredOlder.status).toBe(201);
      const olderId = (await restoredOlder.json() as { projectId: string }).projectId;
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM publications WHERE project_id = ?").get(olderId)).toEqual({ n: 0 });
      // A cover that isn't in the backup is refused before anything is written.
      expect((await restore({ ...b, publication: { ...b.publication!, cover_id: "elsewhere" } }, crypto.randomUUID())).status).toBe(400);
    });

    it("carries style rules and the names left out, which get the restored entries' ids", async () => {
      db.raw.exec(`PRAGMA foreign_keys = ON;
        INSERT INTO style_sheets (project_id, rules, hidden, version, updated_at)
          VALUES ('p', 'No comma before *too*.', '["e2",{"id":"e1","alias":"Mara"},"series-entry"]', 4, '${ts}');`);
      const b = await backup();
      expect(b.style_sheet).toEqual({ rules: "No comma before *too*.", hidden: ["e2", { id: "e1", alias: "Mara" }, "series-entry"] });
      const response = await restore(b);
      expect(response.status).toBe(201);
      const { projectId } = await response.json() as { projectId: string };
      const entry = (name: string) =>
        (db.raw.prepare("SELECT id FROM bible_entries WHERE project_id = ? AND name = ?").get(projectId, name) as { id: string }).id;
      const row = db.raw.prepare("SELECT rules, hidden, version FROM style_sheets WHERE project_id = ?").get(projectId) as { hidden: string };
      expect(row).toMatchObject({ rules: "No comma before *too*.", version: 1 });
      // A series entry isn't in the ZIP, so its id stays and still works if the copy joins that series.
      expect(JSON.parse(row.hidden)).toEqual([entry("The Harbour"), { id: entry("Mara Vell"), alias: "Mara" }, "series-entry"]);
      expect(entry("The Harbour")).not.toBe("e2");

      // A ZIP from before style sheets still restores, without a row.
      const { style_sheet: _sheet, ...older } = b;
      const restoredOlder = await restore(older as RestoreBackup, crypto.randomUUID());
      expect(restoredOlder.status).toBe(201);
      const olderId = (await restoredOlder.json() as { projectId: string }).projectId;
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM style_sheets WHERE project_id = ?").get(olderId)).toEqual({ n: 0 });
      // A damaged list is refused before anything is written.
      for (const hidden of [[1], [{ id: "e1" }], [""]]) {
        expect((await restore({ ...b, style_sheet: { rules: "", hidden } } as RestoreBackup, crypto.randomUUID())).status).toBe(400);
      }
    });

    it("leaves out a cover whose image isn't in the download", async () => {
      db.raw.exec(`INSERT INTO publications (project_id, author, cover_id) VALUES ('p', 'A. Writer', NULL);
        INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at, deleted_at)
          VALUES ('gone', 'p', 'thing', 'Gone', '[]', '', '${ts}', '${ts}', '${ts}');
        INSERT INTO attachments (id, project_id, entry_id, name, caption, content_type, bytes, position, created_at, updated_at)
          VALUES ('hidden', 'p', 'gone', 'Hidden.png', '', 'image/png', 9, 0, '${ts}', '${ts}');
        UPDATE publications SET cover_id = 'hidden' WHERE project_id = 'p';`);
      const b = await backup();
      expect(b.publication).toMatchObject({ author: "A. Writer", cover_id: null });
      expect((await restore(b)).status).toBe(201);
    });

    it("restores an empty archived novel and its loose scene", async () => {
      const b = await backup();
      b.chapters = []; b.margin_notes = []; b.scenes = b.scenes.filter((s) => s.chapter_id === null);
      b.project.archived_at = ts;
      const response = await restore(b);
      expect(response.status).toBe(201);
      const result = await response.json() as { projectId: string; firstChapterId: string; chapters: number };
      expect(result).toMatchObject({ chapters: 0, firstChapterId: "" });
      expect(db.raw.prepare("SELECT archived_at FROM projects WHERE id = ?").get(result.projectId)).toEqual({ archived_at: ts });
    });

    it("keeps sent copies whose original letter is in Trash", async () => {
      db.raw.exec(`INSERT INTO letter_snapshots (id, letter_id, version, word_count, reason, created_at)
        VALUES ('sent', 'l1', 2, 3, 'sent', '${ts}');
        UPDATE submissions SET other_snapshot_ids = '["sent"]' WHERE id = 'sub1';
        UPDATE letters SET deleted_at = '${ts}' WHERE id = 'l1';`);
      bucket.objects.set("projects/p/letters/l1/history/sent.md", "Sent before deletion.");
      const b = await backup();
      expect(b.letters).toEqual([]);
      expect(b.letter_snapshots).toHaveLength(1);
      const res = await restore(b);
      expect(res.status).toBe(201);
      const { projectId } = await res.json() as { projectId: string };
      const l = readRow("letters", projectId);
      expect(l.deleted_at).toBe(ts);
      const sub = db.raw.prepare("SELECT other_snapshot_ids FROM submissions WHERE project_id = ?").get(projectId) as { other_snapshot_ids: string };
      expect(bucket.objects.get(letterSnapshotKey(projectId, String(l.id), JSON.parse(sub.other_snapshot_ids)[0]))).toBe("Sent before deletion.");
    });

    it("warns about a deleted submission parent and keeps its live follow-up", async () => {
      db.raw.exec(`INSERT INTO submissions (id, project_id, recipient_id, follows_id, sent_on, created_at, updated_at)
        VALUES ('sub2', 'p', 'r1', 'sub1', '2026-11-25', '${ts}', '${ts}');
        UPDATE submissions SET deleted_at = '${ts}' WHERE id = 'sub1';`);
      const parsed = readImportFile("backup.zip", new Uint8Array(await (await download()).arrayBuffer()));
      if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
      expect(parsed.warnings).toEqual([expect.objectContaining({ where: "Submission follow-ups", count: 1 })]);
      const response = await restore(parsed.restore);
      expect(response.status).toBe(201);
      const { projectId } = await response.json() as { projectId: string };
      expect(db.raw.prepare("SELECT follows_id FROM submissions WHERE project_id = ?").all(projectId)).toEqual([{ follows_id: null }]);
    });

    it.each(["R2", "D1"])("reports a %s failure, leaves no partial novel and retries safely", async (failure) => {
      const b = await backup();
      const before = [...bucket.objects.keys()].sort();
      if (failure === "R2") bucket.failPuts = /letters/;
      else db.raw.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT, 'no'); END");
      const response = await restore(b);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "The restore didn't finish, so no novel was added. Keep the ZIP and try again." });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM projects").get()).toEqual({ n: 3 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM imports").get()).toEqual({ n: 0 });
      expect([...bucket.objects.keys()].sort()).toEqual(before);
      bucket.failPuts = null;
      if (failure === "D1") db.raw.exec("DROP TRIGGER fail_restore");
      expect((await restore(b)).status).toBe(201);
    });

    it("concurrent retries retain only the winning novel and its intact files", async () => {
      const b = await backup();
      const responses = await Promise.all([restore(b), restore(b)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
      const results = await Promise.all(responses.map((r) => r.json())) as { projectId: string; firstChapterId: string }[];
      expect(results[0]).toEqual(results[1]);
      const p = results[0].projectId;
      expect(bucket.objects.get(chapterKey(p, results[0].firstChapterId))).toBe(b.chapters[0].content);
      expect([...bucket.objects.keys()].filter((k) => k.startsWith(`projects/${p}/`))).toHaveLength(4);
      expect(new Set([...bucket.objects.keys()].map((k) => k.split("/")[1])).size).toBe(4);
    });

    it("rejects malformed, oversized and cross-novel data before writing anything", async () => {
      const b = await backup();
      const before = [...bucket.objects.keys()];
      const bad: RestoreBackup[] = [
        { ...b, scenes: [{ ...b.scenes[0], chapter_id: "another-novel" }] },
        { ...b, acts: [...b.acts, b.acts[0]] },
        { ...b, attachments: [{ ...b.attachments[0], data: btoa("wrong") }] },
        { ...b, chapters: [{ ...b.chapters[0], text_missing: true }] },
        { ...b, chapters: [{ ...b.chapters[0], content: "x", content_length: 2 }] },
      ];
      for (const input of bad) expect((await restore(input)).status).toBe(400);
      expect((await restore({ ...b, chapters: [{ ...b.chapters[0], content: "x".repeat(5 * 1024 * 1024 + 1) }] })).status).toBe(413);
      db.raw.exec("UPDATE attachments SET bytes = 1073741824 WHERE id = 'at1'");
      expect((await restore(b)).status).toBe(413);
      expect([...bucket.objects.keys()]).toEqual(before);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM imports").get()).toEqual({ n: 0 });
    });

    it("checks byte limits, total manuscript size, chapter count and the request bound", async () => {
      const b = await backup();
      const oversizedChapter = { ...b.chapters[0], content: "\u00e9".repeat(5 * 1024 * 1024 / 2 + 1) };
      expect((await restore({ ...b, chapters: [oversizedChapter] })).status).toBe(413);
      const many = Array.from({ length: 501 }, (_, i) => ({ ...b.chapters[0], id: `c${i}` }));
      expect((await restore({ ...b, chapters: many })).status).toBe(413);
      const large = Array.from({ length: 5 }, (_, i) => ({
        ...b.chapters[0], id: `c${i + 1}`, content: "x".repeat(4 * 1024 * 1024 + (i === 0 ? 1 : 0)),
      }));
      expect((await restore({ ...b, chapters: large })).status).toBe(413);
      const oversizedRequest = await worker.fetch(new Request("https://lantern.test/api/restores", {
        method: "POST", headers: { "content-type": "application/json", "content-length": String(MAX_RESTORE_BYTES + 1) }, body: "{}",
      }), env);
      expect(oversizedRequest.status).toBe(413);
      expect(await oversizedRequest.json()).toMatchObject({ error: expect.stringContaining("24 MB") });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM imports").get()).toEqual({ n: 0 });
    });

    it("keeps a successful commit's objects when the batch response is lost", async () => {
      const b = await backup();
      const batch = db.batch.bind(db);
      vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
        await batch(statements);
        throw new Error("response lost after commit");
      });
      const response = await restore(b);
      expect(response.status).toBe(200);
      const result = await response.json() as { projectId: string; firstChapterId: string };
      expect(bucket.objects.get(chapterKey(result.projectId, result.firstChapterId))).toBe(b.chapters[0].content);
      expect((await restore(b)).status).toBe(200);
    });

    it("rolls back when a concurrent upload fills the attachment quota", async () => {
      const b = await backup();
      const batch = db.batch.bind(db);
      vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
        db.raw.exec("UPDATE attachments SET bytes = 1073741824 WHERE id = 'at1'");
        return batch(statements);
      });
      expect((await restore(b)).status).toBe(500);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM projects").get()).toEqual({ n: 3 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM imports").get()).toEqual({ n: 0 });
      expect(new Set([...bucket.objects.keys()].map((k) => k.split("/")[1])).size).toBe(3);
    });

    it("supports older ZIPs with a warning and rejects broken manifests or missing files", async () => {
      const zip = await files(await download());
      delete zip["The Lamplighter 2/lantern.json"];
      const path = "The Lamplighter/lantern.json";
      const manifest = JSON.parse(strFromU8(zip[path]));
      const legacy = { ...structuredClone(manifest), format_version: 1 };
      for (const c of [...legacy.chapters, ...legacy.letters]) delete c.content_length;
      zip[path] = strToU8(JSON.stringify(legacy));
      const parsed = readImportFile("old.zip", zipSync(zip));
      expect(parsed.kind).toBe("split");
      if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
      expect(parsed.warnings[0].detail).toContain("original final newlines");
      expect(parsed.restore.chapters[0].content.endsWith("\n")).toBe(true);
      expect((await restore(parsed.restore)).status).toBe(201);
      zip[path] = strToU8(JSON.stringify({ ...manifest, format_version: 99 }));
      expect(() => readImportFile("future.zip", zipSync(zip))).toThrow("unsupported");
      zip[path] = strToU8(JSON.stringify(manifest));
      delete zip[`The Lamplighter/${manifest.attachments[0].file}`];
      expect(() => readImportFile("missing.zip", zipSync(zip))).toThrow("missing");
      manifest.attachments[0].file = "../The Lamplighter 2/lantern.json";
      zip[path] = strToU8(JSON.stringify(manifest));
      expect(() => readImportFile("path.zip", zipSync(zip))).toThrow("invalid path");
    });

    it("still lets a healthy novel restore when another novel in the ZIP is damaged", async () => {
      bucket.objects.delete("projects/p/attachments/at1");
      const parsed = readImportFile("backup.zip", new Uint8Array(await (await download()).arrayBuffer()));
      if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
      expect(parsed.title).toBe("The Lamplighter");
      expect(parsed.restore.project.id).toBe("q");
      expect(parsed.novels?.[0].error).toContain("missing");
      expect(parsed.novels?.[1].error).toBeUndefined();
      expect((await restore(parsed.restore)).status).toBe(201);
    });

    it("marks a novel too large to restore at once and still restores the others", async () => {
      // A 19 MB image grows past 24 MB as base64, though the ZIP stays well under its 64 MB limit.
      const image = new Uint8Array(19 * 1024 * 1024);
      image.set(PNG);
      (bucket.objects as Map<string, unknown>).set("projects/p/attachments/at1", image);
      db.raw.prepare("UPDATE attachments SET bytes = ? WHERE id = 'at1'").run(image.length);
      const parsed = readImportFile("backup.zip", new Uint8Array(await (await download()).arrayBuffer()));
      if (parsed.kind !== "split" || !parsed.restore) throw new Error("Missing restore");
      expect(parsed.novels?.[0].error).toContain("24 MB");
      expect(parsed.restore.project.id).toBe("q");
      expect((await restore(parsed.restore)).status).toBe(201);
    });

    it("bounds ZIP expansion before decompressing an oversized member", () => {
      const compressed = zipSync({ "huge.md": strToU8("small") });
      const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
      for (let i = 0; i < compressed.length - 28; i++) {
        if (view.getUint32(i, true) === 0x02014b50) {
          view.setUint32(i + 24, MAX_ZIP_EXPANSION_BYTES + 1, true);
          break;
        }
      }
      expect(() => readImportFile("oversized.zip", compressed)).toThrow("64 MB");
    });
  });

  it("gives an empty shelf a zip with just the README", async () => {
    db.raw.exec("UPDATE projects SET deleted_at = '2026' WHERE deleted_at IS NULL");
    expect(Object.keys(await files(await download()))).toEqual(["README.txt"]);
  });

  it("flags empty chapters, and says which ones had text that's now missing", async () => {
    // Oil had words, but its text is gone; Only was never written in.
    db.raw.exec("UPDATE chapters SET word_count = 4 WHERE id = 'c2'");
    bucket.objects.delete("projects/p/chapters/c2.md");
    bucket.objects.set("projects/q/chapters/q1.md", "  \n");
    const zip = await files(await download());
    const text = (path: string) => strFromU8(zip[path]);

    // The chapter files stay as they are: empty.
    expect(text("The Lamplighter/chapters/01 Act One Dusk/02 Oil.md")).toBe("\n");
    expect(text("Empty chapters.txt")).toBe([
      "Lantern: empty chapters in the download of " + text("README.txt").match(/\d{4}-\d{2}-\d{2}/)![0],
      "",
      "Text missing. Lantern last counted words in these chapters, but no text was found for them, so",
      "their files are empty. Open each one in Lantern: if it's empty there too, restore it from",
      "History or from the nightly backup.",
      "",
      "- The Lamplighter/chapters/01 Act One Dusk/02 Oil.md (last counted 4 words)",
      "",
      "No text yet. These chapters have nothing written in them.",
      "",
      "- The Lamplighter 2/chapters/01 Only.md",
      "",
    ].join("\n"));
    const flags = (novel: string) => JSON.parse(text(`${novel}/lantern.json`)).chapters
      .map((c: { id: string; empty: boolean; text_missing: boolean }) => [c.id, c.empty, c.text_missing]);
    expect(flags("The Lamplighter")).toEqual([["c1", false, false], ["c2", true, true]]);
    expect(flags("The Lamplighter 2")).toEqual([["q1", true, false]]);
  });

  it("adds no empty-chapters list when every chapter has text", async () => {
    expect(Object.keys(await files(await download()))).not.toContain("Empty chapters.txt");
  });

  it("keeps every novel's chapters in order when many are read at once", async () => {
    db.raw.exec("UPDATE projects SET deleted_at = '2026' WHERE deleted_at IS NULL");
    const novels = ["Alpha", "Beta", "Gamma"];
    const count = 30;
    const rows: string[] = [];
    novels.forEach((title, n) => {
      db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('n${n}', '${title}', '2026-12-0${n + 1}T00:00:00.000Z', '${ts}')`);
      for (let i = 0; i < count; i++) {
        // Ids run against position, so a read that finished first can't pass for the right order.
        const id = `n${n}c${String(count - i).padStart(2, "0")}`;
        rows.push(`('${id}', 'n${n}', 'Chapter ${i + 1}', ${i}, 1, '${ts}', '${ts}', ${i === 7 ? 5 : 0})`);
        if (i !== 7) bucket.objects.set(`projects/n${n}/chapters/${id}.md`, `${title} text ${i + 1}.`);
      }
    });
    db.raw.exec(`INSERT INTO chapters (id, project_id, title, position, version, created_at, updated_at, word_count) VALUES ${rows.join(",")}`);

    // Reads finish out of order, and no more than a few run at once.
    const get = bucket.get.bind(bucket);
    let running = 0;
    let most = 0;
    let reads = 0;
    vi.spyOn(bucket, "get").mockImplementation(async (key: string) => {
      if (!key.includes("/chapters/")) return get(key);
      running++;
      most = Math.max(most, running);
      reads++;
      await new Promise((resolve) => setTimeout(resolve, (reads * 7) % 5));
      running--;
      return get(key);
    });

    const zip = await files(await download());
    const text = (path: string) => strFromU8(zip[path]);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
    for (const title of novels) {
      const chapters = JSON.parse(text(`${title}/lantern.json`)).chapters as { file: string; empty: boolean; text_missing: boolean }[];
      expect(chapters.map((c) => c.file)).toEqual(
        Array.from({ length: count }, (_, i) => `chapters/${String(i + 1).padStart(2, "0")} Chapter ${i + 1}.md`));
      chapters.forEach((c, i) => {
        // The missing chapter comes out empty and flagged, as before.
        expect(text(`${title}/${c.file}`)).toBe(i === 7 ? "\n" : `${title} text ${i + 1}.\n`);
        expect([c.empty, c.text_missing]).toEqual([i === 7, i === 7]);
      });
      const book = text(`${title}/${title}.md`);
      const at = Array.from({ length: count }, (_, i) => book.indexOf(`${title} text ${i + 1}.`)).filter((_, i) => i !== 7);
      expect(at.every((p, i) => p >= 0 && (i === 0 || p > at[i - 1]))).toBe(true);
    }
    expect(text("Empty chapters.txt")).toContain("- Gamma/chapters/08 Chapter 8.md (last counted 5 words)");
  });

  it("leaves out a missing attachment rather than failing the download", async () => {
    bucket.objects.delete("projects/p/attachments/at1");
    const zip = await files(await download());
    expect(JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"])).attachments[0].file).toBeNull();
  });
});
