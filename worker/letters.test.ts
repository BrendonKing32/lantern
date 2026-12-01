import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method,
  headers: { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
}), env);

async function create(kind = "query", name = "Query letter") {
  const response = await request("POST", "/api/projects/p/letters", { kind, name });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ id: string; version: number }>;
}

describe("letters", () => {
  it("creates and lists isolated letter records and soft-deletes them", async () => {
    const letter = await create();
    expect(await (await request("GET", "/api/projects/p/letters")).json()).toMatchObject([
      { id: letter.id, kind: "query", name: "Query letter", version: 0, word_count: 0 },
    ]);
    expect(await (await request("GET", `/api/letters/${letter.id}`)).json()).toMatchObject({
      id: letter.id, content: "", version: 0,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM chapters").get()).toEqual({ count: 0 });
    expect((await request("DELETE", `/api/letters/${letter.id}`)).status).toBe(200);
    expect(await (await request("GET", "/api/projects/p/letters")).json()).toEqual([]);
    expect(bucket.objects.has(`projects/p/letters/${letter.id}.md`)).toBe(true);
  });

  it("validates the kind and name limits", async () => {
    expect((await request("POST", "/api/projects/p/letters", { kind: "chapter", name: "No" })).status).toBe(400);
    expect((await request("POST", "/api/projects/p/letters", { kind: "query", name: " " })).status).toBe(400);
    expect((await request("POST", "/api/projects/p/letters", { kind: "query", name: "x".repeat(121) })).status).toBe(400);
  });

  it("saves with version checks and keeps History without adding daily words", async () => {
    const letter = await create();
    expect((await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "Dear agent,",
      base_version: 0,
    })).status).toBe(200);
    expect((await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "Dear new agent,",
      base_version: 1,
    })).status).toBe(200);
    const saved = await (await request("GET", `/api/letters/${letter.id}`)).json() as { content: string; version: number; word_count: number };
    expect(saved).toMatchObject({ content: "Dear new agent,", version: 2, word_count: 3 });
    expect(await (await request("GET", `/api/letters/${letter.id}/history`)).json()).toMatchObject([
      { version: 1, word_count: 2, reason: "auto" },
    ]);
    expect(db.raw.prepare("SELECT * FROM daily_words").all()).toEqual([]);
    const stale = await request("PUT", `/api/letters/${letter.id}/text`, { content: "Wrong", base_version: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ version: 2, content: "Dear new agent," });
  });

  it("rate-limits automatic copies but always snapshots restores and conflicts", async () => {
    const letter = await create();
    await request("PUT", `/api/letters/${letter.id}/text`, { content: "First version", base_version: 0 });
    await request("PUT", `/api/letters/${letter.id}/text`, { content: "Second version", base_version: 1 });
    await request("PUT", `/api/letters/${letter.id}/text`, { content: "Third version", base_version: 2 });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM letter_snapshots").get()).toEqual({ count: 1 });
    await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "Saved elsewhere",
      base_version: 3,
      snapshot: "conflict",
    });
    expect(db.raw.prepare("SELECT reason FROM letter_snapshots WHERE version = 3").get()).toEqual({ reason: "conflict" });
    await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "Restored version",
      base_version: 4,
      snapshot: "restore",
    });
    expect(db.raw.prepare("SELECT reason FROM letter_snapshots WHERE version = 4").get()).toEqual({ reason: "restore" });
  });

  it("refuses oversized or unpreservable saves and rolls back the version claim", async () => {
    const letter = await create();
    expect((await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "x".repeat(50_001), base_version: 0,
    })).status).toBe(413);
    await request("PUT", `/api/letters/${letter.id}/text`, { content: "Existing writing", base_version: 0 });
    bucket.failPuts = /\/history\//;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await request("PUT", `/api/letters/${letter.id}/text`, {
        content: "Replacement text", base_version: 1,
      });
      expect(response.status).toBe(500);
      expect(await (await request("GET", `/api/letters/${letter.id}`)).json()).toMatchObject({
        version: 1, content: "Existing writing",
      });
    } finally {
      log.mockRestore();
    }
  });

  it("does not let a later write claim a version while an earlier R2 write is pending", async () => {
    const letter = await create();
    const put = bucket.put.bind(bucket);
    let startWrite!: () => void;
    let finishWrite!: () => void;
    const started = new Promise<void>((resolve) => { startWrite = resolve; });
    const blocked = new Promise<void>((resolve) => { finishWrite = resolve; });
    bucket.put = async (key, value, options) => {
      if (key === `projects/p/letters/${letter.id}.md` && value === "First version") {
        startWrite();
        await blocked;
      }
      return put(key, value, options);
    };

    const first = request("PUT", `/api/letters/${letter.id}/text`, {
      content: "First version", base_version: 0,
    });
    await started;
    const second = await request("PUT", `/api/letters/${letter.id}/text`, {
      content: "Second version", base_version: 1,
    });
    expect(second.status).toBe(423);
    finishWrite();
    expect((await first).status).toBe(200);
    expect(await (await request("GET", `/api/letters/${letter.id}`)).json()).toMatchObject({
      version: 1, content: "First version",
    });
  });

  it("renames and changes position", async () => {
    const letter = await create();
    const changed = await (await request("PATCH", `/api/letters/${letter.id}`, {
      name: "Short synopsis", position: 4,
    })).json();
    expect(changed).toMatchObject({ name: "Short synopsis", position: 4 });
    expect((await request("PATCH", `/api/letters/${letter.id}`, { position: -1 })).status).toBe(400);
  });
});
