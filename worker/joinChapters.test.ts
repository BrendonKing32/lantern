import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findAnchor, makeAnchor } from "../shared/anchors";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const newId = "11111111-1111-4111-8111-111111111111";
const key = (id: string) => `projects/p/chapters/${id}.md`;
const one = "First scene opens. Shared phrase.\n\n***\n\nSecond scene.\n\nSecond ends.\n";
const two = "Third scene. Shared phrase.\n\n***\n\nFourth scene.\n\nFourth ends.\n";
const joined = `${one}\n***\n\n${two}`;
const IN_BOTH = "The second half is now in both chapters. Delete one copy.";
const UNSURE = "The join may have completed. Reload and check both chapters.";

function reset() {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  for (const [id, position] of [["act", 0], ["act2", 1]] as const) {
    db.raw.prepare("INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES (?, 'p', 'Act', ?, ?, ?)").run(id, position, ts, ts);
  }
  for (const [id, position] of [["before", 0], ["a", 1], ["b", 2], ["c", 3]] as const) {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, synopsis, position, act_id, revision_status, created_at, updated_at, scenes_version) VALUES (?, 'p', ?, ?, ?, 'act', ?, ?, ?, 0)")
      .run(id, id, `Synopsis ${id}`, position, id === "a" ? "revising" : "done", ts, ts);
    bucket.objects.set(key(id), "");
  }
}
beforeEach(reset);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const save = async (id: string, content: string, baseVersion = 0) =>
  expect((await request("PUT", `/api/chapters/${id}`, { content, baseVersion })).status).toBe(200);
const join = (extra: object = {}) =>
  request("POST", "/api/chapters/a/join", { nextId: "b", separator: "break", baseVersions: { first: 1, next: 1 }, ...extra });
const split = (at: number, baseVersion: number) => request("POST", "/api/chapters/a/split", { newId, at, title: "Low water", baseVersion });
const all = (sql: string, ...args: string[]) => db.raw.prepare(sql).all(...args) as Record<string, unknown>[];
const chapters = () => all("SELECT id FROM chapters WHERE deleted_at IS NULL ORDER BY position").map((row) => row.id);
const cardsIn = (id: string) => all("SELECT title FROM scenes WHERE chapter_id = ? ORDER BY position", id).map((row) => row.title);
const notesIn = (id: string) => all("SELECT id FROM margin_notes WHERE chapter_id = ? ORDER BY id", id).map((row) => row.id);
const content = async (id: string) => (await (await request("GET", `/api/chapters/${id}`)).json() as { content?: string }).content;
const listing = async () => (await (await request("GET", "/api/projects/p/scenes")).json()) as
  { scenes: { title: string; passage_index: number | null; merged_into: string | null }[]; placeholders: unknown[] };
const passages = async () => Object.fromEntries((await listing()).scenes.map((scene) => [scene.title, scene.passage_index]));

async function addCard(chapterId: string, title: string, passage: number | null) {
  const { id } = await (await request("POST", "/api/projects/p/scenes", { chapterId, title })).json() as { id: string };
  db.raw.prepare("UPDATE scenes SET title = ? WHERE id = ?").run(title, id);
  if (passage !== null) expect((await request("PATCH", `/api/scenes/${id}`, { link: { passage_index: passage } })).status).toBe(200);
  return id;
}
function addNote(id: string, chapterId: string, source: string, quote: string, extra: { resolved?: boolean; share?: string } = {}) {
  const start = source.indexOf(quote);
  const anchor = makeAnchor(source, start, start + quote.length);
  db.raw.prepare(`INSERT INTO margin_notes
    (id, project_id, chapter_id, quote, prefix, suffix, body, author, resolved_at, created_at, updated_at, share_id, reader_name)
    VALUES (?, 'p', ?, ?, ?, ?, 'Note', ?, ?, ?, ?, ?, ?)`)
    .run(id, chapterId, anchor.quote, anchor.prefix, anchor.suffix, extra.share ? "reader" : "writer", extra.resolved ? ts : null, ts, ts,
      extra.share ?? null, extra.share ? "Sam" : "");
}
const addShare = () => db.raw.prepare(
  "INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('share', 'p', 'dev@localhost', 'h', ?, 'Sam')").run(ts);
const addDraft = (id: string) => db.raw.prepare(`INSERT INTO claude_drafts (chapter_id, project_id, version, base_version, word_count, created_at, updated_at)
  VALUES (?, 'p', 1, 1, 1, ?, ?)`).run(id, ts, ts);

