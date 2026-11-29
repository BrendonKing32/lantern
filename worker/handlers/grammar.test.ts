import { beforeEach, describe, expect, it } from "vitest";
import worker from "../index";
import type { Env } from "../env";
import { sqliteD1, memoryR2 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('q', 'Other', ?, ?)").run(ts, ts);
});

async function request(path: string, method = "GET", data?: unknown) {
  return worker.fetch(
    new Request(`https://lantern.test${path}`, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }),
    env,
  );
}

describe("grammar lists", () => {
  it("starts empty, adds entries once each and keeps novels apart", async () => {
    expect(await (await request("/api/projects/p/grammar")).json()).toEqual({ words: [], ignored: [] });

    const big = "18446744073709551615";
    let res = await request("/api/projects/p/grammar", "POST", { words: ["Eärendil", "dinnae", "dinnae"], ignored: [big] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ words: ["Eärendil", "dinnae"], ignored: [big] });

    // Sending what's already there changes nothing.
    res = await request("/api/projects/p/grammar", "POST", { words: ["dinnae"] });
    expect(await res.json()).toEqual({ words: ["Eärendil", "dinnae"], ignored: [big] });

    expect(await (await request("/api/projects/q/grammar")).json()).toEqual({ words: [], ignored: [] });
  });

  it("refuses entries that aren't words or hashes, and unknown novels", async () => {
    expect((await request("/api/projects/p/grammar", "POST", { words: ["two words"] })).status).toBe(400);
    expect((await request("/api/projects/p/grammar", "POST", { ignored: [12] })).status).toBe(400);
    expect((await request("/api/projects/p/grammar", "POST", { words: "word" })).status).toBe(400);
    expect((await request("/api/projects/p/grammar", "POST", { words: Array(501).fill("a") })).status).toBe(400);
    expect((await request("/api/projects/nope/grammar")).status).toBe(404);
    expect(await (await request("/api/projects/p/grammar")).json()).toEqual({ words: [], ignored: [] });
  });
});
