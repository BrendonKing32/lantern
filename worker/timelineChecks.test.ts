import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

const ai = vi.hoisted(() => ({ chapter: vi.fn(), book: vi.fn() }));
vi.mock("./ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("./ai")>(),
  guardedMessage: ai.chapter,
  reserveCall: ai.book,
}));

beforeEach(() => {
  vi.clearAllMocks();
  const result = { text: '{"summary":"Consistent.","findings":[]}', model: "test", costUsd: 0, stopReason: "end_turn" };
  ai.chapter.mockResolvedValue(result);
  ai.book.mockResolvedValue({ reservedUsd: 0, run: async () => result });
});

function setup() {
  const db = sqliteD1();
  const bucket = memoryR2();
  const env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const timestamp = "2026-01-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(timestamp, timestamp);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other book', ?, ?)").run(timestamp, timestamp);
  ["first", "current", "last", "deleted"].forEach((id, i) => {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, deleted_at) VALUES (?, 'p', ?, ?, ?, ?, ?)")
      .run(id, id, i, timestamp, timestamp, id === "deleted" ? timestamp : null);
    bucket.objects.set(`projects/p/chapters/${id}.md`, `Text of ${id}.`);
  });
  const scene = (id: string, chapter: string | null, when: string, details = true, project = "p") => {
    db.raw.prepare(`INSERT INTO scenes (id, project_id, chapter_id, title, position, story_time, pov, location, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
      .run(id, project, chapter, id, when, details ? 'Ma"ra' : "", details ? "Harbour & <bay>" : "", timestamp, timestamp);
  };
  const request = (path: string) => worker.fetch(new Request(`https://lantern.test${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }), env);
  return { db, env, scene, request };
}

describe("timeline-aware check prompts", () => {
  it("saves chapter check findings for the Revision pass across devices", async () => {
    const { db, env, request } = setup();
    try {
      ai.chapter.mockResolvedValue({
        text: JSON.stringify({
          summary: "Review this passage.",
          findings: [{ kind: "internal", quote: "Text of current.", entry: "", explanation: "Check this.", suggestion: "" }],
        }),
        model: "test",
        costUsd: 0,
        stopReason: "end_turn",
      });
      const created = await request("/api/chapters/current/check");
      expect(created.status).toBe(200);
      const result = await created.json() as { check_id: string; done_findings: number[] };
      expect(result.check_id).toBeTruthy();
      expect(result.done_findings).toEqual([]);

      const saved = await worker.fetch(new Request("https://lantern.test/api/chapters/current/check"), env);
      expect(await saved.json()).toMatchObject({ check_id: result.check_id, done_findings: [] });
      const marked = await worker.fetch(new Request(`https://lantern.test/api/projects/p/revision-pass/${result.check_id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ finding_index: 0, done: true }),
      }), env);
      expect(marked.status).toBe(200);
      const synced = await worker.fetch(new Request("https://lantern.test/api/chapters/current/check"), env);
      expect(await synced.json()).toMatchObject({ check_id: result.check_id, done_findings: [0] });
    } finally { db.raw.close(); }
  });

  it("adds escaped cards to each chapter before its text, omitting blank cards, deleted chapters and other novels", async () => {
    const { db, scene, request } = setup();
    try {
      scene('Landing "A"', "current", "Day 3, evening");
      scene("empty-card", "current", "", false);
      scene("pov-only", "last", "");
      scene("deleted-card", "deleted", "Day 3");
      scene("other-book", null, "Day 3", true, "other");
      const response = await request("/api/projects/p/check-book");
      expect(response.status).toBe(200);
      await response.text();
      const { prompt, system } = ai.book.mock.calls[0][1];
      const line = '<scene title="Landing &quot;A&quot;" when="Day 3, evening" pov="Ma&quot;ra" location="Harbour &amp; &lt;bay&gt;"/>';
      expect(prompt).toContain(`<chapter number="2" title="current">\n${line}\nText of current.\n</chapter>`);
      expect(prompt).toContain('<scene title="pov-only" when=""');
      for (const excluded of ["empty-card", "deleted-card", "other-book"]) expect(prompt).not.toContain(excluded);
      expect(system).toContain("Scene cards give the writer's intended story times");
    } finally { db.raw.close(); }
  });

  it("checks a chapter against its story-order neighbours, not its reading-order neighbours", async () => {
    const { db, scene, request } = setup();
    try {
      scene('Own <card>', "current", 'Before "war"');
      // The unreadable own card still appears, but can't select timeline neighbours.
      scene("own-timed", "current", "Day 3, evening");
      scene("before", "last", "Day 3, afternoon");
      scene("after", "first", "Day 4");
      scene("far", "first", "Day 10");
      scene("wrong-kind", "last", "1888-06-14");
      scene("unread", "first", "Before the war");
      scene("empty-card", "current", "", false);
      scene("deleted-card", "deleted", "Day 3, 18:59");
      scene("other-book", null, "Day 3, 19:01", true, "other");
      const response = await request("/api/chapters/current/check");
      expect(response.status).toBe(200);
      const { prompt } = ai.chapter.mock.calls[0][1];
      expect(prompt).toContain('<scene title="Own &lt;card&gt;" when="Before &quot;war&quot;" pov="Ma&quot;ra" location="Harbour &amp; &lt;bay&gt;"/>');
      const neighbours = prompt.split("<neighbouring_scenes>")[1].split("</neighbouring_scenes>")[0];
      expect(neighbours).toContain('title="before"');
      expect(neighbours).toContain('title="after"');
      for (const excluded of ["far", "wrong-kind", "unread", "empty-card", "deleted-card", "other-book"]) expect(prompt).not.toContain(`title="${excluded}"`);
      expect(prompt.indexOf('title="own-timed"')).toBeLessThan(prompt.indexOf("Text of current."));
    } finally { db.raw.close(); }
  });

  it("adds no scene lines or neighbour block to books without story details", async () => {
    const { db, scene, request } = setup();
    try {
      scene("empty-card", "current", "", false);
      expect((await request("/api/chapters/current/check")).status).toBe(200);
      const response = await request("/api/projects/p/check-book");
      expect(response.status).toBe(200);
      await response.text();
      for (const mock of [ai.chapter, ai.book]) {
        expect(mock.mock.calls[0][1].prompt).not.toContain("<scene ");
        expect(mock.mock.calls[0][1].prompt).not.toContain("<neighbouring_scenes>");
      }
    } finally { db.raw.close(); }
  });
});
