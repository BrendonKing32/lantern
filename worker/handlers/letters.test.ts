import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { createBackup } from "../backups";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES
    ('p', 'Book', '${ts}', '${ts}'), ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'One', 0, '${ts}', '${ts}');`);
  bucket.objects.set("projects/p/chapters/c.md", "");
});
afterEach(() => vi.useRealTimers());

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const make = async (kind = "query", name = "Query letter") => {
  const res = await request("POST", "/api/projects/p/letters", { kind, name });
  expect(res.status).toBe(201);
  return await res.json() as { id: string; version: number; position: number };
};
const save = (id: string, content: string, base_version: number, snapshot?: string) =>
  request("PUT", `/api/letters/${id}/text`, { content, base_version, ...(snapshot ? { snapshot } : {}) });
const history = async (id: string) => await (await request("GET", `/api/letters/${id}/history`)).json() as { id: string; reason: string; word_count: number }[];

describe("letters", () => {
  it("creates, renames, reorders and lists letters apart from the chapters", async () => {
    const q = await make();
    const s = await make("synopsis", "One-page synopsis");
    expect([q.position, s.position]).toEqual([0, 1]);
    expect((await request("POST", "/api/projects/p/letters", { kind: "bio", name: "X" })).status).toBe(400);
    expect((await request("POST", "/api/projects/p/letters", { kind: "query", name: "x".repeat(121) })).status).toBe(400);
    expect((await request("POST", "/api/projects/p/letters", { kind: "query", name: " " })).status).toBe(400);
    expect((await request("POST", "/api/projects/gone/letters", { kind: "query", name: "Q" })).status).toBe(404);
    expect(await (await request("PATCH", `/api/letters/${q.id}`, { name: "Query for agents", position: 5 })).json())
      .toMatchObject({ name: "Query for agents", position: 5 });
    const list = await (await request("GET", "/api/projects/p/letters")).json() as { name: string }[];
    expect(list.map((l) => l.name)).toEqual(["One-page synopsis", "Query for agents"]);
    const detail = await (await request("GET", "/api/projects/p")).json() as { chapters: unknown[] };
    expect(detail.chapters).toHaveLength(1);
  });

  it("saves with a version check and answers a stale save with the current text", async () => {
    const q = await make();
    const first = await save(q.id, "Dear Agent, *please* read.", 0);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ version: 1, word_count: 4 });
    expect(await (await request("GET", `/api/letters/${q.id}`)).json()).toMatchObject({ version: 1, content: "Dear Agent, *please* read." });
    const stale = await save(q.id, "Other device", 0);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ version: 1, content: "Dear Agent, *please* read." });
    expect((await save(q.id, "x".repeat(50_001), 1)).status).toBe(413);
    expect((await save(q.id, "x".repeat(50_000), 1)).status).toBe(200);
  });

  it("keeps History: automatic copies at most every 10 minutes, always for restore and conflict", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-01T10:00:00Z"), toFake: ["Date"] });
    const q = await make();
    await save(q.id, "First draft.", 0);
    expect(await history(q.id)).toEqual([]); // nothing worth keeping before it
    await save(q.id, "Second draft.", 1);
    await save(q.id, "Third draft.", 2); // within ten minutes: no copy
    expect((await history(q.id)).map((h) => h.reason)).toEqual(["auto"]);
    await save(q.id, "Restored.", 3, "restore");
    await save(q.id, "Mine.", 4, "conflict");
    expect((await history(q.id)).map((h) => h.reason).sort()).toEqual(["auto", "conflict", "restore"]);
    vi.setSystemTime(new Date("2026-03-01T10:11:00Z"));
    await save(q.id, "Later.", 5);
    expect(await history(q.id)).toHaveLength(4);
    const [newest] = await history(q.id);
    expect(await (await request("GET", `/api/letters/${q.id}/history/${newest.id}`)).json()).toMatchObject({ content: "Mine." });
    expect((await request("GET", `/api/letters/${q.id}/history/nope`)).status).toBe(404);
  });

  it("refuses to save, leaving text and version alone, when the History copy fails", async () => {
    const q = await make();
    await save(q.id, "Kept text.", 0);
    bucket.failPuts = /\/letters\/.+\/history\//;
    const failed = await save(q.id, "New text.", 1, "restore");
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ error: expect.stringContaining("wasn't saved") });
    expect(await (await request("GET", `/api/letters/${q.id}`)).json()).toMatchObject({ version: 1, content: "Kept text." });
    bucket.failPuts = null;
    db.raw.exec("CREATE TRIGGER no_copies BEFORE INSERT ON letter_snapshots BEGIN SELECT RAISE(ABORT, 'no'); END;");
    expect((await save(q.id, "New text.", 1, "conflict")).status).toBe(500);
    expect(await (await request("GET", `/api/letters/${q.id}`)).json()).toMatchObject({ version: 1, content: "Kept text." });
  });

  it("still refuses a chapter restore whose History copy fails, after the refactor", async () => {
    expect((await request("PUT", "/api/chapters/c", { content: "Chapter text.", baseVersion: 0 })).status).toBe(200);
    db.raw.exec("CREATE TRIGGER no_chapter_copies BEFORE INSERT ON chapter_snapshots BEGIN SELECT RAISE(ABORT, 'no'); END;");
    expect((await request("PUT", "/api/chapters/c", { content: "Restored.", baseVersion: 1, snapshot: "restore" })).status).toBe(500);
    expect(bucket.objects.get("projects/p/chapters/c.md")).toBe("Chapter text.");
    expect(db.raw.prepare("SELECT version FROM chapters WHERE id = 'c'").get()).toEqual({ version: 1 });
  });

  it("adds nothing to daily words", async () => {
    const q = await make();
    await save(q.id, "Many words in this letter here.", 0);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM daily_words").get()).toEqual({ n: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM writing_activity").get()).toEqual({ n: 0 });
  });

  it("soft-deletes, keeping the text and History in storage", async () => {
    const q = await make();
    await save(q.id, "Text.", 0);
    await save(q.id, "More text.", 1, "restore");
    expect((await request("DELETE", `/api/letters/${q.id}`)).status).toBe(200);
    expect((await request("GET", `/api/letters/${q.id}`)).status).toBe(404);
    expect(await (await request("GET", "/api/projects/p/letters")).json()).toEqual([]);
    expect(bucket.objects.get(`projects/p/letters/${q.id}.md`)).toBe("More text.");
    expect([...bucket.objects.keys()].some((k) => k.startsWith(`projects/p/letters/${q.id}/history/`))).toBe(true);
  });

  it("stays out of the book's word count and chapter count, and is backed up", async () => {
    const q = await make();
    await save(q.id, "Secret querying words.", 0);
    const shelf = await (await request("GET", "/api/projects")).json() as { word_count: number }[];
    expect(shelf[0].word_count).toBe(0);
    const backups = memoryR2();
    await createBackup({ DB: env.DB, BUCKET: memoryR2() as unknown as R2Bucket, BACKUPS: backups as unknown as R2Bucket });
    const sql = [...backups.objects].find(([k]) => k.endsWith("/database.sql"))?.[1] as string;
    expect(sql).toContain('INSERT INTO "letters"');
    expect(sql.indexOf('DELETE FROM "letter_snapshots"')).toBeLessThan(sql.indexOf('DELETE FROM "letters"'));
    const manifest = JSON.parse([...backups.objects].find(([k]) => k.endsWith("/manifest.json"))?.[1] as string);
    expect(manifest.chapter_count).toBe(1);
  });
});