/** Two live links (one revoked) and a milestone link, each asking after chapters a and b, with an answer to every question. */
function addQuestions() {
  db.raw.exec(`INSERT INTO milestones (id, project_id, name, created_at, complete) VALUES ('m', 'p', 'Draft', '${ts}', 1);
    INSERT INTO milestone_chapters (milestone_id, chapter_id, position, title, version, word_count) VALUES ('m', 'a', 0, 'a', 1, 1), ('m', 'b', 1, 'b', 1, 1)`);
  for (const [share, milestone, revoked] of [["live", null, null], ["old", null, ts], ["copy", "m", null]] as const) {
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label, milestone_id, revoked_at) VALUES (?, 'p', 'dev@localhost', ?, ?, '', ?, ?)")
      .run(share, share, ts, milestone, revoked);
    // Written out of order: b's questions come before a's second.
    for (const [name, chapter, position] of [["b2", "b", 3], ["b1", "b", 1], ["a1", "a", 0], ["a2", "a", 2], ["end", null, 4]] as const) {
      db.raw.prepare("INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(`${share}-${name}`, share, chapter, name, position, ts);
      db.raw.prepare("INSERT INTO share_answers (question_id, answer_key, body, created_at, updated_at) VALUES (?, 'k', 'Yes', ?, ?)").run(`${share}-${name}`, ts, ts);
    }
  }
}
const questionsIn = (share: string, chapter: string) =>
  all("SELECT body FROM share_questions WHERE share_id = ? AND chapter_id = ? ORDER BY position", share, chapter).map((row) => row.body);
const answered = () => all("SELECT COUNT(*) AS n FROM share_answers")[0].n;

/** An open round and a finished one, with ticks for some chapters in each. */
function addRounds(open: string[], finished: string[] = []) {
  db.raw.exec(`INSERT INTO revision_rounds (id, project_id, name, start_words, started_at, finished_at) VALUES
    ('open', 'p', 'Dialogue', 10, '${ts}', NULL), ('finished', 'p', 'Pace', 10, '${ts}', '${ts}')`);
  for (const [round, ids] of [["open", open], ["finished", finished]] as const) {
    for (const id of ids) db.raw.prepare("INSERT INTO revision_round_chapters (round_id, chapter_id, done_at) VALUES (?, ?, ?)").run(round, id, ts);
  }
}
const ticks = (round: string) => all("SELECT chapter_id FROM revision_round_chapters WHERE round_id = ? ORDER BY chapter_id", round).map((row) => row.chapter_id);

/** Relationships that hold from, until, and only in each of the chapters a and b. */
function addRelationships() {
  db.raw.exec(`INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES
    ('mara', 'p', 'character', 'Mara', '${ts}', '${ts}'), ('tom', 'p', 'character', 'Tom', '${ts}', '${ts}')`);
  const add = db.raw.prepare(`INSERT INTO entry_relationships (id, project_id, from_id, to_entry_id, label, from_chapter_id, until_chapter_id, created_at, updated_at)
    VALUES (?, 'p', 'mara', 'tom', ?, ?, ?, ?, ?)`);
  for (const [id, from, until] of [["always", null, null], ["around", "before", "c"], ["from-a", "a", null], ["until-a", null, "a"], ["in-a", "a", "a"],
    ["from-b", "b", null], ["until-b", null, "b"], ["in-b", "b", "b"]]) add.run(id, id, from, until, ts, ts);
}
const held = () => Object.fromEntries(all("SELECT id, from_chapter_id, until_chapter_id FROM entry_relationships")
  .map((r) => [r.id, [r.from_chapter_id, r.until_chapter_id]]));
const JOINED = {
  always: [null, null], around: ["before", "c"], "from-a": ["a", null], "until-a": [null, "a"], "in-a": ["a", "a"],
  "from-b": ["a", null], "until-b": [null, "a"], "in-b": ["a", "a"],
};

async function setup() {
  await save("a", one);
  await save("b", two);
  await addCard("a", "One", 0);
  await addCard("a", "Two", 1);
  await addCard("a", "Loose a", null);
  await addCard("b", "Loose b", null);
  await addCard("b", "Three", 0);
  await addCard("b", "Four", 1);
  addNote("own", "a", one, "Second ends.");
  addNote("moved", "b", two, "Third scene.");
  db.raw.prepare("INSERT INTO project_tasks (id, project_id, title, chapter_id, created_at, updated_at) VALUES ('task', 'p', 'Fix', 'b', ?, ?)").run(ts, ts);
}
const CARDS = ["One", "Two", "Loose a", "Loose b", "Three", "Four"];

