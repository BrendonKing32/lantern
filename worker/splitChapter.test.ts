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
const text = "First scene opens. Shared phrase.\n\nFirst scene ends.\n\n***\n\nSecond scene. Shared phrase.\n\nSecond ends.\n\n***\n\nThird scene.\n";
const atBreak = text.indexOf("Second scene.");
const inPassage = text.indexOf("Second ends.");
const IN_BOTH = "The second half is now in both chapters. Delete one copy.";
const UNSURE = "The split may have completed. Reload and check both chapters.";

function reset() {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
  db.raw.prepare("INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('act', 'p', 'Act', 0, ?, ?)").run(ts, ts);
  for (const [id, position] of [["before", 0], ["a", 1], ["b", 2], ["c", 3]] as const) {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, synopsis, position, act_id, revision_status, created_at, updated_at, scenes_version) VALUES (?, 'p', ?, 'Synopsis', ?, 'act', 'revising', ?, ?, 0)")
      .run(id, id, position, ts, ts);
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
const split = (at: number, extra: object = {}) =>
  request("POST", "/api/chapters/a/split", { newId, at, title: "Low water", baseVersion: 1, ...extra });
const all = (sql: string, ...args: string[]) => db.raw.prepare(sql).all(...args) as Record<string, unknown>[];
const chapters = () => all("SELECT id FROM chapters WHERE deleted_at IS NULL ORDER BY position").map((row) => row.id);
const cardsIn = (id: string) => all("SELECT title FROM scenes WHERE chapter_id = ? ORDER BY position", id).map((row) => row.title);
const notesIn = (id: string) => all("SELECT id FROM margin_notes WHERE chapter_id = ? ORDER BY id", id).map((row) => row.id);
const content = async (id: string) => (await (await request("GET", `/api/chapters/${id}`)).json() as { content?: string }).content;

async function addCard(title: string, passage: number | null) {
  const { id } = await (await request("POST", "/api/projects/p/scenes", { chapterId: "a", title })).json() as { id: string };
  db.raw.prepare("UPDATE scenes SET title = ? WHERE id = ?").run(title, id);
  if (passage !== null) expect((await request("PATCH", `/api/scenes/${id}`, { link: { passage_index: passage } })).status).toBe(200);
  return id;
}
function addNote(id: string, source: string, quote: string, start = source.indexOf(quote), extra: { resolved?: boolean; share?: string } = {}) {
  const anchor = makeAnchor(source, start, start + quote.length);
  db.raw.prepare(`INSERT INTO margin_notes
    (id, project_id, chapter_id, quote, prefix, suffix, body, author, resolved_at, created_at, updated_at, share_id, reader_name)
    VALUES (?, 'p', 'a', ?, ?, ?, 'Note', ?, ?, ?, ?, ?, ?)`)
    .run(id, anchor.quote, anchor.prefix, anchor.suffix, extra.share ? "reader" : "writer", extra.resolved ? ts : null, ts, ts,
      extra.share ?? null, extra.share ? "Sam" : "");
}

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
const SPLIT = {
  always: [null, null], around: ["before", "c"], "from-a": ["a", null], "until-a": [null, newId], "in-a": ["a", newId],
  "from-b": ["b", null], "until-b": [null, "b"], "in-b": ["b", "b"],
};

async function setup() {
  await save("a", text);
  await addCard("Loose start", null);
  await addCard("One", 0);
  await addCard("Loose one", null);
  await addCard("Two", 1);
  await addCard("Loose two", null);
  await addCard("Three", 2);
  addNote("one", text, "First scene ends.");
  addNote("three", text, "Third scene.");
}

describe("splitting a chapter", () => {
  it("cuts at a scene break and leaves the break out", async () => {
    await setup();
    const before = db.raw.prepare("SELECT * FROM chapters WHERE id = 'a'").get() as Record<string, unknown>;
    const response = await split(atBreak);
    expect(response.status).toBe(201);
    const second = text.slice(atBreak);
    expect(bucket.objects.get(key("a"))).toBe("First scene opens. Shared phrase.\n\nFirst scene ends.");
    expect(bucket.objects.get(key(newId))).toBe(second);
    expect(await response.json()).toMatchObject({
      first: { id: "a", title: "a", synopsis: "Synopsis", version: 2, word_count: 8, position: 1 },
      second: { id: newId, title: "Low water", synopsis: "", version: 1, word_count: 8, position: 2, act_id: "act", revision_status: "revising" },
    });
    expect(chapters()).toEqual(["before", "a", newId, "b", "c"]);
    expect(all("SELECT position FROM chapters ORDER BY position").map((row) => row.position)).toEqual([0, 1, 2, 3, 4]);
    expect(before).toMatchObject({ version: 1 });
    // Both can be saved straight away.
    await save("a", "Changed.", 2);
    await save(newId, "Changed too.", 1);
  });

  it("keeps the whole chapter in the first one's History", async () => {
    await setup();
    await split(atBreak);
    const history = await (await request("GET", "/api/chapters/a/history")).json() as { id: string; reason: string; version: number }[];
    expect(history).toMatchObject([{ reason: "move", version: 1 }]);
    expect(await (await request("GET", `/api/chapters/a/history/${history[0].id}`)).json()).toMatchObject({ content: text });
    expect(await (await request("GET", `/api/chapters/${newId}/history`)).json()).toEqual([]);
  });

  it("sends cards after the cut to the new chapter, with the loose cards that follow them", async () => {
    await setup();
    await split(atBreak);
    expect(cardsIn("a")).toEqual(["Loose start", "One", "Loose one"]);
    expect(cardsIn(newId)).toEqual(["Two", "Loose two", "Three"]);
    expect(all("SELECT title, in_text, word_count FROM scenes WHERE in_text = 1 ORDER BY title")).toEqual([
      { title: "One", in_text: 1, word_count: 8 }, { title: "Three", in_text: 1, word_count: 2 }, { title: "Two", in_text: 1, word_count: 6 },
    ]);
    expect(all("SELECT id, version, scenes_version FROM chapters WHERE id IN ('a', ?) ORDER BY id", newId))
      .toEqual([{ id: newId, version: 1, scenes_version: 1 }, { id: "a", version: 2, scenes_version: 2 }]);
  });

  it("leaves a card with the first part when the cut is inside its passage", async () => {
    await setup();
    expect((await split(inPassage)).status).toBe(201);
    expect(bucket.objects.get(key("a"))).toBe(text.slice(0, inPassage - 2));
    expect(bucket.objects.get(key(newId))).toBe(text.slice(inPassage));
    expect(cardsIn("a")).toEqual(["Loose start", "One", "Loose one", "Two", "Loose two"]);
    expect(cardsIn(newId)).toEqual(["Three"]);
    expect(db.raw.prepare("SELECT in_text, anchor_tail, word_count FROM scenes WHERE title = 'Two'").get())
      .toEqual({ in_text: 1, anchor_tail: "second scene. shared phrase.", word_count: 4 });
    const listing = await (await request("GET", "/api/projects/p/scenes")).json() as
      { scenes: { title: string; passage_index: number | null }[]; placeholders: { chapter_id: string; passage_index: number; excerpt: string }[] };
    expect(listing.scenes.find((scene) => scene.title === "Three")).toMatchObject({ passage_index: 1 });
    expect(listing.placeholders).toContainEqual(expect.objectContaining({ chapter_id: newId, passage_index: 0, excerpt: "Second ends." }));
  });

  it("keeps every other character of CRLF text, and re-reads a moved note's surroundings", async () => {
    const crlf = text.replaceAll("\n", "\r\n");
    await save("a", crlf);
    await addCard("One", 0);
    await addCard("Two", 1);
    const start = crlf.indexOf("Second scene.");
    addNote("near", crlf, "Second scene.");
    addNote("lines", crlf, "phrase.\r\n\r\nSecond ends.");
    expect((await split(start)).status).toBe(201);
    expect(bucket.objects.get(key("a"))).toBe("First scene opens. Shared phrase.\r\n\r\nFirst scene ends.");
    const second = bucket.objects.get(key(newId))!;
    expect(second).toBe(crlf.slice(start));
    expect(cardsIn(newId)).toEqual(["Two"]);
    expect(all("SELECT prefix, suffix FROM margin_notes WHERE id = 'near'")).toEqual([{ prefix: "", suffix: second.slice(13, 45) }]);
    expect(notesIn(newId)).toEqual(["lines", "near"]);
  });

  it("moves notes and passage comments wholly after the cut, resolved or not", async () => {
    await setup();
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('share', 'p', 'w', 'h', ?, 'Sam')").run(ts);
    addNote("resolved", text, "Second ends.", undefined, { resolved: true });
    addNote("reader", text, "Second scene.", undefined, { share: "share" });
    addNote("across", text, "ends.\n\n***\n\nSecond");
    addNote("firstphrase", text, "Shared phrase.");
    addNote("secondphrase", text, "Shared phrase.", text.lastIndexOf("Shared phrase."));
    db.raw.prepare(`INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, created_at, updated_at)
      VALUES ('lost', 'p', 'a', 'No such words', '', '', 'Note', ?, ?)`).run(ts, ts);
    expect((await split(atBreak)).status).toBe(201);
    expect(notesIn(newId)).toEqual(["reader", "resolved", "secondphrase", "three"]);
    expect(notesIn("a")).toEqual(["across", "firstphrase", "lost", "one"]);
    expect(db.raw.prepare("SELECT resolved_at FROM margin_notes WHERE id = 'resolved'").get()).toEqual({ resolved_at: ts });
    expect(db.raw.prepare("SELECT share_id, reader_name, author FROM margin_notes WHERE id = 'reader'").get())
      .toEqual({ share_id: "share", reader_name: "Sam", author: "reader" });
    const anchor = (id: string) => db.raw.prepare("SELECT quote, prefix, suffix FROM margin_notes WHERE id = ?").get(id) as { quote: string; prefix: string; suffix: string };
    const second = bucket.objects.get(key(newId))!;
    expect(anchor("secondphrase")).toEqual({ quote: "Shared phrase.", prefix: "Second scene. ", suffix: second.slice(28, 60) });
    expect(findAnchor(second, anchor("three"))).not.toBeNull();
    expect(findAnchor(bucket.objects.get(key("a"))!, anchor("across"))).toBeNull();
  });

  it("leaves everything else with the first chapter, and milestones alone", async () => {
    await setup();
    const milestone = await request("POST", "/api/projects/p/milestones", { name: "Draft one" });
    expect(milestone.status).toBe(201);
    db.raw.exec(`
      INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('share', 'p', 'w', 'h', '${ts}');
      INSERT INTO share_comments (id, share_id, chapter_id, body, created_at) VALUES ('comment', 'share', 'a', 'Good', '${ts}');
      INSERT INTO share_progress (share_id, reader_key, reader_no, chapter_id, furthest, length, updated_at) VALUES ('share', 'r', 1, 'a', 100, 120, '${ts}');
      INSERT INTO project_tasks (id, project_id, title, chapter_id, created_at, updated_at) VALUES ('task', 'p', 'Fix', 'a', '${ts}', '${ts}');
      INSERT INTO cuts (id, project_id, chapter_id, chapter_title, body, word_count, created_at, updated_at) VALUES ('cut', 'p', 'a', 'a', 'Cut', 1, '${ts}', '${ts}');
      INSERT INTO chapter_checks (id, project_id, chapter_id, result, created_at) VALUES ('check', 'p', 'a', '{}', '${ts}');
      INSERT INTO next_notes (project_id, chapter_id, body, updated_at) VALUES ('p', 'a', 'The ferry next', '${ts}');
    `);
    const tables = ["share_comments", "share_progress", "project_tasks", "cuts", "next_notes", "chapter_checks", "writing_activity", "daily_words", "milestones", "milestone_chapters"];
    const rows = () => tables.map((table) => all(`SELECT * FROM ${table}`));
    const milestoneTexts = () => [...bucket.objects].filter(([name]) => name.includes("/milestones/"));
    const [before, textsBefore] = [rows(), milestoneTexts()];
    expect(before.every((table) => table.length > 0)).toBe(true);
    expect((await split(atBreak)).status).toBe(201);
    expect(rows()).toEqual(before);
    expect(milestoneTexts()).toEqual(textsBefore);
  });

  it("asks a live link's questions after the second half, and a milestone link's where they were", async () => {
    await setup();
    addQuestions();
    expect((await split(atBreak)).status).toBe(201);
    for (const share of ["live", "old"]) {
      expect([questionsIn(share, "a"), questionsIn(share, newId), questionsIn(share, "b")]).toEqual([[], ["a1", "a2"], ["b1", "b2"]]);
    }
    expect([questionsIn("copy", "a"), questionsIn("copy", newId)]).toEqual([["a1", "a2"], []]);
    expect(answered()).toBe(15);
  });

  it("ticks the second half in the open round if the whole chapter was, and leaves finished rounds alone", async () => {
    await setup();
    addRounds(["a", "c"], ["a"]);
    expect((await split(atBreak)).status).toBe(201);
    expect(ticks("open")).toEqual([newId, "a", "c"]);
    expect(all("SELECT done_at FROM revision_round_chapters WHERE chapter_id = ?", newId)).toEqual([{ done_at: ts }]);
    expect(ticks("finished")).toEqual(["a"]);
    // Sent again, it finds the same halves, and a tick taken off since stays off.
    expect((await request("PUT", `/api/rounds/open/chapters/${newId}`, { done: false })).status).toBe(200);
    expect((await split(atBreak)).status).toBe(200);
    expect(ticks("open")).toEqual(["a", "c"]);
  });

  it("leaves both halves without a tick when the chapter had none", async () => {
    await setup();
    addRounds(["b"], ["a"]);
    expect((await split(atBreak)).status).toBe(201);
    expect(ticks("open")).toEqual(["b"]);
  });

  it("keeps relationships holding to the end of what was one chapter", async () => {
    await setup();
    addRelationships();
    expect((await split(atBreak)).status).toBe(201);
    expect(held()).toEqual(SPLIT);
    // Sent again, it finds the finished split and moves nothing more.
    expect((await split(atBreak)).status).toBe(200);
    expect(held()).toEqual(SPLIT);
  });

  it("matches cards to text that hasn't been matched yet before moving them", async () => {
    await setup();
    // The same words with a new opening line for passage two, saved without the cards being matched again.
    const edited = text.replace("Second scene.", "Changed opening.");
    await bucket.put(key("a"), edited, { customMetadata: { version: "2" } });
    expect((await split(edited.indexOf("Changed"), { baseVersion: 2 })).status).toBe(201);
    expect(cardsIn(newId)).toEqual(["Two", "Loose two", "Three"]);
    expect(all("SELECT id FROM scenes WHERE in_text = 1")).toHaveLength(3);
  });

  it("keeps cards apart when their passages open alike", async () => {
    const alike = "Same.\n\n***\n\nSame.\n\n***\n\nSame.\n\n***\n\nSame.";
    await save("a", alike);
    for (let i = 0; i < 4; i++) await addCard(`Card ${i}`, i);
    expect((await split(alike.indexOf("Same.", 20))).status).toBe(201);
    expect([cardsIn("a"), cardsIn(newId)]).toEqual([["Card 0", "Card 1"], ["Card 2", "Card 3"]]);
    expect(all("SELECT id FROM scenes WHERE in_text = 1")).toHaveLength(4);
  });

  it("uses “Untitled chapter” when the title is empty", async () => {
    await setup();
    expect(await (await split(atBreak, { title: " " })).json()).toMatchObject({ second: { title: "Untitled chapter" } });
  });
});

describe("a split that is refused", () => {
  const state = () => ({
    chapters: all("SELECT id, version, word_count, position FROM chapters ORDER BY id"), scenes: all("SELECT * FROM scenes ORDER BY id"),
    notes: all("SELECT * FROM margin_notes ORDER BY id"), snapshots: all("SELECT * FROM chapter_snapshots"), objects: [...bucket.objects],
  });

  it.each([
    ["an id that isn't a UUID", { newId: "x" }], ["a negative place", { at: -1 }], ["a place that isn't a number", { at: "3" }],
    ["no version", { baseVersion: undefined }], ["a title that isn't text", { title: 3 }],
    ["a place at the start", { at: 0 }], ["a place at the end", { at: text.length }], ["a place past the end", { at: text.length + 1 }],
  ])("answers 400 to %s", async (_what, extra) => {
    await setup();
    const before = state();
    expect((await split(atBreak, extra)).status).toBe(400);
    expect(state()).toEqual(before);
    await save("a", "Not left locked.", 1);
  });

  it("answers 409 with the current version when the page is behind", async () => {
    await setup();
    await save("a", `${text}More.`, 1);
    const before = state();
    const response = await split(atBreak);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "conflict", version: 2 });
    expect(state()).toEqual(before);
  });

  it("answers 423 while a scene is being moved in the chapter", async () => {
    await setup();
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = 'a'").run(new Date(Date.now() + 60_000).toISOString());
    const before = state();
    const response = await split(atBreak);
    expect(response.status).toBe(423);
    expect(await response.json()).toMatchObject({ retryAfter: expect.any(Number) });
    expect(state()).toEqual(before);
  });

  const addDraft = () => db.raw.prepare(`INSERT INTO claude_drafts (chapter_id, project_id, version, base_version, word_count, created_at, updated_at)
    VALUES ('a', 'p', 1, 1, 1, ?, ?)`).run(ts, ts);

  it("asks for a waiting AI draft to be settled first", async () => {
    await setup();
    addDraft();
    const before = state();
    const response = await split(atBreak);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "This chapter has an AI draft waiting. Accept or discard it, then try again." });
    expect(state()).toEqual(before);
  });

  it("changes nothing when an AI draft arrives during the split", async () => {
    await setup();
    const { snapshots: _, objects: __, ...before } = state();
    const put = bucket.put.bind(bucket);
    bucket.put = async (name, value, options) => {
      if (name === key(newId)) addDraft();
      return put(name, value, options);
    };
    const response = await split(atBreak);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "draft_waiting" });
    expect(state()).toMatchObject(before);
    expect(bucket.objects.get(key("a"))).toBe(text);
    expect(bucket.objects.has(key(newId))).toBe(false);
  });

  it("answers 404 for a chapter in Recently deleted", async () => {
    await setup();
    expect((await request("DELETE", "/api/chapters/a")).status).toBe(200);
    expect((await split(atBreak)).status).toBe(404);
  });
});

