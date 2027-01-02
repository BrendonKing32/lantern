import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { applyEdits, EditError } from "./mcp/writes";
import { createChapterNote } from "./handlers/notes";
import { READ_LIMIT } from "./mcp/tools";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The write tools against real SQLite with Lantern's migrations applied.

const NOVEL = "novel-1";
const CH = "ch-1";
const KEY = `projects/${NOVEL}/chapters/${CH}.md`;
const OPENING = "Mara lit the lamp.\n\nThe “tower” waited in the dark.\n";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = "2026-11-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(NOVEL, "The Lamplighter", ts, ts);
  db.raw
    .prepare("INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, 0, 10, 4, ?, ?)")
    .run(CH, NOVEL, "Arrival", ts, ts);
  bucket.objects.set(KEY, OPENING);
});

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0]?.text ?? "";
const call = async (name: string, args: Record<string, unknown>) => (await connect(true)).callTool({ name, arguments: args });
const chapter = () => db.raw.prepare("SELECT version, word_count, title, synopsis, position FROM chapters WHERE id = ?").get(CH) as {
  version: number; word_count: number; title: string; synopsis: string; position: number;
};
const draft = () => db.raw.prepare("SELECT version, base_version, word_count FROM claude_drafts WHERE chapter_id = ?").get(CH) as {
  version: number; base_version: number; word_count: number;
} | undefined;
/** The text of the draft version the chapter's draft row names. */
const draftText = (ch = CH) => {
  const row = db.raw.prepare("SELECT text_key FROM claude_drafts WHERE chapter_id = ?").get(ch) as { text_key: string } | undefined;
  return row ? bucket.objects.get(row.text_key) : undefined;
};
/** Every stored draft text object of a chapter, current or left behind. */
const draftObjects = (ch = CH) => [...bucket.objects.keys()].filter((k) =>
  k === `projects/${NOVEL}/chapters/${ch}/claude-draft.md` || k.startsWith(`projects/${NOVEL}/chapters/${ch}/claude-drafts/`));
const app = (method: string, path: string, payload?: unknown) =>
  worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env);
const snapshots = () => db.raw.prepare("SELECT id, version, reason FROM chapter_snapshots WHERE chapter_id = ?").all(CH) as {
  id: string; version: number; reason: string;
}[];

describe("applyEdits", () => {
  it("replaces each passage in order", () => {
    expect(applyEdits("one two three", [{ old_text: "two", new_text: "2" }, { old_text: "2 three", new_text: "2 3" }])).toBe("one 2 3");
    expect(applyEdits("keep cut keep", [{ old_text: " cut", new_text: "" }])).toBe("keep keep");
  });

  it("refuses passages that are missing, repeated or empty", () => {
    expect(() => applyEdits("a lamp, a lamp", [{ old_text: "lamp", new_text: "x" }])).toThrow(/appears 2 times/);
    expect(() => applyEdits("text", [{ old_text: "nope", new_text: "x" }])).toThrow(/wasn't found/);
    expect(() => applyEdits("text", [{ old_text: "", new_text: "x" }])).toThrow(/append_to_chapter/);
  });

  it("points out a near match with different quotes or dashes", () => {
    try {
      applyEdits("She said, “Wait—now.”", [{ old_text: '"Wait-now."', new_text: "x" }]);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EditError);
      expect((e as Error).message).toContain("“Wait—now.”");
    }
  });

  it("names which edit failed", () => {
    expect(() => applyEdits("a b", [{ old_text: "a", new_text: "A" }, { old_text: "zzz", new_text: "" }])).toThrow(/^Edit 2:/);
  });
});

describe("which tools a connection gets", () => {
  it("keeps write tools away from read-only connections", async () => {
    const readOnly = (await (await connect(false)).listTools()).tools.map((t) => t.name);
    expect(readOnly).not.toContain("edit_chapter");
    expect(readOnly).not.toContain("move_scene");
    expect(readOnly).toContain("list_margin_notes");
    expect(readOnly).not.toContain("add_margin_note");
    expect(readOnly).not.toContain("update_margin_note");
    const refusedUpdate = await (await connect(false)).callTool({ name: "update_margin_note", arguments: { note_id: "n", resolved: true } });
    expect(refusedUpdate.isError).toBe(true);
    const refusedNote = await (await connect(false)).callTool({ name: "add_margin_note", arguments: { chapter_id: CH, quote: "Mara", body: "A note" } });
    expect(refusedNote.isError).toBe(true);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM margin_notes").get()).toEqual({ n: 0 });
    const refused = await (await connect(false)).callTool({ name: "move_scene", arguments: { scene_id: "s", from_chapter_id: CH, base_versions: { from: 0 } } });
    expect(refused.isError).toBe(true);
    const editing = (await (await connect(true)).listTools()).tools.map((t) => t.name);
    expect(editing).toEqual(expect.arrayContaining([
      "edit_chapter", "append_to_chapter", "create_chapter", "update_chapter_details",
      "create_story_entry", "update_story_entry", "create_scene", "update_scene", "read_chapter", "read_draft", "move_scene",
      "list_margin_notes", "add_margin_note", "update_margin_note",
    ]));
    expect(editing.some((n) => n.startsWith("delete"))).toBe(false);
  });

  it("tells Claude how to edit only when it may", async () => {
    expect((await connect(false)).getInstructions()).toContain("can read but not change");
    expect((await connect(true)).getInstructions()).toContain("Change only what the author asked for");
  });
});

