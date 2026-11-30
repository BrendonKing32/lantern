import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { createBackup } from "./backups";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const date = "2026-01-01T00:00:00.000Z";
const live = "a".repeat(100);
const frozen = "Frozen opening paragraph.\n\nThe frozen middle, where readers stopped.\nEnd.";
const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(date, date);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'First', 0, ?, ?)").run(date, date);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('d', 'p', 'Second', 1, ?, ?)").run(date, date);
  await bucket.put("projects/p/chapters/c.md", live);
  await bucket.put("projects/p/chapters/d.md", "Second chapter.");
});

const request = (method: string, path: string, data?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data),
}), env);
async function link(input: { milestoneId?: string; trackProgress?: boolean } = {}) {
  const res = await request("POST", "/api/projects/p/shares", { label: "Round", ...input });
  expect(res.status).toBe(201);
  return await res.json() as { id: string; token: string };
}
const progress = (token: string, readerKey: string, furthest: number, chapterId = "c") =>
  request("POST", `/api/share/${token}/progress`, { readerKey, chapterId, furthest });
const stop = (token: string, readerKey: string, offset: number, note?: string, chapterId = "c") =>
  request("POST", `/api/share/${token}/stop`, { readerKey, chapterId, offset, note });
const rows = () => db.raw.prepare("SELECT reader_key, reader_no, chapter_id, furthest, length, stopped_at, stop_excerpt, stop_note FROM share_progress ORDER BY reader_no, chapter_id").all();
const reading = async (id: string) => await (await request("GET", `/api/shares/${id}/progress`)).json() as Array<Record<string, unknown>>;

