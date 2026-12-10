import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { createBackup } from "./backups";
import { sqliteD1, memoryR2 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const ID = "0f8b3c1e-6a2d-4c55-9e1a-1b2c3d4e5f60";
const OTHER_ID = "0f8b3c1e-6a2d-4c55-9e1a-1b2c3d4e5f61";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}');
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at)
      VALUES ('c', 'p', 'Chapter 1', 0, 3, 1, '${ts}', '${ts}');
  `);
});

function capture(projectId: string, input: Record<string, unknown>) {
  return worker.fetch(new Request(`https://lantern.test/api/projects/${projectId}/captures`, {
    method: "POST",
    body: JSON.stringify(input),
    headers: { "content-type": "application/json" },
  }), env);
}

const count = (table: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("quick capture", () => {
  it("makes a whole Story Guide note, exactly as typed, without touching chapters or writing counts", async () => {
    const text = "  Line one\n\n[[Mara]] *matters*  \n";
    const res = await capture("p", { captureId: ID, kind: "note", title: "  The [lantern]  ", text });
    expect(res.status).toBe(201);
    const { kind, id } = await res.json() as { kind: string; id: string };
    expect(kind).toBe("note");
    expect(db.raw.prepare("SELECT project_id, kind, name, aliases, body FROM bible_entries WHERE id = ?").get(id)).toEqual({
      project_id: "p", kind: "note", name: "The lantern", aliases: "[]", body: text,
    });
    expect(db.raw.prepare("SELECT updated_at FROM projects WHERE id = 'p'").get()).toEqual({ updated_at: ts });
    expect(db.raw.prepare("SELECT word_count, version FROM chapters WHERE id = 'c'").get()).toEqual({ word_count: 3, version: 1 });
    expect(count("daily_words") + count("writing_activity") + count("chapter_snapshots")).toBe(0);
    expect((env.BUCKET as unknown as ReturnType<typeof memoryR2>).objects.size).toBe(0);
    expect(db.raw.prepare("SELECT project_id, kind, object_id FROM captures WHERE id = ?").get(ID))
      .toEqual({ project_id: "p", kind: "note", object_id: id });
  });

  it("makes a planned, unassigned scene card at the end of the unassigned cards with its summary", async () => {
    db.raw.exec(`INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at)
      VALUES ('s0', 'p', NULL, 'Earlier', 0, '${ts}', '${ts}')`);
    const res = await capture("p", { captureId: ID, kind: "scene", title: " Storm at the pier ", text: "Mara finds the key." });
    expect(res.status).toBe(201);
    const { kind, id } = await res.json() as { kind: string; id: string };
    expect(kind).toBe("scene");
    expect(db.raw.prepare("SELECT chapter_id, title, summary, status, position, in_text FROM scenes WHERE id = ?").get(id)).toEqual({
      chapter_id: null, title: "Storm at the pier", summary: "Mara finds the key.", status: "planned", position: 1, in_text: 0,
    });
    // As making a card in Scenes does, it marks the novel as changed.
    expect((db.raw.prepare("SELECT updated_at FROM projects WHERE id = 'p'").get() as { updated_at: string }).updated_at).not.toBe(ts);
    expect(db.raw.prepare("SELECT word_count, version FROM chapters WHERE id = 'c'").get()).toEqual({ word_count: 3, version: 1 });
    const listing = await (await worker.fetch(new Request("https://lantern.test/api/projects/p/scenes"), env)).json() as { scenes: { id: string; chapter_id: string | null }[] };
    expect(listing.scenes.find((s) => s.id === id)).toMatchObject({ chapter_id: null });
  });

  it("refuses missing, deleted and archived novels", async () => {
    expect((await capture("nope", { captureId: ID, kind: "note", title: "Idea" })).status).toBe(404);
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'q'`);
    expect((await capture("q", { captureId: ID, kind: "note", title: "Idea" })).status).toBe(404);
    db.raw.exec(`UPDATE projects SET deleted_at = NULL, archived_at = '${ts}' WHERE id = 'q'`);
    const archived = await capture("q", { captureId: ID, kind: "scene", title: "Idea" });
    expect(archived.status).toBe(409);
    expect(await archived.json()).toMatchObject({ code: "project_archived" });
    expect(count("bible_entries") + count("scenes") + count("captures")).toBe(0);
  });

  it("rejects malformed and over-limit input instead of truncating it", async () => {
    const cases: [Record<string, unknown>, number][] = [
      [{ captureId: "not-a-uuid", kind: "note", title: "A" }, 400],
      [{ captureId: ID, kind: "character", title: "A" }, 400],
      [{ captureId: ID, kind: "note", title: 5 }, 400],
      [{ captureId: ID, kind: "note", title: "  [|]  " }, 400],
      [{ captureId: ID, kind: "note", title: "x".repeat(121) }, 400],
      [{ captureId: ID, kind: "note", title: "A", text: "x".repeat(200_001) }, 400],
      [{ captureId: ID, kind: "scene", title: "   " }, 400],
      [{ captureId: ID, kind: "scene", title: "x".repeat(201) }, 400],
      [{ captureId: ID, kind: "scene", title: "A", text: "x".repeat(2_001) }, 400],
    ];
    for (const [input, status] of cases) {
      const res = await capture("p", input);
      expect(res.status, JSON.stringify(input).slice(0, 80)).toBe(status);
    }
    const res = await capture("p", { captureId: ID, kind: "scene", title: "A", text: "x".repeat(2_001) });
    expect(await res.json()).toMatchObject({ code: "invalid", field: "text", error: "A scene summary can be up to 2,000 characters. Shorten the text." });
    expect(count("bible_entries") + count("scenes") + count("captures")).toBe(0);
    // At the limits exactly, it saves.
    expect((await capture("p", { captureId: ID, kind: "note", title: "x".repeat(120), text: "y".repeat(200_000) })).status).toBe(201);
    expect((await capture("p", { captureId: OTHER_ID, kind: "scene", title: "x".repeat(200), text: "y".repeat(2_000) })).status).toBe(201);
  });

  it("shows a Story Guide name or alias already in use as a conflict", async () => {
    db.raw.exec(`INSERT INTO bible_entries (id, project_id, kind, name, aliases, created_at, updated_at)
      VALUES ('e', 'p', 'character', 'Mara', '["The Wolf"]', '${ts}', '${ts}')`);
    for (const title of ["mara", "the wolf"]) {
      const res = await capture("p", { captureId: ID, kind: "note", title });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "name_taken", field: "title" });
    }
    // The same name in another novel is fine.
    expect((await capture("q", { captureId: ID, kind: "note", title: "Mara" })).status).toBe(201);
    expect(count("captures")).toBe(1);
  });

  it("returns the first result for a retry with the same id and payload, even after the object changes or goes", async () => {
    const input = { captureId: ID, kind: "note", title: "Idea", text: "Body" };
    const first = await (await capture("p", input)).json() as { id: string };
    const again = await capture("p", input);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ kind: "note", id: first.id });
    expect(count("bible_entries")).toBe(1);

    await worker.fetch(new Request(`https://lantern.test/api/bible/${first.id}`, {
      method: "PATCH", body: JSON.stringify({ name: "Renamed", body: "Edited" }), headers: { "content-type": "application/json" },
    }), env);
    expect(await (await capture("p", input)).json()).toEqual({ kind: "note", id: first.id });
    await worker.fetch(new Request(`https://lantern.test/api/bible/${first.id}`, { method: "DELETE" }), env);
    const afterDelete = await capture("p", input);
    expect(afterDelete.status).toBe(200);
    expect(await afterDelete.json()).toEqual({ kind: "note", id: first.id });
    expect(count("bible_entries")).toBe(1);
  });

  it("refuses the same id with different text, kind or novel", async () => {
    const input = { captureId: ID, kind: "scene", title: "Idea", text: "Body" };
    expect((await capture("p", input)).status).toBe(201);
    for (const [projectId, changed] of [
      ["p", { ...input, text: "Body " }],
      ["p", { ...input, title: " Idea" }],
      ["p", { ...input, kind: "note" }],
      ["q", input],
    ] as const) {
      const res = await capture(projectId, changed);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "capture_reused" });
    }
    expect(count("scenes")).toBe(1);
    expect(count("bible_entries")).toBe(0);
  });

  it("makes one object for simultaneous identical requests", async () => {
    const batch = db.batch.bind(db);
    let waiting: (() => void)[] = [];
    // Hold each batch until all three requests have checked for a receipt and reached it.
    db.batch = async (statements) => {
      await new Promise<void>((release) => {
        waiting.push(release);
        if (waiting.length === 3) for (const go of waiting) go();
      });
      return batch(statements);
    };
    for (const kind of ["note", "scene"]) {
      waiting = [];
      const captureId = kind === "note" ? ID : OTHER_ID;
      const input = { captureId, kind, title: `Same ${kind}`, text: "Body" };
      const responses = await Promise.all([capture("p", input), capture("p", input), capture("p", input)]);
      expect(responses.every((r) => r.ok)).toBe(true);
      const ids = new Set(await Promise.all(responses.map(async (r) => (await r.json() as { id: string }).id)));
      expect(ids.size).toBe(1);
    }
    db.batch = batch;
    expect(count("bible_entries")).toBe(1);
    expect(count("scenes")).toBe(1);
    expect(count("captures")).toBe(2);
  });

  it("returns the first result when a simultaneous identical note took the name while this one was checking", async () => {
    const prepare = db.prepare;
    const batch = db.batch.bind(db);
    let reachedNameCheck!: () => void;
    const secondChecking = new Promise<void>((resolve) => { reachedNameCheck = resolve; });
    let committed!: () => void;
    const firstCommitted = new Promise<void>((resolve) => { committed = resolve; });
    let nameChecks = 0;
    // The second request checks names only after the first has saved its note.
    db.prepare = ((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith("SELECT id, name, aliases FROM bible_entries")) return statement;
      return {
        bind: (...args: unknown[]) => {
          const bound = statement.bind(...args);
          const n = ++nameChecks;
          if (n === 2) reachedNameCheck();
          return { all: async () => { if (n === 2) await firstCommitted; return bound.all(); } };
        },
      };
    }) as typeof db.prepare;
    db.batch = async (statements) => {
      await secondChecking;
      const result = await batch(statements);
      committed();
      return result;
    };
    const input = { captureId: ID, kind: "note", title: "Idea", text: "Body" };
    const responses = await Promise.all([capture("p", input), capture("p", input)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = new Set(await Promise.all(responses.map(async (r) => (await r.json() as { id: string }).id)));
    expect(ids.size).toBe(1);
    expect(nameChecks).toBe(2);
    expect(count("bible_entries")).toBe(1);
  });

  it("leaves neither the object nor the receipt when the batch fails", async () => {
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      // Fail on the receipt, after the object's insert has run in the same transaction.
      db.raw.exec("CREATE TRIGGER fail_capture BEFORE INSERT ON captures BEGIN SELECT RAISE(ABORT, 'disk full'); END");
      try {
        return await batch(statements);
      } finally {
        db.raw.exec("DROP TRIGGER fail_capture");
      }
    };
    for (const kind of ["note", "scene"]) {
      const res = await capture("p", { captureId: ID, kind, title: "Idea", text: "Body" });
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ code: "not_saved" });
    }
    expect(count("bible_entries") + count("scenes") + count("captures")).toBe(0);
    expect(db.raw.prepare("SELECT updated_at FROM projects WHERE id = 'p'").get()).toEqual({ updated_at: ts });
    db.batch = batch;
    // The same capture can then be sent again and saves once.
    expect((await capture("p", { captureId: ID, kind: "note", title: "Idea", text: "Body" })).status).toBe(201);
    expect(count("bible_entries")).toBe(1);
  });

  it("keeps receipts in backups, and a restored receipt still answers retries", async () => {
    db.raw.exec("PRAGMA foreign_keys = ON");
    const input = { captureId: ID, kind: "note", title: "Idea", text: "Body" };
    const first = await (await capture("p", input)).json() as { id: string };
    const backups = memoryR2();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: memoryR2() as unknown as R2Bucket, BACKUPS: backups as unknown as R2Bucket });
    const sql = [...backups.objects.entries()].find(([key]) => key.endsWith("/database.sql"))![1];
    expect(sql).toContain('INSERT INTO "captures"');
    expect(sql.indexOf('INSERT INTO "projects"')).toBeLessThan(sql.indexOf('INSERT INTO "captures"'));
    expect(sql.indexOf('DELETE FROM "captures"')).toBeLessThan(sql.indexOf('DELETE FROM "projects"'));
    db.raw.exec("DELETE FROM captures");
    db.raw.exec(sql);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(await (await capture("p", input)).json()).toEqual({ kind: "note", id: first.id });
    expect(count("bible_entries")).toBe(1);
  });

  it("keeps a receipt through deleting and restoring its novel", async () => {
    const input = { captureId: ID, kind: "scene", title: "Idea", text: "Body" };
    const first = await (await capture("p", input)).json() as { id: string };
    await worker.fetch(new Request("https://lantern.test/api/projects/p", { method: "DELETE" }), env);
    // A retry still reports what the first request made, rather than claiming nothing was saved.
    expect(await (await capture("p", input)).json()).toEqual({ kind: "scene", id: first.id });
    expect((await capture("p", { ...input, captureId: OTHER_ID })).status).toBe(404);
    await worker.fetch(new Request("https://lantern.test/api/projects/p/restore", { method: "POST" }), env);
    expect(await (await capture("p", input)).json()).toEqual({ kind: "scene", id: first.id });
    expect(count("scenes")).toBe(1);
  });
});