describe("milestone connector", () => {
  it("lists complete milestones and reads their copied chapters on both connections", async () => {
    const insert = db.raw.prepare(
      "INSERT INTO milestones (id, project_id, name, note, word_count, chapter_count, complete, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run("old", NOVEL, "Draft 1", "", 2, 1, 1, "2026-01-01");
    insert.run("new", NOVEL, "Draft 2", "For readers", 5, 2, 1, "2026-02-01");
    insert.run("partial", NOVEL, "In progress", "", 0, 0, 0, "2026-03-01");
    const chapterRow = db.raw.prepare(
      "INSERT INTO milestone_chapters (milestone_id, chapter_id, position, title, act_title, version, word_count) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    chapterRow.run("new", CH, 2, "Old arrival", "Part one", 3, 3);
    chapterRow.run("new", "deleted", 1, "Gone", null, 2, 2);
    chapterRow.run("partial", CH, 0, "Partial", null, 1, 1);
    bucket.objects.set(`projects/${NOVEL}/milestones/new/${CH}.md`, "The earlier text.\r\n");
    bucket.objects.set(`projects/${NOVEL}/milestones/new/deleted.md`, "A deleted chapter.");
    bucket.objects.set(`projects/${NOVEL}/milestones/partial/${CH}.md`, "Incomplete");
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = ?").run("2026-03-01", CH);

    for (const canWrite of [false, true]) {
      const client = await connect(canWrite);
      const tools = (await client.listTools()).tools;
      expect(tools.filter((t) => t.name.includes("milestone")).map((t) => t.name).sort())
        .toEqual(["list_milestones", "read_milestone"]);
      expect(tools.filter((t) => t.name.includes("milestone")).every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      expect((client.getInstructions() ?? "").toLowerCase()).toContain("milestones are read-only");
      const list = await client.callTool({ name: "list_milestones", arguments: { novel_id: NOVEL } });
      expect(JSON.parse(textOf(list))).toEqual([
        { id: "new", name: "Draft 2", note: "For readers", created_at: "2026-02-01", word_count: 5, chapter_count: 2 },
        { id: "old", name: "Draft 1", note: "", created_at: "2026-01-01", word_count: 2, chapter_count: 1 },
      ]);
      const listing = await client.callTool({ name: "read_milestone", arguments: { milestone_id: "new" } });
      expect(JSON.parse(textOf(listing))).toEqual([
        { chapter_id: "deleted", title: "Gone", position: 1, word_count: 2, version: 2 },
        { chapter_id: CH, title: "Old arrival", position: 2, word_count: 3, version: 3 },
      ]);
      const copied = await client.callTool({ name: "read_milestone", arguments: { milestone_id: "new", chapter_id: CH } });
      expect(textOf(copied)).toBe("The earlier text.\r\n");
      const milestoneKey = `projects/${NOVEL}/milestones/new/${CH}.md`;
      const savedText = bucket.objects.get(milestoneKey)!;
      bucket.objects.set(milestoneKey, "x".repeat(READ_LIMIT + 1));
      const firstSlice = await client.callTool({
        name: "read_milestone", arguments: { milestone_id: "new", chapter_id: CH },
      });
      expect(textOf(firstSlice)).toContain(`continue with offset ${READ_LIMIT}`);
      const finalSlice = await client.callTool({
        name: "read_milestone", arguments: { milestone_id: "new", chapter_id: CH, offset: READ_LIMIT },
      });
      expect(textOf(finalSlice).endsWith("x")).toBe(true);
      bucket.objects.set(milestoneKey, savedText);
      expect(textOf(await client.callTool({ name: "read_milestone", arguments: { milestone_id: "new", chapter_id: "deleted" } })))
        .toBe("A deleted chapter.");
      for (const args of [
        { milestone_id: "partial" }, { milestone_id: "partial", chapter_id: CH },
        { milestone_id: "missing" }, { milestone_id: "old", chapter_id: CH },
      ]) {
        expect((await client.callTool({ name: "read_milestone", arguments: args })).isError).toBe(true);
      }
      expect((await client.callTool({ name: "list_milestones", arguments: { novel_id: "missing" } })).isError).toBe(true);
    }

    bucket.objects.delete(`projects/${NOVEL}/milestones/new/${CH}.md`);
    expect((await (await connect(false)).callTool({ name: "read_milestone", arguments: { milestone_id: "new", chapter_id: CH } })).isError).toBe(true);
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").run("2026-03-01", NOVEL);
    expect((await (await connect(false)).callTool({ name: "read_milestone", arguments: { milestone_id: "new" } })).isError).toBe(true);
  });
});

describe("margin note connector", () => {
  it("adds a uniquely anchored note as Claude and logs it without changing the manuscript", async () => {
    const result = await call("add_margin_note", { chapter_id: CH, quote: "lit the lamp", body: "Consider a quieter opening." });
    expect(result.isError, textOf(result)).toBeFalsy();
    const note = JSON.parse(textOf(result));
    expect(note).toMatchObject({
      chapter_id: CH, quote: "lit the lamp", prefix: "Mara ", suffix: ".\n\nThe “tower” waited in the dar", body: "Consider a quieter opening.", author: "claude",
    });
    expect(db.raw.prepare("SELECT author, body FROM margin_notes WHERE id = ?").get(note.id))
      .toEqual({ author: "claude", body: "Consider a quieter opening." });
    expect(db.raw.prepare("SELECT action, chapter_id FROM claude_changes").get())
      .toEqual({ action: "add_margin_note", chapter_id: CH });
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter().version).toBe(4);
  });

  it("refuses missing, ambiguous and invalid passages and bodies", async () => {
    bucket.objects.set(KEY, "lamp and lamp");
    for (const [quote, body] of [["lamp", "note"], ["missing", "note"], ["", "note"], ["x".repeat(2001), "note"], ["and", "x".repeat(4001)]]) {
      expect((await call("add_margin_note", { chapter_id: CH, quote, body })).isError).toBe(true);
    }
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM margin_notes").get()).toEqual({ n: 0 });
  });

  it("includes readers' passage comments with their name and link label", async () => {
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('share', ?, 'w', 'h', '', 'Beta round')").run(NOVEL);
    const reader = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "Slow here" }, "reader", undefined,
      { shareId: "share", readerName: "Sam" });
    const listed = JSON.parse(textOf(await (await connect(false)).callTool({ name: "list_margin_notes", arguments: { chapter_id: CH } })));
    expect(listed.notes).toEqual([expect.objectContaining({
      id: reader.id, author: "reader", body: "Slow here", reader_name: "Sam", link_label: "Beta round", passage_found: true,
    })]);
  });

  it("lists notes by chapter or novel, including orphaned and optionally resolved notes", async () => {
    const note = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "Open" }, "writer");
    const orphan = await createChapterNote(env, CH, { quote: "gone", prefix: "", suffix: "", body: "Resolved" }, "claude");
    db.raw.prepare("UPDATE margin_notes SET resolved_at = ? WHERE id = ?").run("2026-11-02", orphan.id);
    const readOnly = await connect(false);
    const tools = await readOnly.listTools();
    expect(tools.tools.find((t) => t.name === "list_margin_notes")?.annotations?.readOnlyHint).toBe(true);
    const listed = JSON.parse(textOf(await readOnly.callTool({ name: "list_margin_notes", arguments: { chapter_id: CH } })));
    expect(listed.notes).toEqual([expect.objectContaining({ id: note.id, author: "writer", body: "Open", resolved: false, passage_found: true })]);
    const firstPage = JSON.parse(textOf(await readOnly.callTool({
      name: "list_margin_notes", arguments: { novel_id: NOVEL, include_resolved: true, limit: 1 },
    })));
    expect(firstPage.notes).toHaveLength(1);
    expect(firstPage.next_offset).toBe(1);
    const secondPage = JSON.parse(textOf(await readOnly.callTool({
      name: "list_margin_notes", arguments: { novel_id: NOVEL, include_resolved: true, limit: 1, offset: firstPage.next_offset },
    })));
    const all = [...firstPage.notes, ...secondPage.notes];
    expect(all).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: note.id, passage_found: true }),
      expect.objectContaining({ id: orphan.id, author: "claude", resolved: true, passage_found: false }),
    ]));
    expect(all).toHaveLength(2);
    expect(all[0]).not.toHaveProperty("reader_name");
    expect((await readOnly.callTool({ name: "list_margin_notes", arguments: {} })).isError).toBe(true);
    expect((await readOnly.callTool({ name: "list_margin_notes", arguments: { novel_id: "missing", chapter_id: CH } })).isError).toBe(true);
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', '', '')").run();
    expect((await readOnly.callTool({ name: "list_margin_notes", arguments: { novel_id: "other", chapter_id: CH } })).isError).toBe(true);
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = ?").run("2026-11-02", CH);
    expect(JSON.parse(textOf(await readOnly.callTool({ name: "list_margin_notes", arguments: { novel_id: NOVEL } })))).toMatchObject({
      notes: [], next_offset: null,
    });
    expect((await readOnly.callTool({ name: "list_margin_notes", arguments: { chapter_id: CH } })).isError).toBe(true);
  });

  it("finds multiple whitespace-drifted passages in their own chapters", async () => {
    const ts = "2026-11-01T00:00:00.000Z";
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('ch-2', ?, 'Next', 1, ?, ?)").run(NOVEL, ts, ts);
    bucket.objects.set(KEY, "Mara   lit the lamp.\nThe tower\nwaited.");
    bucket.objects.set(`projects/${NOVEL}/chapters/ch-2.md`, "The tower\nwaited elsewhere.");
    const first = await createChapterNote(env, CH, { quote: "Mara lit", prefix: "", suffix: "", body: "First" }, "writer");
    const second = await createChapterNote(env, CH, { quote: "tower waited", prefix: "", suffix: "", body: "Second" }, "writer");
    const third = await createChapterNote(env, "ch-2", { quote: "tower waited", prefix: "", suffix: "", body: "Third" }, "claude");
    const listed = JSON.parse(textOf(await (await connect(false)).callTool({ name: "list_margin_notes", arguments: { novel_id: NOVEL } })));
    expect(listed.notes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, passage_found: true }),
      expect.objectContaining({ id: second.id, passage_found: true }),
      expect.objectContaining({ id: third.id, passage_found: true }),
    ]));
    expect(listed.notes).toHaveLength(3);
  });

  it("refuses a move-locked chapter and an intervening move token", async () => {
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run("2999-01-01T00:00:00.000Z", CH);
    expect((await call("add_margin_note", { chapter_id: CH, quote: "Mara", body: "note" })).isError).toBe(true);
    db.raw.prepare("UPDATE chapters SET moving_until = NULL WHERE id = ?").run(CH);
    const originalGet = bucket.get.bind(bucket);
    bucket.get = async (...args: Parameters<typeof bucket.get>) => {
      const object = await originalGet(...args);
      db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", CH);
      return object;
    };
    expect((await call("add_margin_note", { chapter_id: CH, quote: "Mara", body: "note" })).isError).toBe(true);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM margin_notes").get()).toEqual({ n: 0 });
  });

  it("uses the saved chapter rather than Claude's draft and refuses an inconsistent text version", async () => {
    expect((await call("edit_chapter", {
      chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Draft-only" }],
    })).isError).toBeFalsy();
    expect((await call("add_margin_note", { chapter_id: CH, quote: "Draft-only", body: "note" })).isError).toBe(true);
    await bucket.put(KEY, OPENING, { customMetadata: { version: "5" } });
    expect((await call("add_margin_note", { chapter_id: CH, quote: "Mara", body: "note" })).isError).toBe(true);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM margin_notes").get()).toEqual({ n: 0 });
  });
});