describe("joining a chapter to the next", () => {
  it("puts the second text after the first with a break, and keeps the first chapter's details", async () => {
    await setup();
    const response = await join();
    expect(response.status).toBe(200);
    expect(bucket.objects.get(key("a"))).toBe(joined);
    expect(await response.json()).toMatchObject({
      id: "a", title: "a", synopsis: "Synopsis a", act_id: "act", revision_status: "revising", version: 2, word_count: 17, position: 1,
    });
    expect(chapters()).toEqual(["before", "a", "c"]);
    await save("a", "Changed.", 2);
  });

  it("puts only a blank line between them when asked", async () => {
    await setup();
    expect((await join({ separator: "blank" })).status).toBe(200);
    expect(bucket.objects.get(key("a"))).toBe(`${one}\n${two}`);
  });

  it("uses the book's usual break, even when neither chapter has one", async () => {
    await save("before", "A\n\n# \n\nB\n\n#\n\nC\n\n---\n\nD");
    await save("a", "One.");
    await save("b", "Two.");
    expect((await join()).status).toBe(200);
    expect(bucket.objects.get(key("a"))).toBe("One.\n\n#\n\nTwo.");
  });

  it("joins chapters in different acts, into the first one's act", async () => {
    await setup();
    db.raw.exec("UPDATE chapters SET act_id = 'act2' WHERE id IN ('b', 'c')");
    expect(await (await join()).json()).toMatchObject({ id: "a", act_id: "act" });
  });

  it("keeps the first chapter's old text in its History", async () => {
    await setup();
    await join();
    const history = await (await request("GET", "/api/chapters/a/history")).json() as { id: string }[];
    expect(history).toMatchObject([{ reason: "move", version: 1 }]);
    expect(await (await request("GET", `/api/chapters/a/history/${history[0].id}`)).json()).toMatchObject({ content: one });
  });

  it("puts the second chapter in Recently deleted with its text and History, and it can be restored", async () => {
    await save("b", "Older words.");
    await save("b", two, 1);
    await save("a", one);
    const history = all("SELECT * FROM chapter_snapshots WHERE chapter_id = 'b'");
    expect(history).toHaveLength(1);
    const objects = () => [...bucket.objects].filter(([name]) => name.startsWith("projects/p/chapters/b"));
    const before = objects();
    expect((await join({ baseVersions: { first: 1, next: 2 } })).status).toBe(200);
    expect(await (await request("GET", "/api/projects/p/trash")).json()).toMatchObject([{ id: "b", title: "b" }]);
    expect(objects()).toEqual(before);
    const restored = await request("POST", "/api/chapters/b/restore");
    expect(await restored.json()).toMatchObject({ id: "b", version: 2, synopsis: "Synopsis b" });
    expect(await content("b")).toBe(two);
    expect(all("SELECT * FROM chapter_snapshots WHERE chapter_id = 'b'")).toEqual(history);
    expect(chapters()).toEqual(["before", "a", "c", "b"]);
    await save("b", "Free to edit.", 2);
  });

  it("moves every card after the first chapter's own, each still on its passage", async () => {
    await setup();
    await join();
    expect(cardsIn("a")).toEqual(CARDS);
    expect(cardsIn("b")).toEqual([]);
    expect(await passages()).toEqual({ One: 0, Two: 1, "Loose a": null, "Loose b": null, Three: 2, Four: 3 });
    expect((await listing()).placeholders).not.toContainEqual(expect.objectContaining({ chapter_id: "a" }));
    expect(all("SELECT version, scenes_version FROM chapters WHERE id = 'a'")).toEqual([{ version: 2, scenes_version: 2 }]);
  });

  it("keeps cards apart when passages open alike, or the second text starts with its own title", async () => {
    await save("a", "Same.\n\n***\n\nSame.");
    await save("b", "# b\n\nSame.\n\n***\n\nSame.");
    for (const id of ["a", "b"]) for (const i of [0, 1]) await addCard(id, `${id}${i}`, i);
    await join();
    expect(bucket.objects.get(key("a"))).toContain("# b");
    expect(await passages()).toEqual({ a0: 0, a1: 1, b0: 2, b1: 3 });
  });

  it("leaves one card on a passage made of two, and the other out of the text", async () => {
    await setup();
    await join({ separator: "blank" });
    expect(cardsIn("a")).toEqual(CARDS);
    expect(await passages()).toEqual({ One: 0, Two: 1, "Loose a": null, "Loose b": null, Three: null, Four: 2 });
    expect(all("SELECT in_text, word_count FROM scenes WHERE title = 'Three'")).toEqual([{ in_text: 0, word_count: 0 }]);
    expect((await listing()).scenes.find((scene) => scene.title === "Three")).toMatchObject({ merged_into: "Two" });
  });

  it("matches cards to text that hasn't been matched yet before moving them", async () => {
    await setup();
    const edited = two.replace("Fourth scene.", "Changed opening.");
    await bucket.put(key("b"), edited, { customMetadata: { version: "2" } });
    expect((await join({ baseVersions: { first: 1, next: 2 } })).status).toBe(200);
    expect(await passages()).toMatchObject({ Three: 2, Four: 3 });
  });

  it("moves notes and passage comments, resolved or not, and keeps every place", async () => {
    await setup();
    addShare();
    addNote("resolved", "b", two, "Fourth ends.", { resolved: true });
    addNote("reader", "b", two, "Fourth scene.", { share: "share" });
    addNote("shared-a", "a", one, "Shared phrase.");
    addNote("shared-b", "b", two, "Shared phrase.");
    db.raw.prepare(`INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, created_at, updated_at)
      VALUES ('lost', 'p', 'b', 'No such words', 'pre', 'suf', 'Note', ?, ?)`).run(ts, ts);
    await join();
    expect(notesIn("b")).toEqual([]);
    expect(notesIn("a")).toEqual(["lost", "moved", "own", "reader", "resolved", "shared-a", "shared-b"]);
    const note = (id: string) => db.raw.prepare("SELECT * FROM margin_notes WHERE id = ?").get(id) as Record<"quote" | "prefix" | "suffix", string>;
    expect(note("moved")).toMatchObject({ prefix: joined.slice(joined.indexOf("Third") - 32, joined.indexOf("Third")) });
    expect(note("own").suffix).toBe("\n\n***\n\nThird scene. Shared phras");
    expect(note("resolved")).toMatchObject({ resolved_at: ts });
    expect(note("reader")).toMatchObject({ share_id: "share", reader_name: "Sam", author: "reader" });
    expect(note("lost")).toMatchObject({ prefix: "pre", suffix: "suf" });
    expect(findAnchor(joined, note("shared-a"))?.from).toBe(joined.indexOf("Shared phrase."));
    expect(findAnchor(joined, note("shared-b"))?.from).toBe(joined.lastIndexOf("Shared phrase."));
    expect(await (await request("GET", "/api/projects/p/feedback")).json()).toMatchObject([{ id: "reader", chapter_id: "a" }]);
  });

  it("keeps a note in each chapter in place when both have the same words and nothing else", async () => {
    await save("a", "Yes.");
    await save("b", "Yes.");
    addNote("na", "a", "Yes.", "Yes.");
    addNote("nb", "b", "Yes.", "Yes.");
    await join();
    const text = "Yes.\n\n***\n\nYes.";
    expect(["na", "nb"].map((id) => findAnchor(text, db.raw.prepare("SELECT quote, prefix, suffix FROM margin_notes WHERE id = ?").get(id) as never)?.from))
      .toEqual([0, 11]);
  });

  it("moves to-do items and the note for next time, and leaves comments, progress, cuts, checks, activity and milestones", async () => {
    await setup();
    expect((await request("POST", "/api/projects/p/milestones", { name: "Draft one" })).status).toBe(201);
    addShare();
    db.raw.exec(`
      INSERT INTO share_comments (id, share_id, chapter_id, body, created_at) VALUES ('comment', 'share', 'b', 'Good', '${ts}');
      INSERT INTO share_progress (share_id, reader_key, reader_no, chapter_id, furthest, length, updated_at) VALUES ('share', 'r', 1, 'b', 100, 120, '${ts}');
      INSERT INTO project_tasks (id, project_id, title, chapter_id, completed_at, created_at, updated_at) VALUES ('done', 'p', 'Done', 'b', '${ts}', '${ts}', '${ts}');
      INSERT INTO project_tasks (id, project_id, title, chapter_id, created_at, updated_at) VALUES ('other', 'p', 'Other', 'c', '${ts}', '${ts}');
      INSERT INTO cuts (id, project_id, chapter_id, chapter_title, body, word_count, created_at, updated_at) VALUES ('cut', 'p', 'b', 'b', 'Cut', 1, '${ts}', '${ts}');
      INSERT INTO chapter_checks (id, project_id, chapter_id, result, created_at) VALUES ('check', 'p', 'b', '{}', '${ts}');
      INSERT INTO next_notes (project_id, chapter_id, body, updated_at) VALUES ('p', 'b', 'The ferry next', '${ts}');
    `);
    const tables = ["share_comments", "share_progress", "cuts", "chapter_checks", "writing_activity", "daily_words", "milestones", "milestone_chapters"];
    const rows = () => tables.map((table) => all(`SELECT * FROM ${table}`));
    const milestoneTexts = () => [...bucket.objects].filter(([name]) => name.includes("/milestones/"));
    const [before, textsBefore] = [rows(), milestoneTexts()];
    expect(before.every((table) => table.length > 0)).toBe(true);
    expect((await join()).status).toBe(200);
    expect(rows()).toEqual(before);
    expect(milestoneTexts()).toEqual(textsBefore);
    expect(all("SELECT id, chapter_id, completed_at FROM project_tasks ORDER BY id")).toEqual([
      { id: "done", chapter_id: "a", completed_at: ts }, { id: "other", chapter_id: "c", completed_at: null }, { id: "task", chapter_id: "a", completed_at: null },
    ]);
    expect(all("SELECT chapter_id, body, updated_at FROM next_notes")).toEqual([{ chapter_id: "a", body: "The ferry next", updated_at: ts }]);
    expect(await (await request("GET", "/api/projects/p/feedback")).json()).toMatchObject([{ id: "comment", chapter_id: "b", chapter_title: "b" }]);
  });

  it("points relationships from the second chapter to the first, and leaves them there if the second is restored", async () => {
    await setup();
    addRelationships();
    expect((await join()).status).toBe(200);
    expect(held()).toEqual(JOINED);
    expect((await join()).status).toBe(200);
    expect((await request("POST", "/api/chapters/b/restore")).status).toBe(200);
    expect(held()).toEqual(JOINED);
  });

  it("moves questions after the first chapter's own, with their answers, but leaves a milestone link's", async () => {
    await setup();
    addQuestions();
    expect((await join()).status).toBe(200);
    for (const share of ["live", "old"]) {
      expect(questionsIn(share, "a")).toEqual(["a1", "a2", "b1", "b2"]);
      expect(questionsIn(share, "b")).toEqual([]);
    }
    expect([questionsIn("copy", "a"), questionsIn("copy", "b")]).toEqual([["a1", "a2"], ["b1", "b2"]]);
    expect(answered()).toBe(15);
    const listed = async (share: string) => (await (await request("GET", `/api/shares/${share}/questions`)).json() as { body: string; asked: boolean }[])
      .map((question) => [question.body, question.asked]);
    expect(await listed("live")).toEqual(["a1", "a2", "b1", "b2", "end"].map((name) => [name, true]));
    expect(await listed("copy")).toEqual(["a1", "a2", "b1", "b2", "end"].map((name) => [name, true]));
    // The second chapter restored from Recently deleted doesn't take them back.
    await request("POST", "/api/chapters/b/restore");
    expect(questionsIn("live", "a")).toEqual(["a1", "a2", "b1", "b2"]);
  });

  it.each([
    ["both were", ["a", "b"], ["a", "b"]],
    ["only the first was", ["a", "c"], ["c"]],
    ["only the second was", ["b"], ["b"]],
    ["neither was", ["c"], ["c"]],
  ])("keeps the tick in the open round only if both had one: %s", async (_what, before, after) => {
    await setup();
    addRounds(before, ["a"]);
    expect((await join()).status).toBe(200);
    // The second's own tick is still with it in Recently deleted.
    expect(ticks("open")).toEqual(after);
    expect(ticks("finished")).toEqual(["a"]);
    // Ticked since, and sent again: it finds the join already made.
    expect((await request("PUT", "/api/rounds/open/chapters/a", { done: true })).status).toBe(200);
    expect((await join()).status).toBe(200);
    expect(ticks("open")).toContain("a");
  });

  it("joins a chapter with no text yet", async () => {
    await save("b", two);
    await addCard("b", "Three", 0);
    expect((await join({ baseVersions: { first: 0, next: 1 } })).status).toBe(200);
    expect(await content("a")).toBe(two);
    expect(await passages()).toEqual({ Three: 0 });
    expect((await join({ baseVersions: { first: 0, next: 1 } })).status).toBe(200);
    expect((await join({ nextId: "c", baseVersions: { first: 1, next: 0 } })).status).toBe(200);
    expect(await content("a")).toBe(two);
    expect(chapters()).toEqual(["before", "a"]);
  });
});

