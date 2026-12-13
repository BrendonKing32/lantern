import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const migrations = readdirSync(join(process.cwd(), "migrations"))
  .filter((file) => file.endsWith(".sql"))
  .sort();

function applyThrough(db: DatabaseSync, count: number) {
  for (const file of migrations.slice(0, count)) {
    db.exec(readFileSync(join(process.cwd(), "migrations", file), "utf8"));
  }
}

describe("database migrations", () => {
  it("apply cleanly in order to a fresh SQLite database", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of migrations) db.exec(readFileSync(join(process.cwd(), "migrations", file), "utf8"));
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().length).toBeGreaterThan(10);
  });

  it("preserves initial project data while adding later schema", () => {
    const db = new DatabaseSync(":memory:");
    applyThrough(db, 4);
    db.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("p", "Preserved", "2026-01-01", "2026-01-01");
    for (const file of migrations.slice(4)) db.exec(readFileSync(join(process.cwd(), "migrations", file), "utf8"));
    expect(db.prepare("SELECT title FROM projects WHERE id = 'p'").get()).toEqual({ title: "Preserved" });
  });

  it("includes each migration as a numbered SQL file", () => {
    expect(migrations.length).toBeGreaterThanOrEqual(27);
    expect(migrations[0]).toBe("0001_init.sql");
  });
});
