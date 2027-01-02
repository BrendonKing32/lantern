import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CUT_PERCENT, MAX_ROUND_NAME_CHARS, MAX_ROUND_NOTE_CHARS } from "../../shared/revisionRounds";
import type { RevisionRound } from "../../shared/types";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const uuid = (n: number) => `0f8b3c1e-6a2d-4c55-9e1a-${String(n).padStart(12, "0")}`;
const ID = uuid(1);

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, word_count, created_at, updated_at, deleted_at) VALUES
      ('c1', 'p', 'One', 0, 30, '${ts}', '${ts}', NULL), ('c2', 'p', 'Two', 1, 12, '${ts}', '${ts}', NULL),
      ('gone', 'p', 'Gone', 2, 500, '${ts}', '${ts}', '${ts}'), ('other', 'q', 'Elsewhere', 0, 7, '${ts}', '${ts}', NULL);
    INSERT INTO milestones (id, project_id, name, word_count, created_at, complete) VALUES
      ('m', 'p', 'Dialogue only', 50, '${ts}', 1), ('m2', 'p', 'Later', 42, '${ts}', 1), ('copying', 'p', 'Copying', 0, '${ts}', 0),
      ('deleting', 'p', 'Deleting', 9, '${ts}', -1), ('theirs', 'q', 'Theirs', 7, '${ts}', 1);
  `);
});

const call = (method: string, path: string, input?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method,
  headers: input === undefined ? {} : { "content-type": "application/json" },
  body: input === undefined ? undefined : JSON.stringify(input),
}), env);
const start = (input: Record<string, unknown> = {}, project = "p") =>
  call("POST", `/api/projects/${project}/rounds`, { id: ID, name: "Dialogue only", milestoneId: "m", ...input });
const list = async () => await (await call("GET", "/api/projects/p/rounds")).json() as RevisionRound[];
const patch = (input: object, id = ID) => call("PATCH", `/api/rounds/${id}`, input);
const tick = (chapter: string, done = true, id = ID) => call("PUT", `/api/rounds/${id}/chapters/${chapter}`, { done });
const count = (table: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("starting a round", () => {
  it("begins from the milestone's length and changes nothing about the book", async () => {
    const book = () => ["projects", "chapters", "milestones"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
    const before = book();
    const res = await start({ name: " Dialogue only ", note: "Tom's voice\n" });
    expect(res.status).toBe(201);
    const round = await res.json() as RevisionRound;
    expect(round).toEqual({
      id: ID, project_id: "p", name: "Dialogue only", note: "Tom's voice", cut_percent: null, milestone_id: "m",
      start_words: 50, end_words: null, started_at: round.started_at, finished_at: null, done_chapter_ids: [],
    });
    expect(await list()).toEqual([round]);
    expect(book()).toEqual(before);
    expect(count("daily_words") + count("writing_activity")).toBe(0);
  });

  it("answers a retry with the same round, as it is now", async () => {
    await start();
    await tick("c1");
    await patch({ name: "Dialogue" });
    const again = await start({ id: ID.toUpperCase() });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: ID, name: "Dialogue", done_chapter_ids: ["c1"] });
    await patch({ finished: true });
    expect(await (await start()).json()).toMatchObject({ id: ID, finished_at: expect.any(String) });
    db.raw.exec("DELETE FROM milestones WHERE id = 'm'");
    expect(await (await start()).json()).toMatchObject({ id: ID, milestone_id: null });
    expect(count("revision_rounds")).toBe(1);
  });

  it("starts one when the same request is sent twice at once", async () => {
    const answers = await Promise.all([start(), start()]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 201]);
    expect(count("revision_rounds")).toBe(1);
  });

  it("starts one when two different rounds are started at once", async () => {
    const answers = await Promise.all([start(), start({ id: uuid(2), milestoneId: "m2" })]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await answers.find((res) => res.status === 409)!.json()).toMatchObject({ code: "round_open" });
    expect(count("revision_rounds")).toBe(1);
  });

  it("refuses an id already used for another novel or milestone", async () => {
    await start();
    for (const res of [await start({ milestoneId: "m2" }), await start({ milestoneId: "theirs" }, "q")]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "round_reused" });
    }
  });

  it.each([["another novel's", "theirs"], ["one still being saved", "copying"], ["one being deleted", "deleting"], ["a missing one", "none"]])(
    "refuses a milestone that is %s", async (_what, milestoneId) => {
      const res = await start({ milestoneId });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "milestone_gone" });
      expect(count("revision_rounds")).toBe(0);
    });

  it.each([
    { id: "r" }, { name: "  " }, { name: 3 }, { name: "x".repeat(MAX_ROUND_NAME_CHARS + 1) }, { note: 3 },
    { note: "x".repeat(MAX_ROUND_NOTE_CHARS + 1) }, { milestoneId: null },
    { cutPercent: 0 }, { cutPercent: MAX_CUT_PERCENT + 1 }, { cutPercent: 2.5 }, { cutPercent: "5" },
  ])("refuses %j", async (input) => {
    expect((await start(input)).status).toBe(400);
    expect(count("revision_rounds")).toBe(0);
  });

  it("refuses a novel that is missing or deleted", async () => {
    expect((await start({}, "none")).status).toBe(404);
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p'`);
    expect((await start()).status).toBe(404);
    expect((await call("GET", "/api/projects/p/rounds")).status).toBe(404);
  });
});

