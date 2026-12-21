import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectAnalytics, Stats } from "../shared/types";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The connector's get_writing_progress and list_attachments, on the real-SQLite D1 double with
// in-memory R2. Spec: docs/design/connector-gaps.md §7.

const NOVEL = "novel-1";
const OTHER = "novel-2";
const CH = "ch-1";
const TODAY = "2026-12-20";
const ts = "2026-11-01T00:00:00.000Z";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at, target_words, target_date) VALUES (?, ?, ?, ?, 1000, '2027-01-31')")
    .run(NOVEL, "The Lamplighter", ts, ts);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(OTHER, "The Harbour", ts, ts);
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, 'Arrival', 0, 4, 1, ?, ?)",
  ).run(CH, NOVEL, ts, ts);
  bucket.objects.set(`projects/${NOVEL}/chapters/${CH}.md`, "Mara lit the lamp.\n");
});

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

async function call(name: string, args: Record<string, unknown>, canWrite = false) {
  const r = await (await connect(canWrite)).callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  if (r.isError) return { error: text };
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

async function app<T>(method: string, path: string, payload?: unknown): Promise<T> {
  const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env);
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  return res.json() as Promise<T>;
}

const words = (projectId: string, day: string, n: number, revised = 0) =>
  db.raw.prepare("INSERT INTO daily_words (day, project_id, words, revised) VALUES (?, ?, ?, ?)").run(day, projectId, n, revised);

describe("get_writing_progress", () => {
  it("matches Analytics and the Today panel for the same days", async () => {
    await app("PUT", "/api/goal", { daily_goal: 100 });
    words(NOVEL, "2026-12-18", 150);
    words(NOVEL, "2026-12-19", 120, 30);
    words(OTHER, TODAY, 200);
    words(NOVEL, "2026-10-01", 500); // Inside 90 days, outside 30.
    for (const days of [30, 90] as const) {
      const progress = await call("get_writing_progress", { novel_id: NOVEL, days, today: TODAY });
      const analytics = await app<ProjectAnalytics>("GET", `/api/projects/${NOVEL}/analytics?today=${TODAY}&range=${days}`);
      const stats = await app<Stats>("GET", `/api/stats?today=${TODAY}`);
      expect(progress.days).toEqual(analytics.days);
      expect(progress.days).toHaveLength(days);
      expect(progress).toMatchObject({
        novel: { id: NOVEL, title: "The Lamplighter" },
        today: TODAY,
        range_days: days,
        since: analytics.since,
        period_words: analytics.period_words,
        period_revised: analytics.period_revised,
        active_days: analytics.active_days,
        average_per_active_day: analytics.average_per_active_day,
        all_novels: {
          daily_goal: 100,
          words_today: stats.today,
          streak: stats.streak,
          best_streak: stats.best_streak,
          streak_counts_revision: false,
        },
        target: {
          novel_words: 4,
          target_words: 1000,
          target_date: "2027-01-31",
          words_left: 996,
          projected_date: analytics.projected_date,
          deadline: {
            days_left: analytics.deadline_pace!.days,
            words_needed: analytics.deadline_pace!.needed,
            words_needed_per: "week",
            recent_weekly: analytics.deadline_pace!.recent_weekly,
          },
        },
      });
    }
    const ninety = await call("get_writing_progress", { novel_id: NOVEL, days: 90, today: TODAY });
    expect(ninety.period_words).toBe(770);
    // The streak covers every novel, as Lantern counts it: today's 200 in the other novel keeps it going.
    expect(ninety.all_novels.streak).toBe(3);
  });

  it("adds nothing for AI edits or a History restore", async () => {
    const save = await app<{ version: number }>("PUT", `/api/chapters/${CH}`, {
      content: "Mara lit the lamp and waited.\n", baseVersion: 1, day: TODAY,
    });
    expect(save.version).toBe(2);
    const before = await call("get_writing_progress", { novel_id: NOVEL, today: TODAY });
    expect(before.days.at(-1)).toEqual({ day: TODAY, words: 2, revised: 0 });

    // An AI draft, accepted by the writer.
    const append = await call("append_to_chapter", { chapter_id: CH, base_version: 2, text: "Many more words came from Claude here." }, true);
    expect(append.error).toBeUndefined();
    await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 2, draftVersion: 1, mode: "as-drafted" });
    // Putting back the original text from History.
    await app("PUT", `/api/chapters/${CH}`, { content: "Mara lit the lamp.\n", baseVersion: 3, snapshot: "restore", day: TODAY });

    const after = await call("get_writing_progress", { novel_id: NOVEL, today: TODAY });
    expect(after.days).toEqual(before.days);
    expect(after.period_words).toBe(2);
    expect(after.all_novels.words_today).toBe(2);
  });

  it("answers for a novel with no writing and no target", async () => {
    const progress = await call("get_writing_progress", { novel_id: OTHER, today: TODAY });
    expect(progress.days.every((d: { words: number }) => d.words === 0)).toBe(true);
    expect(progress.target).toEqual({
      novel_words: 0, target_words: null, target_date: null, words_left: null, projected_date: null, deadline: null,
    });
    expect(progress.all_novels).toMatchObject({ daily_goal: null, streak: 0 });
  });

  it("refuses a bad date and an unknown novel", async () => {
    expect((await call("get_writing_progress", { novel_id: NOVEL, today: "yesterday" })).error).toMatch(/date like/);
    expect((await call("get_writing_progress", { novel_id: "nope" })).error).toMatch(/not found/i);
    expect((await call("get_writing_progress", { novel_id: NOVEL, days: 45 })).error).toBeDefined();
  });
});