describe("splitting and joining again", () => {
  const text = "One opens.\n\nOne ends.\n\n***\n\nTwo opens.\n\nTwo ends.\n\n***\n\nThree.\n";
  it.each([
    ["at the usual break", "Two opens.", "break", "\n"], ["between paragraphs", "Two ends.", "blank", "\n"],
    ["at a break in CRLF text", "Two opens.", "break", "\r\n"], ["between paragraphs in CRLF text", "Two ends.", "blank", "\r\n"],
  ])("gives the original back when the cut was %s", async (_what, cut, separator, eol) => {
    const original = text.replaceAll("\n", eol);
    await save("a", original);
    for (const [i, title] of ["One", "Two", "Three"].entries()) await addCard("a", title, i);
    addNote("one", "a", original, "One ends.");
    addNote("two", "a", original, "Two ends.");
    const state = () => [all("SELECT id, chapter_id, position, in_text, anchor_head, anchor_tail, word_count FROM scenes ORDER BY id"),
      all("SELECT * FROM margin_notes ORDER BY id"), all("SELECT * FROM daily_words"), all("SELECT * FROM writing_activity")];
    const before = state();
    expect((await split(original.indexOf(cut), 1)).status).toBe(201);
    const response = await join({ nextId: newId, separator, baseVersions: { first: 2, next: 1 } });
    expect(response.status).toBe(200);
    expect(await content("a")).toBe(original);
    expect(state()).toEqual(before);
    expect(chapters()).toEqual(["before", "a", "b", "c"]);
  });

  it("never takes one's History copy for the other's when either is sent again", async () => {
    await save("a", text);
    const at = text.indexOf("Two opens.");
    const again = { nextId: newId, separator: "break", baseVersions: { first: 2, next: 1 } };
    expect((await split(at, 1)).status).toBe(201);
    // The join names the version the split's copy has.
    expect((await join({ ...again, baseVersions: { first: 1, next: 1 } })).status).toBe(409);
    expect((await join(again)).status).toBe(200);
    expect((await join(again)).status).toBe(200);
    const resent = await split(at, 1);
    expect(resent.status).toBe(409);
    expect(await resent.json()).toMatchObject({ code: "split_reused" });
    expect(await content("a")).toBe(text);
    // Split again at the version the join left, with the join's copy one version back.
    const second = "22222222-2222-4222-8222-222222222222";
    const splitAgain = () => request("POST", "/api/chapters/a/split", { newId: second, at, title: "x", baseVersion: 3 });
    expect((await splitAgain()).status).toBe(201);
    expect((await splitAgain()).status).toBe(200);
    expect((await join(again)).status).toBe(409);
    expect(await content(second)).toBe(text.slice(at));
  });

  it("keeps them apart when a failed join and a split left copies at the same version", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    bucket.failPuts = /chapters\/a\.md$/;
    expect((await join()).status).toBe(500);
    bucket.failPuts = null;
    const at = one.indexOf("Second scene.");
    expect((await split(at, 1)).status).toBe(201);
    expect(all("SELECT version, reason FROM chapter_snapshots WHERE chapter_id = 'a'")).toEqual([{ version: 1, reason: "move" }, { version: 1, reason: "move" }]);
    expect((await split(at, 1)).status).toBe(200);
    expect((await join()).status).toBe(409);
    expect(await content("b")).toBe(two);
  });
});

