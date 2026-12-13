import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";
import { chapterVersion } from "../src/schemas";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
let calls: string[];
const ts = "2026-01-01T00:00:00.000Z";
const key = "projects/p/chapters/a.md";

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, version, word_count, created_at, updated_at) VALUES ('a', 'p', 'First', 0, 2, 2, ?, ?)",
  ).run(ts, ts);
  await bucket.put(key, "First text", { customMetadata: { version: "2" } });
  calls = [];
  const get = bucket.get.bind(bucket);
  const head = bucket.head.bind(bucket);
  bucket.get = async (k) => { calls.push(`get ${k}`); return get(k); };
  bucket.head = async (k) => { calls.push(`head ${k}`); return head(k); };
});

const request = (path: string) => worker.fetch(new Request(`https://lantern.test${path}`), env);
const d1 = () => db.raw.prepare("SELECT version, word_count, updated_at FROM chapters WHERE id = 'a'").get();

describe("a chapter's version without its text", () => {
  it("answers from R2 metadata without reading the text when D1 is current", async () => {
    const response = await request("/api/chapters/a/version");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "a", version: 2, word_count: 2, updated_at: ts });
    expect(calls).toEqual([`head ${key}`]);
  });

  it("reflects an R2 write whose D1 metadata is stale, and repairs D1", async () => {
    await bucket.put(key, "Three words now", { customMetadata: { version: "3" } });
    const body = await (await request("/api/chapters/a/version")).json() as { version: number; word_count: number };
    expect(body).toMatchObject({ id: "a", version: 3, word_count: 3 });
    expect(d1()).toMatchObject({ version: 3, word_count: 3 });
    // Only then is the text read, to count its words.
    expect(calls).toEqual([`head ${key}`, `get ${key}`]);
  });

  it("gives the D1 version for a chapter with no R2 text", async () => {
    await bucket.delete(key);
    expect(await (await request("/api/chapters/a/version")).json()).toMatchObject({ version: 2, word_count: 2 });
    expect(calls).toEqual([`head ${key}`]);
  });

  it("refuses a chapter that is missing, deleted, or in a deleted novel", async () => {
    expect((await request("/api/chapters/missing/version")).status).toBe(404);
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'a'").run(ts);
    expect((await request("/api/chapters/a/version")).status).toBe(404);
    db.raw.prepare("UPDATE chapters SET deleted_at = NULL WHERE id = 'a'").run();
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'p'").run(ts);
    expect((await request("/api/chapters/a/version")).status).toBe(404);
  });

  it("passes the client's response check", async () => {
    const body = await (await request("/api/chapters/a/version")).json();
    expect(chapterVersion(body, "response")).toEqual(body);
  });
});
