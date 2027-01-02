import { beforeEach, describe, expect, it } from "vitest";
import { MAX_STYLE_RULES_CHARS, NO_STYLE_SHEET, type StyleSheet } from "../../shared/styleSheet";
import worker, { type Env } from "../index";
import { sqliteD1 } from "../testing/d1";

describe("style sheet rules and ticks", () => {
  let db: ReturnType<typeof sqliteD1>;
  let env: Env;
  beforeEach(() => {
    db = sqliteD1();
    env = { DB: db, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
    db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', 'today', 'today');
      INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at)
      VALUES ('c', 'p', 'Opening', 0, 42, 3, 'today', 'today');`);
  });
  const url = "https://lantern.test/api/projects/p/style-sheet";
  const read = () => worker.fetch(new Request(url), env);
  const save = (value: unknown) => worker.fetch(new Request(url, { method: "PUT", body: JSON.stringify(value) }), env);
  const sheet = { rules: "  No comma before *too*.\r\n", hidden: ["e1", { id: "e2", alias: "Nightjar" }] };

  it("starts empty, then keeps rules exactly and the names left out, without touching chapters", async () => {
    expect(await (await read()).json()).toEqual(NO_STYLE_SHEET);
    expect(await (await save({ ...sheet, baseVersion: 0 })).json()).toEqual({ ...sheet, version: 1 });
    expect(await (await read()).json()).toEqual({ ...sheet, version: 1 });
    expect(await (await save({ rules: "", hidden: [], baseVersion: 1 })).json()).toEqual({ rules: "", hidden: [], version: 2 });
    expect(db.raw.prepare("SELECT word_count, version FROM chapters").get()).toEqual({ word_count: 42, version: 3 });
  });

  it("refuses a stale save, first or later, and keeps what was saved", async () => {
    const first = await Promise.all([save({ ...sheet, baseVersion: 0 }), save({ rules: "Other", hidden: [], baseVersion: 0 })]);
    expect(first.map((r) => r.status).sort()).toEqual([200, 409]);
    await save({ ...sheet, baseVersion: 1 });
    const stale = await save({ rules: "Mine", hidden: [], baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect((await stale.json() as { error: string }).error).toContain("changed on another device");
    expect(await (await read()).json() as StyleSheet).toEqual({ ...sheet, version: 2 });
  });

  it("keeps only an id and a name for one other name", async () => {
    const res = await save({ rules: "", hidden: [{ id: "e", alias: "A", body: "private" }], baseVersion: 0 });
    expect(await res.json()).toEqual({ rules: "", hidden: [{ id: "e", alias: "A" }], version: 1 });
  });

  it.each([
    null, [], {}, { ...sheet }, { ...sheet, baseVersion: -1 }, { ...sheet, baseVersion: 0.5 },
    { ...sheet, rules: "x".repeat(MAX_STYLE_RULES_CHARS + 1), baseVersion: 0 }, { ...sheet, rules: null, baseVersion: 0 },
    { rules: "", hidden: "e1", baseVersion: 0 }, { rules: "", hidden: [1], baseVersion: 0 }, { rules: "", hidden: [""], baseVersion: 0 },
    { rules: "", hidden: [{ id: "e" }], baseVersion: 0 }, { rules: "", hidden: Array(5001).fill("e"), baseVersion: 0 },
  ])("refuses invalid input without saving it (%#)", async (value) => {
    expect((await save(value)).status).toBe(400);
    expect(await (await read()).json()).toEqual(NO_STYLE_SHEET);
  });

  it("isn't there for a deleted novel", async () => {
    db.raw.exec("UPDATE projects SET deleted_at = 'today' WHERE id = 'p'");
    expect((await read()).status).toBe(404);
    expect((await save({ ...sheet, baseVersion: 0 })).status).toBe(404);
  });
});