describe("a join that is refused", () => {
  const state = () => ({
    chapters: all("SELECT id, version, word_count, position, deleted_at FROM chapters ORDER BY id"), scenes: all("SELECT * FROM scenes ORDER BY id"),
    notes: all("SELECT * FROM margin_notes ORDER BY id"), tasks: all("SELECT * FROM project_tasks"),
    snapshots: all("SELECT * FROM chapter_snapshots"), objects: [...bucket.objects],
  });

  it.each([
    ["no next chapter", { nextId: undefined }], ["the chapter itself", { nextId: "a" }], ["an unknown separator", { separator: "***" }],
    ["no versions", { baseVersions: undefined }], ["a version that isn't a number", { baseVersions: { first: 1, next: "1" } }],
  ])("answers 400 to %s", async (_what, extra) => {
    await setup();
    const before = state();
    expect((await join(extra)).status).toBe(400);
    expect(state()).toEqual(before);
  });

  it.each([
    ["one further on", { nextId: "c", baseVersions: { first: 1, next: 0 } }], ["the one before", { nextId: "before", baseVersions: { first: 1, next: 0 } }],
    ["one that doesn't exist", { nextId: "nope" }],
  ])("answers 409 when the chapter is %s", async (_what, extra) => {
    await setup();
    const before = state();
    const response = await join(extra);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "not_next" });
    expect(state()).toEqual(before);
  });

  it("answers 409 for a next chapter that was deleted without being joined", async () => {
    await setup();
    await request("DELETE", "/api/chapters/b");
    const before = state();
    expect(await (await join()).json()).toMatchObject({ code: "not_next" });
    expect(state()).toEqual(before);
  });

  it.each([["a", { first: 2, next: 1 }], ["b", { first: 1, next: 2 }]])("answers 409 with the versions when the page is behind on %s", async (id, versions) => {
    await setup();
    await save(id, "Newer.", 1);
    const before = state();
    const response = await join();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "conflict", versions });
    expect(state()).toEqual(before);
  });

  it.each(["a", "b"])("answers 423 while %s is locked", async (id) => {
    await setup();
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), id);
    const before = state();
    const response = await join();
    expect(response.status).toBe(423);
    expect(await response.json()).toMatchObject({ retryAfter: expect.any(Number) });
    expect(state()).toEqual(before);
    db.raw.exec("UPDATE chapters SET moving_until = NULL");
    expect((await join()).status).toBe(200);
  });

  it.each(["a", "b"])("asks for an AI draft on %s to be settled first", async (id) => {
    await setup();
    addDraft(id);
    const before = state();
    const response = await join();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "draft_waiting", error: "This chapter has an AI draft waiting. Accept or discard it, then try again.",
    });
    expect(state()).toEqual(before);
  });

  it("refuses a joined chapter over 5 MB, and leaves both unlocked", async () => {
    const half = "word ".repeat(550_000).trim();
    await save("a", half);
    await save("b", half);
    const before = state();
    expect((await join()).status).toBe(413);
    expect(state()).toEqual(before);
    await save("a", "Short.", 1);
    await save("b", "Short.", 1);
  });

  it.each([
    ["an AI draft arrives", () => addDraft("b"), { code: "draft_waiting" }],
    ["a chapter is put between them", () => db.raw.exec("UPDATE chapters SET position = 9 WHERE id = 'b'"), { code: "not_next" }],
    ["a scene card is added", () => db.raw.prepare(
      "INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at) VALUES ('new', 'p', 'b', 'New', 9, ?, ?)").run(ts, ts),
    { error: "The chapters changed while they were being joined. Reload and try again." }],
  ])("puts the text back when %s during the join", async (_what, change, answer) => {
    await setup();
    const put = bucket.put.bind(bucket);
    let after: ReturnType<typeof state> | undefined;
    bucket.put = async (name, value, options) => {
      const result = await put(name, value, options);
      if (name === key("a") && !after) { change(); after = state(); }
      return result;
    };
    const response = await join();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject(answer);
    const { objects: _, ...rows } = after!;
    expect(state()).toMatchObject(rows);
    expect(await content("a")).toBe(one);
    await save("a", "Not left locked.", 1);
    await save("b", "Nor this.", 1);
  });
});