describe("ticking chapters", () => {
  it("ticks and unticks, as often as it's sent, and leaves the chapter's status alone", async () => {
    await start();
    for (const chapter of ["c2", "c1", "c2"]) expect((await tick(chapter)).status).toBe(200);
    expect((await list())[0].done_chapter_ids).toEqual(["c2", "c1"]);
    for (let i = 0; i < 2; i++) expect((await tick("c2", false)).status).toBe(200);
    expect((await list())[0].done_chapter_ids).toEqual(["c1"]);
    expect(db.raw.prepare("SELECT DISTINCT revision_status FROM chapters").all()).toEqual([{ revision_status: "drafting" }]);
  });

  it("refuses a chapter that isn't in the novel, and a finished round", async () => {
    await start();
    for (const chapter of ["other", "gone", "none"]) expect((await tick(chapter)).status).toBe(404);
    expect((await call("PUT", `/api/rounds/${ID}/chapters/c1`, { done: "yes" })).status).toBe(400);
    expect((await tick("c1", true, uuid(9))).status).toBe(404);
    await tick("c1");
    await patch({ finished: true });
    for (const done of [true, false]) {
      const res = await tick("c1", done);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "round_finished" });
    }
    expect((await list())[0].done_chapter_ids).toEqual(["c1"]);
  });
});

describe("finishing, reopening and deleting", () => {
  it("keeps when it first finished and the book's length then", async () => {
    await start();
    const finished = await (await patch({ finished: true })).json() as RevisionRound;
    expect(finished).toMatchObject({ end_words: 42, finished_at: expect.any(String) });
    db.raw.exec("UPDATE chapters SET word_count = 1; UPDATE revision_rounds SET finished_at = '2026-02-02'");
    expect(await (await patch({ finished: true })).json()).toEqual({ ...finished, finished_at: "2026-02-02" });
  });

  it("reopens a round, but not while another is open", async () => {
    await start();
    await tick("c1");
    await patch({ finished: true });
    expect((await start({ id: uuid(2), milestoneId: "m2" })).status).toBe(201);
    expect((await list()).map((round) => round.id)).toEqual([uuid(2), ID]);
    const refused = await patch({ finished: false });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "round_open" });
    expect((await patch({ finished: false }, uuid(2))).status).toBe(200);
    await patch({ finished: true }, uuid(2));
    expect(await (await patch({ finished: false })).json()).toMatchObject({ end_words: null, finished_at: null, done_chapter_ids: ["c1"] });
  });

  it("changes the aim and the note, and refuses an empty change", async () => {
    await start({ note: "First" });
    expect(await (await patch({ note: "" })).json()).toMatchObject({ name: "Dialogue only", note: "" });
    for (const input of [{}, { name: "" }, { finished: 1 }]) expect((await patch(input)).status).toBe(400);
    expect((await patch({ name: "X" }, uuid(9))).status).toBe(404);
  });

  it("keeps, changes and clears how much to cut", async () => {
    expect(await (await start({ cutPercent: 5 })).json()).toMatchObject({ cut_percent: 5, start_words: 50 });
    expect(await (await patch({ name: "Trim" })).json()).toMatchObject({ name: "Trim", cut_percent: 5 });
    expect(await (await patch({ cutPercent: MAX_CUT_PERCENT })).json()).toMatchObject({ cut_percent: MAX_CUT_PERCENT });
    for (const cutPercent of [0, MAX_CUT_PERCENT + 1, 1.5, "5", true]) expect((await patch({ cutPercent })).status).toBe(400);
    expect(await list()).toMatchObject([{ cut_percent: MAX_CUT_PERCENT }]);
    expect(await (await patch({ cutPercent: null })).json()).toMatchObject({ cut_percent: null });
  });

  it("finishes at the length of the chapters in the book then, with some added and deleted since", async () => {
    await start({ cutPercent: 10 });
    for (const chapter of ["c1", "c2"]) await tick(chapter);
    db.raw.exec(`UPDATE chapters SET deleted_at = '${ts}' WHERE id = 'c2';
      INSERT INTO chapters (id, project_id, title, position, word_count, created_at, updated_at) VALUES ('c3', 'p', 'Three', 3, 9, '${ts}', '${ts}')`);
    expect(await (await patch({ finished: true })).json()).toMatchObject({ start_words: 50, end_words: 39, done_chapter_ids: ["c1", "c2"] });
    // Deleted for good, a chapter takes its tick with it.
    db.raw.exec("DELETE FROM chapters WHERE id = 'c2'");
    expect(await list()).toMatchObject([{ end_words: 39, done_chapter_ids: ["c1"] }]);
  });

  it("deletes the round and its ticks, and keeps the milestone", async () => {
    await start();
    await tick("c1");
    expect((await call("DELETE", `/api/rounds/${ID}`)).status).toBe(200);
    expect([count("revision_rounds"), count("revision_round_chapters"), count("milestones")]).toEqual([0, 0, 5]);
    expect((await call("DELETE", `/api/rounds/${ID}`)).status).toBe(404);
  });

  it("outlives its milestone", async () => {
    await start();
    expect((await call("DELETE", "/api/milestones/m")).status).toBe(200);
    expect(await list()).toMatchObject([{ id: ID, milestone_id: null, start_words: 50 }]);
    for (const finished of [true, false]) expect(await (await patch({ finished })).json()).toMatchObject({ milestone_id: null, start_words: 50 });
  });
});
