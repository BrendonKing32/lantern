import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";
import { chapterSceneLabels } from "../src/schemas";
import type { ChapterSceneLabels, SceneListing } from "../shared/types";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
let gets: string[];
const ts = "2026-01-01T00:00:00.000Z";
const text = "First passage here.\n\n***\n\nSecond passage there.";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  for (const [id, position] of [["c", 0], ["d", 1]] as const) {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, 'p', ?, ?, ?, ?)")
      .run(id, `Chapter ${id}`, position, ts, ts);
    bucket.objects.set(`projects/p/chapters/${id}.md`, "");
  }
  gets = [];
  const get = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    gets.push(key);
    return get(key);
  };
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const create = async (chapterId: string) => (await (await request("POST", "/api/projects/p/scenes", { chapterId })).json()) as { id: string };
const save = (chapter: string, content: string, baseVersion: number) =>
  request("PUT", `/api/chapters/${chapter}`, { content, baseVersion });
const labels = async (chapter: string) => {
  const response = await request("GET", `/api/chapters/${chapter}/scene-labels`);
  expect(response.status).toBe(200);
  return await response.json() as ChapterSceneLabels;
};
const list = async () => (await (await request("GET", "/api/projects/p/scenes")).json()) as SceneListing;
const versions = (id: string) => db.raw.prepare("SELECT version, scenes_version FROM chapters WHERE id = ?").get(id);

describe("one chapter's scene labels", () => {
  it("agrees with the novel's scene listing for that chapter, merged cards included", async () => {
    const a = await create("c");
    const b = await create("c");
    const first = "First passage here. ".repeat(12);
    await save("c", `${first}\n\n***\n\nSecond passage there.`, 0);
    await save("c", `${first}Second passage there.`, 1);
    await save("d", "Elsewhere in the book.\n\n***\n\nStill elsewhere.", 0);

    const result = await labels("c");
    const listing = await list();
    expect(result.chapter).toEqual({ id: "c", title: "Chapter c", version: 2 });
    expect(result.text).toBe(`${first}Second passage there.`);
    expect(result.scenes).toEqual(listing.scenes.filter((scene) => scene.chapter_id === "c"));
    expect(result.placeholders).toEqual(listing.placeholders.filter((p) => p.chapter_id === "c"));
    expect(result.scenes.map((scene) => scene.id)).toEqual([a.id, b.id]);
    expect(result.scenes.find((scene) => scene.id === b.id)?.merged_into).toBe("New scene");
  });

  it("agrees with the listing's placeholders, and gives the text with Windows line endings as \\n", async () => {
    await save("c", text, 0);
    await save("d", "One passage.\r\n\r\n***\r\n\r\nAnother passage.", 0);
    const result = await labels("d");
    const listing = await list();
    expect(result.text).toBe("One passage.\n\n***\n\nAnother passage.");
    expect(result.scenes).toEqual([]);
    expect(result.placeholders).toEqual(listing.placeholders.filter((p) => p.chapter_id === "d"));
    expect(result.placeholders.map((p) => p.passage_index)).toEqual([0, 1]);
  });

  it("passes the client's response check", async () => {
    await create("c");
    await save("c", text, 0);
    const result = await labels("c");
    expect(chapterSceneLabels(result, "response")).toEqual(result);
  });

  it("reads only the requested chapter from R2", async () => {
    await save("c", text, 0);
    await save("d", text, 0);
    gets = [];
    await labels("c");
    expect(gets.filter((key) => key.startsWith("projects/p/chapters/"))).toEqual(["projects/p/chapters/c.md"]);
  });

  it("syncs a chapter whose scene list is behind before matching", async () => {
    const card = await create("c");
    const prepare = db.prepare;
    db.prepare = (sql) => {
      if (sql.includes("SELECT scenes_version FROM chapters")) throw new Error("sync unavailable");
      return prepare(sql);
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await save("c", "New prose", 0)).status).toBe(200);
    db.prepare = prepare;
    log.mockRestore();
    expect(versions("c")).toEqual({ version: 1, scenes_version: -1 });
    expect((await labels("c")).scenes).toEqual([expect.objectContaining({ id: card.id, in_text: true, passage_index: 0 })]);
    expect(versions("c")).toEqual({ version: 1, scenes_version: 1 });
  });

  it("leaves a chapter alone while a scene move holds its lock", async () => {
    await create("c");
    bucket.objects.set("projects/p/chapters/c.md", "Moved prose.");
    db.raw.prepare("UPDATE chapters SET scenes_version = -1, moving_until = ? WHERE id = 'c'")
      .run(new Date(Date.now() + 60_000).toISOString());
    await labels("c");
    expect(versions("c")).toEqual({ version: 0, scenes_version: -1 });
  });

  it("refuses a chapter that is missing, deleted, or in a deleted novel", async () => {
    expect((await request("GET", "/api/chapters/missing/scene-labels")).status).toBe(404);
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'd'").run(ts);
    expect((await request("GET", "/api/chapters/d/scene-labels")).status).toBe(404);
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'p'").run(ts);
    expect((await request("GET", "/api/chapters/c/scene-labels")).status).toBe(404);
  });
});
