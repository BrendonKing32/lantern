import { beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "./backups";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

const textKeys = () => [...bucket.objects.keys()].filter((key) => /\/chapters\/[^/]+\.md$/.test(key));

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const date = "2026-01-01T00:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
});

const post = (data: unknown) => worker.fetch(new Request("https://lantern.test/api/imports", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
}), env);
const book = (importId = id(1)) => ({
  importId, title: "The Lamplighter",
  acts: [
    { title: "", chapters: [{ title: "Prologue", content: "It began *quietly*." }] },
    { title: "Part One", chapters: [{ title: "Arrival", content: "The boat came in.\n\n***\n\nMara waited." }, { title: "  ", content: "" }] },
  ],
});
const rows = (sql: string, ...args: (string | number)[]) => db.raw.prepare(sql).all(...args);
const count = (table: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("importing a manuscript", () => {
  it("creates a novel with its acts and chapters, counting words but adding no writing or History", async () => {
    const res = await post(book());
    expect(res.status).toBe(201);
    const result = await res.json() as { projectId: string; firstChapterId: string; chapters: number; words: number };
    expect(result).toMatchObject({ chapters: 3, words: 9 });
    expect(rows("SELECT title FROM projects")).toEqual([{ title: "The Lamplighter" }]);
    expect(rows("SELECT title, position FROM acts")).toEqual([{ title: "Part One", position: 0 }]);
    const chapters = rows(`SELECT c.id, c.title, c.position, c.word_count, c.version, a.title AS act
      FROM chapters c LEFT JOIN acts a ON a.id = c.act_id ORDER BY c.position`) as Array<Record<string, unknown>>;
    expect(chapters.map(({ id: _, ...c }) => c)).toEqual([
      { title: "Prologue", position: 0, word_count: 3, version: 0, act: null },
      { title: "Arrival", position: 1, word_count: 6, version: 0, act: "Part One" },
      { title: "Untitled chapter", position: 2, word_count: 0, version: 0, act: "Part One" },
    ]);
    expect(chapters[0].id).toBe(result.firstChapterId);
    expect(bucket.objects.get(`projects/${result.projectId}/chapters/${chapters[1].id}.md`)).toBe("The boat came in.\n\n***\n\nMara waited.");
    for (const table of ["daily_words", "writing_activity", "chapter_snapshots"]) expect(count(table)).toBe(0);
    // The chapter reads back through the normal API.
    const read = await worker.fetch(new Request(`https://lantern.test/api/chapters/${chapters[0].id}`), env);
    expect(await read.json()).toMatchObject({ content: "It began *quietly*.", version: 0, word_count: 3 });
  });

  it("appends to an existing novel after its last chapter, into a new act or its last act", async () => {
    db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${date}', '${date}');
      INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('a1', 'p', 'Old act', 0, '${date}', '${date}');
      INSERT INTO chapters (id, project_id, title, position, act_id, created_at, updated_at) VALUES ('c1', 'p', 'Existing', 0, 'a1', '${date}', '${date}');`);
    const res = await post({ ...book(), projectId: "p" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ projectId: "p", chapters: 3 });
    expect(rows(`SELECT c.title, c.position, a.title AS act FROM chapters c LEFT JOIN acts a ON a.id = c.act_id ORDER BY c.position`)).toEqual([
      { title: "Existing", position: 0, act: "Old act" },
      { title: "Prologue", position: 1, act: "Old act" },
      { title: "Arrival", position: 2, act: "Part One" },
      { title: "Untitled chapter", position: 3, act: "Part One" },
    ]);
    expect(rows("SELECT title, position FROM acts ORDER BY position")).toEqual([{ title: "Old act", position: 0 }, { title: "Part One", position: 1 }]);
    expect(count("projects")).toBe(1);
    expect((await post({ ...book(id(9)), projectId: "missing" })).status).toBe(404);
  });

  it("returns the first result for a retry, and refuses the same id for different chapters", async () => {
    const first = await (await post(book())).json();
    const again = await post(book());
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(count("chapters")).toBe(3);
    const changed = book();
    changed.acts[0].chapters[0].content = "Different.";
    const conflict = await post(changed);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "This import has already been used for different chapters. Start the import again." });
  });

  it("leaves nothing behind when the import fails, and can then be retried", async () => {
    db.raw.exec("CREATE TRIGGER fail_import BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT, 'no'); END");
    const res = await post(book());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "The import didn't finish, so nothing was added. Try again." });
    for (const table of ["projects", "acts", "chapters", "imports"]) expect(count(table)).toBe(0);
    expect(bucket.objects.size).toBe(0);
    db.raw.exec("DROP TRIGGER fail_import");
    expect((await post(book())).status).toBe(201);
    expect(count("chapters")).toBe(3);
  });

  it("doesn't overwrite a chapter edited since, when the same import is still on its way", async () => {
    // The second request looks for an earlier import before the first lands, then saves its text after.
    const put = bucket.put.bind(bucket);
    let first: { firstChapterId: string } | null = null;
    let busy = false;
    bucket.put = (async (...args: Parameters<typeof put>) => {
      if (!busy) {
        busy = true;
        first = await (await post(book())).json() as { firstChapterId: string };
        const saved = await worker.fetch(new Request(`https://lantern.test/api/chapters/${first.firstChapterId}`, {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "Rewritten since.", baseVersion: 0 }),
        }), env);
        expect(saved.status).toBe(200);
      }
      return put(...args);
    }) as typeof put;
    const second = await post(book());
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(first);
    const read = await worker.fetch(new Request(`https://lantern.test/api/chapters/${first!.firstChapterId}`), env);
    expect(await read.json()).toMatchObject({ content: "Rewritten since.", version: 1 });
    expect(count("chapters")).toBe(3);
    expect(textKeys()).toHaveLength(3);
  });

  it("keeps the text when the import landed but its answer was lost, or can't be checked", async () => {
    const real = env.DB;
    let lost = false;
    const batch = async (statements: D1PreparedStatement[]) => { await real.batch(statements); lost = true; throw new Error("connection lost"); };
    env.DB = { ...real, batch } as unknown as D1Database;
    const res = await post(book());
    expect(res.status).toBe(200);
    expect(textKeys()).toHaveLength(3);
    lost = false;
    env.DB = { ...real, batch, prepare: (sql: string) => { if (lost) throw new Error("connection lost"); return real.prepare(sql); } } as unknown as D1Database;
    const unsure = await post(book(id(5)));
    expect(unsure.status).toBe(503);
    env.DB = real;
    expect(textKeys()).toHaveLength(6);
    expect((await post(book(id(5)))).status).toBe(200);
    expect(count("imports")).toBe(2);
  });

  it("leaves no text behind when some of it can't be saved", async () => {
    const put = bucket.put.bind(bucket);
    let n = 0;
    bucket.put = (async (...args: Parameters<typeof put>) => { if (++n === 2) throw new Error("storage is down"); return put(...args); }) as typeof put;
    expect((await post(book())).status).toBe(500);
    expect(bucket.objects.size).toBe(0);
    expect(count("projects")).toBe(0);
  });

  it("refuses imports over the limits, and empty or malformed ones", async () => {
    const chapters = (n: number, content = "x") => Array.from({ length: n }, (_, i) => ({ title: `${i}`, content }));
    const tooLarge = { error: "This manuscript is larger than Lantern can import at once (20 MB of text or 500 chapters). Split it into two files and import each into the same novel." };
    for (const acts of [
      [{ title: "", chapters: chapters(501) }],
      [{ title: "", chapters: [...chapters(4, "y".repeat(5 * 1024 * 1024)), { title: "a", content: "z".repeat(20 * 1024 * 1024 - 4 * 5 * 1024 * 1024 + 1) }] }],
      [{ title: "", chapters: chapters(1, "y".repeat(5 * 1024 * 1024 + 1)) }],
    ]) {
      const res = await post({ importId: id(2), title: "Big", acts });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual(tooLarge);
    }
    expect((await post({ importId: id(2), title: "Fits", acts: [{ title: "", chapters: chapters(500) }] })).status).toBe(201);
    expect((await post({ importId: id(3), acts: [{ title: "", chapters: [] }] })).status).toBe(400);
    expect((await post({ importId: "nope", acts: [] })).status).toBe(400);
    expect((await post({ importId: id(4), acts: [{ title: "", chapters: [{ title: "No text" }] }] })).status).toBe(400);
  });

  it("keeps imports in backups", async () => {
    await post(book());
    const backups = memoryR2();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: memoryR2(), BACKUPS: backups } as never);
    const sql = [...backups.objects.entries()].find(([k]) => k.endsWith("/database.sql"))?.[1] ?? "";
    expect(sql).toContain('INSERT INTO "imports"');
    expect(sql.indexOf('DELETE FROM "imports"')).toBeLessThan(sql.indexOf('DELETE FROM "projects"'));
  });
});