describe("update_margin_note", () => {
  const noteRow = (id: string) => db.raw.prepare("SELECT body, resolved_at FROM margin_notes WHERE id = ?").get(id) as {
    body: string; resolved_at: string | null;
  };
  const changes = () => db.raw.prepare("SELECT action, target_kind, chapter_id, summary FROM claude_changes ORDER BY rowid").all();

  it("edits, resolves and reopens Claude's own note and logs each change", async () => {
    const note = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "First" }, "claude");
    const edited = await call("update_margin_note", { note_id: note.id, body: "Second" });
    expect(edited.isError, textOf(edited)).toBeFalsy();
    expect(JSON.parse(textOf(edited))).toMatchObject({ id: note.id, body: "Second", author: "claude", resolved_at: null });
    expect(noteRow(note.id)).toEqual({ body: "Second", resolved_at: null });

    expect((await call("update_margin_note", { note_id: note.id, resolved: true })).isError).toBeFalsy();
    expect(noteRow(note.id).resolved_at).not.toBeNull();
    expect(noteRow(note.id).body).toBe("Second");

    expect((await call("update_margin_note", { note_id: note.id, resolved: false, body: "Third" })).isError).toBeFalsy();
    expect(noteRow(note.id)).toEqual({ body: "Third", resolved_at: null });

    expect(changes()).toEqual([
      { action: "update_margin_note", target_kind: "chapter", chapter_id: CH, summary: "Changed a margin note in “Arrival”" },
      { action: "update_margin_note", target_kind: "chapter", chapter_id: CH, summary: "Resolved a margin note in “Arrival”" },
      { action: "update_margin_note", target_kind: "chapter", chapter_id: CH, summary: "Changed and reopened a margin note in “Arrival”" },
    ]);
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter().version).toBe(4);
  });

  it("refuses the writer's notes and readers' comments and leaves them unchanged", async () => {
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('share', ?, 'w', 'h', '', 'Beta')").run(NOVEL);
    const writer = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "Mine" }, "writer");
    const reader = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "Theirs" }, "reader", undefined,
      { shareId: "share", readerName: "Sam" });
    const toWriter = await call("update_margin_note", { note_id: writer.id, resolved: true });
    expect(toWriter.isError).toBe(true);
    expect(textOf(toWriter)).toBe("Only notes Claude added can be changed through this connection. This one is the writer's.");
    const toReader = await call("update_margin_note", { note_id: reader.id, resolved: true, body: "x" });
    expect(toReader.isError).toBe(true);
    expect(textOf(toReader)).toBe("Only notes Claude added can be changed through this connection. This one is a reader's.");
    expect(noteRow(writer.id)).toEqual({ body: "Mine", resolved_at: null });
    expect(noteRow(reader.id)).toEqual({ body: "Theirs", resolved_at: null });
    expect(changes()).toEqual([]);
  });

  it("refuses an empty change and an over-long body", async () => {
    const note = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "First" }, "claude");
    expect((await call("update_margin_note", { note_id: note.id })).isError).toBe(true);
    expect((await call("update_margin_note", { note_id: note.id, body: "x".repeat(4001) })).isError).toBe(true);
    expect(noteRow(note.id)).toEqual({ body: "First", resolved_at: null });
    expect(changes()).toEqual([]);
  });

  it("keeps the app's chapter guard", async () => {
    const note = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "First" }, "claude");
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run("2999-01-01T00:00:00.000Z", CH);
    expect((await call("update_margin_note", { note_id: note.id, resolved: true })).isError).toBe(true);
    expect(noteRow(note.id)).toEqual({ body: "First", resolved_at: null });
    expect(changes()).toEqual([]);
  });

  it("doesn't find a note in a deleted chapter, or a missing note", async () => {
    const note = await createChapterNote(env, CH, { quote: "Mara", prefix: "", suffix: " lit", body: "First" }, "claude");
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = ?").run("2026-11-02", CH);
    const result = await call("update_margin_note", { note_id: note.id, resolved: true });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("wasn't found");
    expect((await call("update_margin_note", { note_id: "missing", resolved: true })).isError).toBe(true);
    expect(noteRow(note.id)).toEqual({ body: "First", resolved_at: null });
    expect(changes()).toEqual([]);
  });
});

