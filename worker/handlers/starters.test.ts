import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_STARTERS } from "../../shared/starters";
import worker, { type Env } from "../index";
import { holdNextRead, memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const op = (n = 1) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
});

const call = (method: string, path: string, data?: unknown, on = env) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data),
}), on);
const start = (over: Record<string, unknown> = {}, on = env) =>
  call("POST", "/api/projects", { title: "The Salt Road", starter: { kind: "built-in", id: "three-acts" }, operationId: op(), ...over }, on);
const rows = (sql: string) => db.raw.prepare(sql).all() as Record<string, unknown>[];
const count = (table: string) => rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
const expectNothing = () => {
  for (const table of ["projects", "acts", "chapters", "scenes"]) expect(count(table)).toBe(0);
  expect([...bucket.objects.keys()]).toEqual([]);
};
const write = async (chapterId: string, content: string) =>
  expect((await call("PUT", `/api/chapters/${chapterId}`, { content, baseVersion: 0 })).status).toBe(200);
const read = async (chapterId: string) => ((await (await call("GET", `/api/chapters/${chapterId}`)).json()) as { content: string }).content;

describe("a blank novel", () => {
  it("is made as before: one empty chapter, with no acts or cards", async () => {
    const res = await call("POST", "/api/projects", { title: "  Plain  " });
    expect(res.status).toBe(201);
    const made = await res.json() as Record<string, string>;
    expect(made).toEqual({ id: expect.any(String), title: "Plain", created_at: expect.any(String), updated_at: made.created_at });
    expect(rows("SELECT project_id, title, position, act_id, version, word_count FROM chapters")).toEqual([
      { project_id: made.id, title: "Chapter 1", position: 0, act_id: null, version: 0, word_count: 0 },
    ]);
    expect([...bucket.objects.values()]).toEqual([""]);
    expect([count("acts"), count("scenes")]).toEqual([0, 0]);
  });

  it("takes no notice of an operationId without a starter", async () => {
    for (let i = 0; i < 2; i++) expect((await call("POST", "/api/projects", { title: "Twice", operationId: "x" })).status).toBe(201);
    expect(count("projects")).toBe(2);
  });
});

describe("a novel from a starter", () => {
  it.each(BUILT_IN_STARTERS)("has the acts, chapters and cards of $name in order", async ({ id, acts }) => {
    const res = await start({ starter: { kind: "built-in", id } });
    expect(res.status).toBe(201);
    const made = await res.json() as Record<string, string>;
    expect(made).toEqual({ id: expect.any(String), title: "The Salt Road", created_at: expect.any(String), updated_at: made.created_at });

    const detail = await (await call("GET", `/api/projects/${made.id}`)).json() as { acts: { id: string }[]; chapters: { id: string }[] };
    expect(detail.acts).toEqual(acts.map(({ title }, position) => expect.objectContaining({ title, position })));
    expect(detail.chapters).toEqual(acts.map((_, i) => expect.objectContaining({
      title: `Chapter ${i + 1}`, position: i, act_id: detail.acts[i].id, synopsis: "", word_count: 0, version: 0, revision_status: "drafting",
    })));

    const { scenes } = await (await call("GET", `/api/projects/${made.id}/scenes`)).json() as { scenes: Record<string, unknown>[] };
    for (const [i, act] of acts.entries()) {
      const cards = scenes.filter((s) => s.chapter_id === detail.chapters[i].id).sort((a, b) => Number(a.position) - Number(b.position));
      expect(cards).toEqual(act.cards.map(([title, summary], position) => expect.objectContaining({
        title, summary, position, status: "planned", in_text: false, pov: "", location: "", characters: "", word_count: 0, threads: [],
      })));
    }
    expect(scenes).toHaveLength(acts.flatMap((a) => a.cards).length);

    // Every chapter has its own empty text, and nothing counts as writing.
    expect([...bucket.objects.keys()].sort()).toEqual(detail.chapters.map((c) => `projects/${made.id}/chapters/${c.id}.md`).sort());
    expect([...bucket.objects.values()].every((text) => text === "")).toBe(true);
    for (const table of ["daily_words", "writing_activity", "chapter_snapshots"]) expect(count(table)).toBe(0);
  });

  it("keeps the cards planned once the author writes in the chapter", async () => {
    await start();
    const [chapter] = rows("SELECT id FROM chapters ORDER BY position");
    await write(chapter.id as string, "The ferry was late.\n\n***\n\nMara waited.");
    expect(rows("SELECT DISTINCT in_text, status FROM scenes")).toEqual([{ in_text: 0, status: "planned" }]);
  });
});