describe("importing Word comments as margin notes", () => {
  const withNotes = (importId = id(7)) => ({
    ...book(importId),
    notes: [{ chapter: 1, quote: "Mara waited.", prefix: "***\n\n", suffix: "", body: "Ed: Lovely." }],
  });

  it("saves them as the writer's notes on their chapter, found by the notes API", async () => {
    const res = await post(withNotes());
    expect(res.status).toBe(201);
    const chapter = (rows("SELECT id FROM chapters WHERE title = 'Arrival'")[0] as { id: string }).id;
    const notes = await (await worker.fetch(new Request(`https://lantern.test/api/chapters/${chapter}/notes?resolved=0`), env)).json();
    expect(notes).toEqual([expect.objectContaining({ quote: "Mara waited.", body: "Ed: Lovely.", author: "writer", share_id: null })]);
  });

  it("adds no notes when the import fails", async () => {
    db.raw.exec("CREATE TRIGGER fail_import BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect((await post(withNotes())).status).toBe(500);
    expect(count("margin_notes")).toBe(0);
  });

  it("refuses a note for a chapter that isn't in the import, or with an invalid passage", async () => {
    for (const note of [
      { chapter: 3, quote: "x", prefix: "", suffix: "", body: "b" },
      { chapter: 0, quote: "", prefix: "", suffix: "", body: "b" },
      { chapter: 0, quote: "x", prefix: "y".repeat(33), suffix: "", body: "b" },
      { chapter: 0, quote: "x", prefix: "", suffix: "", body: "" },
    ]) expect((await post({ ...book(id(8)), notes: [note] })).status).toBe(400);
    expect(count("chapters")).toBe(0);
  });
});