describe("the same join sent again", () => {
  it.each(["break", "blank"])("returns the first result without joining twice (%s)", async (separator) => {
    await setup();
    const first = await (await join({ separator })).json();
    // Another chapter's breaks don't change what counts as the same join.
    await save("c", "A\n\n#\n\nB\n\n#\n\nC\n\n#\n\nD\n\n#\n\nE");
    const objects = [...bucket.objects];
    const again = await join({ separator });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect([...bucket.objects]).toEqual(objects);
    expect((await join({ separator: separator === "break" ? "blank" : "break" })).status).toBe(409);
  });

  it("answers 409 once the joined chapter has been edited", async () => {
    await setup();
    await join();
    await save("a", "Edited.", 2);
    expect((await join()).status).toBe(409);
    expect(await content("a")).toBe("Edited.");
  });

  it("answers 409 when the first chapter was edited and the second deleted by hand", async () => {
    await setup();
    await save("a", "Edited.", 1);
    await request("DELETE", "/api/chapters/b");
    expect((await join()).status).toBe(409);
  });

  it("joins once when both are sent at once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await setup();
    const answers = await Promise.all([join(), join()]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 423]);
    expect((await join()).status).toBe(200);
    expect(await content("a")).toBe(joined);
    expect(cardsIn("a")).toEqual(CARDS);
  });
});

