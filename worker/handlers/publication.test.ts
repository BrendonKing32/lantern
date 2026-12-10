import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PUBLICATION, type Publication } from "../../shared/types";
import type { Env } from "../env";
import { sqliteD1 } from "../testing/d1";
import { getPublication, savePublication } from "./publication";

describe("publication settings", () => {
  let db: ReturnType<typeof sqliteD1>;
  let env: Env;
  beforeEach(() => {
    db = sqliteD1();
    env = { DB: db } as unknown as Env;
    db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', 'today', 'today'), ('other', 'Other', 'today', 'today');
      INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at)
      VALUES ('c', 'p', 'Opening', 0, 42, 3, 'today', 'today');
      INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES ('entry', 'p', 'note', 'Art', 'today', 'today');`);
  });
  const request = (value: unknown) => new Request("https://lantern/api/projects/p/publication", {
    method: "PUT", body: JSON.stringify(value),
  });
  const save = (value: unknown) => savePublication(request(value), env, { id: "p" });
  const read = () => getPublication(new Request("https://lantern"), env, { id: "p" });
  function attachment(id: string, project: string, type: string) {
    db.raw.prepare(`INSERT INTO attachments (id, project_id, entry_id, name, content_type, bytes, position, created_at, updated_at)
      VALUES (?, ?, 'entry', 'Cover', ?, 10, 0, 'today', 'today')`).run(id, project, type);
  }

  it("starts with defaults and saves exact matter without changing chapters or writing counts", async () => {
    expect(await (await read()).json()).toEqual(DEFAULT_PUBLICATION);
    const value = { ...DEFAULT_PUBLICATION, dedication: "  For you.\r\n\n", author: "A. Writer" };
    expect(await (await save(value)).json()).toEqual({ ...value, version: 1 });
    expect(await (await read()).json()).toEqual({ ...value, version: 1 });
    expect(await (await save({ ...value, version: 1, language: "fr-CA" })).json()).toMatchObject({ version: 2, language: "fr-CA" });
    expect(db.raw.prepare("SELECT word_count, version FROM chapters").get()).toEqual({ word_count: 42, version: 3 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM daily_words").get()).toEqual({ n: 0 });
  });

  it("allows only one competing writer at each version", async () => {
    const results = await Promise.allSettled([save(DEFAULT_PUBLICATION), save(DEFAULT_PUBLICATION)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    await expect(save(DEFAULT_PUBLICATION)).rejects.toMatchObject({ status: 409 });
    await save({ ...DEFAULT_PUBLICATION, version: 1 });
    await expect(save({ ...DEFAULT_PUBLICATION, version: 1 })).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    { dedication: "x".repeat(20_001) }, { author: "x".repeat(121) }, { series: false },
    { language: 'en" bad' }, { language: "" }, { trim: "poster" },
    { version: -1 }, { version: 0.5 }, { cover_id: false }, { title_page: null },
  ])("rejects invalid fields without creating a record (%#)", async (patch) => {
    await expect(save({ ...DEFAULT_PUBLICATION, ...patch })).rejects.toMatchObject({ status: 400 });
    expect(await (await read()).json()).toEqual(DEFAULT_PUBLICATION);
  });

  it("rejects non-objects and incomplete records", async () => {
    for (const value of [null, [], {}, "text"]) await expect(save(value)).rejects.toMatchObject({ status: 400 });
  });

  it("requires a same-novel JPEG/PNG cover and clears the reference when it is deleted", async () => {
    attachment("cover", "p", "image/png");
    attachment("foreign", "other", "image/jpeg");
    attachment("pdf", "p", "application/pdf");
    for (const cover_id of ["foreign", "pdf", "missing"]) {
      await expect(save({ ...DEFAULT_PUBLICATION, cover_id })).rejects.toMatchObject({ status: 400 });
    }
    await save({ ...DEFAULT_PUBLICATION, cover_id: "cover" });
    db.raw.exec("PRAGMA foreign_keys = ON; DELETE FROM attachments WHERE id = 'cover';");
    expect(await (await read()).json()).toMatchObject({ cover_id: null });
  });

  it("refuses a cover that is in Trash with its Story Guide entry or chapter", async () => {
    attachment("cover", "p", "image/png");
    db.raw.exec(`INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at)
        VALUES ('scene', 'p', 'c', 'Harbour', 0, 'today', 'today');
      INSERT INTO attachments (id, project_id, scene_id, name, content_type, bytes, position, created_at, updated_at)
        VALUES ('scene-cover', 'p', 'scene', 'Cover', 'image/jpeg', 10, 0, 'today', 'today');`);
    db.raw.exec("UPDATE bible_entries SET deleted_at = 'today' WHERE id = 'entry'; UPDATE chapters SET deleted_at = 'today' WHERE id = 'c';");
    for (const cover_id of ["cover", "scene-cover"]) {
      await expect(save({ ...DEFAULT_PUBLICATION, cover_id })).rejects.toMatchObject({ status: 400 });
    }
    // Back out of Trash, the same images can be chosen again.
    db.raw.exec("UPDATE bible_entries SET deleted_at = NULL WHERE id = 'entry'; UPDATE chapters SET deleted_at = NULL WHERE id = 'c';");
    const saved = await (await save({ ...DEFAULT_PUBLICATION, cover_id: "scene-cover" })).json() as Publication;
    expect(saved.cover_id).toBe("scene-cover");
  });

  it("keeps settings through deletion and restoration but refuses deleted-project access", async () => {
    await save({ ...DEFAULT_PUBLICATION, copyright: "My rights" });
    db.raw.exec("UPDATE projects SET deleted_at = 'today' WHERE id = 'p'");
    await expect(read()).rejects.toMatchObject({ status: 404 });
    await expect(save({ ...DEFAULT_PUBLICATION, version: 1 })).rejects.toMatchObject({ status: 404 });
    db.raw.exec("UPDATE projects SET deleted_at = NULL WHERE id = 'p'");
    expect(await (await read()).json() as Publication).toMatchObject({ copyright: "My rights", version: 1 });
  });
});
