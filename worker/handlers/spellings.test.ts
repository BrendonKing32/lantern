import { beforeEach, describe, expect, it } from "vitest";
import { MAX_SPELLING_CHOICES } from "../../shared/spellings";
import worker from "../index";
import type { Env } from "../env";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const GREY = "gray\ngrey";
const CAFE = "cafe\ncafé";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  for (const id of ["p", "q"]) db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, 'Book', ?, ?)").run(id, ts, ts);
});

async function send(method = "GET", data?: unknown, project = "p") {
  const res = await worker.fetch(
    new Request(`https://lantern.test/api/projects/${project}/spellings`, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }),
    env,
  );
  return { status: res.status, body: await res.json() };
}

describe("spellings a novel keeps", () => {
  it("are kept for each novel, and answered with the whole list", async () => {
    expect(await send()).toEqual({ status: 200, body: [] });
    expect(await send("PUT", { pair: GREY, keep: "grey" })).toEqual({ status: 200, body: [{ pair: GREY, keep: "grey" }] });
    // Both are right.
    expect(await send("PUT", { pair: CAFE, keep: null })).toEqual({ status: 200, body: [{ pair: CAFE, keep: null }, { pair: GREY, keep: "grey" }] });
    expect((await send()).body).toHaveLength(2);
    expect((await send("GET", undefined, "q")).body).toEqual([]);
  });

  it("can be changed, and decided again", async () => {
    await send("PUT", { pair: GREY, keep: "grey" });
    expect((await send("PUT", { pair: GREY, keep: "gray" })).body).toEqual([{ pair: GREY, keep: "gray" }]);
    expect(await send("DELETE", { pair: GREY })).toEqual({ status: 200, body: [] });
    // One that isn't there, perhaps removed on another device, is no error.
    expect((await send("DELETE", { pair: GREY })).status).toBe(200);
  });

  it("can be two words, and names", async () => {
    for (const [pair, keep] of [["good bye\ngood-bye", "good bye"], ["katharine\nkatherine", "katherine"], ["o'brian\no'brien", null]]) {
      expect((await send("PUT", { pair, keep })).status, JSON.stringify(pair)).toBe(200);
    }
  });

  it("refuse a spelling that isn't one of the two, things that aren't pairs, and unknown novels", async () => {
    for (const keep of ["blue", "", "Grey", GREY, 7, undefined]) expect((await send("PUT", { pair: GREY, keep })).status, String(keep)).toBe(400);
    for (const pair of ["grey", "grey\ngray", "gray\ngray", "Gray\ngrey", "a\nb\nc", "a\n", "gray\ngrey, blue", "a b c\nd", `${"a".repeat(150)}\n${"b".repeat(150)}`, 7, null]) {
      expect((await send("PUT", { pair, keep: null })).status, JSON.stringify(pair)).toBe(400);
      expect((await send("DELETE", { pair })).status, JSON.stringify(pair)).toBe(400);
    }
    for (const method of ["PUT", "DELETE"]) expect((await send(method, { pair: GREY, keep: "grey" }, "nope")).status).toBe(404);
    expect((await send("GET", undefined, "nope")).status).toBe(404);
    expect((await send()).body).toEqual([]);
  });

  it("stop at the most a novel keeps, though one already there can change", async () => {
    db.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_SPELLING_CHOICES - 1})
      INSERT INTO spelling_choices SELECT 'p', 'a' || i || char(10) || 'b' || i, NULL, '${ts}' FROM n`);
    expect((await send("PUT", { pair: GREY, keep: "grey" })).status).toBe(200);
    expect((await send("PUT", { pair: CAFE, keep: null })).status).toBe(400);
    expect((await send("PUT", { pair: GREY, keep: "gray" })).status).toBe(200);
    expect((await send("PUT", { pair: CAFE, keep: null }, "q")).status).toBe(200);
  });
});
