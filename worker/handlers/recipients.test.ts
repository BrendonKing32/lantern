import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "../index";
import { createBackup } from "../backups";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES
    ('p', 'Book', '${ts}', '${ts}'), ('q', 'Second book', '${ts}', '${ts}'), ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';`);
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const add = async (projectId: string, fields: Record<string, unknown>) => {
  const res = await request("POST", `/api/projects/${projectId}/recipients`, fields);
  expect(res.status).toBe(201);
  return await res.json() as Record<string, unknown> & { id: string };
};
const list = async (projectId: string) => await (await request("GET", `/api/projects/${projectId}/recipients`)).json() as { id: string; name: string; position: number }[];

describe("where to submit", () => {
  it("creates at the end with each kind's usual reply time", async () => {
    const agent = await add("p", { name: "Ada Agent", organisation: "Lit Co" });
    expect(agent).toMatchObject({
      kind: "agent", name: "Ada Agent", organisation: "Lit Co", response_days: 56, wants_query: true,
      wants_synopsis: false, sample_unit: "", sample_amount: null, closed: false, position: 0,
    });
    expect((await add("p", { name: "Big House", kind: "publisher" })).response_days).toBe(90);
    expect((await add("p", { name: "The Quarterly", kind: "magazine" })).response_days).toBe(90);
    expect((await add("p", { name: "Prize", kind: "competition" })).response_days).toBeNull();
    expect((await add("p", { name: "Friend", kind: "other", response_days: 10 }))).toMatchObject({ response_days: 10, position: 4 });
    expect((await add("p", { name: "Unknown agent", response_days: null })).response_days).toBeNull();
  });

  it("checks the limits", async () => {
    const bad = async (fields: Record<string, unknown>, status = 400) =>
      expect((await request("POST", "/api/projects/p/recipients", fields)).status).toBe(status);
    await bad({ name: "" });
    await bad({ name: "x".repeat(201) });
    await bad({ name: "A", organisation: "x".repeat(301) });
    await bad({ name: "A", submit_at: "x".repeat(301) });
    await bad({ name: "A", notes: "x".repeat(20_001) });
    await bad({ name: "A", sample_unit: "chapters", sample_amount: 0 });
    await bad({ name: "A", sample_unit: "chapters" });
    await bad({ name: "A", sample_unit: "pages", sample_amount: 1_000_001 });
    await bad({ name: "A", response_days: 731 });
    await bad({ name: "A", response_days: 1.5 });
    await bad({ name: "A", kind: "editor" });
    await bad({ name: "A", closed: "yes" });
    await bad({ name: "A" }, 201);
    expect((await request("POST", "/api/projects/gone/recipients", { name: "A" })).status).toBe(404);
    // No sample means no amount, whatever was sent.
    expect(await add("p", { name: "B", sample_unit: "", sample_amount: 3 })).toMatchObject({ sample_amount: null });
  });

  it("updates any field, clearing the sample amount with the sample", async () => {
    const r = await add("p", { name: "Ada", sample_unit: "chapters", sample_amount: 3 });
    const res = await request("PATCH", `/api/recipients/${r.id}`, { closed: true, notes: "Likes ghosts", sample_unit: "" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ closed: true, notes: "Likes ghosts", sample_unit: "", sample_amount: null });
    expect(db.raw.prepare("SELECT closed, sample_amount, notes FROM recipients WHERE id = ?").get(r.id))
      .toEqual({ closed: 1, sample_amount: null, notes: "Likes ghosts" });
    expect((await request("PATCH", `/api/recipients/${r.id}`, { sample_unit: "words" })).status).toBe(400);
    expect((await request("PATCH", `/api/recipients/${r.id}`, { name: " " })).status).toBe(400);
  });

  it("keeps the sample amount when only the unit changes", async () => {
    const r = await add("p", { name: "Ada", sample_unit: "chapters", sample_amount: 3 });
    const res = await request("PATCH", `/api/recipients/${r.id}`, { sample_unit: "pages" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sample_unit: "pages", sample_amount: 3 });
    expect(db.raw.prepare("SELECT sample_unit, sample_amount FROM recipients WHERE id = ?").get(r.id))
      .toEqual({ sample_unit: "pages", sample_amount: 3 });
  });

  it("refuses a missing recipient", async () => {
    expect((await request("PATCH", "/api/recipients/missing", { name: "X" })).status).toBe(404);
  });

  it("reorders only with exactly the novel's list", async () => {
    const [a, b, c] = [await add("p", { name: "A" }), await add("p", { name: "B" }), await add("p", { name: "C" })];
    const other = await add("q", { name: "Other" });
    expect((await request("PUT", "/api/projects/p/recipients/order", { ids: [c.id, a.id, b.id] })).status).toBe(200);
    expect((await list("p")).map((r) => r.name)).toEqual(["C", "A", "B"]);
    for (const ids of [[a.id, b.id], [a.id, b.id, c.id, c.id], [a.id, b.id, other.id], [a.id, b.id, c.id, other.id]]) {
      expect((await request("PUT", "/api/projects/p/recipients/order", { ids })).status).toBe(409);
    }
    expect((await request("PUT", "/api/projects/p/recipients/order", { ids: "nope" })).status).toBe(400);
  });

  it("soft-deletes, and hides a trashed novel's list", async () => {
    const r = await add("p", { name: "A" });
    expect((await request("DELETE", `/api/recipients/${r.id}`)).status).toBe(200);
    expect(await list("p")).toEqual([]);
    expect(db.raw.prepare("SELECT deleted_at IS NOT NULL AS gone FROM recipients WHERE id = ?").get(r.id)).toEqual({ gone: 1 });
    expect((await request("DELETE", `/api/recipients/${r.id}`)).status).toBe(404);
    const kept = await add("q", { name: "Kept" });
    db.raw.exec("UPDATE projects SET deleted_at = '2026-02-01' WHERE id = 'q'");
    expect((await request("GET", "/api/projects/q/recipients")).status).toBe(404);
    expect((await request("PATCH", `/api/recipients/${kept.id}`, { name: "X" })).status).toBe(404);
  });

  it("copies from another novel as independent recipients at the end", async () => {
    await add("p", { name: "Already here" });
    const a = await add("q", { name: "Ada", sample_unit: "chapters", sample_amount: 3, notes: "Kind" });
    const b = await add("q", { name: "Bea" });
    await add("q", { name: "Not chosen" });
    const res = await request("POST", "/api/projects/p/recipients/copy", { from_project_id: "q", ids: [b.id, a.id] });
    expect(res.status).toBe(201);
    const copies = await res.json() as { id: string; project_id: string; name: string; position: number }[];
    expect(copies.map((r) => [r.name, r.project_id, r.position])).toEqual([["Bea", "p", 1], ["Ada", "p", 2]]);
    expect(copies.every((r) => r.id !== a.id && r.id !== b.id)).toBe(true);
    expect(copies[1]).toMatchObject({ sample_unit: "chapters", sample_amount: 3, notes: "Kind" });
    // Changing a copy leaves the original alone.
    await request("PATCH", `/api/recipients/${copies[1].id}`, { name: "Ada (copy)" });
    expect((await list("q")).map((r) => r.name)).toContain("Ada");
  });

  it("refuses copies from or to a trashed novel, and of recipients that aren't there", async () => {
    const a = await add("q", { name: "Ada" });
    db.raw.prepare(`INSERT INTO recipients (id, project_id, kind, name, position, created_at, updated_at)
      VALUES ('trashed-r', 'gone', 'agent', 'Gone', 0, ?, ?)`).run(ts, ts);
    expect((await request("POST", "/api/projects/p/recipients/copy", { from_project_id: "gone", ids: ["trashed-r"] })).status).toBe(404);
    expect((await request("POST", "/api/projects/gone/recipients/copy", { from_project_id: "q", ids: [a.id] })).status).toBe(404);
    expect((await request("POST", "/api/projects/p/recipients/copy", { from_project_id: "q", ids: ["missing"] })).status).toBe(404);
    await request("DELETE", `/api/recipients/${a.id}`);
    expect((await request("POST", "/api/projects/p/recipients/copy", { from_project_id: "q", ids: [a.id] })).status).toBe(404);
    expect((await request("POST", "/api/projects/p/recipients/copy", { from_project_id: "q", ids: [] })).status).toBe(400);
    expect(await list("p")).toEqual([]);
  });

  it("is in the backup", async () => {
    await add("p", { name: "Ada" });
    const backups = memoryR2();
    await createBackup({ DB: env.DB, BUCKET: env.BUCKET, BACKUPS: backups as unknown as R2Bucket });
    const sql = [...backups.objects].find(([key]) => key.endsWith("/database.sql"))?.[1] as string;
    expect(sql).toContain('INSERT INTO "recipients"');
    expect(sql.indexOf('DELETE FROM "recipients"')).toBeLessThan(sql.indexOf('DELETE FROM "projects"'));
    expect(sql.indexOf('INSERT INTO "projects"')).toBeLessThan(sql.indexOf('INSERT INTO "recipients"'));
  });
});