describe("list_attachments", () => {
  function entry(id: string, projectId: string, name: string, deleted = false) {
    db.raw.prepare(
      "INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at, deleted_at) VALUES (?, ?, 'place', ?, '[]', '', ?, ?, ?)",
    ).run(id, projectId, name, ts, ts, deleted ? ts : null);
  }
  function scene(id: string, chapterId: string | null, title: string) {
    db.raw.prepare(
      "INSERT INTO scenes (id, project_id, chapter_id, title, summary, position, created_at, updated_at) VALUES (?, ?, ?, ?, '', 0, ?, ?)",
    ).run(id, NOVEL, chapterId, title, ts, ts);
  }
  function attach(id: string, projectId: string, owner: { entry?: string; scene?: string }, type = "image/png") {
    db.raw.prepare(
      `INSERT INTO attachments (id, project_id, entry_id, scene_id, name, caption, content_type, bytes, width, height, has_thumb, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2048, ?, ?, 1, 0, ?, ?)`,
    ).run(id, projectId, owner.entry ?? null, owner.scene ?? null, `${id}.${type === "application/pdf" ? "pdf" : "png"}`,
      `About ${id}`, type, type === "application/pdf" ? null : 800, type === "application/pdf" ? null : 600, ts, ts);
    bucket.objects.set(`projects/${projectId}/attachments/${id}`, "FILE BYTES");
  }

  beforeEach(() => {
    db.raw.prepare(
      "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at, deleted_at) VALUES ('ch-gone', ?, 'Cut', 1, 0, 1, ?, ?, ?)",
    ).run(NOVEL, ts, ts, ts);
    entry("tower", NOVEL, "The Tower");
    entry("old", NOVEL, "Old Mill", true);
    entry("harbour", OTHER, "Harbour");
    scene("arrive", CH, "Arrival at dusk");
    scene("loose", null, "A loose card");
    scene("cut", "ch-gone", "Cut scene");
    attach("map", NOVEL, { entry: "tower" });
    attach("notes", NOVEL, { scene: "arrive" }, "application/pdf");
    attach("sketch", NOVEL, { scene: "loose" });
    attach("old-map", NOVEL, { entry: "old" });
    attach("cut-photo", NOVEL, { scene: "cut" });
    attach("their-map", OTHER, { entry: "harbour" });
  });

  it("lists what the app lists, with each owner, and no file contents", async () => {
    const listed = await app<{ id: string }[]>("GET", `/api/projects/${NOVEL}/attachments`);
    const result = await call("list_attachments", { novel_id: NOVEL });
    expect(result.attachments.map((a: { id: string }) => a.id)).toEqual(listed.map((a) => a.id));
    expect(result.attachments.map((a: { id: string }) => a.id).sort()).toEqual(["map", "notes", "sketch"]);
    const byId = Object.fromEntries(result.attachments.map((a: { id: string }) => [a.id, a]));
    expect(byId.map).toEqual({
      id: "map", name: "map.png", caption: "About map", kind: "image", content_type: "image/png", bytes: 2048,
      width: 800, height: 600, belongs_to: { type: "story_entry", id: "tower", name: "The Tower", kind: "place" },
      created_at: ts, updated_at: ts,
    });
    expect(byId.notes).toMatchObject({
      kind: "pdf", width: null, height: null,
      belongs_to: { type: "scene", id: "arrive", title: "Arrival at dusk", chapter_id: CH },
    });
    expect(byId.sketch.belongs_to).toEqual({ type: "scene", id: "loose", title: "A loose card", chapter_id: null });
    const raw = JSON.stringify(result);
    expect(raw).not.toContain("FILE BYTES");
    expect(raw).not.toContain("their-map");
    expect(raw).not.toContain("has_thumb");
  });

  it("is empty for a novel with no attachments, and refuses an unknown novel", async () => {
    db.raw.prepare("DELETE FROM attachments WHERE project_id = ?").run(OTHER);
    expect((await call("list_attachments", { novel_id: OTHER })).attachments).toEqual([]);
    expect((await call("list_attachments", { novel_id: "nope" })).error).toMatch(/not found/i);
  });
});
