import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, SeriesEntry, SeriesEntryMentions } from "../shared/types";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The connector's list_series_mentions, on the real-SQLite D1 double with in-memory R2, against the
// app's Mentioned in route. Spec: docs/design/connector-gaps.md §7.3.

const ts = "2026-01-01T00:00:00.000Z";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

function addNovel(id: string, title: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
}

function addChapter(projectId: string, id: string, position: number, text: string) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, ts, ts);
  bucket.objects.set(`projects/${projectId}/chapters/${id}.md`, text);
}

async function app<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  return res.json() as Promise<T>;
}

async function call(args: Record<string, unknown>) {
  const server = createMcpServer(env, { canWrite: false });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name: "list_series_mentions", arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

type Mention = { novel_id: string; novel_title: string; book: number; chapter_id: string; chapter: number; chapter_title: string; links: number; plain: number };

async function allPages(args: Record<string, unknown>) {
  const pages = [await call(args)];
  while (pages.at(-1).next_cursor) pages.push(await call({ ...args, cursor: pages.at(-1).next_cursor }));
  return pages;
}

let series: Series;
let ash: SeriesEntry;

/** Book order: "first", "second", then "archived" (archived) and "gone" (soft-deleted). "outside" is in no series. */
beforeEach(async () => {
  db = sqliteD1();
  db.raw.exec("PRAGMA foreign_keys = ON");
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  addNovel("first", "The Lamplighter");
  addNovel("second", "The Harbour");
  addNovel("archived", "Old Lamps");
  addNovel("gone", "Deleted Lamps");
  addNovel("outside", "Another Lamp");
  addChapter("first", "f1", 0, "[[Ash]] came home. Ash slept.");
  addChapter("first", "f2", 1, "Nobody here.");
  addChapter("second", "s1", 0, "The [[Ashen One|stranger]] waited.");
  addChapter("archived", "a1", 0, "Ash in an archived book.");
  addChapter("gone", "g1", 0, "Ash in a deleted book.");
  addChapter("outside", "o1", 0, "Ash outside the series.");
  const list = await app<Series[]>("/api/series", "POST", { title: "Lamp cycle" });
  series = list[list.length - 1];
  for (const id of ["first", "second", "archived", "gone"]) await app(`/api/projects/${id}/series`, "PUT", { series_id: series.id });
  db.raw.prepare("UPDATE projects SET archived_at = ? WHERE id = 'archived'").run(ts);
  db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'gone'").run(ts);
  ash = await app<SeriesEntry>(`/api/series/${series.id}/entries`, "POST", { name: "Ash", kind: "character", aliases: ["Ashen One"], body: "" });
});

describe("list_series_mentions", () => {
  it("matches the app's Mentioned in, naming each novel, book and chapter", async () => {
    const page = await call({ entry_id: ash.id });
    const appPage = await app<SeriesEntryMentions>(`/api/series-entries/${ash.id}/mentions`);
    expect(page.mentions.map((m: Mention) => [m.novel_id, m.chapter_id, m.chapter, m.links, m.plain]))
      .toEqual(appPage.mentions.map((m) => [m.project_id, m.chapter_id, m.chapter, m.links, m.plain]));
    expect(page).toMatchObject({
      entry: { id: ash.id, name: "Ash", aliases: ["Ashen One"], kind: "character" },
      series: { id: series.id, title: "Lamp cycle" },
      novels: [
        { novel_id: "first", title: "The Lamplighter", book: 1, archived: false },
        { novel_id: "second", title: "The Harbour", book: 2, archived: false },
      ],
      archived_left_out: 1,
      hidden: [],
      complete: true,
      chapters: appPage.chapters,
      chapters_searched: appPage.searched,
      next_cursor: null,
    });
    expect(page.mentions).toEqual([
      { novel_id: "first", novel_title: "The Lamplighter", book: 1, chapter_id: "f1", chapter: 1, chapter_title: "Chapter f1", links: 1, plain: 1 },
      { novel_id: "second", novel_title: "The Harbour", book: 2, chapter_id: "s1", chapter: 1, chapter_title: "Chapter s1", links: 1, plain: 0 },
    ]);
  });

  it("includes archived novels only when asked, never soft-deleted novels or novels outside the series", async () => {
    const page = await call({ entry_id: ash.id, include_archived: true });
    expect(page.archived_left_out).toBe(0);
    expect(page.novels.map((n: { novel_id: string; book: number }) => [n.novel_id, n.book])).toEqual([["first", 1], ["second", 2], ["archived", 3]]);
    expect(page.mentions.map((m: Mention) => m.chapter_id)).toEqual(["f1", "s1", "a1"]);
    const raw = JSON.stringify(page);
    expect(raw).not.toContain("g1");
    expect(raw).not.toContain("o1");
  });

  it("says which names a novel's own entry takes there", async () => {
    db.raw.prepare(
      "INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES ('own', 'second', 'character', 'Ashen One', '[]', '', ?, ?)",
    ).run(ts, ts);
    const page = await call({ entry_id: ash.id });
    expect(page.hidden).toEqual([
      { novel_id: "second", novel_title: "The Harbour", names: [{ name: "Ashen One", taken_by_novel_entry: "Ashen One" }] },
    ]);
    expect(page.mentions.map((m: Mention) => m.chapter_id)).toEqual(["f1"]);
  });

  it("pages across a novel boundary with no gaps or repeats, as the app does", async () => {
    addNovel("one", "One");
    addNovel("two", "Two");
    for (let i = 0; i < 15; i++) addChapter("one", `n${i}`, i, `Ash ${i}`);
    for (let i = 0; i < 15; i++) addChapter("two", `t${i}`, i, i % 2 ? "nobody" : `[[Ash]] ${i}`);
    const list = await app<Series[]>("/api/series", "POST", { title: "Long" });
    const long = list[list.length - 1];
    for (const id of ["one", "two"]) await app(`/api/projects/${id}/series`, "PUT", { series_id: long.id });
    const entry = await app<SeriesEntry>(`/api/series/${long.id}/entries`, "POST", { name: "Ash", kind: "character", aliases: [], body: "" });

    const pages = await allPages({ entry_id: entry.id });
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.slice(0, -1).every((p) => p.complete === false && p.chapters_searched < p.chapters)).toBe(true);
    expect(pages.at(-1)).toMatchObject({ complete: true, chapters: 30, chapters_searched: 30 });
    const ids = pages.flatMap((p) => p.mentions.map((m: Mention) => m.chapter_id));
    const expected = [...Array.from({ length: 15 }, (_, i) => `n${i}`), ...Array.from({ length: 15 }, (_, i) => `t${i}`).filter((_, i) => i % 2 === 0)];
    expect(ids).toEqual(expected);

    // The same pages the app's Mentioned in gives.
    const appIds: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const appPage: SeriesEntryMentions = await app(`/api/series-entries/${entry.id}/mentions${cursor ? `?cursor=${cursor}` : ""}`);
      appIds.push(...appPage.mentions.map((m) => m.chapter_id));
      cursor = appPage.next_cursor;
    }
    expect(ids).toEqual(appIds);
  });

  it("refuses a cursor from another list, a malformed cursor, and an unknown or deleted entry", async () => {
    for (let i = 0; i < 25; i++) addChapter("first", `l${i}`, i + 2, "Ash");
    const first = await call({ entry_id: ash.id });
    expect(first.next_cursor).not.toBeNull();
    expect((await call({ entry_id: ash.id, include_archived: true, cursor: first.next_cursor })).error).toMatch(/different search/);
    expect((await call({ entry_id: ash.id, cursor: "nonsense" })).error).toMatch(/different search/);
    expect((await call({ entry_id: "nope" })).error).toMatch(/wasn't found/);
    await app(`/api/series-entries/${ash.id}`, "DELETE");
    expect((await call({ entry_id: ash.id })).error).toMatch(/wasn't found/);
  });

  it("logs no ids, names or text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await call({ entry_id: ash.id });
    const logged = log.mock.calls.map((c) => c.join(" ")).join("\n");
    log.mockRestore();
    expect(logged).toContain("list_series_mentions");
    for (const secret of [ash.id, "Ash", "Lamplighter", "f1"]) expect(logged).not.toContain(secret);
  });
});