describe("scene connector", () => {
  const api = (method: string, path: string, payload?: unknown) => worker.fetch(
    new Request(`https://lantern.test${path}`, {
      method, headers: payload === undefined ? {} : { "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }), env,
  );
  const source = "First passage.\n\n***\n\nSecond passage.\n\n***\n\nUncarded passage.";
  const destKey = `projects/${NOVEL}/chapters/ch-2.md`;
  async function setup() {
    const ts = "2026-11-01T00:00:00.000Z";
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version) VALUES ('ch-2', ?, 'Next', 1, ?, ?, 0)")
      .run(NOVEL, ts, ts);
    await bucket.put(destKey, "Destination.\n\n***\n\nNo card.", { customMetadata: { version: "0" } });
    expect((await api("PUT", `/api/chapters/${CH}`, { content: source, baseVersion: 4 })).status).toBe(200);
    const create = async (index: number) => {
      const response = await api("POST", `/api/projects/${NOVEL}/scenes`, { chapterId: CH });
      const scene = await response.json() as { id: string };
      expect((await api("PATCH", `/api/scenes/${scene.id}`, { link: { passage_index: index } })).status).toBe(200);
      return scene.id;
    };
    return { first: await create(0), second: await create(1) };
  }

  it("outlines matched scenes and placeholders, without anchors", async () => {
    const { first, second } = await setup();
    const result = await call("get_outline", { novel_id: NOVEL });
    const outline = JSON.parse(textOf(result));
    expect(outline.chapters[0].scenes).toEqual([
      expect.objectContaining({ id: first, in_text: true, word_count: 2, passage_index: 0 }),
      expect.objectContaining({ id: second, in_text: true, word_count: 2, passage_index: 1 }),
    ]);
    expect(outline.chapters[0].uncarded_passages).toEqual([{ passage_index: 2, words: 2, excerpt: "Uncarded passage." }]);
    expect(textOf(result)).not.toContain("anchor_");
  });

  it("reads only a linked passage and rejects planned and wrong-chapter cards", async () => {
    const { second } = await setup();
    const result = await call("read_chapter", { chapter_id: CH, scene_id: second });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("version 5");
    expect(textOf(result)).toContain("passage_index: 1");
    expect(textOf(result)).toContain("Second passage.");
    expect(textOf(result)).not.toContain("First passage.");
    expect(textOf(result)).not.toContain("Uncarded passage.");
    expect((await call("read_chapter", { chapter_id: "ch-2", scene_id: second })).isError).toBe(true);
    await api("PATCH", `/api/scenes/${second}`, { unlink: true });
    expect((await call("read_chapter", { chapter_id: CH, scene_id: second })).isError).toBe(true);
  });

  it("reads the chapter passage rather than a pending draft", async () => {
    const { second } = await setup();
    expect((await call("edit_chapter", {
      chapter_id: CH, base_version: 5, edits: [{ old_text: "Second passage.", new_text: "Draft passage." }],
    })).isError).toBeFalsy();
    const read = textOf(await call("read_chapter", { chapter_id: CH, scene_id: second }));
    expect(read).toContain("Second passage.");
    expect(read).not.toContain("Draft passage.");
  });

  it.each([CH, "ch-2"])("refuses a move when %s has a Claude draft", async (draftChapter) => {
    const { second } = await setup();
    expect((await call("edit_chapter", {
      chapter_id: draftChapter, base_version: draftChapter === CH ? 5 : 0,
      edits: [{ old_text: draftChapter === CH ? "Second passage." : "Destination.", new_text: "Draft passage." }],
    })).isError).toBeFalsy();
    const result = await call("move_scene", {
      scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id: "ch-2",
      base_versions: { from: 5, to: 0 },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("This chapter has an AI draft waiting for the author. Ask them to accept or discard it first.");
    expect(bucket.objects.get(KEY)).toBe(source);
    expect(bucket.objects.get(destKey)).toBe("Destination.\n\n***\n\nNo card.");
  });

  it("reconciles an interrupted write before reading a scene", async () => {
    const { second } = await setup();
    await bucket.put(KEY, source, { customMetadata: { version: "6" } });
    const result = await call("read_chapter", { chapter_id: CH, scene_id: second });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("version 6");
    expect(chapter().version).toBe(6);
  });

  it("preserves CRLF in a scene read so its text can be edited exactly", async () => {
    const { second } = await setup();
    expect((await api("PATCH", `/api/scenes/${second}`, { unlink: true })).status).toBe(200);
    const content = source.replace("Second passage.", "Second passage.\nContinued here.").replace(/\n/g, "\r\n");
    expect((await api("PUT", `/api/chapters/${CH}`, { content, baseVersion: 5 })).status).toBe(200);
    expect((await api("PATCH", `/api/scenes/${second}`, { link: { passage_index: 1 } })).status).toBe(200);
    const read = await call("read_chapter", { chapter_id: CH, scene_id: second });
    expect(read.isError, textOf(read)).toBeFalsy();
    const responseText = textOf(read);
    const separator = "\n\n---\n\n";
    const bodyStart = responseText.indexOf(separator);
    expect(bodyStart).toBeGreaterThanOrEqual(0);
    const passage = responseText.slice(bodyStart + separator.length);
    expect(passage).toContain("Second passage.\r\nContinued here.");
    const edited = await call("edit_chapter", {
      chapter_id: CH, base_version: 6, edits: [{ old_text: passage, new_text: "Revised passage." }],
    });
    expect(edited.isError, textOf(edited)).toBeFalsy();
  });

  it("reorders in the chapter and logs the move", async () => {
    const { first, second } = await setup();
    const result = await call("move_scene", { scene_id: second, from_chapter_id: CH, from_passage_index: 1, before_passage_index: 0, base_versions: { from: 5 } });
    expect(result.isError).toBeFalsy();
    expect(bucket.objects.get(KEY)).toBe("Second passage.\n\n***\n\nUncarded passage.\n\n***\n\nFirst passage.");
    expect(db.raw.prepare("SELECT action, target_kind, target_id FROM claude_changes").all())
      .toEqual([{ action: "move_scene", target_kind: "scene", target_id: second }]);
    expect(first).not.toBe(second);
  });

  it("moves across chapters before an uncarded passage and logs it", async () => {
    const { second } = await setup();
    const result = await call("move_scene", {
      scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id: "ch-2", before_passage_index: 1, base_versions: { from: 5, to: 0 },
    });
    expect(result.isError).toBeFalsy();
    expect(bucket.objects.get(destKey)).toBe("Destination.\n\n***\n\nSecond passage.\n\n***\n\nNo card.");
    expect(db.raw.prepare("SELECT action, target_kind, target_id, chapter_id FROM claude_changes").get())
      .toMatchObject({ action: "move_scene", target_kind: "scene", target_id: second, chapter_id: "ch-2" });
  });

  it("requires the source chapter and refuses a scene that moved to another chapter at the same version", async () => {
    const { second } = await setup();
    const missing = await call("move_scene", { scene_id: second, base_versions: { from: 5 } });
    expect(missing.isError).toBe(true);
    const moved = await call("move_scene", {
      scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id: "ch-2", base_versions: { from: 5, to: 0 },
    });
    expect(moved.isError).toBeFalsy();
    const sourceAfter = bucket.objects.get(KEY);
    const destinationAfter = bucket.objects.get(destKey);
    const versions = db.raw.prepare("SELECT id, version FROM chapters ORDER BY id").all();
    const changes = db.raw.prepare("SELECT COUNT(*) AS n FROM claude_changes").get();
    for (const to_chapter_id of [undefined, CH]) {
      const refused = await call("move_scene", {
        scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id, base_versions: { from: 1, to: 6 },
      });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("The chapter has changed since you read it");
      expect(bucket.objects.get(KEY)).toBe(sourceAfter);
      expect(bucket.objects.get(destKey)).toBe(destinationAfter);
      expect(db.raw.prepare("SELECT id, version FROM chapters ORDER BY id").all()).toEqual(versions);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM claude_changes").get()).toEqual(changes);
    }
  });

  it("refuses stale versions and locked chapters without changing text", async () => {
    const { second } = await setup();
    const stale = await call("move_scene", { scene_id: second, from_chapter_id: CH, from_passage_index: 1, base_versions: { from: 4 } });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain("changed since you read it");
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), CH);
    const locked = await call("move_scene", { scene_id: second, from_chapter_id: CH, from_passage_index: 1, before_passage_index: 0, base_versions: { from: 5 } });
    expect(locked.isError).toBe(true);
    expect(textOf(locked)).toBe("A scene is being moved in this chapter; try again in a few seconds.");
    expect(bucket.objects.get(KEY)).toBe(source);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM claude_changes").get()).toEqual({ n: 0 });
  });

  it("refuses stale destination versions and preserves move failure messages", async () => {
    const { second } = await setup();
    const args = { scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id: "ch-2", base_versions: { from: 5, to: 1 } };
    const stale = await call("move_scene", args);
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain("changed since you read it");
    const put = bucket.put.bind(bucket);
    let destPuts = 0;
    bucket.put = async (key, value, options) => {
      if (key === KEY || (key === destKey && ++destPuts === 2)) throw new Error("write failed");
      return put(key, value, options);
    };
    const result = await call("move_scene", { ...args, base_versions: { from: 5, to: 0 } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The scene is now in both chapters. Delete one copy.");
  });

  it("refuses to split a group at an uncarded passage during a reorder", async () => {
    const { first } = await setup();
    const result = await call("move_scene", { scene_id: first, from_chapter_id: CH, from_passage_index: 0, before_passage_index: 2, base_versions: { from: 5 } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Uncarded passages stay with the scene before them");
    expect(bucket.objects.get(KEY)).toBe(source);
  });

  it("refuses a move when cards have been relinked since the listing", async () => {
    const { first, second } = await setup();
    expect((await api("PATCH", `/api/scenes/${second}`, { unlink: true })).status).toBe(200);
    expect((await api("PATCH", `/api/scenes/${second}`, { link: { passage_index: 2 } })).status).toBe(200);
    const arrange = await api("PUT", `/api/chapters/${CH}/scenes/arrangement`, {
      baseVersion: 5, sceneIds: [second, first], expectedPassages: [[first, 0], [second, 1]],
    });
    expect(arrange.status).toBe(409);
    const across = await api("POST", `/api/scenes/${second}/move`, {
      toChapterId: "ch-2", beforePassageIndex: null, baseVersions: { from: 5, to: 0 },
      expectedFromChapterId: CH, expectedFromPassageIndex: 1,
    });
    expect(across.status).toBe(409);
    expect(bucket.objects.get(KEY)).toBe(source);
  });

  it("refuses to move a scene after its passage changed since read_chapter", async () => {
    const { second } = await setup();
    const read = await call("read_chapter", { chapter_id: CH, scene_id: second });
    expect(textOf(read)).toContain("passage_index: 1");
    expect((await api("PATCH", `/api/scenes/${second}`, { unlink: true })).status).toBe(200);
    expect((await api("PATCH", `/api/scenes/${second}`, { link: { passage_index: 2 } })).status).toBe(200);
    const result = await call("move_scene", {
      scene_id: second, from_chapter_id: CH, from_passage_index: 1, to_chapter_id: "ch-2",
      base_versions: { from: 5, to: 0 },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("passage has changed since you read it");
    expect(bucket.objects.get(KEY)).toBe(source);
    expect(bucket.objects.get(destKey)).toBe("Destination.\n\n***\n\nNo card.");
  });
});

describe("edit_chapter", () => {
  it("puts the edit in Claude's draft and leaves the chapter alone", async () => {
    const r = await call("edit_chapter", {
      chapter_id: CH,
      base_version: 4,
      edits: [{ old_text: "lit the lamp", new_text: "lit the old brass lamp" }],
    });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain("draft version 1");
    expect(draftText()).toBe("Mara lit the old brass lamp.\n\nThe “tower” waited in the dark.\n");
    expect(draft()).toEqual({ version: 1, base_version: 4, word_count: 12 });
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter()).toMatchObject({ version: 4, word_count: 10 });
    expect(snapshots()).toEqual([]);
  });

  it("keeps editing the draft, against the draft's version and text", async () => {
    await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Nell" }] });
    const stale = await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "dark", new_text: "night" }] });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toMatch(/draft version 1.*read_draft/s);
    const missing = await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "Mara", new_text: "Ada" }] });
    expect(textOf(missing)).toMatch(/wasn't found in the draft\. Read the draft again with read_draft/);
    const r = await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
    expect(r.isError).toBeFalsy();
    expect(draftText()).toBe("Nell lit the lamp.\n\nThe “tower” waited in the night.\n");
    expect(draft()).toMatchObject({ version: 2, base_version: 4 });
    expect(bucket.objects.get(KEY)).toBe(OPENING);
  });

  it("shows Claude the draft, and says so when reading the chapter", async () => {
    await call("append_to_chapter", { chapter_id: CH, base_version: 4, text: "Morning came." });
    expect(textOf(await call("read_chapter", { chapter_id: CH }))).toContain("An AI draft of this chapter is waiting");
    const read = textOf(await call("read_draft", { chapter_id: CH }));
    expect(read).toContain("draft version 1");
    expect(read).toContain("Morning came.");
  });

  it("never counts Claude's words toward the author's day", async () => {
    await call("append_to_chapter", { chapter_id: CH, base_version: 4, text: "A great many new words arrived here." });
    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 1, mode: "as-drafted" })).status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM daily_words").get()).toEqual({ n: 0 });
  });

  it("refuses to start a draft from writing it hasn't seen", async () => {
    const r = await call("edit_chapter", { chapter_id: CH, base_version: 3, edits: [{ old_text: "Mara", new_text: "Nell" }] });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/changed since you read it \(it's now version 4\)/);
    expect(draft()).toBeUndefined();
  });

  it("changes nothing if any edit fails", async () => {
    const r = await call("edit_chapter", {
      chapter_id: CH,
      base_version: 4,
      edits: [{ old_text: "Mara", new_text: "Nell" }, { old_text: "not in the text", new_text: "x" }],
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^Edit 2:/);
    expect(draft()).toBeUndefined();
    expect(draftObjects()).toEqual([]);
  });

  it("leaves no draft behind when its text can't be stored", async () => {
    bucket.failPuts = /claude-drafts\//;
    const r = await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Nell" }] });
    expect(r.isError).toBe(true);
    expect(draft()).toBeUndefined();
    expect([...bucket.objects.keys()].some((key) => key.includes("/claude-draft-bases/"))).toBe(false);
  });
});

