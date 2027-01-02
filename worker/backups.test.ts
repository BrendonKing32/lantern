import { describe, expect, it, vi } from "vitest";
import { BackupUnreadableError, createBackup, EXCLUDED_TABLES, readBackup, restoreObjects, runScheduledBackup, TABLES } from "./backups";
import { backupStatus, restoreBackupFiles } from "./handlers/backups";
import { HttpError } from "./http";
import type { Env } from "./env";
import type { BackupStatus } from "../shared/types";
import { memoryR2, sqliteD1 } from "./testing/d1";

// R2 only accepts a stream whose length it knows, such as an object's body from any bucket.
const knownLength = new WeakSet<ReadableStream>();

function fakeBucket(initialKeys: string[] = []) {
  const contents = new Map<string, { value: unknown; version: string }>();
  let nextVersion = 1;
  const store = (key: string, value: unknown) => contents.set(key, { value, version: `v${nextVersion++}` });
  for (const key of initialKeys) store(key, "saved");
  const bucket = {
    contents,
    store,
    beforeGet: undefined as ((key: string) => void) | undefined,
    list: vi.fn(async ({ prefix = "" }: { prefix?: string }) => ({
      objects: [...contents]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, { version }]) => ({ key, version })),
      truncated: false,
      cursor: undefined,
    })),
    get: vi.fn(async (key: string) => {
      bucket.beforeGet?.(key);
      const object = contents.get(key);
      if (!object) return null;
      return {
        key,
        version: object.version,
        body: (() => {
          const body = new Response(String(object.value)).body!;
          knownLength.add(body);
          return body;
        })(),
        httpMetadata: { contentType: "text/markdown" },
        customMetadata: undefined,
      };
    }),
    put: vi.fn(async (key: string, value: unknown) => {
      if (value instanceof ReadableStream && !knownLength.has(value)) {
        throw new TypeError("Provided readable stream must have a known length");
      }
      const saved = value instanceof ReadableStream ? await new Response(value).text() : value;
      store(key, saved);
      return {};
    }),
    delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) contents.delete(key);
    }),
  };
  return bucket as unknown as R2Bucket & typeof bucket;
}

function fakeDatabase() {
  const tables: Record<string, Record<string, unknown>[]> = {
    projects: [{ id: "p1", title: "Writer's book" }],
    chapters: [{ id: "c1", project_id: "p1", version: 2 }],
    chapter_snapshots: [],
    claude_drafts: [{ chapter_id: "c1", project_id: "p1", version: 1, ops: "[]" }],
    milestones: [{ id: "m1", project_id: "p1", name: "First draft", complete: 1 }],
    milestone_chapters: [{ milestone_id: "m1", chapter_id: "c1", version: 2 }],
    daily_words: [],
    writing_activity: [],
    settings: [],
    bible_entries: [],
    ai_calls: [],
    book_checks: [],
    scenes: [{
      id: "s1",
      project_id: "p1",
      chapter_id: "c1",
      title: "The meeting",
      summary: "Mara learns the truth.",
      pov: "Mara",
      location: "The station",
      status: "planned",
      position: 0,
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    }],
    attachments: [{
      id: "attachment1",
      project_id: "p1",
      entry_id: "entry1",
      scene_id: null,
      name: "Map",
      caption: "Private map",
      content_type: "image/jpeg",
      bytes: 42,
      width: 640,
      height: 480,
      has_thumb: 1,
      position: 0,
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    }],
    project_shares: [{
      id: "share1",
      project_id: "p1",
      owner_email: "author@example.test",
      token_hash: "hashed-token",
      created_at: "2026-01-01",
      revoked_at: null,
    }],
    share_comments: [{
      id: "comment1",
      share_id: "share1",
      chapter_id: "c1",
      display_name: "Reader",
      body: "A private note",
      created_at: "2026-01-01",
    }],
  };
  const db = {
    tables,
    prepare: vi.fn((sql: string) => ({ sql })),
    batch: vi.fn(async (statements: { sql: string }[]) =>
      statements.map((statement) => ({
        results: structuredClone(tables[statement.sql.replace("SELECT * FROM ", "")] ?? []),
      })),
    ),
  };
  return db as unknown as D1Database & typeof db;
}