describe("a join that fails partway", () => {
  /**
   * Fail writes to D1 and R2, counting from the join's first. "before" fails one before it lands,
   * "after" once it has (a lost answer), and "down" fails it and every write after it.
   */
  function failWrite(n: number, mode: "before" | "after" | "down") {
    const log: string[] = [];
    let count = 0;
    let failed = false;
    const write = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
      count++;
      const fail = mode === "down" ? count >= n : count === n;
      if (!fail) return run();
      failed = true;
      log.push(name);
      if (mode === "after") await run();
      throw new Error(`write ${count} failed`);
    };
    const statement = Object.getPrototypeOf(db.prepare("SELECT 1")) as { run: () => Promise<unknown> };
    const { run } = statement;
    const { batch } = db;
    const put = bucket.put.bind(bucket);
    statement.run = function (this: unknown) { return write("run", () => run.call(this)); };
    db.batch = (statements) => write("batch", () => batch(statements));
    bucket.put = (name, value, options) => write(`put ${name}`, () => put(name, value, options));
    return { failed: () => failed, log, restore() { statement.run = run; db.batch = batch; bucket.put = put; } };
  }
  const layout = () => ({
    chapters: all("SELECT id, version, position, word_count, deleted_at FROM chapters ORDER BY id"),
    scenes: all("SELECT id, chapter_id, position, in_text, anchor_head, anchor_tail FROM scenes ORDER BY id"),
    notes: all("SELECT * FROM margin_notes ORDER BY id"), tasks: all("SELECT * FROM project_tasks ORDER BY id"),
    questions: all("SELECT * FROM share_questions ORDER BY id"),
    ticks: all("SELECT * FROM revision_round_chapters ORDER BY round_id, chapter_id"),
    relationships: all("SELECT * FROM entry_relationships ORDER BY id"),
  });
  const unlock = () => db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE moving_until IS NOT NULL").run(ts);
  const expectJoined = async (at: string) => {
    expect(await content("a"), at).toBe(joined);
    await request("GET", "/api/projects/p/scenes");
    expect(chapters(), at).toEqual(["before", "a", "c"]);
    expect(cardsIn("a"), at).toEqual(CARDS);
    expect(await passages(), at).toMatchObject({ One: 0, Two: 1, Three: 2, Four: 3 });
    expect(notesIn("a"), at).toEqual(["moved", "own"]);
    expect(held(), at).toEqual(JOINED);
    expect(all("SELECT chapter_id FROM project_tasks"), at).toEqual([{ chapter_id: "a" }]);
    expect(questionsIn("live", "a"), at).toEqual(["a1", "a2", "b1", "b2"]);
    expect([ticks("open"), ticks("finished")], at).toEqual([["c"], ["a"]]);
  };

  it.each(["before", "after", "down"] as const)("never loses the passage, whichever write fails (%s it lands)", async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const answers: string[] = [];
    let n = 1;
    for (; ; n++) {
      reset();
      await setup();
      addQuestions();
      addRounds(["a", "c"], ["a"]);
      addRelationships();
      const original = layout();
      const words = all("SELECT * FROM daily_words");
      const activity = all("SELECT * FROM writing_activity");
      const fault = failWrite(n, mode);
      const response = await join();
      fault.restore();
      if (!fault.failed()) {
        expect(response.status).toBe(200);
        break;
      }
      const at = `${mode}, write ${n}: ${fault.log[0]}`;
      const { error } = await response.json() as { error?: string };
      answers.push(error ?? "joined");
      unlock();

      const live = chapters();
      const [first, second] = [await content("a"), live.includes("b") ? await content("b") : undefined];
      expect([first, second].some((text) => text?.includes("Third scene.") && text.includes("Fourth ends.")), at).toBe(true);
      expect(first?.startsWith(one), at).toBe(true);
      expect(bucket.objects.get(key("b")), at).toBe(two);
      if (response.status === 200) await expectJoined(at);
      else if (error === IN_BOTH) expect([first, second], at).toEqual([joined, two]);
      else if (error !== UNSURE) {
        expect(layout(), at).toEqual(original);
        expect(first, at).toBe(one);
      }

      // Trying again finishes the join, or says that both chapters have the passage.
      const again = await join();
      if (again.status === 200) await expectJoined(at);
      else expect(await again.json(), at).toMatchObject({ error: IN_BOTH });
      expect(answered(), at).toBe(15);
      expect(all("SELECT * FROM daily_words"), at).toEqual(words);
      expect(all("SELECT * FROM writing_activity"), at).toEqual(activity);
    }
    const [history, not] = ["Could not keep a copy in History, so nothing was joined. Try again.", "The chapters could not be joined. Try again."];
    // Lock, History text and row, joined text, D1 batch, card match, release.
    expect(n).toBe(8);
    expect(answers.slice(1)).toEqual([history, history,
      ...{ before: [not, not], after: ["joined", "joined"], down: [not, IN_BOTH] }[mode], "joined", "joined"]);
  });

  /** Fail the batch that deletes the second chapter, doing `meanwhile` first. */
  function failDeletion(meanwhile: (land: () => Promise<unknown>) => unknown) {
    const { batch } = db;
    let calls = 0;
    db.batch = async (statements) => {
      if (++calls !== 2) return batch(statements);
      await meanwhile(() => batch(statements));
      throw new Error("no answer");
    };
  }

  it("can't be finished by a batch that lands after the text was put back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    addRelationships();
    const original = layout();
    let late: () => Promise<unknown> = async () => {};
    failDeletion((land) => { late = land; });
    const put = bucket.put.bind(bucket);
    let puts = 0;
    bucket.put = async (name, value, options) => {
      if (name === key("a") && ++puts === 2) await late();
      return put(name, value, options);
    };
    expect(await (await join()).json()).toMatchObject({ error: "The chapters could not be joined. Try again." });
    expect(puts).toBe(2);
    await late();
    expect(layout()).toEqual(original);
    expect(await content("a")).toBe(one);
  });

  it("leaves the joined text alone when the lock ran out and someone else has read it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    await setup();
    failDeletion(async () => {
      vi.setSystemTime(new Date("2026-03-01T00:02:00.000Z"));
      expect(await content("a")).toBe(joined);
    });
    expect(await (await join()).json()).toMatchObject({ error: IN_BOTH });
    expect(await content("a")).toBe(joined);
    expect(await content("b")).toBe(two);
    expect(await (await join()).json()).toMatchObject({ error: IN_BOTH });
  });

  it("moves nothing when the lock ran out before the batch ran", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    await setup();
    const { batch } = db;
    let calls = 0;
    db.batch = async (statements) => {
      if (++calls === 2) {
        vi.setSystemTime(new Date("2026-03-01T00:02:00.000Z"));
        await content("a");
      }
      return batch(statements);
    };
    expect(await (await join()).json()).toMatchObject({ error: IN_BOTH });
    expect(cardsIn("b")).toEqual(["Loose b", "Three", "Four"]);
    expect(notesIn("b")).toEqual(["moved"]);
    expect(chapters()).toContain("b");
  });

  it("says both chapters have the passage when the text can't be put back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    failDeletion(() => { bucket.failPuts = /chapters\/a\.md$/; });
    expect(await (await join()).json()).toMatchObject({ error: IN_BOTH });
    expect([await content("a"), await content("b")]).toEqual([joined, two]);
  });

  it("says it isn't sure when the first chapter's text can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    const { put, get } = bucket;
    let failed = false;
    bucket.put = async function (name, ...rest) {
      if (name === key("a")) { failed = true; throw new Error("no answer"); }
      return put.call(bucket, name, ...rest);
    };
    bucket.get = async (name) => { if (failed) throw new Error("no answer"); return get.call(bucket, name); };
    const response = await join();
    Object.assign(bucket, { put, get });
    expect(await response.json()).toMatchObject({ error: UNSURE });
    expect([await content("a"), await content("b")]).toEqual([one, two]);
  });

  it("changes nothing when the lock is nearly out before the joined text is written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    await setup();
    const original = layout();
    const put = bucket.put.bind(bucket);
    bucket.put = async (name, value, options) => {
      if (name.includes("/history/")) vi.setSystemTime(new Date("2026-03-01T00:00:40.000Z"));
      return put(name, value, options);
    };
    expect((await join()).status).toBe(503);
    expect(layout()).toEqual(original);
    expect(await content("a")).toBe(one);
  });

  it("holds both chapters until the join is finished", async () => {
    await setup();
    const put = bucket.put.bind(bucket);
    const during: number[] = [];
    bucket.put = async (name, value, options) => {
      if (name === key("a")) {
        for (const id of ["a", "b"]) during.push((await request("PUT", `/api/chapters/${id}`, { content: "Typed.", baseVersion: 1 })).status);
      }
      return put(name, value, options);
    };
    expect((await join()).status).toBe(200);
    expect(during).toEqual([423, 423]);
  });
});
