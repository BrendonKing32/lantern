import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { sqliteD1, memoryR2 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .run("p", "Book", ts, ts);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .run("other", "Other book", ts, ts);
});

function request(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

describe("submission recipients routes", () => {
  it("creates recipients with kind defaults and validates the stored fields", async () => {
    const agent = await request("/api/projects/p/recipients", "POST", {
      kind: "agent", name: "  Mira Agency  ", organisation: "Mira", sample_unit: "chapters", sample_amount: 3,
      wants_synopsis: true, exclusive: true, notes: "Email the first three chapters.",
    });
    expect(agent.status).toBe(201);
    const created = await agent.json() as { id: string };
    expect(await (await request("/api/projects/p/recipients")).json()).toEqual([
      expect.objectContaining({
        id: created.id, name: "Mira Agency", response_days: 56, sample_unit: "chapters", sample_amount: 3,
        wants_query: true, wants_synopsis: true, exclusive: true, notes: "Email the first three chapters.",
      }),
    ]);

    const publisher = await request("/api/projects/p/recipients", "POST", { kind: "publisher", name: "North House" });
    expect(await publisher.json()).toMatchObject({ response_days: 90 });
    expect(await (await request("/api/projects/p/recipients", "POST", { kind: "competition", name: "Prize" })).json())
      .toMatchObject({ response_days: null });
  });

  it("rejects values outside the specified limits and invalid samples", async () => {
    expect((await request("/api/projects/p/recipients", "POST", { kind: "agent", name: "" })).status).toBe(400);
    expect((await request("/api/projects/p/recipients", "POST", { kind: "agent", name: "A", response_days: 731 })).status).toBe(400);
    expect((await request("/api/projects/p/recipients", "POST", { kind: "agent", name: "A", sample_unit: "pages" })).status).toBe(400);
    expect((await request("/api/projects/p/recipients", "POST", {
      kind: "other", name: "A", sample_unit: "words", sample_amount: 1_000_001,
    })).status).toBe(400);
  });

  it("updates, reorders, and soft-deletes the exact live recipient list", async () => {
    const create = async (name: string) => await (await request("/api/projects/p/recipients", "POST", { kind: "magazine", name })).json() as { id: string };
    const first = await create("First");
    const second = await create("Second");

    const updated = await request(`/api/recipients/${first.id}`, "PATCH", { closed: true, response_days: null });
    expect(await updated.json()).toMatchObject({ closed: true, response_days: null });
    expect((await request("/api/projects/p/recipients/order", "PUT", { ids: [second.id] })).status).toBe(409);
    expect((await request("/api/projects/p/recipients/order", "PUT", { ids: [second.id, first.id] })).status).toBe(200);
    expect(await (await request("/api/projects/p/recipients")).json()).toMatchObject([{ id: second.id, position: 0 }, { id: first.id, position: 1 }]);

    expect((await request(`/api/recipients/${second.id}`, "DELETE")).status).toBe(200);
    expect(await (await request("/api/projects/p/recipients")).json()).toMatchObject([{ id: first.id }]);
  });

  it("keeps the sample amount when only the unit changes, and clears it with the unit", async () => {
    const created = await (await request("/api/projects/p/recipients", "POST", {
      kind: "agent", name: "Agent", sample_unit: "chapters", sample_amount: 3,
    })).json() as { id: string };

    const unitOnly = await request(`/api/recipients/${created.id}`, "PATCH", { sample_unit: "pages" });
    expect(unitOnly.status).toBe(200);
    expect(await unitOnly.json()).toMatchObject({ sample_unit: "pages", sample_amount: 3 });

    const amountOnly = await request(`/api/recipients/${created.id}`, "PATCH", { sample_amount: 50 });
    expect(await amountOnly.json()).toMatchObject({ sample_unit: "pages", sample_amount: 50 });

    const cleared = await request(`/api/recipients/${created.id}`, "PATCH", { sample_unit: "" });
    expect(await cleared.json()).toMatchObject({ sample_unit: "", sample_amount: null });

    expect((await request(`/api/recipients/${created.id}`, "PATCH", { sample_unit: "words" })).status).toBe(400);
    expect((await request(`/api/recipients/${created.id}`, "PATCH", { sample_amount: 10 })).status).toBe(400);
  });

  it("copies selected live contacts to the end of another novel", async () => {
    const original = await (await request("/api/projects/other/recipients", "POST", {
      kind: "competition", name: "Annual Prize", submit_at: "https://example.test/guidelines",
      wants_query: false, wants_synopsis: true, sample_unit: "pages", sample_amount: 20,
      no_reply_means_no: true, exclusive: true, closed: true, notes: "A note",
    })).json() as { id: string };
    const deleted = await (await request("/api/projects/other/recipients", "POST", { kind: "agent", name: "Closed Agency" })).json() as { id: string };
    await request(`/api/recipients/${deleted.id}`, "DELETE");
    await request("/api/projects/p/recipients", "POST", { kind: "other", name: "Existing contact" });

    const copied = await request("/api/projects/p/recipients/copy", "POST", { from_project_id: "other", ids: [original.id] });
    expect(copied.status).toBe(201);
    const [recipient] = await copied.json() as { id: string; project_id: string; name: string; exclusive: boolean; position: number }[];
    expect(recipient).toMatchObject({ project_id: "p", name: "Annual Prize", exclusive: true, position: 1 });
    expect(recipient.id).not.toBe(original.id);
    expect((await request("/api/projects/p/recipients/copy", "POST", { from_project_id: "other", ids: [deleted.id] })).status).toBe(409);
    expect((await request("/api/projects/p/recipients/copy", "POST", { from_project_id: "p", ids: [original.id] })).status).toBe(400);
  });

  it("does not list recipients for a deleted novel", async () => {
    await request("/api/projects/p/recipients", "POST", { kind: "agent", name: "Mira" });
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'p'").run(ts);
    expect((await request("/api/projects/p/recipients")).status).toBe(404);
    expect((await request("/api/projects/p/recipients/copy", "POST", { from_project_id: "other", ids: [] })).status).toBe(404);
    expect((await request("/api/projects/other/recipients/copy", "POST", { from_project_id: "p", ids: [] })).status).toBe(404);
  });
});