describe("the same split sent again", () => {
  it("returns the first result without splitting twice", async () => {
    await setup();
    const first = await (await split(atBreak)).json();
    const objects = [...bucket.objects];
    const again = await split(atBreak);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect([...bucket.objects]).toEqual(objects);
    expect(chapters()).toHaveLength(5);
  });

  it("still answers after either half has been edited", async () => {
    await setup();
    await split(atBreak);
    await save("a", "Edited.", 2);
    await save(newId, "Edited too.", 1);
    const again = await split(atBreak);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ first: { version: 3 }, second: { version: 2 } });
    expect(await content(newId)).toBe("Edited too.");
  });

  it("makes one new chapter when both are sent at once", async () => {
    await setup();
    const answers = await Promise.all([split(atBreak), split(atBreak)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 423]);
    expect((await split(atBreak)).status).toBe(200);
    expect(chapters()).toHaveLength(5);
  });

  it.each([
    ["another place", async () => split(inPassage)],
    ["another chapter", async () => { await save("b", text); return request("POST", "/api/chapters/b/split", { newId, at: atBreak, baseVersion: 1 }); }],
    ["a new chapter that has been deleted", async () => { await request("DELETE", `/api/chapters/${newId}`); return split(atBreak); }],
    ["the chapter's own id", async () => {
      db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, 'p', 'x', 9, ?, ?)").run(newId.replace("1", "2"), ts, ts);
      return request("POST", `/api/chapters/${newId.replace("1", "2")}/split`, { newId: newId.replace("1", "2"), at: 1, baseVersion: 0 });
    }],
  ])("refuses the id for %s", async (_what, send) => {
    await setup();
    await split(atBreak);
    const texts = [key("a"), key(newId)].map((name) => bucket.objects.get(name));
    const response = await send();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "split_reused" });
    expect([key("a"), key(newId)].map((name) => bucket.objects.get(name))).toEqual(texts);
  });
});

