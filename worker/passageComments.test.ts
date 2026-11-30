import { beforeEach, describe, expect, it } from "vitest";
import { makeAnchor } from "../shared/anchors";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const date = "2026-01-01T00:00:00.000Z";
const live = "The lamp was lit. She waited by the window.";
const frozen = "The candle guttered. She waited by the door.";

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(date, date);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'First', 0, ?, ?)").run(date, date);
  await bucket.put("projects/p/chapters/c.md", live);
});

const request = (method: string, path: string, data?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data),
}), env);
async function link(label = "Sam", milestoneId?: string) {
  const res = await request("POST", "/api/projects/p/shares", { label, milestoneId });
  expect(res.status).toBe(201);
  return await res.json() as { id: string; token: string };
}
async function milestone() {
  db.raw.prepare("INSERT INTO milestones (id, project_id, name, created_at, complete) VALUES ('m', 'p', 'Draft', ?, 1)").run(date);
  db.raw.exec("INSERT INTO milestone_chapters (milestone_id, chapter_id, position, title, version, word_count) VALUES ('m', 'c', 0, 'First', 0, 8)");
  await bucket.put("projects/p/milestones/m/c.md", frozen);
}
const passage = (text: string, quote: string, body = "This dragged", displayName?: string) => {
  const at = text.indexOf(quote);
  return { chapterId: "c", ...makeAnchor(text, at, at + quote.length), body, displayName };
};
const notes = async () => await (await request("GET", "/api/chapters/c/notes?resolved=0")).json() as Array<Record<string, unknown>>;

describe("readers' passage comments", () => {
  it("anchors a comment on a live link and shows it with the writer's notes as a reader note", async () => {
    const sam = await link("Beta round");
    const res = await request("POST", `/api/share/${sam.token}/passages`, passage(live, "She waited", "  Slow here  ", "  Sam  "));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(await notes()).toEqual([expect.objectContaining({
      author: "reader", quote: "She waited", body: "Slow here", reader_name: "Sam", share_id: sam.id, share_label: "Beta round",
    })]);
    const feedback = await (await request("GET", "/api/projects/p/feedback")).json();
    expect(feedback).toEqual([expect.objectContaining({ kind: "passage", quote: "She waited", display_name: "Sam", share_label: "Beta round" })]);
    expect(((await (await request("GET", "/api/projects/p/shares")).json()) as Array<{ feedback_count: number }>)[0].feedback_count).toBe(1);
  });

  it("anchors a milestone link's comment to the milestone text, which is not found in the changed chapter", async () => {
    await milestone();
    const round = await link("Round 1", "m");
    expect((await request("POST", `/api/share/${round.token}/passages`, passage(live, "The lamp"))).status).toBe(400);
    expect((await request("POST", `/api/share/${round.token}/passages`, passage(frozen, "The candle guttered"))).status).toBe(201);
    const [note] = await notes();
    expect(note).toMatchObject({ author: "reader", quote: "The candle guttered" });
    expect(live.includes(note.quote as string)).toBe(false); // the editor lists it under Passage not found
  });

  it("refuses a quote that isn't in the served text, and invalid input", async () => {
    const sam = await link();
    const res = await request("POST", `/api/share/${sam.token}/passages`, { chapterId: "c", quote: "Not here", prefix: "", suffix: "", body: "Hm" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That passage isn't in this chapter any more. Reload the chapter and select it again." });
    for (const bad of [
      { ...passage(live, "lamp"), body: "   " },
      { ...passage(live, "lamp"), quote: "x".repeat(2001) },
      { ...passage(live, "lamp"), prefix: "x".repeat(33) },
      { ...passage(live, "lamp"), body: "x".repeat(5001) },
    ]) expect((await request("POST", `/api/share/${sam.token}/passages`, bad)).status).toBe(400);
    expect((await request("POST", `/api/share/${"0".repeat(64)}/passages`, passage(live, "lamp"))).status).toBe(404);
    expect(await notes()).toEqual([]);
  });

  it("returns 423 while a scene is being moved in the chapter", async () => {
    const sam = await link();
    db.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = 'c'").run(new Date(Date.now() + 60_000).toISOString());
    expect((await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp"))).status).toBe(423);
    db.raw.exec("UPDATE chapters SET moving_until = NULL WHERE id = 'c'");
    expect((await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp"))).status).toBe(201);
  });

  it("counts chapter feedback and passage comments against one hourly limit", async () => {
    const sam = await link();
    for (let i = 0; i < 25; i++) {
      expect((await request("POST", `/api/share/${sam.token}/comments`, { chapterId: "c", body: `Chapter ${i}` })).status).toBe(201);
      expect((await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp", `Passage ${i}`))).status).toBe(201);
    }
    expect((await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp"))).status).toBe(429);
    expect((await request("POST", `/api/share/${sam.token}/comments`, { chapterId: "c", body: "One more" })).status).toBe(429);
  });

  it("lets the writer resolve and dismiss a reader's comment but not edit it", async () => {
    const sam = await link();
    await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp", "Original"));
    const [note] = await notes();
    const edit = await request("PATCH", `/api/notes/${note.id}`, { body: "Changed" });
    expect(edit.status).toBe(400);
    expect(await edit.json()).toEqual({ error: "Readers' comments can't be edited." });
    const resolved = await request("PATCH", `/api/notes/${note.id}`, { resolved: true });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({ body: "Original", resolved_at: expect.any(String), share_label: "Sam" });
    expect((await request("DELETE", `/api/notes/${note.id}`)).status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM margin_notes").get()).toEqual({ n: 0 });
  });

  it("resolves chapter feedback and filters feedback by chapter", async () => {
    const sam = await link();
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('d', 'p', 'Second', 1, ?, ?)").run(date, date);
    await request("POST", `/api/share/${sam.token}/comments`, { chapterId: "c", body: "Loved it" });
    await request("POST", `/api/share/${sam.token}/comments`, { chapterId: "d", body: "Elsewhere" });
    const [comment] = await (await request("GET", "/api/projects/p/feedback?chapterId=c")).json() as Array<{ id: string; resolved_at: string | null }>;
    expect(comment).toMatchObject({ kind: "chapter", quote: null, resolved_at: null });
    expect((await request("PATCH", `/api/projects/p/share/comments/${comment.id}`, { resolved: true })).status).toBe(200);
    expect(((await (await request("GET", "/api/projects/p/feedback?chapterId=c")).json()) as Array<{ resolved_at: string }>)[0].resolved_at).toEqual(expect.any(String));
    expect((await request("PATCH", `/api/projects/p/share/comments/${comment.id}`, { resolved: "yes" })).status).toBe(400);
    expect((await request("PATCH", "/api/projects/p/share/comments/missing", { resolved: true })).status).toBe(404);
  });

  it("never returns a passage comment through any review link", async () => {
    const sam = await link("Sam");
    const alex = await link("Alex");
    const secret = "A private passage comment";
    expect((await request("POST", `/api/share/${sam.token}/passages`, passage(live, "lamp", secret))).status).toBe(201);
    for (const token of [sam.token, alex.token]) {
      for (const path of [`/api/share/${token}`, `/api/share/${token}/chapters/c`]) {
        const res = await request("GET", path);
        expect(res.status).toBe(200);
        expect(await res.text()).not.toContain(secret);
      }
    }
  });
});
