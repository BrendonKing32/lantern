import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import type { BookLength } from "../../shared/types";
import { bookLength } from "../../src/schemas";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const on = (day: number, time = "12:00") => vi.setSystemTime(new Date(`2026-03-0${day}T${time}:00.000Z`));
const prose = (words: number, word = "word") => Array.from({ length: words }, () => word).join(" ");
const save = async (id: string, content: string, baseVersion: number, extra: object = {}) =>
  expect((await request("PUT", `/api/chapters/${id}`, { content, baseVersion, ...extra })).status).toBe(200);
const read = async (project = "p", timeZone = "UTC") => {
  const res = await request("GET", `/api/projects/${project}/length?timeZone=${encodeURIComponent(timeZone)}`);
  expect(res.status).toBe(200);
  const length = await res.json() as BookLength;
  bookLength(length, "length"); // the app's own check
  return length;
};
const words = async (...args: Parameters<typeof read>) => (await read(...args)).points.map((point) => point.words);
const newChapter = async (project = "p") =>
  (await (await request("POST", `/api/projects/${project}/chapters`, { title: "New" })).json() as { id: string }).id;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  on(1, "09:00");
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = new Date().toISOString();
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version) VALUES
      ('a', 'p', 'One', 0, '${ts}', '${ts}', 0), ('x', 'q', 'Elsewhere', 0, '${ts}', '${ts}', 0);`);
});
afterEach(() => vi.useRealTimers());

describe("GET /api/projects/:id/length", () => {
  it("follows real saves day by day, without this novel's text or any of another's", async () => {
    await save("a", prose(100), 0);
    await save("x", prose(5000), 0);
    on(2); await save("a", prose(250), 1);
    await save("x", prose(7000), 1);
    expect((await request("POST", "/api/projects/p/milestones", { name: "Halfway" })).status).toBe(201);
    await request("POST", "/api/projects/q/milestones", { name: "Theirs" });
    on(4); await save("a", prose(200), 2);
    const get = vi.spyOn(bucket, "get");
    expect(await read()).toEqual({
      bucket: "day", since: "2026-03-01",
      points: [100, 250, 250, 200].map((n, i) => ({ day: `2026-03-0${i + 1}`, words: n })),
      months: [{ month: "2026-03", words: 200 }],
      milestones: [{ id: expect.any(String), name: "Halfway", day: "2026-03-02", words: 250 }],
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("stays level across a split and a join, and doesn't count them on the day", async () => {
    const [one, two] = [prose(60), prose(40)];
    await save("a", `${one}\n\n***\n\n${two}`, 0);
    on(2);
    const newId = "11111111-1111-4111-8111-111111111111";
    const at = one.length + "\n\n***\n\n".length;
    expect((await request("POST", "/api/chapters/a/split", { newId, at, title: "Two", baseVersion: 1 })).status).toBe(201);
    expect(await words()).toEqual([100, 100]);
    on(3); expect(await words()).toEqual([100, 100, 100]);
    on(4);
    expect((await request("POST", "/api/chapters/a/join", { nextId: newId, separator: "break", baseVersions: { first: 2, next: 1 } })).status).toBe(200);
    on(5); expect(await words()).toEqual([100, 100, 100, 100, 100]);
  });

  it("counts both sides of a conflict, which were each the chapter's text, but not writing that was never saved", async () => {
    await save("a", prose(100), 0);
    on(2); await save("a", prose(300), 1, { snapshot: "conflict" }); // keeps the other device's 100
    on(3); await save("a", prose(900, "new"), 2, { snapshot: "replace", snapshotContent: prose(900, "old") }); // keeps the saved 300, then the unsaved 900
    expect(db.raw.prepare("SELECT word_count AS n FROM chapter_snapshots ORDER BY created_at, rowid").all().map((row) => row.n)).toEqual([100, 300, 900]);
    on(4); expect(await words()).toEqual([100, 300, 900, 900]);
  });

  it("can't tell unsaved writing from the chapter's text when the saved chapter was blank", async () => {
    // Blank text leaves no copy, so the unsaved writing is the only one of its version.
    on(2); await save("a", prose(50, "new"), 0, { snapshot: "replace", snapshotContent: prose(50, "old") });
    expect(await words()).toEqual([50, 50]);
  });

  it("keeps a chapter filled in one go at 0 until then, and puts an import on its day", async () => {
    await save("a", prose(10), 0);
    const empty = await newChapter();
    on(3); await save(empty, prose(700), 0);
    on(4);
    const imported = await request("POST", "/api/imports", {
      importId: "22222222-2222-4222-8222-222222222222", projectId: "p", title: "", acts: [{ title: "", chapters: [{ title: "Old", content: prose(2000) }] }],
    });
    expect(imported.status).toBe(201);
    on(5); expect(await words()).toEqual([10, 10, 710, 2710, 2710]);
  });

  it("drops a deleted chapter from the day it went, and shows no gap once it is restored", async () => {
    await save("a", prose(100), 0);
    const b = await newChapter();
    await save(b, prose(40), 0);
    on(2); expect((await request("DELETE", `/api/chapters/${b}`)).status).toBe(200);
    on(3); expect(await words()).toEqual([140, 100, 100]);
    expect((await request("POST", `/api/chapters/${b}/restore`)).status).toBe(200);
    expect(await words()).toEqual([140, 140, 140]);
  });

  it("answers for the writer's days, and for an archived novel", async () => {
    on(1, "20:00"); await save("a", prose(100), 0);
    on(2, "04:00"); await save("a", prose(300), 1); // still the 1st in New York
    on(2, "15:00"); await save("a", prose(400), 2);
    expect((await request("PATCH", "/api/projects/p", { archived: true })).status).toBe(200);
    expect(await words("p", "America/New_York")).toEqual([300, 400]);
    expect(await words()).toEqual([100, 400]);
    expect((await read("p", "Pacific/Kiritimati")).points.at(-1)).toEqual({ day: "2026-03-03", words: 400 });
  });

  it("refuses a missing or unknown time zone, and a novel that isn't there", async () => {
    for (const query of ["", "?timeZone=", "?timeZone=Middle/Earth", "?timeZone=1"]) {
      expect((await request("GET", `/api/projects/p/length${query}`)).status).toBe(400);
    }
    expect((await request("GET", "/api/projects/nope/length?timeZone=UTC")).status).toBe(404);
    expect((await request("DELETE", "/api/projects/q")).status).toBe(200);
    expect((await request("GET", "/api/projects/q/length?timeZone=UTC")).status).toBe(404);
  });

  it("answers for 60 chapters and 20,000 copies within a second", async () => {
    vi.useRealTimers();
    const from = Date.parse("2024-01-01T00:00:00.000Z");
    db.raw.exec("BEGIN");
    const chapter = db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, 'p', 'C', 1, 2000, 999, ?, ?)");
    const copy = db.raw.prepare("INSERT INTO chapter_snapshots (id, chapter_id, version, word_count, reason, created_at) VALUES (?, ?, ?, ?, 'auto', ?)");
    db.raw.exec("UPDATE projects SET created_at = '2024-01-01T00:00:00.000Z' WHERE id = 'p'");
    const ids = Array.from({ length: 60 }, () => crypto.randomUUID());
    for (const id of ids) chapter.run(id, new Date(from).toISOString(), new Date().toISOString());
    for (let i = 0; i < 20_000; i++) copy.run(crypto.randomUUID(), ids[i % 60], i, i % 2000, new Date(from + i * 3_600_000).toISOString());
    db.raw.exec("COMMIT");
    const started = performance.now();
    const length = await read("p", "Europe/London");
    expect(performance.now() - started).toBeLessThan(1000);
    expect(length.bucket).toBe("week");
  });
});