describe("draft writes and reads as one version", () => {
  /** Hold every draft text put until release() is called, to look at the world mid-write. */
  function holdDraftPuts() {
    const put = bucket.put.bind(bucket);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started = 0;
    bucket.put = (async (key: string, value: string, options?: { customMetadata?: Record<string, string> }) => {
      if (key.includes("/claude-drafts/")) {
        started++;
        await gate;
      }
      return put(key, value, options);
    }) as typeof bucket.put;
    return { release, started: () => started, restore: () => { bucket.put = put as typeof bucket.put; } };
  }
  const ops = () => JSON.parse((db.raw.prepare("SELECT ops FROM claude_drafts WHERE chapter_id = ?").get(CH) as { ops: string }).ops) as unknown[];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(async () => {
    await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Nell" }] });
  });

  it("lets only one of two concurrent edits land, with matching operations, version and text", async () => {
    const hold = holdDraftPuts();
    const a = call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "lamp", new_text: "candle" }] });
    const b = call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
    while (hold.started() < 2) await settle();
    hold.release();
    const results = await Promise.all([a, b]);
    hold.restore();
    expect(results.filter((r) => r.isError)).toHaveLength(1);
    expect(textOf(results.find((r) => r.isError))).toContain("read_draft");
    expect(draft()).toMatchObject({ version: 2 });
    expect(ops()).toHaveLength(2);
    const won = results[0].isError ? "night" : "candle";
    const expected = OPENING.replace("Mara", "Nell").replace(won === "candle" ? "lamp" : "dark", won);
    expect(draftText()).toBe(expected);
    expect(draftObjects()).toHaveLength(1);
  });

  it("reads and accepts the committed version while a newer write is still in progress", async () => {
    const hold = holdDraftPuts();
    const pending = call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
    while (hold.started() < 1) await settle();
    const read = textOf(await call("read_draft", { chapter_id: CH }));
    expect(read).toContain("draft version 1");
    expect(read).toContain("waited in the dark");
    const accepted = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 1, mode: "as-drafted" });
    expect(accepted.status).toBe(200);
    expect(bucket.objects.get(KEY)).toBe(OPENING.replace("Mara", "Nell"));
    hold.release();
    const late = await pending;
    hold.restore();
    // The draft it was editing is gone, so the late write is refused and leaves nothing behind.
    expect(late.isError).toBe(true);
    expect(draft()).toBeUndefined();
    expect(draftObjects()).toEqual([]);
  });

  it("reads the newer version when one is committed between reading the row and its text", async () => {
    const get = bucket.get.bind(bucket);
    let raced = false;
    bucket.get = (async (key: string) => {
      if (!raced && key.includes("/claude-drafts/")) {
        raced = true;
        const r = await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
        expect(r.isError).toBeFalsy();
      }
      return get(key);
    }) as typeof bucket.get;
    const read = textOf(await call("read_draft", { chapter_id: CH }));
    bucket.get = get as typeof bucket.get;
    expect(read).toContain("draft version 2");
    expect(read).toContain("waited in the night");
  });

  it("leaves the previous draft fully usable when a write's text can't be stored", async () => {
    const before = { row: draft(), ops: ops(), text: draftText() };
    bucket.failPuts = /claude-drafts\//;
    const failed = await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
    bucket.failPuts = null;
    expect(failed.isError).toBe(true);
    expect({ row: draft(), ops: ops(), text: draftText() }).toEqual(before);
    expect(draftObjects()).toHaveLength(1);
    expect(textOf(await call("read_draft", { chapter_id: CH }))).toContain("draft version 1");
    expect((await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] })).isError).toBeFalsy();
    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 2, mode: "as-drafted" })).status).toBe(200);
    expect(bucket.objects.get(KEY)).toBe(OPENING.replace("Mara", "Nell").replace("dark", "night"));
  });

  it("still reads and edits a draft stored at the older shared key", async () => {
    const legacy = `projects/${NOVEL}/chapters/${CH}/claude-draft.md`;
    const row = db.raw.prepare("SELECT text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { text_key: string };
    bucket.objects.set(legacy, bucket.objects.get(row.text_key)!);
    bucket.objects.delete(row.text_key);
    db.raw.prepare("UPDATE claude_drafts SET text_key = NULL WHERE chapter_id = ?").run(CH);
    expect(textOf(await call("read_draft", { chapter_id: CH }))).toContain("Nell lit the lamp.");
    expect((await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] })).isError).toBeFalsy();
    expect(bucket.objects.has(legacy)).toBe(false);
    expect(draftText()).toBe(OPENING.replace("Mara", "Nell").replace("dark", "night"));
  });
});

describe("reading long text in slices", () => {
  const long = `${"a".repeat(READ_LIMIT)}${"b".repeat(10)}\n`;

  it("continues a chapter from the same version and refuses a slice from a newer save", async () => {
    bucket.objects.set(KEY, long);
    const first = textOf(await call("read_chapter", { chapter_id: CH }));
    expect(first).toContain("saved chapter text");
    expect(first).toContain(`continue with offset ${READ_LIMIT} and version 4`);
    const rest = textOf(await call("read_chapter", { chapter_id: CH, offset: READ_LIMIT, version: 4 }));
    expect(rest).toContain("b".repeat(10));
    expect(rest).not.toContain("a".repeat(20));

    expect((await app("PUT", `/api/chapters/${CH}`, { content: `${"c".repeat(READ_LIMIT)}tail\n`, baseVersion: 4 })).status).toBe(200);
    const stale = await call("read_chapter", { chapter_id: CH, offset: READ_LIMIT, version: 4 });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toMatch(/changed since your earlier slice \(it was version 4, now 5\).*offset 0/);
    expect(textOf(stale)).not.toContain("tail");
  });

  it("continues a draft from the same draft version and refuses one that changed or was accepted", async () => {
    bucket.objects.set(KEY, long);
    await call("append_to_chapter", { chapter_id: CH, base_version: 4, text: "End." });
    const first = textOf(await call("read_draft", { chapter_id: CH }));
    expect(first).toContain("AI draft, not yet accepted");
    expect(first).toContain(`continue with offset ${READ_LIMIT} and draft_version 1`);
    expect(textOf(await call("read_draft", { chapter_id: CH, offset: READ_LIMIT, draft_version: 1 }))).toContain("End.");

    await call("append_to_chapter", { chapter_id: CH, base_version: 1, text: "More." });
    const changed = await call("read_draft", { chapter_id: CH, offset: READ_LIMIT, draft_version: 1 });
    expect(changed.isError).toBe(true);
    expect(textOf(changed)).toContain("draft_version 1, now 2");

    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 2, mode: "as-drafted" })).status).toBe(200);
    const gone = await call("read_draft", { chapter_id: CH, offset: READ_LIMIT, draft_version: 2 });
    expect(gone.isError).toBe(true);
    expect(textOf(gone)).toContain("accepted or discarded");
  });
});

