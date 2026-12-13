import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";
import { createMcpServer } from "./mcp/server";

const checks = vi.hoisted(() => ({ chapter: vi.fn(), book: vi.fn() }));
vi.mock("./check", () => ({
  checkChapter: checks.chapter,
  draftBibleEntry: vi.fn(),
}));
vi.mock("./bookCheck", () => ({ prepareBookCheck: checks.book }));

describe("letter privacy", () => {
  it("keeps query letters and synopses out of the chapters, review links, milestones, the connector and the checks", async () => {
    const db = sqliteD1();
    const bucket = memoryR2();
    const env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
    const timestamp = "2026-01-01T00:00:00.000Z";
    const manuscript = "A lantern glows.";
    const secret = "Dear agent, my comparable titles are confidential";
    const token = "b".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, word_count, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, 3, ?, ?)")
      .run(timestamp, timestamp);
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)")
      .run(hash, timestamp);
    bucket.objects.set("projects/p/chapters/c.md", manuscript);

    const request = (method: string, path: string, body?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
      method, headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);

    const created = await request("POST", "/api/projects/p/letters", { kind: "query", name: "Confidential query" });
    expect(created.status).toBe(201);
    const letter = await created.json() as { id: string };
    expect((await request("PUT", `/api/letters/${letter.id}/text`, { content: secret, base_version: 0 })).status).toBe(200);

    // The novel and its chapters.
    const project = await (await request("GET", "/api/projects/p")).json() as { chapters: { id: string }[] };
    expect(project.chapters.map((c) => c.id)).toEqual(["c"]);
    expect(JSON.stringify(project)).not.toContain("Confidential query");
    expect(await (await request("GET", "/api/chapters/c")).text()).not.toContain(secret);

    // Review links.
    const shared = await request("GET", `/api/share/${token}`);
    expect(shared.status).toBe(200);
    expect(await shared.text()).not.toContain("Confidential query");
    expect(await (await request("GET", `/api/share/${token}/chapters/c`)).text()).not.toContain(secret);

    // Milestones copy only the chapters.
    const milestone = await request("POST", "/api/projects/p/milestones", { name: "Draft one" });
    expect(milestone.status).toBeLessThan(300);
    const { id: milestoneId } = await milestone.json() as { id: string };
    const copied = await (await request("GET", `/api/milestones/${milestoneId}/chapters`)).text();
    expect(copied).not.toContain("Confidential query");
    const milestoneKeys = [...bucket.objects.keys()].filter((k) => k.includes("/milestones/"));
    expect(milestoneKeys.length).toBeGreaterThan(0);
    for (const key of milestoneKeys) expect(bucket.objects.get(key)).not.toContain(secret);

    // The connector.
    const server = createMcpServer(env);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "letters-privacy-test", version: "1" });
    await client.connect(clientSide);
    const outline = await client.callTool({ name: "get_outline", arguments: { novel_id: "p" } });
    expect(JSON.stringify(outline)).not.toContain("Confidential query");
    const search = await client.callTool({ name: "search_book", arguments: { novel_id: "p", query: "comparable titles" } });
    expect(JSON.stringify(search)).not.toContain(secret);
    await client.close();
    await server.close();

    // The checks.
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
    expect(JSON.stringify(checks.chapter.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(checks.book.mock.calls)).not.toContain(secret);
    expect(checks.book.mock.calls[0][1].chapters[0].content).toBe(manuscript);
  });
});