describe("the same request again", () => {
  it("answers with the novel it made", async () => {
    const first = await (await start()).json();
    const objects = new Map(bucket.objects);
    const again = await start({ operationId: op().toUpperCase() });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect([count("projects"), count("acts"), count("chapters"), count("scenes")]).toEqual([1, 3, 3, 10]);
    expect(bucket.objects).toEqual(objects);
    expect((await start({ operationId: op(2) })).status).toBe(201);
    expect(count("projects")).toBe(2);
  });

  it("leaves alone a chapter the author has since written in", async () => {
    await start();
    const [chapter] = rows("SELECT id FROM chapters ORDER BY position");
    await write(chapter.id as string, "The ferry was late.");
    expect((await start()).status).toBe(200);
    expect(await read(chapter.id as string)).toBe("The ferry was late.");
  });

  it("can't touch a chapter written in while it was still running", async () => {
    // The second request looks before the first has made the novel, then carries on after the author has written.
    const held = holdNextRead(db, /FROM projects WHERE id = \?/);
    const second = start({}, { ...env, DB: held.db } as unknown as Env);
    await held.atRead;
    const made = await (await start()).json() as { id: string };
    const [chapter] = rows("SELECT id FROM chapters ORDER BY position");
    await write(chapter.id as string, "The ferry was late.");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    held.release();
    const res = await second;
    quiet.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: made.id, title: "The Salt Road" });
    expect(await read(chapter.id as string)).toBe("The ferry was late.");
    expect([count("projects"), count("acts"), count("chapters"), count("scenes")]).toEqual([1, 3, 3, 10]);
    // Its own unused texts are gone, and the novel's three remain (beside any History copies).
    expect([...bucket.objects.keys()].filter((key) => /\/chapters\/[^/]+\.md$/.test(key)).sort())
      .toEqual(rows("SELECT id FROM chapters").map(({ id }) => `projects/${made.id}/chapters/${id}.md`).sort());
  });

  it("says so if the novel has been deleted since", async () => {
    const made = await (await start()).json() as { id: string };
    await call("DELETE", `/api/projects/${made.id}`);
    const res = await start();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "This novel was made, then deleted. Restore it from Deleted on the shelf, or try again to make another." });
  });
});

describe("a starter that can't be made", () => {
  beforeEach(() => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    return () => quiet.mockRestore();
  });

  it("refuses an unknown starter", async () => {
    for (const starter of [{ kind: "built-in", id: "save-the-day" }, { kind: "novel", projectId: "p" }, { id: "mystery" }, "mystery", null]) {
      const res = await start({ starter });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "That outline isn't one Lantern has. Reload the page and choose again." });
    }
    expectNothing();
  });

  it("refuses an operationId that isn't a UUID", async () => {
    for (const operationId of [undefined, null, 7, "", "not-a-uuid"]) {
      const res = await start({ operationId });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "operationId must be a UUID" });
    }
    expectNothing();
  });

  it("leaves nothing in D1 or R2 when the batch fails, and can then be tried again", async () => {
    // The cards are the last rows in, so everything else has been inserted by then.
    db.raw.exec("CREATE TRIGGER fail_scene BEFORE INSERT ON scenes WHEN NEW.title = 'Afterwards' BEGIN SELECT RAISE(ABORT, 'no'); END");
    const res = await start();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "The novel couldn't be made, so nothing was added. Try again." });
    expectNothing();
    db.raw.exec("DROP TRIGGER fail_scene");
    expect((await start()).status).toBe(201);
    expect([count("projects"), count("scenes"), bucket.objects.size]).toEqual([1, 10, 3]);
  });

  it("leaves nothing when a text can't be stored", async () => {
    let puts = 0;
    const put = bucket.put.bind(bucket);
    bucket.put = async (...args) => {
      if (++puts === 2) throw new Error("R2 is away");
      return put(...args);
    };
    expect((await start()).status).toBe(500);
    expectNothing();
  });

  it("keeps the texts when the batch landed but its answer was lost", async () => {
    const lost = { ...db, batch: async (statements: Parameters<typeof db.batch>[0]) => { await db.batch(statements); throw new Error("connection lost"); } };
    const res = await start({}, { ...env, DB: lost } as unknown as Env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: "The Salt Road" });
    expect(bucket.objects.size).toBe(3);
    expect(count("chapters")).toBe(3);
  });
});
