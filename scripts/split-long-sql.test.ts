import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBackup } from "../worker/backups";
import { insertStatements } from "../worker/backupSql";
import { memoryR2, sqliteD1 } from "../worker/testing/d1";
import { run, splitLongStatements, statements } from "./split-long-sql.mjs";

const D1_LIMIT = 100_000;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const longest = (sql: string) => Math.max(...statements(sql).map(bytes));

/** Text that would break if a piece ended in the wrong place: quotes, semicolons, comments, 1 to 4 byte characters. */
const awkward = (length: number) => "It's 'late'; -- \"né\"\n漢字 🕯️ ''".repeat(Math.ceil(length / 30)).slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

/** One row as backups wrote it before long rows were split. */
const oldInsert = (table: string, row: Record<string, unknown>) =>
  `INSERT INTO "${table}" (${Object.keys(row).map((c) => `"${c}"`).join(", ")}) VALUES (${Object.values(row)
    .map((v) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`)).join(", ")});`;

function shelf() {
  const db = sqliteD1();
  db.raw.exec("PRAGMA foreign_keys = ON");
  db.raw.exec("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'It''s; one', '2026', '2026')");
  db.raw.exec("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'One', 0, '2026', '2026')");
  const entry = db.raw.prepare("INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES (?, 'p', 'note', ?, '[]', ?, '2026', '2026')");
  entry.run("long", "Mara's house", awkward(200_000));
  // The same length and nearly the same row, so a piece added to the wrong row would show.
  entry.run("twin", "Mara's house", awkward(199_000));
  entry.run("short", "Tom", "It's brief.");
  // Several long columns in one row, each under the limit alone.
  db.raw.prepare(`INSERT INTO publications (project_id, copyright, dedication, epigraph, acknowledgements, about_author)
    VALUES ('p', ?, ?, ?, ?, ?)`).run(...["a", "b", "c", "d", "e"].map((c) => c + awkward(19_000)));
  return db;
}
const contents = (db: ReturnType<typeof sqliteD1>) => ["projects", "chapters", "bible_entries", "publications"]
  .map((table) => db.raw.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

describe("records too long for one D1 statement", () => {
  it("are backed up in statements D1 accepts, and restore exactly", async () => {
    const db = shelf();
    const before = contents(db);
    const backups = memoryR2();
    await createBackup({ DB: db as unknown as D1Database, BUCKET: memoryR2() as unknown as R2Bucket, BACKUPS: backups as unknown as R2Bucket });
    const sql = [...backups.objects].find(([key]) => key.endsWith("/database.sql"))![1] as string;
    expect(longest(sql)).toBeLessThan(D1_LIMIT);

    db.raw.exec("UPDATE bible_entries SET body = 'changed'; DELETE FROM publications");
    db.raw.exec(sql);
    expect(contents(db)).toEqual(before);
    // The script has nothing to do for a backup made this way.
    expect(splitLongStatements(sql)).toEqual({ sql, split: 0 });
    db.raw.close();
  });

  it("are split the same way in an older backup, leaving the rest as it was", () => {
    const db = shelf();
    const before = contents(db);
    const rows = ["projects", "chapters", "bible_entries", "publications"]
      .flatMap((table) => db.raw.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ table, row: { ...row } })));
    const header = "-- Lantern D1 backup. Don't restore; review first.\nDELETE FROM \"publications\";\nDELETE FROM \"bible_entries\";\nDELETE FROM \"chapters\";\nDELETE FROM \"projects\";\n";
    const old = `${header}${rows.map(({ table, row }) => oldInsert(table, row)).join("\n")}\n`;
    expect(longest(old)).toBeGreaterThan(D1_LIMIT);

    const { sql, split } = splitLongStatements(old);
    expect(split).toBe(3);
    expect(longest(sql)).toBeLessThan(D1_LIMIT);
    expect(sql).toBe(`${header}${rows.flatMap(({ table, row }) => insertStatements(table, [row])).join("\n")}\n`);

    db.raw.exec("UPDATE bible_entries SET body = 'changed'; DELETE FROM publications");
    db.raw.exec(sql);
    expect(contents(db)).toEqual(before);
    db.raw.close();
  });

  it("count bytes, not characters", () => {
    const row = { id: "a", body: "漢".repeat(40_000), note: null, n: 1.5 }; // 40,000 characters, 120,000 bytes
    const made = insertStatements("t", [row]);
    expect(made.length).toBeGreaterThan(1);
    expect(Math.max(...made.map(bytes))).toBeLessThan(D1_LIMIT);
    expect(made[1]).toMatch(/WHERE "id" IS 'a' AND "note" IS NULL AND "n" IS 1\.5;$/);
  });
});

describe("split-long-sql", () => {
  it("writes a second file only when something is too long, and never changes the first", async () => {
    const dir = await mkdtemp(join(tmpdir(), "split-"));
    try {
      const file = join(dir, "database.sql");
      const lines: string[] = [];
      await writeFile(file, `${oldInsert("t", { id: "a", body: "short" })}\n`);
      expect(await run(file, (line: string) => lines.push(line))).toBe(file);
      expect(await readdir(dir)).toEqual(["database.sql"]);

      const long = `${oldInsert("t", { id: "a", body: awkward(150_000) })}\n`;
      await writeFile(file, long);
      const out = await run(file, (line: string) => lines.push(line));
      expect(out).toBe(join(dir, "database.split.sql"));
      expect(await readFile(file, "utf8")).toBe(long);
      expect(longest(await readFile(out, "utf8"))).toBeLessThan(D1_LIMIT);
      expect(lines[1]).toBe(`Split 1 long record. Import ${out} instead of ${file}.`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a file that's cut short or has a long statement it doesn't know", () => {
    expect(() => splitLongStatements("INSERT INTO \"t\" (\"a\") VALUES ('half")).toThrow("Download it again");
    expect(() => splitLongStatements(`UPDATE t SET a = '${"x".repeat(100_000)}';`)).toThrow("isn't one Lantern's backup writes");
  });
});