describe("where readers stopped", () => {
  it("only lets progress grow, and clamps it to the served text", async () => {
    const round = await link();
    expect((await progress(round.token, key(1), 40)).status).toBe(204);
    expect((await progress(round.token, key(1), 20)).status).toBe(204);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 40, length: 100 })]);
    await stop(round.token, key(1), 10);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 40, stopped_at: 10 })]);
    await stop(round.token, key(1), 70);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 70, stopped_at: 70 })]);
    await progress(round.token, key(1), 5000);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 100 })]);
  });

  it("stores no progress when the link doesn't track it, but still saves stop markers", async () => {
    const round = await link({ trackProgress: false });
    expect((await progress(round.token, key(1), 40)).status).toBe(204);
    expect(rows()).toEqual([]);
    expect((await stop(round.token, key(1), 50, "Lost interest")).status).toBe(204);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 0, stopped_at: 50, stop_note: "Lost interest" })]);
  });

  it("numbers readers in the order first seen and replaces a reader's stop in a chapter", async () => {
    const round = await link();
    await progress(round.token, key(9), 10);
    await progress(round.token, key(3), 10);
    await progress(round.token, key(9), 10, "d");
    await stop(round.token, key(3), 10, "First");
    await stop(round.token, key(3), 60, "Second");
    expect(rows().map((row) => [(row as { reader_key: string }).reader_key, (row as { reader_no: number }).reader_no]))
      .toEqual([[key(9), 1], [key(9), 1], [key(3), 2]]);
    expect(rows().filter((row) => (row as { stopped_at: number | null }).stopped_at !== null))
      .toEqual([expect.objectContaining({ stopped_at: 60, stop_note: "Second" })]);
  });

  it("stops recording new readers after 200, but keeps updating existing ones", async () => {
    const round = await link();
    for (let n = 1; n <= 200; n++) expect((await progress(round.token, key(n), 1)).status).toBe(204);
    expect((await progress(round.token, key(201), 1)).status).toBe(204);
    expect((await stop(round.token, key(202), 1)).status).toBe(204);
    await progress(round.token, key(1), 50);
    const all = db.raw.prepare("SELECT COUNT(DISTINCT reader_key) AS n, MAX(reader_no) AS top FROM share_progress").get();
    expect(all).toEqual({ n: 200, top: 200 });
    expect(db.raw.prepare("SELECT furthest FROM share_progress WHERE reader_key = ?").get(key(1))).toEqual({ furthest: 50 });
  });

  it("limits progress and stops together to 600 requests an hour per link", async () => {
    const round = await link();
    const other = await link();
    db.raw.prepare("INSERT INTO share_progress_requests (share_id, hour, count) VALUES (?, ?, 599)")
      .run(round.id, new Date().toISOString().slice(0, 13));
    expect((await progress(round.token, key(1), 10)).status).toBe(204);
    const limited = await stop(round.token, key(1), 20);
    expect(limited.status).toBe(429);
    expect((await progress(round.token, key(1), 90)).status).toBe(429);
    expect(rows()).toEqual([expect.objectContaining({ furthest: 10, stopped_at: null })]);
    expect((await progress(other.token, key(1), 10)).status).toBe(204);
  });

  it("takes the excerpt from the text the link serves, including a milestone's copy", async () => {
    db.raw.prepare("INSERT INTO milestones (id, project_id, name, created_at, complete) VALUES ('m', 'p', 'Draft', ?, 1)").run(date);
    db.raw.exec("INSERT INTO milestone_chapters (milestone_id, chapter_id, position, title, version, word_count) VALUES ('m', 'c', 0, 'Frozen title', 0, 9)");
    await bucket.put("projects/p/milestones/m/c.md", frozen);
    const round = await link({ milestoneId: "m" });
    expect((await stop(round.token, key(1), frozen.indexOf("where"), "  Too slow  ")).status).toBe(204);
    expect(rows()).toEqual([expect.objectContaining({ length: frozen.length, stop_excerpt: "The frozen middle, where readers stopped.", stop_note: "Too slow" })]);
    expect((await stop(round.token, key(1), 0, undefined, "d")).status).toBe(404); // not in the milestone
    expect(await reading(round.id)).toEqual([expect.objectContaining({
      id: "c", title: "Frozen title", opened: 1, stops: [expect.objectContaining({ reader_no: 1, excerpt: "The frozen middle, where readers stopped.", note: "Too slow" })],
    })]);
  });

  it("reports opened, finished and each reader's furthest point per chapter in the link's order", async () => {
    const round = await link();
    await progress(round.token, key(1), 95);
    await progress(round.token, key(2), 40);
    await stop(round.token, key(2), 41, "Slow");
    expect(await reading(round.id)).toEqual([
      { id: "c", title: "First", opened: 2, finished: 1,
        readers: [{ reader_no: 1, percent: 95 }, { reader_no: 2, percent: 41 }], // the stop at 41% counts as read
        stops: [{ reader_no: 2, percent: 41, excerpt: live.slice(0, 80), note: "Slow", updated_at: expect.any(String) }] },
      { id: "d", title: "Second", opened: 0, finished: 0, readers: [], stops: [] },
    ]);
    expect(await (await request("GET", "/api/chapters/c/stops")).json()).toEqual([{ share_id: round.id, share_label: "Round", readers: 1 }]);
    expect(await (await request("GET", "/api/chapters/d/stops")).json()).toEqual([]);
  });

  it("refuses bad input and unknown links without storing anything", async () => {
    const round = await link();
    expect((await progress(round.token, "not-a-uuid", 10)).status).toBe(400);
    expect((await progress(round.token, key(1), -1)).status).toBe(400);
    expect((await progress(round.token, key(1), 10, "missing")).status).toBe(404);
    expect((await stop(round.token, key(1), 1, "x".repeat(281))).status).toBe(400);
    expect((await progress("0".repeat(64), key(1), 10)).status).toBe(404);
    expect(rows()).toEqual([]);
    expect((await request("GET", "/api/shares/missing/progress")).status).toBe(404);
  });

  it("keeps progress in backups", async () => {
    const round = await link();
    await progress(round.token, key(1), 30);
    const backups = memoryR2();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: memoryR2(), BACKUPS: backups } as never);
    const sql = [...backups.objects.entries()].find(([k]) => k.endsWith("/database.sql"))?.[1];
    expect(sql).toContain('INSERT INTO "share_progress"');
  });
});
