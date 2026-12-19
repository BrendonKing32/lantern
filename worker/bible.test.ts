import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { holdNextRead, sqliteD1, memoryR2 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(ts, ts);
});

function request(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

describe("story bible routes", () => {
  it("creates, lists, edits, and soft-deletes entries", async () => {
    const created = await request("/api/projects/p/bible", "POST", {
      kind: "character", name: " Mara ", aliases: ["The Wolf", "mara"], body: "A quiet keeper.",
    });
    expect(created.status).toBe(201);
    const entry = await created.json() as { id: string };
    expect(await (await request("/api/projects/p/bible")).json()).toEqual([
      expect.objectContaining({ id: entry.id, name: "Mara", aliases: ["The Wolf"], body: "A quiet keeper." }),
    ]);

    const updated = await request(`/api/bible/${entry.id}`, "PATCH", { name: "Mara Vale", aliases: [], body: "Changed." });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ name: "Mara Vale", aliases: [], body: "Changed." });
    expect((await request(`/api/bible/${entry.id}`, "DELETE")).status).toBe(200);
    expect(await (await request("/api/projects/p/bible")).json()).toEqual([]);
  });

  it("rejects invalid names and alias collisions", async () => {
    expect((await request("/api/projects/p/bible", "POST", { name: "", aliases: [] })).status).toBe(400);
    expect((await request("/api/projects/p/bible", "POST", { name: "Mara", aliases: ["The Wolf"] })).status).toBe(201);
    expect((await request("/api/projects/p/bible", "POST", { name: "Other", aliases: ["the wolf"] })).status).toBe(409);
  });

  it("keeps a rename that lands while an older save of another field is in flight", async () => {
    const entry = await (await request("/api/projects/p/bible", "POST", { kind: "character", name: "New character" })).json() as { id: string };
    // The Other names save reads the entry, then waits while the rename lands.
    const held = holdNextRead(db, /FROM bible_entries\s+WHERE id = \?/);
    env = { ...env, DB: held.db } as unknown as Env;
    const aliases = request(`/api/bible/${entry.id}`, "PATCH", { aliases: ["The Keeper"] });
    await held.atRead;
    const renamed = await request(`/api/bible/${entry.id}`, "PATCH", { name: "Mara" });
    expect(renamed.status).toBe(200);
    held.release();
    const after = await aliases;
    expect(after.status).toBe(200);
    // The answer is the entry as stored, so the editor shows what the server holds.
    expect(await after.json()).toMatchObject({ name: "Mara", aliases: ["The Keeper"] });
    expect(await (await request("/api/projects/p/bible")).json()).toEqual([
      expect.objectContaining({ name: "Mara", aliases: ["The Keeper"] }),
    ]);
  });

  it("keeps notes and other names saved alongside a rename that drops a clashing alias", async () => {
    const entry = await (await request("/api/projects/p/bible", "POST", { name: "Mara", aliases: ["Mara Vell", "The Keeper"], body: "Notes." })).json() as { id: string };
    const res = await request(`/api/bible/${entry.id}`, "PATCH", { name: "mara vell" });
    expect(await res.json()).toMatchObject({ name: "mara vell", aliases: ["The Keeper"], body: "Notes." });
  });

  it("returns 404 for entries in deleted projects", async () => {
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'p'").run(ts);
    expect((await request("/api/projects/p/bible")).status).toBe(404);
  });
});
