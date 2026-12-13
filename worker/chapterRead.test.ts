import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { MID_SAVE_RETRIES } from "./handlers/chapters";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
let reads: number;
let warn: ReturnType<typeof vi.spyOn>;
const ts = "2026-01-01T00:00:00.000Z";
const key = "projects/p/chapters/a.md";

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  // A save has claimed version 3 in D1; R2 still holds version 2 while the old text goes into History.
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, version, word_count, created_at, updated_at) VALUES ('a', 'p', 'First', 0, 3, 3, ?, ?)",
  ).run(ts, ts);
  await bucket.put(key, "The old text", { customMetadata: { version: "2" } });
  reads = 0;
  const get = bucket.get.bind(bucket);
  bucket.get = async (k) => {
    if (k === key) reads++;
    return get(k);
  };
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => warn.mockRestore());

const open = async () => (await worker.fetch(new Request("https://lantern.test/api/chapters/a"), env)).json() as
  Promise<{ version: number; content: string }>;

describe("opening a chapter while another device's save is landing", () => {
  it("waits for the save to land and returns its text with its version", async () => {
    const get = bucket.get;
    bucket.get = async (k) => {
      // The save's R2 write lands just before the second read.
      if (k === key && reads === 1) await bucket.put(key, "The new text now", { customMetadata: { version: "3" } });
      return get(k);
    };
    expect(await open()).toMatchObject({ version: 3, content: "The new text now" });
    expect(reads).toBe(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers as before after a few tries when the text never catches up, and logs only ids and versions", async () => {
    expect(await open()).toMatchObject({ version: 3, content: "The old text" });
    expect(reads).toBe(1 + MID_SAVE_RETRIES);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ chapterId: "a", version: 3, textVersion: 2 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("old text");
  });

  it("reads once and never waits when the text matches its version", async () => {
    await bucket.put(key, "Three words here", { customMetadata: { version: "3" } });
    reads = 0;
    expect(await open()).toMatchObject({ version: 3, content: "Three words here" });
    expect(reads).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads once for a chapter object from before versions were stored with the text", async () => {
    await bucket.put(key, "Legacy text");
    reads = 0;
    expect(await open()).toMatchObject({ version: 3, content: "Legacy text" });
    expect(reads).toBe(1);
  });
});