describe("accepting or discarding Claude's draft", () => {
  beforeEach(async () => {
    await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Nell" }] });
  });
  const NELL = OPENING.replace("Mara", "Nell");

  it("shows the draft to the app", async () => {
    const res = await app("GET", `/api/chapters/${CH}/claude-draft`);
    expect(await res.json()).toMatchObject({ chapter_id: CH, version: 1, base_version: 4, word_count: 10, content: NELL, base_text: OPENING });
  });

  it("keeps the original base through hand edits and later AI edits, then removes it on discard", async () => {
    const baseKey = (db.raw.prepare("SELECT base_text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { base_text_key: string }).base_text_key;
    expect(bucket.objects.get(baseKey)).toBe(OPENING);
    const later = OPENING.replace("Mara", "The writer");
    expect((await app("PUT", `/api/chapters/${CH}`, { content: later, baseVersion: 4 })).status).toBe(200);
    expect((await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] })).isError).toBeFalsy();
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toMatchObject({
      base_text: OPENING, content: NELL.replace("dark", "night"), version: 2,
    });
    expect((await app("DELETE", `/api/chapters/${CH}/claude-draft`)).status).toBe(200);
    expect(bucket.objects.has(baseKey)).toBe(false);
    expect(bucket.objects.get(KEY)).toBe(later);
  });

  it("recovers an older draft's base from the matching History version", async () => {
    const key = (db.raw.prepare("SELECT base_text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { base_text_key: string }).base_text_key;
    db.raw.prepare("UPDATE claude_drafts SET base_text_key = NULL WHERE chapter_id = ?").run(CH);
    bucket.objects.delete(key);
    expect((await app("PUT", `/api/chapters/${CH}`, { content: OPENING.replace("Mara", "The writer"), baseVersion: 4 })).status).toBe(200);
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toMatchObject({ base_text: OPENING });
    const recovered = (db.raw.prepare("SELECT base_text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { base_text_key: string }).base_text_key;
    expect(bucket.objects.get(recovered)).toBe(OPENING);
  });

  it("preserves an older draft's base when its chapter is still at the starting version", async () => {
    const key = (db.raw.prepare("SELECT base_text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { base_text_key: string }).base_text_key;
    db.raw.prepare("UPDATE claude_drafts SET base_text_key = NULL WHERE chapter_id = ?").run(CH);
    bucket.objects.delete(key);
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toMatchObject({ base_text: OPENING });
    expect((await app("PUT", `/api/chapters/${CH}`, { content: OPENING.replace("Mara", "The writer"), baseVersion: 4 })).status).toBe(200);
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toMatchObject({ base_text: OPENING });
  });

  it("does not invent a base for an older draft when the original text is unavailable", async () => {
    const key = (db.raw.prepare("SELECT base_text_key FROM claude_drafts WHERE chapter_id = ?").get(CH) as { base_text_key: string }).base_text_key;
    db.raw.prepare("UPDATE claude_drafts SET base_text_key = NULL WHERE chapter_id = ?").run(CH);
    bucket.objects.delete(key);
    db.raw.prepare("UPDATE chapters SET version = 5 WHERE id = ?").run(CH);
    bucket.objects.set(KEY, "Later writing.");
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toMatchObject({ base_text: null, content: NELL });
  });

  it("puts the draft in the chapter and keeps the chapter's text in History", async () => {
    db.raw.prepare("INSERT INTO daily_words (day, project_id, words, revised) VALUES ('2026-11-24', ?, 1, 7)").run(NOVEL);
    const before = db.raw.prepare("SELECT * FROM daily_words").all();
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 1, mode: "as-drafted" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: CH, version: 5, word_count: 10, content: NELL });
    expect(bucket.objects.get(KEY)).toBe(NELL);
    expect(chapter()).toMatchObject({ version: 5 });
    const [snap] = snapshots();
    expect(snap).toMatchObject({ version: 4, reason: "claude" });
    expect(bucket.objects.get(`projects/${NOVEL}/chapters/${CH}/history/${snap.id}.md`)).toBe(OPENING);
    expect(draft()).toBeUndefined();
    expect(draftObjects()).toEqual([]);
    expect(await (await app("GET", `/api/chapters/${CH}/claude-draft`)).json()).toBeNull();
    expect(db.raw.prepare("SELECT * FROM daily_words").all()).toEqual(before);
  });

  it("replays a stale draft without losing a paragraph the writer added", async () => {
    const later = `${OPENING}\nA paragraph the writer added later.\n`;
    expect((await app("PUT", `/api/chapters/${CH}`, { content: later, baseVersion: 4 })).status).toBe(200);
    const wordsBefore = db.raw.prepare("SELECT * FROM daily_words").all();
    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 1, mode: "as-drafted",
    })).status).toBe(409);
    const expectedText = later.replace("Mara", "Nell");
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 1, mode: "replayed", expectedText,
    });
    expect(res.status).toBe(200);
    expect(bucket.objects.get(KEY)).toBe(expectedText);
    expect(bucket.objects.get(KEY)).toContain("A paragraph the writer added later.");
    expect(db.raw.prepare("SELECT * FROM daily_words").all()).toEqual(wordsBefore);
  });

  it("replays a draft on a chapter larger than 1 MB", async () => {
    const later = `${OPENING}\n${"The long night went on. ".repeat(90_000)}\n`;
    expect((await app("PUT", `/api/chapters/${CH}`, { content: later, baseVersion: 4 })).status).toBe(200);
    const expectedText = later.replace("Mara", "Nell");
    expect(new TextEncoder().encode(expectedText).length).toBeGreaterThan(2 * 1024 * 1024);
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 1, mode: "replayed", expectedText,
    });
    expect(res.status).toBe(200);
    expect(bucket.objects.get(KEY)).toBe(expectedText);
  });

  it("replays applicable edits and skips those that no longer fit", async () => {
    await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "dark", new_text: "night" }] });
    const later = `${OPENING.replace("dark", "rain")}\nThe writer's paragraph.\n`;
    expect((await app("PUT", `/api/chapters/${CH}`, { content: later, baseVersion: 4 })).status).toBe(200);
    const expectedText = later.replace("Mara", "Nell");
    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 2, mode: "replayed", expectedText,
    })).status).toBe(200);
    expect(bucket.objects.get(KEY)).toBe(expectedText);
    expect(db.raw.prepare("SELECT summary FROM claude_changes WHERE action = 'accept_draft'").get())
      .toEqual({ summary: "Accepted the AI draft of “Arrival” (1 of 2 edits applied)" });
  });

  it("refuses a replay that differs from the reviewed text", async () => {
    expect((await app("PUT", `/api/chapters/${CH}`, { content: `${OPENING}\nLater.`, baseVersion: 4 })).status).toBe(200);
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 1, mode: "replayed", expectedText: "old preview",
    });
    expect(res.status).toBe(409);
    expect(bucket.objects.get(KEY)).toBe(`${OPENING}\nLater.`);
    expect(draft()).toBeDefined();
  });

  it("refuses acceptance under a move lock without changing anything", async () => {
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), CH);
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 4, draftVersion: 1, mode: "as-drafted",
    });
    expect(res.status).toBe(423);
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter().version).toBe(4);
    expect(draft()).toBeDefined();
  });

  it("reconciles an interrupted save before accepting a replay", async () => {
    const later = `${OPENING}\nRecovered paragraph.\n`;
    await bucket.put(KEY, later, { customMetadata: { version: "5" } });
    const expectedText = later.replace("Mara", "Nell");
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, {
      baseVersion: 5, draftVersion: 1, mode: "replayed", expectedText,
    });
    expect(res.status).toBe(200);
    expect(chapter().version).toBe(6);
    expect(bucket.objects.get(KEY)).toBe(expectedText);
  });

  it("refuses when the chapter or the draft changed since the author looked", async () => {
    const draftMoved = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 0, mode: "as-drafted" });
    expect(draftMoved.status).toBe(409);
    expect(await draftMoved.json()).toMatchObject({ code: "draft_changed" });
    expect((await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 3, draftVersion: 1, mode: "as-drafted" })).status).toBe(409);
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter().version).toBe(4);
    expect(draft()).toMatchObject({ version: 1 });
  });

  it("changes nothing when History can't keep a copy", async () => {
    bucket.failPuts = /\/history\//;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app("POST", `/api/chapters/${CH}/claude-draft/accept`, { baseVersion: 4, draftVersion: 1, mode: "as-drafted" });
    log.mockRestore();
    expect(res.status).toBe(500);
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    expect(chapter()).toMatchObject({ version: 4, word_count: 10 });
    expect(draft()).toMatchObject({ version: 1 });
  });

  it("discards the draft without touching the chapter, and the next edit starts afresh", async () => {
    expect((await app("DELETE", `/api/chapters/${CH}/claude-draft`)).status).toBe(200);
    expect(draft()).toBeUndefined();
    expect(draftObjects()).toEqual([]);
    expect(bucket.objects.get(KEY)).toBe(OPENING);
    const r = await call("append_to_chapter", { chapter_id: CH, base_version: 4, text: "Dawn." });
    expect(r.isError).toBeFalsy();
    expect(draftText()).toBe(`${OPENING.trimEnd()}\n\nDawn.\n`);
  });
});

describe("append_to_chapter", () => {
  it("adds after a blank line", async () => {
    await call("append_to_chapter", { chapter_id: CH, base_version: 4, text: "***\n\nMorning came." });
    expect(draftText()).toBe(`${OPENING.trimEnd()}\n\n***\n\nMorning came.\n`);
  });
});

