import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { getChapterRow, readChapter, reconcileChapter } from "./db";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
let gets: string[];
const ts = "2026-01-01T00:00:00.000Z";
const keyA = "projects/p/chapters/a.md";

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  for (const [id, position] of [["a", 0], ["b", 1]] as const) {
    db.raw.prepare(
      "INSERT INTO chapters (id, project_id, title, position, version, word_count, created_at, updated_at, scenes_version) VALUES (?, 'p', ?, ?, 2, 2, ?, ?, 2)",
    ).run(id, `Chapter ${id}`, position, ts, ts);
  }
  await bucket.put(keyA, "First text", { customMetadata: { version: "2" } });
  await bucket.put("projects/p/chapters/b.md", "Second text", { customMetadata: { version: "2" } });
  gets = [];
  const get = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    gets.push(key);
    return get(key);
  };
});

const request = (path: string) => worker.fetch(new Request(`https://lantern.test${path}`), env);
const d1Row = (id = "a") => db.raw.prepare("SELECT version, word_count FROM chapters WHERE id = ?").get(id);
const chapterGets = () => gets.filter((key) => key.startsWith("projects/p/chapters/") && key.endsWith(".md"));

describe("paired chapter reads", () => {
  it("reads a chapter's R2 object once when opening it", async () => {
    const response = await request("/api/chapters/a");
    expect(await response.json()).toMatchObject({ id: "a", version: 2, content: "First text" });
    expect(chapterGets()).toEqual([keyA]);
  });

  it("reads each chapter's R2 object once when listing scenes", async () => {
    expect((await request("/api/projects/p/scenes")).status).toBe(200);
    expect(chapterGets().sort()).toEqual([keyA, "projects/p/chapters/b.md"]);
  });

  it("returns a newer R2 version with the row repaired to match", async () => {
    await bucket.put(keyA, "Three words now", { customMetadata: { version: "3" } });
    const read = await readChapter(env, await getChapterRow(env, "a"));
    expect(read).toMatchObject({ text: "Three words now", textVersion: 3, row: { version: 3, word_count: 3 } });
    expect(d1Row()).toEqual({ version: 3, word_count: 3 });
    expect(chapterGets()).toEqual([keyA]);
  });

  it("returns the text of the version it read when a save lands right after", async () => {
    const get = bucket.get;
    bucket.get = async (key) => {
      const object = await get(key);
      if (key === keyA) await bucket.put(keyA, "A later save", { customMetadata: { version: "3" } });
      return object;
    };
    const chapter = await (await request("/api/chapters/a")).json();
    expect(chapter).toMatchObject({ version: 2, content: "First text" });
  });

  it("keeps a concurrent D1 change and returns the text of its final attempt", async () => {
    await bucket.put(keyA, "Repaired text", { customMetadata: { version: "3" } });
    const get = bucket.get;
    let first = true;
    bucket.get = async (key) => {
      const object = await get(key);
      if (key === keyA && first) {
        first = false;
        // A save elsewhere claims version 5 and writes it after this read.
        db.raw.prepare("UPDATE chapters SET version = 5, word_count = 4 WHERE id = 'a'").run();
        await bucket.put(keyA, "Saved on another device", { customMetadata: { version: "5" } });
      }
      return object;
    };
    const read = await readChapter(env, await getChapterRow(env, "a"));
    expect(read).toMatchObject({ text: "Saved on another device", textVersion: 5, row: { version: 5, word_count: 4 } });
    expect(d1Row()).toEqual({ version: 5, word_count: 4 });
    expect(chapterGets()).toEqual([keyA, keyA]);
  });

  it("does not repair a chapter while a scene move holds its lock", async () => {
    const until = new Date(Date.now() + 60_000).toISOString();
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = 'a'").run(until);
    await bucket.put(keyA, "Moved text", { customMetadata: { version: "3" } });
    const read = await readChapter(env, await getChapterRow(env, "a"));
    expect(read.row).toMatchObject({ version: 2, word_count: 2 });
    expect(read).toMatchObject({ text: "Moved text", textVersion: 3 });
    expect(d1Row()).toEqual({ version: 2, word_count: 2 });
  });

  it("reads a missing R2 object as an empty chapter at its D1 version", async () => {
    await bucket.delete(keyA);
    const read = await readChapter(env, await getChapterRow(env, "a"));
    expect(read).toMatchObject({ text: "", textVersion: 2, row: { version: 2, word_count: 2 } });
    expect(await (await request("/api/chapters/a")).json()).toMatchObject({ version: 2, content: "" });
  });

  it("checks an up-to-date chapter from R2 metadata without downloading its text", async () => {
    const row = await reconcileChapter(env, await getChapterRow(env, "a"));
    expect(row).toMatchObject({ version: 2, word_count: 2 });
    expect(chapterGets()).toEqual([]);
  });

  it("downloads the text only when R2 is ahead and the row needs repairing", async () => {
    await bucket.put(keyA, "Three words now", { customMetadata: { version: "3" } });
    const row = await reconcileChapter(env, await getChapterRow(env, "a"));
    expect(row).toMatchObject({ version: 3, word_count: 3 });
    expect(d1Row()).toEqual({ version: 3, word_count: 3 });
    expect(chapterGets()).toEqual([keyA]);
  });

  it("saves without downloading the chapter when History needs no new copy", async () => {
    db.raw.prepare(
      "INSERT INTO chapter_snapshots (id, chapter_id, version, word_count, reason, created_at) VALUES ('s', 'a', 1, 2, 'auto', ?)",
    ).run(new Date().toISOString());
    const response = await worker.fetch(new Request("https://lantern.test/api/chapters/a", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "First text, longer", baseVersion: 2 }),
    }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 3, word_count: 3 });
    expect(chapterGets()).toEqual([]);
  });
});
