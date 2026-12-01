import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

const checks = vi.hoisted(() => ({ chapter: vi.fn(), book: vi.fn() }));
vi.mock("./check", () => ({
  checkChapter: checks.chapter,
  draftBibleEntry: vi.fn(),
}));
vi.mock("./bookCheck", () => ({ prepareBookCheck: checks.book }));

/** A response with every updated_at removed: saving a letter bumps the novel's, and nothing else may change. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "updated_at").map(([key, v]) => [key, stable(v)]));
  }
  return value;
}

describe("letter privacy", () => {
  it("keeps letters out of the chapter list, word counts, review links, search, milestones, the connector and the checks", async () => {
    const db = sqliteD1();
    const bucket = memoryR2();
    const env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
    const timestamp = "2026-01-01T00:00:00.000Z";
    const manuscript = "A lantern glows.";
    const letterName = "Confidential query";
    const letterText = "Dear agent, my secret pitch.";
    const token = "a".repeat(64);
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
    const json = async (method: string, path: string, body?: unknown) => {
      const response = await request(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(200);
      return stable(await response.json());
    };
    const readerViews = async () => ({
      shelf: await json("GET", "/api/projects"),
      novel: await json("GET", "/api/projects/p"),
      chapter: await json("GET", "/api/chapters/c"),
      shared: await json("GET", `/api/share/${token}`),
      sharedChapter: await json("GET", `/api/share/${token}/chapters/c`),
    });

    const before = await readerViews();

    const letter = await (await request("POST", "/api/projects/p/letters", { kind: "query", name: letterName })).json() as { id: string };
    expect((await request("PUT", `/api/letters/${letter.id}/text`, { content: letterText, base_version: 0 })).status).toBe(200);

    const after = await readerViews();
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain("secret pitch");
    expect(JSON.stringify(after)).not.toContain(letterName);

    const milestone = await (await request("POST", "/api/projects/p/milestones", { name: "Draft 1" })).json() as { id: string };
    const milestoneChapters = await (await request("GET", `/api/milestones/${milestone.id}/chapters`)).json() as { chapter_id: string }[];
    expect(milestoneChapters.map((row) => row.chapter_id)).toEqual(["c"]);
    expect(JSON.stringify(milestoneChapters)).not.toContain(letterName);
    for (const key of bucket.objects.keys()) {
      if (key.includes("/milestones/")) expect(bucket.objects.get(key)).not.toContain("secret pitch");
    }

    const server = createMcpServer(env);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "letter-privacy-test", version: "1" });
    await client.connect(clientSide);
    const connectorOutput = JSON.stringify([
      await client.callTool({ name: "list_novels", arguments: {} }),
      await client.callTool({ name: "get_outline", arguments: { novel_id: "p" } }),
      await client.callTool({ name: "search_book", arguments: { novel_id: "p", query: "secret pitch" } }),
      await client.callTool({ name: "search_book", arguments: { novel_id: "p", query: letterName } }),
    ]);
    expect(connectorOutput).toContain("Chapter");
    expect(connectorOutput).not.toContain("secret pitch");
    expect(connectorOutput).not.toContain(letterName);
    await client.close();
    await server.close();

    checks.chapter.mockResolvedValue({});
    checks.book.mockResolvedValue({
      call: { reservedUsd: 0 }, chapters: 1, words: 3,
      finish: async () => ({ checked_at: timestamp }),
    });
    expect((await request("POST", "/api/chapters/c/check", {})).status).toBe(200);
    const bookCheck = await request("POST", "/api/projects/p/check-book", {});
    expect(bookCheck.status).toBe(200);
    await bookCheck.text();
    expect(checks.book.mock.calls[0][1].chapters.map((chapter: { content: string }) => chapter.content)).toEqual([manuscript]);
    for (const calls of [checks.chapter.mock.calls, checks.book.mock.calls]) {
      expect(JSON.stringify(calls)).not.toContain("secret pitch");
      expect(JSON.stringify(calls)).not.toContain(letterName);
    }
  });
});
