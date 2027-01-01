import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_STARTERS } from "../../shared/starters";
import worker, { type Env } from "../index";
import { holdNextRead, memoryR2, sqliteD1 } from "../testing/d1";
import { matchScenes, splitScenes } from "../../shared/scenes";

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
    for (const starter of [{ kind: "built-in", id: "save-the-day" }, { kind: "novel" }, { kind: "novel", projectId: 7 }, { kind: "novel", projectId: "p", lengthsOnly: "yes" }, { id: "mystery" }, "mystery", null]) {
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

describe("the shape of one of your novels", () => {
  const TABLES = ["projects", "acts", "chapters", "scenes", "scene_threads", "chapter_snapshots", "daily_words", "writing_activity"];
  /** Everything stored for the old novel: its rows and its texts. */
  const stored = () => ({
    rows: Object.fromEntries(TABLES.map((table) => [table, rows(`SELECT * FROM ${table} ORDER BY rowid`)])),
    objects: new Map(bucket.objects),
  });
  const words = (n: number, word: string) => Array.from({ length: n }, () => word).join(" ");

  interface OldChapter { title: string; act?: string; text: string; deleted?: boolean; version?: number; scenesVersion?: number }
  /** An old novel, put straight into storage. Chapter ids are c0, c1 and so on. */
  function old(chapters: OldChapter[], { title = "The Salt Road", acts = [] as string[] } = {}) {
    const ts = "2026-01-01T00:00:00.000Z";
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('old', ?, ?, ?)").run(title, ts, ts);
    acts.forEach((act, i) => db.raw.prepare("INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES (?, 'old', ?, ?, ?, ?)")
      .run(`act-${act}`, act, i, ts, ts));
    const insert = db.raw.prepare(`INSERT INTO chapters (id, project_id, title, synopsis, position, act_id, word_count, version, scenes_version, deleted_at, created_at, updated_at)
      VALUES (?, 'old', ?, 'Secret synopsis', ?, ?, ?, ?, ?, ?, ?, ?)`);
    chapters.forEach((c, i) => {
      insert.run(`c${i}`, c.title, i, c.act ? `act-${c.act}` : null, c.text.trim() ? 1 : 0, c.version ?? 1, c.scenesVersion ?? c.version ?? 1, c.deleted ? ts : null, ts, ts);
      bucket.objects.set(`projects/old/chapters/c${i}.md`, c.text);
    });
  }
  let cardNumber = 0;
  /** A card on a passage, with the anchors a save would give it; or, without one, a planned card. */
  function card(chapter: number, passage: number | null, title: string, pov = "", position = passage ?? 50) {
    const text = bucket.objects.get(`projects/old/chapters/c${chapter}.md`)!;
    const at = passage === null ? null : splitScenes(text)[passage];
    db.raw.prepare(`INSERT INTO scenes (id, project_id, chapter_id, title, summary, pov, status, position, in_text, anchor_head, anchor_tail, word_count, created_at, updated_at)
      VALUES (?, 'old', ?, ?, 'Secret summary', ?, ?, ?, ?, ?, ?, ?, '2026-01-01', '2026-01-01')`)
      .run(`card-${cardNumber++}`, `c${chapter}`, title, pov, at ? "drafted" : "planned", position, at ? 1 : 0, at?.head ?? null, at?.tail ?? null, at?.words ?? 0);
  }
  const shape = (over: Record<string, unknown> = {}, rest: Record<string, unknown> = {}, on = env) =>
    start({ title: "The Next One", starter: { kind: "novel", projectId: "old", ...over }, ...rest }, on);
  /** What was made, in book order: each chapter with its act and its cards. */
  async function made(res: Response) {
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    const chapters = db.raw.prepare(`SELECT c.id, c.title, c.synopsis, a.title AS act FROM chapters c LEFT JOIN acts a ON a.id = c.act_id AND a.project_id = c.project_id
      WHERE c.project_id = ? ORDER BY c.position`).all(id) as { id: string; title: string; synopsis: string; act: string | null }[];
    const cards = db.raw.prepare("SELECT title, summary FROM scenes WHERE chapter_id = ? ORDER BY position");
    return { id, chapters: chapters.map((c) => ({ ...c, cards: cards.all(c.id) as { title: string; summary: string }[] })) };
  }
  const outline = async (res: Response) => (await made(res)).chapters.map((c) => [c.title, c.act, c.cards.map((x) => x.summary)]);
  const LONG = `${words(1000, "tide")}\n\n***\n\n${words(480, "salt")}\n\n***\n\n${words(12, "gull")}`;
  const quietly = () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    return () => quiet.mockRestore();
  };
  const nothingMade = (before: ReturnType<typeof stored>) => expect(stored()).toEqual(before);

  it("has the same acts, and a chapter and cards for each chapter, with none of the story", async () => {
    old([
      { title: "Prologue", text: words(100, "before") },
      { title: "The ferry", act: "Out", text: LONG },
      { title: "Cut chapter", act: "Out", text: words(300, "cut"), deleted: true },
      { title: "Nothing yet", act: "Back", text: "" },
      { title: "Home", act: "Back", text: words(2020, "home") },
    ], { acts: ["Out", "Back"] });
    card(1, 0, "Mara boards", "Mara");
    card(1, 2, "A gull", "");
    card(1, null, "Never written", "Tom");
    card(4, null, "Only planned", "Tom");
    const before = stored();

    const res = await made(await shape());
    expect(res.chapters.map((c) => [c.title, c.act, c.cards])).toEqual([
      ["Chapter 1", null, [{ title: "Scene 1", summary: "In The Salt Road: about 100 words." }]],
      ["Chapter 2", "Out", [
        { title: "Scene 1", summary: "In The Salt Road: Mara boards, about 1,000 words, Mara's point of view." },
        { title: "Scene 2", summary: "In The Salt Road: about 500 words." },
        { title: "Scene 3", summary: "In The Salt Road: A gull, fewer than 25 words." },
      ]],
      ["Chapter 3", "Back", []],
      ["Chapter 4", "Back", [{ title: "Scene 1", summary: "In The Salt Road: about 2,000 words." }]],
    ]);
    const cards = db.raw.prepare("SELECT DISTINCT in_text, status, pov, location, characters, word_count, anchor_head FROM scenes WHERE project_id = ?").all(res.id);
    expect(cards).toEqual([{ in_text: 0, status: "planned", pov: "", location: "", characters: "", word_count: 0, anchor_head: null }]);

    // No text from the old book is in the new one's chapters, and no synopsis.
    for (const c of res.chapters) {
      expect(bucket.objects.get(`projects/${res.id}/chapters/${c.id}.md`)).toBe("");
      expect(c.synopsis).toBe("");
    }
    expect([...bucket.objects.keys()].filter((key) => key.startsWith(`projects/${res.id}/`))).toHaveLength(4);

    // The old novel is exactly as it was, dates and links included.
    const after = stored();
    for (const [key, text] of before.objects) expect(after.objects.get(key)).toBe(text);
    for (const table of TABLES) expect(after.rows[table].slice(0, before.rows[table].length)).toEqual(before.rows[table]);
  });

  it("with lengths only, has nothing that says what happened", async () => {
    old([{ title: "The ferry", act: "Out", text: LONG }], { acts: ["Out"] });
    card(0, 0, "Mara boards", "Mara");
    const { id, chapters } = await made(await shape({ lengthsOnly: true }));
    expect(chapters.map((c) => c.cards)).toEqual([[
      { title: "Scene 1", summary: "About 1,000 words." },
      { title: "Scene 2", summary: "About 500 words." },
      { title: "Scene 3", summary: "Fewer than 25 words." },
    ]]);
    const all = JSON.stringify(["projects", "acts", "chapters", "scenes"].map((table) =>
      db.raw.prepare(`SELECT * FROM ${table} WHERE ${table === "projects" ? "id" : "project_id"} = ?`).all(id)));
    for (const word of ["Mara", "ferry", "Secret", "Salt Road", "tide"]) expect(all).not.toContain(word);
  });

  it("copies a novel with no acts", async () => {
    old([{ title: "One", text: words(100, "a") }, { title: "Two", text: words(200, "b") }]);
    expect(await outline(await shape())).toEqual([
      ["Chapter 1", null, ["In The Salt Road: about 100 words."]],
      ["Chapter 2", null, ["In The Salt Road: about 200 words."]],
    ]);
    expect(count("acts")).toBe(0);
  });

  it("gives one empty chapter for a novel whose chapters are all deleted", async () => {
    old([{ title: "One", text: words(100, "a"), deleted: true }]);
    expect(await outline(await shape())).toEqual([["Chapter 1", null, []]]);
  });

  it("finds a card's passage as Scenes does, though the saved link is behind the text", async () => {
    // The passages were swapped after the cards were last matched, so only their words say which is which.
    old([{ title: "The ferry", text: LONG, version: 5, scenesVersion: 2 }]);
    card(0, 0, "First", "", 0);
    card(0, 1, "Second", "", 1);
    bucket.objects.set("projects/old/chapters/c0.md", `${words(480, "salt")}\n\n***\n\n${words(1000, "tide")}`);
    const before = stored();
    const made = await outline(await shape());
    expect(made).toEqual([["Chapter 1", null, ["In The Salt Road: Second, about 500 words.", "In The Salt Road: First, about 1,000 words."]]]);
    expect(rows("SELECT * FROM scenes WHERE project_id = 'old' ORDER BY rowid")).toEqual(before.rows.scenes);
    // And Scenes, which may save what it matches, agrees.
    const { scenes } = await (await call("GET", "/api/projects/old/scenes")).json() as { scenes: { title: string; passage_index: number }[] };
    expect(new Map(scenes.map((s) => [s.title, s.passage_index]))).toEqual(new Map([["Second", 0], ["First", 1]]));
  });

  it("takes cards from before scenes were in the text in order, when there is one for each passage", async () => {
    old([{ title: "The ferry", text: LONG, version: 3, scenesVersion: -1 }]);
    for (const [i, title] of ["One", "Two", "Three"].entries()) card(0, null, title, "", i);
    expect(matchScenes(splitScenes(LONG), []).placeholders).toHaveLength(3);
    expect(await outline(await shape())).toEqual([["Chapter 1", null, [
      "In The Salt Road: One, about 1,000 words.", "In The Salt Road: Two, about 500 words.", "In The Salt Road: Three, fewer than 25 words.",
    ]]]);
    expect(rows("SELECT DISTINCT in_text FROM scenes")).toEqual([{ in_text: 0 }]);
  });

  it("gives a card the author can save, however long the names on the old one", async () => {
    old([{ title: "One", text: words(100, "a") }], { title: "浜".repeat(200) });
    card(0, 0, "塩".repeat(200), "海".repeat(120));
    const { id, chapters } = await made(await shape());
    const [{ summary }] = chapters[0].cards;
    expect(summary).toContain("about 100 words");
    const [scene] = db.raw.prepare("SELECT id FROM scenes WHERE project_id = ?").all(id) as { id: string }[];
    const saved = await call("PATCH", `/api/scenes/${scene.id}`, { summary });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ title: "Scene 1", summary });
  });

  it("copies an archived novel", async () => {
    old([{ title: "One", text: words(100, "a") }]);
    db.raw.exec("UPDATE projects SET archived_at = '2026-02-01' WHERE id = 'old'");
    expect(await outline(await shape())).toHaveLength(1);
    expect(rows("SELECT archived_at FROM projects ORDER BY rowid")).toEqual([{ archived_at: "2026-02-01" }, { archived_at: null }]);
  });

  it("refuses a deleted or unknown novel", async () => {
    old([{ title: "One", text: words(100, "a") }]);
    db.raw.exec("UPDATE projects SET deleted_at = '2026-02-01' WHERE id = 'old'");
    const before = stored();
    for (const projectId of ["old", "no-such-novel"]) {
      const res = await shape({ projectId });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "That novel has been deleted or can't be found. Choose another." });
    }
    nothingMade(before);
  });

  describe("limits", () => {
    const refused = async (res: Response) => {
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "That novel is too long to copy the shape of." });
    };

    it("copies 500 chapters, a few texts at a time, and refuses 501 before reading any", async () => {
      old(Array.from({ length: 501 }, (_, i) => ({ title: `Old ${i}`, text: words(100, "a") })));
      const before = stored();
      let reading = 0;
      let most = 0;
      let reads = 0;
      const get = bucket.get.bind(bucket);
      bucket.get = async (key) => {
        reads++;
        most = Math.max(most, ++reading);
        await new Promise((resolve) => setTimeout(resolve));
        reading--;
        return get(key);
      };
      await refused(await shape());
      expect(reads).toBe(0);
      nothingMade(before);

      // A deleted chapter doesn't count.
      db.raw.exec("UPDATE chapters SET deleted_at = '2026-02-01' WHERE id = 'c500'");
      expect((await made(await shape())).chapters).toHaveLength(500);
      expect(reads).toBe(500);
      expect(most).toBeLessThanOrEqual(6);
    });

    it("copies 2,000 cards with the longest names in values D1 takes, and refuses 2,001", async () => {
      const passages = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `語${from + i} words`).join("\n\n***\n\n");
      old([{ title: "One", text: passages(1000) }, { title: "Two", text: passages(1000, 1000) }, { title: "Three", text: "" }], { title: "浜".repeat(200) });
      for (const c of [0, 1]) {
        for (const p of splitScenes(bucket.objects.get(`projects/old/chapters/c${c}.md`)!)) {
          db.raw.prepare(`INSERT INTO scenes (id, project_id, chapter_id, title, pov, status, position, in_text, anchor_head, anchor_tail, created_at, updated_at)
            VALUES (?, 'old', ?, ?, ?, 'drafted', ?, 1, ?, ?, '2026-01-01', '2026-01-01')`)
            .run(`s${c}-${p.index}`, `c${c}`, "塩".repeat(200), "海".repeat(120), p.index, p.head, p.tail);
        }
      }
      let largest = 0;
      const measured = { ...db, prepare: (sql: string) => {
        const statement = db.prepare(sql);
        const bind = statement.bind.bind(statement);
        statement.bind = (...args) => {
          for (const arg of args) if (typeof arg === "string") largest = Math.max(largest, new TextEncoder().encode(arg).length);
          return bind(...args);
        };
        return statement;
      } };
      const { chapters } = await made(await shape({}, {}, { ...env, DB: measured } as unknown as Env));
      expect(chapters.map((c) => c.cards.length)).toEqual([1000, 1000, 0]);
      expect(chapters[1].cards[999]).toEqual({ title: "Scene 1000", summary: expect.stringContaining("塩") });
      expect(largest).toBeLessThan(2_000_000);

      bucket.objects.set("projects/old/chapters/c2.md", "One more.");
      const before = stored();
      await refused(await shape({}, { operationId: op(2) }));
      nothingMade(before);
    });
  });

  it("makes nothing when a chapter can't be read or its text is missing", async () => {
    old([{ title: "One", text: words(100, "a") }, { title: "Two", text: words(100, "b") }, { title: "Three", text: "" }]);
    const restore = quietly();
    const refused = async () => {
      const before = stored();
      const res = await shape();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "A chapter of that novel couldn't be read, so nothing was made. Try again." });
      nothingMade(before);
    };
    const get = bucket.get.bind(bucket);
    bucket.get = async (key) => {
      if (key.endsWith("c1.md")) throw new Error("R2 is away");
      return get(key);
    };
    await refused();
    bucket.get = get;
    bucket.objects.delete("projects/old/chapters/c1.md");
    await refused();
    restore();
    // A chapter that never had words has nothing missing.
    bucket.objects.set("projects/old/chapters/c1.md", "Back.");
    bucket.objects.delete("projects/old/chapters/c2.md");
    expect((await made(await shape())).chapters).toHaveLength(3);
  });

  it("leaves nothing of the new novel when the batch fails, and the old one whole", async () => {
    old([{ title: "One", text: LONG }]);
    const before = stored();
    db.raw.exec("CREATE TRIGGER fail_scene BEFORE INSERT ON scenes WHEN NEW.title = 'Scene 3' BEGIN SELECT RAISE(ABORT, 'no'); END");
    const restore = quietly();
    expect((await shape()).status).toBe(500);
    restore();
    nothingMade(before);
    expect(bucket.deleteCalls).toHaveLength(1);
  });

  it("finds the novel it made when asked again, though the old one has changed or gone", async () => {
    old([{ title: "One", text: LONG }]);
    const first = await (await shape()).json() as { id: string };
    const after = { chapters: count("chapters"), scenes: count("scenes") };
    bucket.objects.set("projects/old/chapters/c0.md", "All different.");
    const changed = await shape();
    expect([changed.status, await changed.json()]).toEqual([200, first]);
    db.raw.exec("UPDATE projects SET deleted_at = '2026-02-01' WHERE id = 'old'");
    bucket.objects.delete("projects/old/chapters/c0.md");
    const gone = await shape();
    expect([gone.status, await gone.json()]).toEqual([200, first]);
    expect({ chapters: count("chapters"), scenes: count("scenes") }).toEqual(after);
  });
});
