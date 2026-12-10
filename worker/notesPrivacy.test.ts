import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import type { ChapterMeta } from "../shared/types";
import { countWords } from "../shared/wordcount";
import worker, { type Env } from "./index";
import { findMatches } from "./mcp/tools";
import { memoryR2, sqliteD1 } from "./testing/d1";
import { createMcpServer } from "./mcp/server";

const checks = vi.hoisted(() => ({ chapter: vi.fn(), book: vi.fn() }));
vi.mock("./check", () => ({
  checkChapter: checks.chapter,
  draftBibleEntry: vi.fn(),
}));
vi.mock("./bookCheck", () => ({ prepareBookCheck: checks.book }));

describe("margin note privacy", () => {
  it("keeps notes out of shared chapters, search, and continuity checks", async () => {
    const db = sqliteD1();
    const bucket = memoryR2();
    const env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
    const timestamp = "2026-01-01T00:00:00.000Z";
    const manuscript = "A lantern glows.";
    const privateNote = "Private reminder to revise";
    const token = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, ?, ?)")
      .run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES ('e', 'p', 'place', 'Place', ?, ?)")
      .run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)")
      .run(hash, timestamp);
    db.raw.prepare(`INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, created_at, updated_at)
      VALUES ('n', 'p', 'c', 'lantern', 'A ', ' glows.', ?, ?, ?)`).run(privateNote, timestamp, timestamp);
    db.raw.prepare(`INSERT INTO attachments
      (id, project_id, entry_id, name, caption, content_type, bytes, position, created_at, updated_at)
      VALUES ('a', 'p', 'e', 'Private map', 'Private map', 'image/jpeg', 42, 0, ?, ?)`)
      .run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at) VALUES ('sc', 'p', 'c', 'Card', 0, ?, ?)")
      .run(timestamp, timestamp);
    db.raw.prepare(`INSERT INTO attachments
      (id, project_id, scene_id, name, caption, content_type, bytes, position, created_at, updated_at)
      VALUES ('a2', 'p', 'sc', 'Secret photo.pdf', 'Secret photo caption', 'application/pdf', 42, 0, ?, ?)`)
      .run(timestamp, timestamp);
    bucket.objects.set("projects/p/chapters/c.md", manuscript);

    const request = (method: string, path: string, body?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
      method, headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    const shared = await request("GET", `/api/share/${token}/chapters/c`);
    expect(shared.status).toBe(200);
    const sharedText = await shared.text();
    expect(sharedText).not.toContain(privateNote);
    expect(sharedText).not.toContain("Private map");
    expect(JSON.parse(sharedText).content).toBe(manuscript);
    const sharedProject = await request("GET", `/api/share/${token}`);
    expect(await sharedProject.text()).not.toContain("Private map");
    expect((await request("GET", `/api/share/${token}/attachments/a`)).status).toBe(404);

    const chapterResponse = await request("GET", "/api/chapters/c");
    const chapter = await chapterResponse.json() as ChapterMeta & { content: string };
    expect(countWords(chapter.content)).toBe(countWords(manuscript));
    expect(findMatches([{ chapter, number: 1, content: chapter.content }], privateNote, false).total).toBe(0);
    expect(findMatches([{ chapter, number: 1, content: chapter.content }], "Private map", false).total).toBe(0);

    const server = createMcpServer(env);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "privacy-test", version: "1" });
    await client.connect(clientSide);
    const guide = await client.callTool({ name: "get_story_guide", arguments: { novel_id: "p" } });
    expect(JSON.stringify(guide)).not.toContain("Private map");
    const search = await client.callTool({
      name: "search_book",
      arguments: { novel_id: "p", query: "Private map" },
    });
    expect(JSON.stringify(search)).not.toContain("Private map");
    await client.close();
    await server.close();

    checks.chapter.mockResolvedValue({
      summary: "Consistent.", findings: [], entries_checked: [], model: "test", cost_usd: 0, checked_at: timestamp,
    });
    checks.book.mockResolvedValue({
      call: { reservedUsd: 0 }, chapters: 1, words: 3,
      finish: async () => ({ checked_at: timestamp }),
    });
    expect((await request("POST", "/api/chapters/c/check", {})).status).toBe(200);
    const bookCheck = await request("POST", "/api/projects/p/check-book", {});
    expect(bookCheck.status).toBe(200);
    await bookCheck.text();
    expect(JSON.stringify(checks.chapter.mock.calls)).not.toContain(privateNote);
    expect(JSON.stringify(checks.book.mock.calls)).not.toContain(privateNote);
    // The card and the entry do reach the checks, so their attachments would show here if they leaked.
    expect(JSON.stringify(checks.book.mock.calls)).toContain("Card");
    for (const attachmentText of ["Private map", "Secret photo"]) {
      expect(JSON.stringify(checks.chapter.mock.calls)).not.toContain(attachmentText);
      expect(JSON.stringify(checks.book.mock.calls)).not.toContain(attachmentText);
    }
    expect(checks.chapter.mock.calls[0][1].chapter.content).toBe(manuscript);
    expect(checks.book.mock.calls[0][1].chapters[0].content).toBe(manuscript);
  });
});
