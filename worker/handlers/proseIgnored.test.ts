import { beforeEach, describe, expect, it } from "vitest";
import { MAX_GRAMMAR_ENTRIES } from "../../shared/grammarLists";
import worker from "../index";
import type { Env } from "../env";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const NONE = { filter: [], echoes: [], adverbs: [], dialogue: [], phrases: [] };

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  for (const id of ["p", "q"]) db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, 'Book', ?, ?)").run(id, ts, ts);
});

async function send(method = "GET", data?: unknown, project = "p") {
  const res = await worker.fetch(
    new Request(`https://lantern.test/api/projects/${project}/prose-ignored`, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }),
    env,
  );
  return { status: res.status, body: await res.json() };
}

describe("words a prose lens ignores", () => {
  it("are kept for each lens and novel, once each, in lower case", async () => {
    expect(await send()).toEqual({ status: 200, body: NONE });
    await send("POST", { lens: "echoes", word: "Lamp" });
    await send("POST", { lens: "echoes", word: "lamp" });
    expect(await send("POST", { lens: "filter", word: "felt" })).toEqual({ status: 200, body: { ...NONE, echoes: ["lamp"], filter: ["felt"] } });
    expect((await send("GET", undefined, "q")).body).toEqual(NONE);
  });

  it("can be marked again, for that lens only", async () => {
    await send("POST", { lens: "echoes", word: "softly" });
    await send("POST", { lens: "adverbs", word: "softly" });
    expect(await send("DELETE", { lens: "echoes", word: "Softly" })).toEqual({ status: 200, body: { ...NONE, adverbs: ["softly"] } });
    expect((await send("POST", { lens: "dialogue", word: "Whispered" })).body).toEqual({ ...NONE, adverbs: ["softly"], dialogue: ["whispered"] });
    expect((await send("DELETE", { lens: "dialogue", word: "whispered" })).body).toEqual({ ...NONE, adverbs: ["softly"] });
    // One that isn't there, perhaps removed on another device, is no error.
    expect((await send("DELETE", { lens: "echoes", word: "softly" })).status).toBe(200);
  });

  it("can be phrases for Habits, which have spaces", async () => {
    const phrase = "Didn't let out their breath for 3 long-drawn days";
    expect(await send("POST", { lens: "phrases", word: phrase })).toEqual({ status: 200, body: { ...NONE, phrases: [phrase.toLowerCase()] } });
    for (const word of ["breath", "", " let out", "let  out", "let out ", "let\nout", "let, out", "a ".repeat(300) + "a", 7]) {
      expect((await send("POST", { lens: "phrases", word })).status, JSON.stringify(word)).toBe(400);
    }
    expect((await send("DELETE", { lens: "phrases", word: phrase })).body).toEqual(NONE);
  });

  it("refuse other lenses, things that aren't words, and unknown novels", async () => {
    for (const method of ["POST", "DELETE"]) {
      for (const data of [{ lens: "rhythm", word: "a" }, { lens: "constructor", word: "a" }, { word: "a" }, { lens: "filter", word: "two words" }, { lens: "filter" }]) {
        expect((await send(method, data)).status, JSON.stringify(data)).toBe(400);
      }
      expect((await send(method, { lens: "filter", word: "felt" }, "nope")).status).toBe(404);
    }
    expect((await send("GET", undefined, "nope")).status).toBe(404);
    expect((await send()).body).toEqual(NONE);
  });

  it("stop at the most a lens keeps, though one already there is fine", async () => {
    db.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_GRAMMAR_ENTRIES})
      INSERT INTO prose_ignored SELECT 'p', 'echoes', 'w' || i, '${ts}' FROM n`);
    db.raw.exec("UPDATE prose_ignored SET word = 'lamp' WHERE word = 'w1'");
    expect((await send("POST", { lens: "echoes", word: "glass" })).status).toBe(400);
    expect((await send("POST", { lens: "echoes", word: "lamp" })).status).toBe(200);
    expect((await send("POST", { lens: "filter", word: "felt" })).status).toBe(200);
  });
});