describe("a split that fails partway", () => {
  /**
   * Fail writes to D1 and R2, counting from the split's first. "before" fails one before it lands,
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
    const [put, remove] = [bucket.put.bind(bucket), bucket.delete.bind(bucket)];
    statement.run = function (this: unknown) { return write("run", () => run.call(this)); };
    db.batch = (statements) => write("batch", () => batch(statements));
    bucket.put = (name, value, options) => write(`put ${name}`, () => put(name, value, options));
    bucket.delete = (names) => write("delete", () => remove(names));
    return { failed: () => failed, log, restore() { statement.run = run; db.batch = batch; bucket.put = put; bucket.delete = remove; } };
  }
  const layout = () => ({
    chapters: all("SELECT id, version, position, word_count FROM chapters ORDER BY id"),
    scenes: all("SELECT id, chapter_id, position, in_text, anchor_head, anchor_tail FROM scenes ORDER BY id"),
    notes: all("SELECT * FROM margin_notes ORDER BY id"),
    questions: all("SELECT * FROM share_questions ORDER BY id"),
    ticks: all("SELECT * FROM revision_round_chapters ORDER BY round_id, chapter_id"),
    relationships: all("SELECT * FROM entry_relationships ORDER BY id"),
  });
  const unlock = () => db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE moving_until IS NOT NULL").run(ts);

  it.each(["before", "after", "down"] as const)("never loses the passage, whichever write fails (%s it lands)", async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const seen = new Set<string>();
    let n = 1;
    for (; ; n++) {
      reset();
      await setup();
      addQuestions();
      addRounds(["a"], ["a"]);
      addRelationships();
      const original = layout();
      const words = all("SELECT * FROM daily_words");
      const activity = all("SELECT * FROM writing_activity");
      const fault = failWrite(n, mode);
      const response = await split(atBreak);
      fault.restore();
      if (!fault.failed()) {
        expect(response.status).toBe(201);
        break;
      }
      const at = `write ${n}: ${fault.log[0]}`;
      const { error } = await response.json() as { error?: string };
      if (error) seen.add(error);
      unlock();

      const live = chapters();
      const [first, second] = [await content("a"), live.includes(newId) ? await content(newId) : undefined];
      expect([first, second].some((half) => half?.includes("Second scene.") && half.includes("Third scene.")), at).toBe(true);
      expect(first, at).toContain("First scene opens.");
      if (response.status !== 201 && error !== IN_BOTH && error !== UNSURE) {
        expect(layout(), at).toEqual(original);
        expect(first, at).toBe(text);
      }
      if (error === IN_BOTH) expect([first, second], at).toEqual([text, text.slice(atBreak)]);

      // Trying again finishes the split, or says that both chapters have the passage.
      const again = await split(atBreak);
      if (![200, 201].includes(again.status)) {
        expect(await again.json(), at).toMatchObject({ error: IN_BOTH });
      } else {
        expect([await content("a"), await content(newId)], at).toEqual(["First scene opens. Shared phrase.\n\nFirst scene ends.", text.slice(atBreak)]);
        await request("GET", "/api/projects/p/scenes");
        expect(cardsIn(newId), at).toEqual(["Two", "Loose two", "Three"]);
        expect(cardsIn("a"), at).toEqual(["Loose start", "One", "Loose one"]);
        expect(notesIn(newId), at).toEqual(["three"]);
        expect([ticks("open"), ticks("finished")], at).toEqual([[newId, "a"], ["a"]]);
        expect(held(), at).toEqual(SPLIT);
        expect(chapters(), at).toEqual(["before", "a", newId, "b", "c"]);
      }
      // Taking a split back deletes the new chapter, which mustn't take the questions with it.
      expect(answered(), at).toBe(15);
      expect(all("SELECT * FROM daily_words"), at).toEqual(words);
      expect(all("SELECT * FROM writing_activity"), at).toEqual(activity);
    }
    // Lock, History text and row, new text, D1 batch, shortened text, versions, two card matches, release.
    expect(n).toBe(11);
    expect(seen).toContain("Could not keep a copy in History, so nothing was split. Try again.");
    expect(seen).toContain(mode === "down" ? IN_BOTH : UNSURE);
  });

  it("puts everything back when the shortened text can't be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    addRounds(["a"]);
    addRelationships();
    const original = layout();
    bucket.failPuts = /chapters\/a\.md$/;
    const response = await split(atBreak);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "The chapter could not be split. Try again." });
    expect(layout()).toEqual(original);
    expect(bucket.objects.has(key(newId))).toBe(false);
    bucket.failPuts = null;
    expect((await split(atBreak)).status).toBe(201);
  });

  it("changes nothing when the lock is nearly out before the shortened text is written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    await setup();
    const original = layout();
    const put = bucket.put.bind(bucket);
    bucket.put = async (name, value, options) => {
      if (name === key(newId)) vi.setSystemTime(new Date("2026-03-01T00:00:40.000Z"));
      return put(name, value, options);
    };
    expect((await split(atBreak)).status).toBe(503);
    expect(layout()).toEqual(original);
    expect(await content("a")).toBe(text);
  });

  it("keeps the new chapter when the first one's text can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup();
    const { put, get } = bucket;
    let failed = false;
    bucket.put = async function (name, ...rest) {
      if (name === key("a")) { failed = true; throw new Error("no answer"); }
      return put.call(bucket, name, ...rest);
    };
    bucket.get = async (name) => { if (failed) throw new Error("no answer"); return get.call(bucket, name); };
    const response = await split(atBreak);
    Object.assign(bucket, { put, get });
    expect(await response.json()).toMatchObject({ error: UNSURE });
    expect(await content(newId)).toBe(text.slice(atBreak));
    expect(await content("a")).toBe(text);
  });

  it("holds both chapters until the split is finished", async () => {
    await setup();
    const put = bucket.put.bind(bucket);
    const during: number[] = [];
    bucket.put = async (name, value, options) => {
      if (name === key("a")) {
        for (const id of ["a", newId]) during.push((await request("PUT", `/api/chapters/${id}`, { content: "Typed.", baseVersion: 1 })).status);
      }
      return put(name, value, options);
    };
    expect((await split(atBreak)).status).toBe(201);
    expect(during).toEqual([423, 423]);
  });
});
