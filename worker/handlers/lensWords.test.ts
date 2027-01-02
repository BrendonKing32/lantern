import { beforeEach, describe, expect, it } from "vitest";
import { MAX_LENS_WORDS } from "../../shared/lensWords";
import worker from "../index";
import type { Env } from "../env";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
});

async function send(method = "GET", data?: unknown) {
  const res = await worker.fetch(
    new Request("https://lantern.test/api/lens-words", { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }),
    env,
  );
  return { status: res.status, body: await res.json() };
}
const words = async () => ((await send()).body as { words: string[] }).words;
const fill = (n: number) => db.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
  INSERT INTO lens_words SELECT 'w' || i, '2026' FROM n`);

describe("the My words list", () => {
  it("starts empty, and answers every change with the whole list", async () => {
    expect(await send()).toEqual({ status: 200, body: { words: [] } });
    expect(await send("POST", { word: "somehow" })).toEqual({ status: 200, body: { words: ["somehow"] } });
    expect(await send("POST", { word: "a little" })).toEqual({ status: 200, body: { words: ["a little", "somehow"] } });
    expect(await send("DELETE", { word: "Somehow" })).toEqual({ status: 200, body: { words: ["a little"] } });
    // Perhaps removed on another device.
    expect(await send("DELETE", { word: "somehow" })).toEqual({ status: 200, body: { words: ["a little"] } });
  });

  it("keeps an entry once, in lower case, with straight apostrophes and single spaces", async () => {
    for (const word of ["Didn’t  Quite", " didn't quite ", "DIDN'T QUITE"]) expect((await send("POST", { word })).status).toBe(200);
    expect(await words()).toEqual(["didn't quite"]);
  });

  it("takes up to five words of letters, numbers, apostrophes and hyphens", async () => {
    for (const word of ["one two three four five", "well-worn", "café", "’em", "10 o'clock"]) {
      expect((await send("POST", { word })).status, word).toBe(200);
    }
    const before = await words();
    for (const word of ["one two three four five six", "", "  ", "-", "well, then", "a.b", "*just*", "x".repeat(65), 7, null, ["just"]]) {
      for (const method of ["POST", "DELETE"]) expect((await send(method, { word })).status, JSON.stringify(word)).toBe(400);
    }
    expect((await send("POST", {})).status).toBe(400);
    expect(await words()).toEqual(before);
  });

  it("stops at 200, though one already there is fine", async () => {
    fill(MAX_LENS_WORDS);
    expect(MAX_LENS_WORDS).toBe(200);
    expect(await send("POST", { word: "just" })).toMatchObject({ status: 400, body: { error: "My words is full, at 200. Remove one first." } });
    expect((await send("POST", { word: "w7" })).status).toBe(200);
    await send("DELETE", { word: "w7" });
    expect((await send("POST", { word: "just" })).status).toBe(200);
    expect(await words()).toHaveLength(200);
  });

  it("gives the last place to one of two added at once, and keeps both when there's room", async () => {
    fill(MAX_LENS_WORDS - 1);
    const both = await Promise.all([send("POST", { word: "just" }), send("POST", { word: "somehow" })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await words()).toHaveLength(200);

    db.raw.exec("DELETE FROM lens_words");
    await Promise.all([send("POST", { word: "just" }), send("POST", { word: "somehow" }), send("POST", { word: "just" })]);
    expect(await words()).toEqual(["just", "somehow"]);
  });
});