describe("backup table coverage", () => {
  // Every table the migrations leave behind, as D1 would hold it.
  function migratedTables(): string[] {
    const db = sqliteD1();
    const rows = db.raw.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name != 'd1_migrations'
       ORDER BY name`,
    ).all() as { name: string }[];
    db.raw.close();
    return rows.map((row) => row.name);
  }

  const backedUp = new Set<string>(TABLES);
  const excluded = new Set(Object.keys(EXCLUDED_TABLES));

  it("backs up or deliberately excludes every table", () => {
    const missing = migratedTables().filter((table) => !backedUp.has(table) && !excluded.has(table));
    expect(
      missing,
      `These tables are in neither TABLES nor EXCLUDED_TABLES in worker/backups.ts: ${missing.join(", ")}. ` +
        "Add each to TABLES (and a DELETE in exportDatabase) so the nightly backup keeps it, " +
        "or to EXCLUDED_TABLES with the reason it is safe to lose.",
    ).toEqual([]);
  });

  it("lists only tables that exist, each in one list", () => {
    const tables = new Set(migratedTables());
    const unknown = [...backedUp, ...excluded].filter((table) => !tables.has(table));
    expect(
      unknown,
      `worker/backups.ts lists tables no migration creates: ${unknown.join(", ")}. ` +
        "Remove them from TABLES or EXCLUDED_TABLES, or fix the name.",
    ).toEqual([]);
    const both = [...backedUp].filter((table) => excluded.has(table));
    expect(both, `Tables in both TABLES and EXCLUDED_TABLES: ${both.join(", ")}. Keep each in one.`).toEqual([]);
    for (const [table, reason] of Object.entries(EXCLUDED_TABLES)) {
      expect(reason.trim(), `EXCLUDED_TABLES.${table} needs a reason`).not.toBe("");
    }
  });

  it("clears every backed-up table before restoring it", async () => {
    const backups = fakeBucket();
    await createBackup({ DB: sqliteD1() as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))![1].value as string;
    const notCleared = TABLES.filter((table) => !sql.includes(`DELETE FROM "${table}";`));
    expect(
      notCleared,
      `exportDatabase in worker/backups.ts has no DELETE for: ${notCleared.join(", ")}. ` +
        "Add one, before the DELETE of any table it references.",
    ).toEqual([]);
  });
});

describe("scheduled backups", () => {
  it("restores milestone links and feedback with foreign keys enabled", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026', '2026');
      INSERT INTO chapter_checks (id, project_id, chapter_id, result, created_at) VALUES ('check', 'p', 'c', '{"findings":[]}', '2026');
      INSERT INTO revision_check_done (project_id, check_id, finding_index, done_at) VALUES ('p', 'check', 0, '2026');
      INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES ('e', 'p', 'place', 'Place', '2026', '2026');
      INSERT INTO attachments (id, project_id, entry_id, name, caption, content_type, bytes, width, height, has_thumb, position, created_at, updated_at)
        VALUES ('a', 'p', 'e', 'Map', 'Private map', 'image/jpeg', 42, 640, 480, 1, 0, '2026', '2026');
      INSERT INTO publications (project_id, dedication, author, cover_id, version)
        VALUES ('p', 'For you', 'A. Writer', 'a', 2);
      INSERT INTO milestones (id, project_id, name, created_at, complete) VALUES ('m', 'p', 'Draft', '2026', 1);
      INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, milestone_id) VALUES ('s', 'p', 'writer', 'hash', '2026', 'm');
      INSERT INTO share_comments (id, share_id, chapter_id, body, created_at) VALUES ('f', 's', 'c', 'Note', '2026');
      INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, created_at, updated_at, share_id, reader_name)
        VALUES ('r', 'p', 'c', 'Quote', '', '', 'Passage', 'reader', '2026', '2026', 's', 'Sam');
      INSERT INTO mcp_chapter_creations (project_id, operation_id, input_hash, chapter_id, status, result_json, lease_until, created_at, updated_at)
        VALUES ('p', 'op', 'hash', 'c', 'complete', '{}', '', '2026', '2026');
    `);
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const entry = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"));
    expect(entry).toBeDefined();
    db.raw.exec(entry![1].value as string);
    expect(db.raw.prepare("SELECT milestone_id FROM project_shares WHERE id = 's'").get()).toEqual({ milestone_id: "m" });
    expect(db.raw.prepare("SELECT body FROM share_comments WHERE id = 'f'").get()).toEqual({ body: "Note" });
    expect(db.raw.prepare("SELECT share_id, reader_name FROM margin_notes WHERE id = 'r'").get()).toEqual({ share_id: "s", reader_name: "Sam" });
    expect(db.raw.prepare("SELECT caption FROM attachments WHERE id = 'a'").get()).toEqual({ caption: "Private map" });
    expect(db.raw.prepare("SELECT dedication, author, cover_id, version FROM publications WHERE project_id = 'p'").get())
      .toEqual({ dedication: "For you", author: "A. Writer", cover_id: "a", version: 2 });
    expect(db.raw.prepare("SELECT result FROM chapter_checks WHERE id = 'check'").get()).toEqual({ result: '{"findings":[]}' });
    expect(db.raw.prepare("SELECT finding_index FROM revision_check_done WHERE check_id = 'check'").get()).toEqual({ finding_index: 0 });
    expect(db.raw.prepare("SELECT chapter_id FROM mcp_chapter_creations WHERE operation_id = 'op'").get()).toEqual({ chapter_id: "c" });
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("writes a restorable D1 export, copies manuscript objects, then marks the run complete", async () => {
    const manuscriptKey = "projects/p1/chapters/c1.md";
    const draftKey = "projects/p1/chapters/c1/claude-draft.md";
    const milestoneKey = "projects/p1/milestones/m1/c1.md";
    const attachmentKey = "projects/p1/attachments/attachment1";
    const manuscripts = fakeBucket([manuscriptKey, draftKey, milestoneKey, attachmentKey]);
    const expiredKey = "backups/2026-09-01T03-17-00-000Z/manifest.json";
    const backups = fakeBucket([expiredKey]);
    const env = {
      DB: fakeDatabase(),
      BUCKET: manuscripts,
      BACKUPS: backups,
    };

    await createBackup(env);

    const manifestKey = [...backups.contents.keys()].find((key) => key.endsWith("/manifest.json"));
    expect(manifestKey).toBeDefined();
    const backupRoot = manifestKey!.replace("manifest.json", "");
    expect(backups.contents.has(`${backupRoot}r2/${manuscriptKey}`)).toBe(true);
    expect(backups.contents.has(`${backupRoot}r2/${draftKey}`)).toBe(true);
    expect(backups.contents.has(`${backupRoot}r2/${milestoneKey}`)).toBe(true);
    expect(backups.contents.has(`${backupRoot}r2/${attachmentKey}`)).toBe(true);
    const sql = backups.contents.get(`${backupRoot}database.sql`)?.value as string;
    expect(sql).toContain("'Writer''s book'");
    expect(sql).toContain(`INSERT INTO "claude_drafts" ("chapter_id", "project_id", "version", "ops") VALUES ('c1', 'p1', 1, '[]');`);
    expect(sql).toContain(`INSERT INTO "milestones" ("id", "project_id", "name", "complete") VALUES ('m1', 'p1', 'First draft', 1);`);
    expect(sql).toContain(`INSERT INTO "milestone_chapters" ("milestone_id", "chapter_id", "version") VALUES ('m1', 'c1', 2);`);
    expect(sql).toContain(`INSERT INTO "scenes" ("id", "project_id", "chapter_id", "title", "summary", "pov", "location", "status", "position", "created_at", "updated_at") VALUES ('s1', 'p1', 'c1', 'The meeting', 'Mara learns the truth.', 'Mara', 'The station', 'planned', 0, '2026-01-01', '2026-01-01');`);
    expect(sql).toContain(`INSERT INTO "project_shares" ("id", "project_id", "owner_email", "token_hash", "created_at", "revoked_at") VALUES ('share1', 'p1', 'author@example.test', 'hashed-token', '2026-01-01', NULL);`);
    expect(sql).toContain(`INSERT INTO "share_comments" ("id", "share_id", "chapter_id", "display_name", "body", "created_at") VALUES ('comment1', 'share1', 'c1', 'Reader', 'A private note', '2026-01-01');`);
    expect(sql).toContain(`INSERT INTO "attachments" ("id", "project_id", "entry_id", "scene_id", "name", "caption", "content_type", "bytes", "width", "height", "has_thumb", "position", "created_at", "updated_at") VALUES ('attachment1', 'p1', 'entry1', NULL, 'Map', 'Private map', 'image/jpeg', 42, 640, 480, 1, 0, '2026-01-01', '2026-01-01');`);
    expect(sql.indexOf('DELETE FROM "attachments"')).toBeLessThan(sql.indexOf('DELETE FROM "scenes"'));
    expect(sql.indexOf('INSERT INTO "scenes"')).toBeLessThan(sql.indexOf('INSERT INTO "attachments"'));
    const manifest = JSON.parse(backups.contents.get(`${backupRoot}manifest.json`)?.value as string);
    expect(manifest.attachment_count).toBe(1);
    expect(sql.indexOf('INSERT INTO "project_shares"')).toBeLessThan(sql.indexOf('INSERT INTO "share_comments"'));
    expect(manifestsLast(backups.put.mock.calls.map(([key]) => String(key)))).toBe(true);
    expect(backups.contents.has(expiredKey)).toBe(false);
  });

  async function expectIncomplete(
    change: (env: { DB: ReturnType<typeof fakeDatabase>; BUCKET: ReturnType<typeof fakeBucket> }) => void,
    message: string,
  ) {
    const backups = fakeBucket();
    const env = {
      DB: fakeDatabase(),
      BUCKET: fakeBucket(["projects/p1/chapters/c1.md", "projects/p1/chapters/c1/history/h1.md"]),
      BACKUPS: backups,
    };
    let changed = false;
    env.BUCKET.beforeGet = () => {
      if (changed) return;
      changed = true;
      change(env);
    };

    await expect(createBackup(env)).rejects.toThrow(message);
    expect([...backups.contents.keys()].some((key) => key.endsWith("/manifest.json"))).toBe(false);
  }

  it("does not mark a backup complete if a chapter changes during the copy", async () => {
    await expectIncomplete(({ DB }) => {
      DB.tables.chapters[0].version = 3;
    }, "The database changed during backup");
  });

  it("restores series, book order and series Story Guide entries with foreign keys enabled", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'One', '2026', '2026'), ('p2', 'Two', '2026', '2026');
      UPDATE projects SET deleted_at = '2026' WHERE id = 'p2';
      INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '2026', '2026');
      INSERT INTO series_books (project_id, series_id, position, added_at) VALUES ('p1', 's', 1, '2026'), ('p2', 's', 0, '2026');
      INSERT INTO series_entries (id, series_id, kind, name, aliases, body, created_at, updated_at)
        VALUES ('e', 's', 'character', 'Mara', '["M"]', 'Shared notes', '2026', '2026');
    `);
    const original = {
      series: db.raw.prepare("SELECT * FROM series").all(),
      books: db.raw.prepare("SELECT * FROM series_books ORDER BY position").all(),
      entries: db.raw.prepare("SELECT * FROM series_entries").all(),
    };
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    db.raw.exec("DELETE FROM series_entries; DELETE FROM series_books; UPDATE series SET title = 'Changed'");
    db.raw.exec(sql);
    expect(db.raw.prepare("SELECT * FROM series").all()).toEqual(original.series);
    expect(db.raw.prepare("SELECT * FROM series_books ORDER BY position").all()).toEqual(original.books);
    expect(db.raw.prepare("SELECT * FROM series_entries").all()).toEqual(original.entries);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores when characters were born, and restores a backup made before that was kept", async () => {
    const exported = async (db: ReturnType<typeof sqliteD1>) => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const db = sqliteD1();
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '2026', '2026');
      INSERT INTO bible_entries (id, project_id, kind, name, born, created_at, updated_at) VALUES ('e', 'p', 'character', 'Mara', '14 June 1862', '2026', '2026');
      INSERT INTO series_entries (id, series_id, kind, name, born, created_at, updated_at) VALUES ('se', 's', 'character', 'Tom', '34 on Day 1', '2026', '2026');
    `);
    const born = () => ["bible_entries", "series_entries"].map((table) => (db.raw.prepare(`SELECT born FROM ${table}`).get() as { born: string }).born);
    const sql = await exported(db);
    db.raw.exec("UPDATE bible_entries SET born = 'changed'; UPDATE series_entries SET born = 'changed'");
    db.raw.exec(sql);
    expect(born()).toEqual(["14 June 1862", "34 on Day 1"]);

    // The same novel, backed up by a database without the column.
    const before = sqliteD1();
    before.raw.exec(sql);
    before.raw.exec("ALTER TABLE bible_entries DROP COLUMN born; ALTER TABLE series_entries DROP COLUMN born");
    const older = await exported(before);
    expect(older).not.toContain("born");
    db.raw.exec(older);
    expect(born()).toEqual(["", ""]);
    before.raw.close();
    db.raw.close();
  });

  it("restores the words a prose lens ignores, and restores a backup made before there were any", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'One', '2026', '2026');
      INSERT INTO prose_ignored (project_id, lens, word, created_at) VALUES ('p1', 'echoes', 'lamp', '2026');
    `);
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    const words = () => db.raw.prepare("SELECT lens, word FROM prose_ignored").all().map((r) => ({ ...r }));

    db.raw.exec("UPDATE prose_ignored SET word = 'glass'");
    db.raw.exec(sql);
    expect(words()).toEqual([{ lens: "echoes", word: "lamp" }]);

    const older = sql.split("\n").filter((line) => !line.includes("prose_ignored")).join("\n");
    expect(older).not.toBe(sql);
    db.raw.exec(older);
    expect(words()).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM projects").get()).toMatchObject({ n: 1 });
    db.raw.close();
  });

  it("restores the note for next time, and a backup made before there was one into a database that has it", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026'), ('q', 'Other', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026', '2026');
      INSERT INTO next_notes (project_id, chapter_id, body, updated_at) VALUES
        ('p', 'c', 'Mara''s "ferry";\nthen the storm', '2026'), ('q', NULL, 'Loose', '2026');
    `);
    const notes = () => db.raw.prepare("SELECT * FROM next_notes ORDER BY project_id").all();
    const exported = async () => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const original = notes();
    const sql = await exported();
    db.raw.exec("UPDATE next_notes SET body = 'changed', chapter_id = NULL");
    db.raw.exec(sql);
    expect(notes()).toEqual(original);

    // A backup from before the table neither clears nor names it, but clearing the novels clears their notes.
    db.raw.exec(sql.split("\n").filter((line) => !line.includes('"next_notes"')).join("\n").replace(/^.*then the storm.*$/m, ""));
    expect(notes()).toEqual([]);
    expect(db.raw.prepare("SELECT id FROM chapters").all()).toEqual([{ id: "c" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores a style sheet, and restores a backup made before there were any into a database that has one", async () => {
    const db = sqliteD1();
    db.raw.exec(`PRAGMA foreign_keys = ON;
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO style_sheets (project_id, rules, hidden, version, updated_at)
        VALUES ('p', 'It''s "grey".', '["e",{"id":"f","alias":"Fox"}]', 3, '2026');`);
    const before = db.raw.prepare("SELECT * FROM style_sheets").all();
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))![1].value as string;
    db.raw.exec("UPDATE style_sheets SET rules = 'changed'");
    db.raw.exec(sql);
    expect(db.raw.prepare("SELECT * FROM style_sheets").all()).toEqual(before);

    const older = sql.split("\n").filter((line) => !line.includes('"style_sheets"')).join("\n");
    db.raw.exec(older);
    expect(db.raw.prepare("SELECT title FROM projects").all()).toEqual([{ title: "Book" }]);
    expect(db.raw.prepare("SELECT * FROM style_sheets").all()).toEqual([]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores which spellings are kept, and restores a backup made before there were any", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'One', '2026', '2026');
      INSERT INTO spelling_choices (project_id, pair, keep, created_at) VALUES ('p1', 'gray' || char(10) || 'grey', 'grey', '2026');
      INSERT INTO spelling_choices (project_id, pair, keep, created_at) VALUES ('p1', 'cafe' || char(10) || 'café', NULL, '2026');
    `);
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    const kept = () => db.raw.prepare("SELECT pair, keep FROM spelling_choices ORDER BY pair").all().map((r) => ({ ...r }));

    db.raw.exec("UPDATE spelling_choices SET keep = 'gray' WHERE keep = 'grey'");
    db.raw.exec(sql);
    expect(kept()).toEqual([{ pair: "cafe\ncafé", keep: null }, { pair: "gray\ngrey", keep: "grey" }]);

    // An older backup has no line for the table, but the novel's own DELETE takes its choices with it.
    const older = sql.replace(/^(?:DELETE FROM|INSERT INTO) "spelling_choices"[^;]*;\n/gm, "");
    expect(older).not.toContain("spelling_choices");
    db.raw.exec(older);
    expect(kept()).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM projects").get()).toMatchObject({ n: 1 });
    db.raw.close();
  });

  it("restores My words, and leaves the list alone when the backup is older than it", async () => {
    const db = sqliteD1();
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'One', '2026', '2026');
      INSERT INTO lens_words (word, created_at) VALUES ('didn''t quite', '2026'), ('just', '2026');
    `);
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    const words = () => db.raw.prepare("SELECT word FROM lens_words ORDER BY word").all().map((r) => r.word);

    db.raw.exec("DELETE FROM lens_words; INSERT INTO lens_words VALUES ('somehow', '2026')");
    db.raw.exec(sql);
    expect(words()).toEqual(["didn't quite", "just"]);

    // It belongs to no novel, so nothing in an older backup touches it.
    const older = sql.split("\n").filter((line) => !line.includes("lens_words")).join("\n");
    expect(older).not.toBe(sql);
    db.raw.exec("DELETE FROM projects");
    db.raw.exec(older);
    expect(words()).toEqual(["didn't quite", "just"]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM projects").get()).toMatchObject({ n: 1 });
    db.raw.close();
  });

  it("restores cuts, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026', '2026');
      INSERT INTO cuts (id, project_id, chapter_id, chapter_title, body, word_count, note, put_back_at, created_at, updated_at) VALUES
        ('k1', 'p', 'c', 'Chapter', 'The writer''s "cut";\n\n  kept exactly. ', 5, 'Later', '2026', '2026', '2026'),
        ('k2', 'p', NULL, 'Gone', 'Loose.', 1, '', NULL, '2026', '2026');
    `);
    const cuts = () => db.raw.prepare("SELECT * FROM cuts ORDER BY id").all();
    const exported = async () => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const original = cuts();
    const sql = await exported();
    db.raw.exec("UPDATE cuts SET body = 'changed', chapter_id = NULL");
    db.raw.exec(sql);
    expect(cuts()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the table neither clears nor names it.
    db.raw.exec("DELETE FROM cuts");
    const older = (await exported()).split("\n").filter((line) => !line.includes('"cuts"')).join("\n");
    expect(older).not.toContain("cuts");
    db.raw.exec(sql);
    expect(cuts()).toHaveLength(2);
    db.raw.exec(older);
    expect(cuts()).toEqual([]);
    expect(db.raw.prepare("SELECT id FROM chapters").all()).toEqual([{ id: "c" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores threads and their cards, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO scenes (id, project_id, title, position, created_at, updated_at) VALUES
        ('s1', 'p', 'Ferry', 0, '2026', '2026'), ('s2', 'p', 'Storm', 1, '2026', '2026');
      INSERT INTO plot_threads (id, project_id, name, note, position, created_at, updated_at) VALUES
        ('t1', 'p', 'The "debt"', 'Tom''s;\n owed', 1, '2026', '2026'), ('t2', 'p', 'Mara and Tom', '', 0, '2026', '2026');
      INSERT INTO scene_threads (scene_id, thread_id, resolves) VALUES ('s1', 't1', 0), ('s2', 't1', 1), ('s2', 't2', 0);
    `);
    const rows = () => ["plot_threads", "scene_threads"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all());
    const exported = async () => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const original = rows();
    const sql = await exported();
    db.raw.exec("UPDATE plot_threads SET name = id; UPDATE scene_threads SET resolves = 1 - resolves; DELETE FROM scenes WHERE id = 's1'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the tables neither clears nor names them.
    db.raw.exec("DELETE FROM plot_threads");
    const older = (await exported()).split("\n").filter((line) => !/"(plot|scene)_threads"/.test(line)).join("\n");
    expect(older).not.toContain("_threads");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    db.raw.exec(older);
    expect(rows()).toEqual([[], []]);
    expect(db.raw.prepare("SELECT id FROM scenes ORDER BY id").all()).toEqual([{ id: "s1" }, { id: "s2" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores payoffs and their cards, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO scenes (id, project_id, title, position, created_at, updated_at) VALUES
        ('s1', 'p', 'Ferry', 0, '2026', '2026'), ('s2', 'p', 'Storm', 1, '2026', '2026');
      INSERT INTO payoffs (id, project_id, name, note, left_open, created_at, updated_at) VALUES
        ('k', 'p', 'The "key"', 'Tom''s; spare', 1, '2026', '2026'), ('l', 'p', 'The lie', '', 0, '2026', '2026');
      INSERT INTO scene_payoffs (scene_id, payoff_id, role) VALUES ('s1', 'k', 'plant'), ('s2', 'k', 'pay'), ('s2', 'l', 'remind');
    `);
    const rows = () => ["payoffs", "scene_payoffs"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all());
    const exported = async () => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const original = rows();
    const sql = await exported();
    db.raw.exec("UPDATE payoffs SET name = id, left_open = 0; UPDATE scene_payoffs SET role = 'remind'; DELETE FROM scenes WHERE id = 's1'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the tables neither clears nor names them.
    const older = sql.split("\n").filter((line) => !/"(scene_)?payoffs"/.test(line)).join("\n");
    expect(older).not.toContain("payoffs");
    db.raw.exec(older);
    expect(rows()).toEqual([[], []]);
    expect(db.raw.prepare("SELECT id FROM scenes ORDER BY id").all()).toEqual([{ id: "s1" }, { id: "s2" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores revision rounds and their ticks, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c1', 'p', 'One', 0, '2026', '2026'), ('c2', 'p', 'Two', 1, '2026', '2026');
      INSERT INTO milestones (id, project_id, name, created_at, complete) VALUES ('m', 'p', 'Dialogue', '2026', 1);
      INSERT INTO revision_rounds (id, project_id, name, note, cut_percent, milestone_id, start_words, end_words, started_at, finished_at) VALUES
        ('r1', 'p', 'Dialogue', 'Tom''s; "voice"', NULL, 'm', 100, 90, '2026-01', '2026-02'), ('r2', 'p', 'Cut', '', 10, NULL, 90, NULL, '2026-03', NULL);
      INSERT INTO revision_round_chapters (round_id, chapter_id, done_at) VALUES ('r1', 'c1', '2026'), ('r1', 'c2', '2026'), ('r2', 'c1', '2026');
    `);
    const rows = () => ["revision_rounds", "revision_round_chapters"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all());
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    const original = rows();
    db.raw.exec("UPDATE revision_rounds SET name = id; DELETE FROM milestones; DELETE FROM chapters WHERE id = 'c1'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the tables neither clears nor names them.
    const older = sql.split("\n").filter((line) => !/"revision_round(s|_chapters)"/.test(line)).join("\n");
    expect(older).not.toContain("revision_round");
    db.raw.exec(older);
    expect(rows()).toEqual([[], []]);
    expect(db.raw.prepare("SELECT id FROM milestones").all()).toEqual([{ id: "m" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores relationships to both kinds of entry, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES
        ('m', 'p', 'character', 'Mara', '2026', '2026'), ('t', 'p', 'character', 'Tom', '2026', '2026');
      INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '2026', '2026');
      INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES ('sea', 's', 'place', 'The Sea', '2026', '2026');
      INSERT INTO entry_relationships (id, project_id, from_id, to_entry_id, to_series_entry_id, label, back_label, created_at, updated_at) VALUES
        ('r1', 'p', 'm', 't', NULL, 'Tom''s "sister";', 'brother of', '2026', '2026'), ('r2', 'p', 'm', NULL, 'sea', 'afraid of', '', '2026', '2026');
    `);
    const rows = () => db.raw.prepare("SELECT * FROM entry_relationships ORDER BY id").all();
    const exported = async () => {
      const backups = fakeBucket();
      await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
      return [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    };
    const original = rows();
    const sql = await exported();
    db.raw.exec("UPDATE entry_relationships SET label = 'changed'; DELETE FROM series_entries");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the table doesn't name it: clearing the entries clears it.
    const older = sql.split("\n").filter((line) => !line.includes('"entry_relationships"')).join("\n");
    expect(older).not.toBe(sql);
    db.raw.exec(older);
    expect(rows()).toEqual([]);
    expect(db.raw.prepare("SELECT id FROM bible_entries ORDER BY id").all()).toEqual([{ id: "m" }, { id: "t" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores the chapters a relationship holds in, and a backup from before there were any", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, deleted_at) VALUES
        ('c1', 'p', 'One', 0, '2026', '2026', NULL), ('c2', 'p', 'Two', 1, '2026', '2026', '2026');
      INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES
        ('m', 'p', 'character', 'Mara', '2026', '2026'), ('t', 'p', 'character', 'Tom', '2026', '2026');
      INSERT INTO entry_relationships (id, project_id, from_id, to_entry_id, label, from_chapter_id, until_chapter_id, created_at, updated_at)
        VALUES ('r', 'p', 'm', 't', 'married to', 'c1', 'c2', '2026', '2026');
    `);
    const rows = () => db.raw.prepare("SELECT * FROM entry_relationships").all();
    const original = rows();
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    db.raw.exec("UPDATE entry_relationships SET from_chapter_id = NULL, until_chapter_id = 'c1'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // An older backup's rows don't name the columns, so they always hold.
    const line = sql.split("\n").find((l) => l.startsWith('INSERT INTO "entry_relationships"'))!;
    const older = sql.replace(line, `INSERT INTO "entry_relationships" ("id", "project_id", "from_id", "to_entry_id", "label", "created_at", "updated_at")
      VALUES ('r', 'p', 'm', 't', 'married to', '2026', '2026');`);
    expect(older).not.toBe(sql);
    db.raw.exec(older);
    expect(rows()).toEqual([{ ...original[0], from_chapter_id: null, until_chapter_id: null }]);
    db.raw.close();
  });

  it("restores a series' relationships, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '2026', '2026');
      INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES
        ('sea', 's', 'place', 'The Sea', '2026', '2026'), ('crown', 's', 'thing', 'The Crown', '2026', '2026');
      INSERT INTO series_entry_relationships (id, series_id, from_id, to_id, label, back_label, created_at, updated_at)
        VALUES ('r', 's', 'crown', 'sea', 'the Sea''s "own";', 'home of', '2026', '2026');
    `);
    const rows = () => db.raw.prepare("SELECT * FROM series_entry_relationships").all();
    const original = rows();
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    db.raw.exec("DELETE FROM series_entries");
    expect(rows()).toEqual([]);
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    db.raw.exec("UPDATE series_entry_relationships SET label = 'changed'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the table doesn't name it: clearing the entries clears it.
    const older = sql.split("\n").filter((line) => !line.includes('"series_entry_relationships"')).join("\n");
    expect(older).not.toBe(sql);
    db.raw.exec(older);
    expect(rows()).toEqual([]);
    expect(db.raw.prepare("SELECT id FROM series_entries ORDER BY id").all()).toEqual([{ id: "crown" }, { id: "sea" }]);
    db.raw.close();
  });

  it("restores readers' questions and answers, and restores a backup made before there were any into a database that has some", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026', '2026');
      INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', 'hash', '2026');
      INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at) VALUES
        ('q1', 's', 'c', 'Tom''s "alibi";', 0, '2026'), ('q2', 's', NULL, 'The end?', 1, '2026');
      INSERT INTO share_answers (question_id, answer_key, display_name, body, resolved_at, created_at, updated_at) VALUES
        ('q1', 'k1', 'Sam', 'No', '2026', '2026', '2026'), ('q1', 'k2', '', 'Yes', NULL, '2026', '2026');
      INSERT INTO share_answer_writes (id, share_id, created_at) VALUES ('w', 's', '2026');
    `);
    const tables = ["share_questions", "share_answers", "share_answer_writes"];
    const rows = () => tables.map((table) => db.raw.prepare(`SELECT * FROM ${table}`).all());
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    const original = rows();
    db.raw.exec("DELETE FROM share_answers; UPDATE share_questions SET body = 'changed'");
    db.raw.exec(sql);
    expect(rows()).toEqual(original);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // A backup from before the tables doesn't name them: clearing the links clears them.
    const older = sql.split("\n").filter((line) => !/"share_(questions|answers|answer_writes)"/.test(line)).join("\n");
    db.raw.exec(older);
    expect(rows()).toEqual([[], [], []]);
    expect(db.raw.prepare("SELECT id FROM project_shares").all()).toEqual([{ id: "s" }]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
  });

  it("restores open and resolved margin notes with foreign keys enabled", async () => {
    const db = sqliteD1();
    db.raw.exec("PRAGMA foreign_keys = ON");
    const ts = "2026-01-01T00:00:00.000Z";
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("p", "Book", ts, ts);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("c", "p", "Chapter", 0, ts, ts);
    const insert = db.raw.prepare(
      `INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, resolved_at, created_at, updated_at)
       VALUES (?, 'p', 'c', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run("open", "Writer's quote", "before ", " after", "Private 'note'", "writer", null, ts, ts);
    insert.run("resolved", "Passage", "", "", "Claude's note", "claude", ts, ts, ts);
    const original = db.raw.prepare("SELECT * FROM margin_notes ORDER BY id").all();
    const backups = fakeBucket();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups });
    const sql = [...backups.contents.entries()].find(([key]) => key.endsWith("/database.sql"))?.[1].value as string;
    expect(sql).toContain('INSERT INTO "margin_notes"');
    db.raw.prepare("UPDATE margin_notes SET body = 'changed'").run();
    insert.run("extra", "Other", "", "", "New", "writer", null, ts, ts);
    db.raw.exec(sql);
    expect(db.raw.prepare("SELECT * FROM margin_notes ORDER BY id").all()).toEqual(original);
  });

  it("does not mark a backup complete if any other database record changes during the copy", async () => {
    await expectIncomplete(({ DB }) => {
      DB.tables.share_comments.push({
        id: "comment2",
        share_id: "share1",
        chapter_id: "c1",
        display_name: "Reader",
        body: "Another note",
        created_at: "2026-01-02",
      });
    }, "The database changed during backup");
  });

  it("does not mark a backup complete if an R2 object is added during the copy", async () => {
    await expectIncomplete(({ BUCKET }) => {
      BUCKET.store("projects/p1/chapters/c1/history/h2.md", "new history");
    }, "Manuscript storage changed during backup");
  });

  it("does not mark a backup complete if an R2 object is replaced during the copy", async () => {
    await expectIncomplete(({ BUCKET }) => {
      BUCKET.store("projects/p1/chapters/c1.md", "edited before it was copied");
    }, "Manuscript object projects/p1/chapters/c1.md changed during backup");
  });

  it("does not mark a backup complete if an already copied R2 object changes", async () => {
    const backups = fakeBucket();
    const env = {
      DB: fakeDatabase(),
      BUCKET: fakeBucket(["projects/p1/chapters/c1.md", "projects/p1/chapters/c1/history/h1.md"]),
      BACKUPS: backups,
    };
    env.BUCKET.beforeGet = (key) => {
      if (key === "projects/p1/chapters/c1/history/h1.md") env.BUCKET.store("projects/p1/chapters/c1.md", "edited");
    };

    await expect(createBackup(env)).rejects.toThrow("Manuscript storage changed during backup");
    expect([...backups.contents.keys()].some((key) => key.endsWith("/manifest.json"))).toBe(false);
  });

  it("does not mark a backup complete if an R2 object is deleted during the copy", async () => {
    await expectIncomplete(({ BUCKET }) => {
      BUCKET.contents.delete("projects/p1/chapters/c1/history/h1.md");
    }, "changed during backup");
  });
});

describe("backup run record", () => {
  const night = (day: string) => new Date(`${day}T03:17:00.000Z`);

  async function status(db: ReturnType<typeof sqliteD1>): Promise<BackupStatus> {
    const res = await backupStatus(new Request("http://x/api/backups/status"), { DB: db } as unknown as Env);
    return res.json();
  }

  function seed(db: ReturnType<typeof sqliteD1>) {
    db.raw.exec(`
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026-11-01T00:00:00.000Z', '2026');
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026', '2026');
    `);
  }

  it("records a complete run with what it copied", async () => {
    const db = sqliteD1();
    seed(db);
    const env = { DB: db as unknown as D1Database, BUCKET: fakeBucket(["projects/p/chapters/c.md"]), BACKUPS: fakeBucket() };

    await runScheduledBackup(env, night("2026-12-04"));

    expect(await status(db)).toEqual({
      last_run: {
        id: "2026-12-04T03-17-00-000Z",
        started_at: "2026-12-04T03:17:00.000Z",
        finished_at: expect.any(String),
        complete: true,
        reason: null,
        object_count: 1,
        chapter_count: 1,
      },
      last_complete: expect.objectContaining({ id: "2026-12-04T03-17-00-000Z" }),
      first_project_at: "2026-11-01T00:00:00.000Z",
      offsite: null,
    });
  });

  it("records a run stopped by a change, and still reports the failure", async () => {
    const db = sqliteD1();
    seed(db);
    const bucket = fakeBucket(["projects/p/chapters/c.md"]);
    const env = { DB: db as unknown as D1Database, BUCKET: bucket, BACKUPS: fakeBucket() };
    await runScheduledBackup(env, night("2026-12-04"));
    bucket.beforeGet = (key) => bucket.store(key, "written during the backup");

    await expect(runScheduledBackup(env, night("2026-12-05"))).rejects.toThrow("changed during backup");

    const result = await status(db);
    expect(result.last_run).toMatchObject({ id: "2026-12-05T03-17-00-000Z", complete: false, reason: "changed", object_count: null });
    expect(result.last_complete).toMatchObject({ id: "2026-12-04T03-17-00-000Z" });
  });

  it("records any other failure as failed", async () => {
    const db = sqliteD1();
    const backups = fakeBucket();
    backups.put.mockRejectedValue(new Error("bucket unavailable"));
    const env = { DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups };

    await expect(runScheduledBackup(env, night("2026-12-04"))).rejects.toThrow("bucket unavailable");

    expect((await status(db)).last_run).toMatchObject({ complete: false, reason: "failed" });
    expect((await status(db)).last_complete).toBeNull();
  });

  it("keeps the record out of the backup itself", async () => {
    const db = sqliteD1();
    const backups = fakeBucket();
    const env = { DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups };
    await runScheduledBackup(env, night("2026-12-04"));
    await runScheduledBackup(env, night("2026-12-05"));

    const sql = [...backups.contents].find(([key]) => key.startsWith("backups/2026-12-05") && key.endsWith("/database.sql"))?.[1].value;
    expect(sql).not.toContain("backup_runs");
  });

  it("keeps a month of runs and always the latest complete one", async () => {
    const db = sqliteD1();
    const backups = fakeBucket();
    await runScheduledBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups }, night("2026-10-01"));
    backups.put.mockRejectedValue(new Error("bucket unavailable"));
    for (const day of ["2026-10-02", "2026-11-20", "2026-12-04"]) {
      await runScheduledBackup({ DB: db as unknown as D1Database, BUCKET: fakeBucket(), BACKUPS: backups }, night(day)).catch(() => {});
    }

    const ids = db.raw.prepare("SELECT id FROM backup_runs ORDER BY started_at").all().map((row) => row.id);
    expect(ids).toEqual(["2026-10-01T03-17-00-000Z", "2026-11-20T03-17-00-000Z", "2026-12-04T03-17-00-000Z"]);
  });
});

describe("restoring a backup's files", () => {
  const BACKUP = "2026-12-01T03-17-00-000Z";
  const KEYS = Array.from({ length: 15 }, (_, i) => `projects/p1/chapters/c${String(i).padStart(2, "0")}.md`);

  /** A backup of KEYS, and a live bucket holding later text for each, with every put slowed. */
  async function restorable() {
    const backups = memoryR2();
    const bucket = memoryR2();
    const prefix = `backups/${BACKUP}/`;
    await backups.put(`${prefix}manifest.json`, JSON.stringify({ created_at: "2026-12-01T03:17:00.000Z", chapter_count: KEYS.length, r2_object_count: KEYS.length }));
    await backups.put(`${prefix}r2-objects.json`, JSON.stringify(KEYS));
    for (const key of KEYS) {
      await backups.put(`${prefix}r2/${key}`, `Backed up ${key}`, { customMetadata: { version: "3" }, httpMetadata: { contentType: "text/markdown" } });
      await bucket.put(key, `Live ${key}`);
    }
    let copying = 0;
    let mostAtOnce = 0;
    const put = bucket.put.bind(bucket);
    bucket.put = async (...args: Parameters<typeof put>) => {
      mostAtOnce = Math.max(mostAtOnce, ++copying);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return await put(...args);
      } finally {
        copying--;
      }
    };
    const env = { DB: sqliteD1() as unknown as D1Database, BUCKET: bucket, BACKUPS: backups } as unknown as Env;
    return { env, bucket, backups, prefix, mostAtOnce: () => mostAtOnce };
  }

  it("restores every object across several batches, overlapping copies within each", async () => {
    const { env, bucket, mostAtOnce } = await restorable();
    const backup = (await readBackup(env.BACKUPS, BACKUP))!;
    const counts: number[] = [];
    for (let offset = 0; offset < KEYS.length; offset += 7) counts.push(await restoreObjects(env, backup, offset, 7));

    expect(counts).toEqual([7, 7, 1]);
    for (const key of KEYS) {
      expect(bucket.objects.get(key)).toBe(`Backed up ${key}`);
      expect((await bucket.head(key))?.customMetadata).toEqual({ version: "3" });
      expect((await bucket.head(key))?.httpMetadata).toEqual({ contentType: "text/markdown" });
    }
    expect(mostAtOnce()).toBeGreaterThan(1);
    expect(mostAtOnce()).toBeLessThanOrEqual(6);
  });

  it("stops at a missing object before writing anything in its batch, and says so", async () => {
    const { env, bucket, backups, prefix } = await restorable();
    await backups.delete(`${prefix}r2/${KEYS[10]}`);
    await backups.delete(`${prefix}r2/${KEYS[12]}`);
    const call = (offset: number) => restoreBackupFiles(
      new Request("https://lantern.test", { method: "POST", body: JSON.stringify({ confirm: BACKUP, offset, limit: 7 }) }),
      env,
      { id: BACKUP },
    );

    expect(await (await call(0)).json()).toEqual({ restored: 7, total: KEYS.length, next: 7 });
    const failure = await call(7).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ status: 422 });
    expect((failure as Error).message).toBe(`Backup ${BACKUP} is missing ${KEYS[10]}. Nothing after it was restored; choose another backup.`);

    for (const key of KEYS.slice(0, 7)) expect(bucket.objects.get(key)).toBe(`Backed up ${key}`);
    for (const key of KEYS.slice(7)) expect(bucket.objects.get(key)).toBe(`Live ${key}`);
  });

  it("fails the batch when a copy fails partway", async () => {
    const { env, bucket } = await restorable();
    const backup = (await readBackup(env.BACKUPS, BACKUP))!;
    bucket.failPuts = new RegExp(`^${KEYS[9]}$`);

    await expect(restoreObjects(env, backup, 7, 7)).rejects.toThrow(`R2 put failed for ${KEYS[9]}`);
    await expect(restoreObjects(env, backup, 7, 7)).rejects.not.toBeInstanceOf(BackupUnreadableError);
    expect(bucket.objects.get(KEYS[9])).toBe(`Live ${KEYS[9]}`);
  });
});

function manifestsLast(keys: string[]): boolean {
  return keys.at(-1)?.endsWith("/manifest.json") ?? false;
}