describe("create_chapter", () => {
  it("adds a chapter at the end with its synopsis, and its text as Claude's draft", async () => {
    const r = await call("create_chapter", {
      novel_id: NOVEL, operation_id: "00000000-0000-4000-8000-000000000001",
      title: "The Storm", synopsis: "The light fails.", text: "Rain.",
    });
    const made = JSON.parse(textOf(r));
    expect(made).toMatchObject({ title: "The Storm", position: 2, version: 0, draft_version: 1, draft_word_count: 1 });
    const operation = db.raw.prepare("SELECT input_hash FROM mcp_chapter_creations WHERE operation_id = ?")
      .get("00000000-0000-4000-8000-000000000001") as { input_hash: string };
    expect(operation.input_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(operation.input_hash).not.toContain("Rain.");
    expect(bucket.objects.get(`projects/${NOVEL}/chapters/${made.chapter_id}.md`)).toBe("");
    expect(draftText(made.chapter_id)).toBe("Rain.\n");
    const row = db.raw.prepare("SELECT synopsis, position FROM chapters WHERE id = ?").get(made.chapter_id);
    expect(row).toEqual({ synopsis: "The light fails.", position: 1 });
  });

  it("returns the same chapter on retry and rejects reusing an operation ID for different input", async () => {
    const args = {
      novel_id: NOVEL, operation_id: "00000000-0000-4000-8000-000000000002",
      title: "The Storm", synopsis: "Rain.", text: "It rained.",
    };
    const first = await call("create_chapter", args);
    const repeated = await call("create_chapter", args);
    expect(JSON.parse(textOf(repeated))).toEqual(JSON.parse(textOf(first)));
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM chapters WHERE project_id = ?").get(NOVEL)).toEqual({ n: 2 });
    const conflict = await call("create_chapter", { ...args, title: "Another chapter" });
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain("already used with different chapter details");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM chapters WHERE project_id = ?").get(NOVEL)).toEqual({ n: 2 });
  });

  it("resumes a pending creation after the opening draft write fails", async () => {
    const args = {
      novel_id: NOVEL, operation_id: "00000000-0000-4000-8000-000000000003",
      title: "The Storm", synopsis: "Rain.", text: "It rained.",
    };
    bucket.failPuts = /claude-draft/;
    const failed = await call("create_chapter", args);
    expect(failed.isError).toBe(true);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM chapters WHERE project_id = ?").get(NOVEL)).toEqual({ n: 2 });
    bucket.failPuts = null;
    const retried = await call("create_chapter", args);
    expect(retried.isError).toBeFalsy();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM chapters WHERE project_id = ?").get(NOVEL)).toEqual({ n: 2 });
    const chapterId = JSON.parse(textOf(retried)).chapter_id as string;
    expect(draftText(chapterId)).toBe("It rained.\n");
  });
});

describe("update_chapter_details", () => {
  it("renames and sets the synopsis without touching the text", async () => {
    await call("update_chapter_details", { chapter_id: CH, title: "Landfall", synopsis: "Mara arrives." });
    expect(chapter()).toMatchObject({ title: "Landfall", synopsis: "Mara arrives.", version: 4 });
    expect(bucket.objects.get(KEY)).toBe(OPENING);
  });

  it("sets revision status without changing other details", async () => {
    const response = await call("update_chapter_details", { chapter_id: CH, revision_status: "revising" });
    expect(JSON.parse(textOf(response))).toMatchObject({ revision_status: "revising", title: "Arrival" });
    expect(db.raw.prepare("SELECT revision_status FROM chapters WHERE id = ?").get(CH)).toEqual({ revision_status: "revising" });
  });
});

describe("story guide", () => {
  it("adds entries with the app's name rules", async () => {
    const r = await call("create_story_entry", { novel_id: NOVEL, kind: "character", name: "Mara Venn", aliases: ["Mara"], notes: "Keeper." });
    const entry = JSON.parse(textOf(r));
    expect(entry).toMatchObject({ kind: "character", name: "Mara Venn", aliases: ["Mara"] });

    const clash = await call("create_story_entry", { novel_id: NOVEL, kind: "place", name: "mara" });
    expect(clash.isError).toBe(true);
    expect(textOf(clash)).toContain("already used by the entry “Mara Venn”");
  });

  it("says when a character was born, and refuses it on anything else", async () => {
    const made = JSON.parse(textOf(await call("create_story_entry", { novel_id: NOVEL, kind: "character", name: "Mara Venn", born: "14 June 1862" })));
    expect(made).toMatchObject({ name: "Mara Venn", born: "14 June 1862" });
    const left = JSON.parse(textOf(await call("update_story_entry", { entry_id: made.id, notes: "Keeper." })));
    expect(left).toMatchObject({ notes: "Keeper.", born: "14 June 1862" });
    const changed = JSON.parse(textOf(await call("update_story_entry", { entry_id: made.id, born: "34 on Day 1" })));
    expect(changed).toMatchObject({ notes: "Keeper.", born: "34 on Day 1" });
    const res = await worker.fetch(new Request(`https://lantern.test/api/projects/${NOVEL}/claude-changes`), env);
    expect(((await res.json()) as { detail: string }[]).map((c) => c.detail)).toEqual(["Born", "Notes", "Character, born 14 June 1862"]);
    expect(JSON.parse(textOf(await call("update_story_entry", { entry_id: made.id, born: "" })))).toMatchObject({ born: "" });

    for (const refused of [
      await call("create_story_entry", { novel_id: NOVEL, kind: "place", name: "Tower", born: "1862" }),
      await call("update_story_entry", { entry_id: made.id, kind: "note", born: "1862" }),
    ]) {
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("Only a character can have Born");
    }
    expect(JSON.parse(textOf(await call("create_story_entry", { novel_id: NOVEL, kind: "place", name: "Tower" })))).not.toHaveProperty("born");
  });

  it("appends to notes or replaces them", async () => {
    const { id } = JSON.parse(textOf(await call("create_story_entry", { novel_id: NOVEL, kind: "place", name: "Tower", notes: "Old." })));
    const added = JSON.parse(textOf(await call("update_story_entry", { entry_id: id, add_to_notes: "Its lamp is brass." })));
    expect(added.notes).toBe("Old.\n\nIts lamp is brass.");
    const replaced = JSON.parse(textOf(await call("update_story_entry", { entry_id: id, notes: "New.", aliases: ["the spire"] })));
    expect(replaced).toMatchObject({ notes: "New.", aliases: ["the spire"], name: "Tower" });
    const both = await call("update_story_entry", { entry_id: id, notes: "a", add_to_notes: "b" });
    expect(both.isError).toBe(true);
  });
});

describe("scene cards", () => {
  it("adds and updates scenes", async () => {
    const scene = JSON.parse(textOf(await call("create_scene", { chapter_id: CH, title: "Landing", pov: "Mara", status: "drafted" })));
    expect(scene).toMatchObject({ chapter_id: CH, title: "Landing", pov: "Mara", status: "drafted", position: 0 });
    const updated = JSON.parse(textOf(await call("update_scene", { scene_id: scene.id, summary: "She lands.", status: "planned" })));
    expect(updated).toMatchObject({ title: "Landing", summary: "She lands.", status: "planned" });
    const done = JSON.parse(textOf(await call("update_scene", { scene_id: scene.id, status: "done" })));
    expect(done.status).toBe("done");
  });

  it("adds an unassigned scene and places it in a chapter later", async () => {
    const scene = JSON.parse(textOf(await call("create_scene", { novel_id: NOVEL, title: "Storm" })));
    expect(scene).toMatchObject({ chapter_id: null, title: "Storm", position: 0 });
    const placed = JSON.parse(textOf(await call("update_scene", { scene_id: scene.id, chapter_id: CH })));
    expect(placed).toMatchObject({ chapter_id: CH, position: 0 });
    const unplaced = JSON.parse(textOf(await call("update_scene", { scene_id: scene.id, chapter_id: null })));
    expect(unplaced).toMatchObject({ chapter_id: null });
    const res = await worker.fetch(new Request(`https://lantern.test/api/projects/${NOVEL}/claude-changes`), env);
    const list = (await res.json()) as { summary: string; detail: string }[];
    expect(list.map((c) => c.detail)).toEqual(["Taken out of its chapter", "Moved to “Arrival”", "Not in a chapter yet"]);
  });

  it("needs a novel or a chapter", async () => {
    expect((await call("create_scene", { title: "Storm" })).isError).toBe(true);
  });

  it("reads and writes when a scene happens in the story", async () => {
    const scene = JSON.parse(textOf(await call("create_scene", { chapter_id: CH, title: "Landing", story_time: "Day 3, evening", story_duration: "2 hours" })));
    expect(scene).toMatchObject({ story_time: "Day 3, evening", story_duration: "2 hours", story_kind: "day", story_at: 2 * 1440 + 19 * 60, story_minutes: 120 });
    const changed = JSON.parse(textOf(await call("update_scene", { scene_id: scene.id, story_time: "Before the war" })));
    expect(changed).toMatchObject({ story_time: "Before the war", story_kind: null, story_at: null, story_duration: "2 hours", story_minutes: 120 });
    const outline = JSON.parse(textOf(await (await connect(false)).callTool({ name: "get_outline", arguments: { novel_id: NOVEL } })));
    const card = outline.chapters.flatMap((c: { scenes: unknown[] }) => c.scenes).find((s: { id: string }) => s.id === scene.id);
    expect(card).toMatchObject({ story_time: "Before the war", story_duration: "2 hours" });
    const res = await worker.fetch(new Request(`https://lantern.test/api/projects/${NOVEL}/claude-changes`), env);
    expect(((await res.json()) as { detail: string }[])[0].detail).toBe("When it happens");
  });
});

describe("story times through the app", () => {
  it("stores the text and how Lantern reads it, re-reading on every change", async () => {
    const scene = JSON.parse(textOf(await call("create_scene", { chapter_id: CH, title: "Landing" })));
    expect(scene).toMatchObject({ story_time: "", story_kind: null, story_at: null, story_precision: null, story_minutes: null });
    const patch = (body: unknown) => app("PATCH", `/api/scenes/${scene.id}`, body);
    let res = await patch({ story_time: "  Thursday 14 June 1888, 9:30 pm  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ story_time: "Thursday 14 June 1888, 9:30 pm", story_kind: "date", story_precision: "minute" });
    expect(db.raw.prepare("SELECT story_kind, story_precision FROM scenes WHERE id = ?").get(scene.id)).toEqual({ story_kind: "date", story_precision: "minute" });
    res = await patch({ story_duration: "half an hour" });
    expect(await res.json()).toMatchObject({ story_time: "Thursday 14 June 1888, 9:30 pm", story_kind: "date", story_minutes: 30 });
    res = await patch({ story_time: "That summer" });
    expect(await res.json()).toMatchObject({ story_kind: null, story_at: null, story_precision: null, story_minutes: 30 });
    expect((await patch({ story_time: 3 })).status).toBe(400);
    res = await patch({ story_time: "x".repeat(100) });
    expect(((await res.json()) as { story_time: string }).story_time).toHaveLength(80);
    const listing = await (await app("GET", `/api/projects/${NOVEL}/scenes`)).json() as { scenes: { id: string; story_time: string }[] };
    expect(listing.scenes.find((s) => s.id === scene.id)?.story_time).toBe("x".repeat(80));
  });
});

describe("scenes in the app", () => {
  const api = (method: string, path: string, payload?: unknown) =>
    worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      headers: payload === undefined ? {} : { "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }), env);
  const create = async (chapterId?: string | null) => {
    const res = await api("POST", `/api/projects/${NOVEL}/scenes`, chapterId === undefined ? undefined : { chapterId });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; chapter_id: string | null; position: number };
  };

  it("creates scenes without a chapter, lists them, and moves them between groups", async () => {
    const a = await create();
    const b = await create(null);
    const c = await create(CH);
    expect([a.chapter_id, b.chapter_id, c.chapter_id]).toEqual([null, null, CH]);
    expect([a.position, b.position, c.position]).toEqual([0, 1, 0]);

    const moved = await (await api("PATCH", `/api/scenes/${a.id}`, { chapter_id: CH })).json();
    expect(moved).toMatchObject({ chapter_id: CH, position: 1 });

    const { scenes: list } = (await (await api("GET", `/api/projects/${NOVEL}/scenes`)).json()) as { scenes: { id: string }[] };
    expect(list.map((s) => s.id)).toEqual([b.id, c.id, a.id]);

    expect((await api("PUT", `/api/projects/${NOVEL}/scenes/order`, { chapterId: CH, sceneIds: [a.id, c.id] })).status).toBe(200);
    expect((await api("PUT", `/api/projects/${NOVEL}/scenes/order`, { chapterId: null, sceneIds: [b.id] })).status).toBe(200);
    expect((await api("PUT", `/api/projects/${NOVEL}/scenes/order`, { chapterId: null, sceneIds: [a.id] })).status).toBe(409);
  });

  it("refuses a chapter from another novel", async () => {
    const ts = "2026-11-01T00:00:00.000Z";
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("novel-2", "Other", ts, ts);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)")
      .run("ch-other", "novel-2", "Elsewhere", ts, ts);
    const scene = await create();
    expect((await api("PATCH", `/api/scenes/${scene.id}`, { chapter_id: "ch-other" })).status).toBe(404);
    expect((await api("POST", `/api/projects/${NOVEL}/scenes`, { chapterId: "ch-other" })).status).toBe(404);
  });

  it("lets a scene have no chapter", () => {
    const cols = db.raw.prepare("PRAGMA table_info(scenes)").all() as { name: string; notnull: number }[];
    expect(cols.find((c) => c.name === "chapter_id")?.notnull).toBe(0);
  });
});

describe("Changes by Claude", () => {
  const changes = async () => {
    const res = await worker.fetch(new Request(`https://lantern.test/api/projects/${NOVEL}/claude-changes`), env);
    expect(res.status).toBe(200);
    return (await res.json()) as { action: string; target_kind: string; target_id: string; chapter_id: string | null; summary: string; detail: string }[];
  };

  it("records each change in plain words, newest first", async () => {
    await call("edit_chapter", {
      chapter_id: CH, base_version: 4,
      edits: [{ old_text: "lit the lamp", new_text: "lit the old brass lamp" }, { old_text: "dark", new_text: "deep dark" }],
    });
    await call("append_to_chapter", { chapter_id: CH, base_version: 1, text: "Morning came." });
    const entry = JSON.parse(textOf(await call("create_story_entry", { novel_id: NOVEL, kind: "place", name: "Tower" })));
    await call("update_story_entry", { entry_id: entry.id, add_to_notes: "Brass lamp.", aliases: ["the spire"] });
    const scene = JSON.parse(textOf(await call("create_scene", { chapter_id: CH, title: "Landing" })));
    await call("update_scene", { scene_id: scene.id, pov: "Mara", status: "drafted" });
    await call("update_chapter_details", { chapter_id: CH, synopsis: "She arrives." });

    const list = await changes();
    expect(list.map((c) => [c.summary, c.detail])).toEqual([
      ["Changed the details of “Arrival”", "Synopsis"],
      ["Changed the scene “Landing”", "Point of view, status"],
      ["Added the scene “Landing”", "In “Arrival”"],
      ["Changed the story guide entry “Tower”", "Other names, added to the notes"],
      ["Added “Tower” to the story guide", "Place"],
      ["Drafted an addition to the end of “Arrival”", "+2 words"],
      ["Drafted edits to “Arrival”", "2 passages · +3 words"],
    ]);
    expect(list[1]).toMatchObject({ target_kind: "scene", target_id: scene.id, chapter_id: CH });
    expect(list[4]).toMatchObject({ target_kind: "entry", target_id: entry.id, chapter_id: null });
    expect(list[6]).toMatchObject({ action: "edit_chapter", target_kind: "chapter", target_id: CH, chapter_id: CH });
  });

  it("records new chapters, and nothing for refused edits", async () => {
    await call("edit_chapter", { chapter_id: CH, base_version: 1, edits: [{ old_text: "Mara", new_text: "Nell" }] });
    expect(await changes()).toEqual([]);
    await call("create_chapter", {
      novel_id: NOVEL, operation_id: "00000000-0000-4000-8000-000000000004",
      title: "The Storm", synopsis: "Rain.", text: "It rained hard.",
    });
    const [made] = await changes();
    expect(made).toMatchObject({ summary: "Added the chapter “The Storm”", detail: "Chapter 2, 3 words drafted, with a synopsis" });
  });

  it("keeps the edit when the log can't be written", async () => {
    db.raw.exec("DROP TABLE claude_changes");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call("edit_chapter", { chapter_id: CH, base_version: 4, edits: [{ old_text: "Mara", new_text: "Nell" }] });
    log.mockRestore();
    expect(r.isError).toBeFalsy();
    expect(draft()?.version).toBe(1);
  });

  it("drops changes older than 180 days", async () => {
    db.raw.prepare(
      "INSERT INTO claude_changes (id, project_id, created_at, action, target_kind, target_id, summary) VALUES ('old', ?, '2020-01-01T00:00:00.000Z', 'edit_chapter', 'chapter', ?, 'Old')",
    ).run(NOVEL, CH);
    await call("update_chapter_details", { chapter_id: CH, title: "Landfall" });
    expect((await changes()).map((c) => c.summary)).toEqual(["Changed the details of “Landfall”"]);
  });
});
