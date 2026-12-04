import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  const db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO milestones (id, project_id, name, note, created_at, complete) VALUES ('m', 'p', 'Draft 3', '', '${ts}', 1);`);
});

const request = async <T,>(method: string, path: string, payload?: unknown) => {
  const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env);
  expect(res.status, `${method} ${path}`).toBeLessThan(300);
  return await res.json() as T;
};
const tool = async (name: string, args: Record<string, unknown>) => {
  const server = createMcpServer(env);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError, text: result.content[0].text, json: () => JSON.parse(result.content[0].text) };
};

/** A novel with a recipient, a letter, a submission and one of each deleted. */
async function seed(project: string, name: string) {
  const recipient = await request<{ id: string }>("POST", `/api/projects/${project}/recipients`, { name, sample_unit: "chapters", sample_amount: 3, wants_synopsis: true });
  const gone = await request<{ id: string }>("POST", `/api/projects/${project}/recipients`, { name: `${name} (removed)` });
  await request("DELETE", `/api/recipients/${gone.id}`);
  const letter = await request<{ id: string }>("POST", `/api/projects/${project}/letters`, { kind: "query", name: `${name} query` });
  await request("PUT", `/api/letters/${letter.id}/text`, { content: `Dear ${name}, as sent.`, base_version: 0 });
  const unsent = await request<{ id: string }>("POST", `/api/projects/${project}/letters`, { kind: "other", name: `${name} old bio` });
  await request("DELETE", `/api/letters/${unsent.id}`);
  const { submission } = await request<{ submission: { id: string; query_snapshot_id: string } }>("POST", `/api/projects/${project}/submissions`, {
    recipient_id: recipient.id, sent_on: "2026-03-03", letter_ids: [letter.id], sample: "First 3 chapters", ...(project === "p" ? { milestone_id: "m" } : {}),
  });
  await request("POST", `/api/submissions/${submission.id}/replies`, { kind: "request", on_day: "2026-04-01", note: "Asked for the full" });
  const deleted = await request<{ submission: { id: string } }>("POST", `/api/projects/${project}/submissions`, { recipient_id: recipient.id, sent_on: "2026-02-01" });
  await request("DELETE", `/api/submissions/${deleted.submission.id}`);
  // A later edit doesn't change what was sent.
  await request("PUT", `/api/letters/${letter.id}/text`, { content: `Dear ${name}, edited later.`, base_version: 1 });
  return { recipient: recipient.id, letter: letter.id, submission: submission.id, snapshot: submission.query_snapshot_id };
}

describe("submission connector tools", () => {
  it("lists only the given novel's recipients, letters and submissions, nothing deleted", async () => {
    const mine = await seed("p", "Ada");
    await seed("q", "Bea");
    const out = (await tool("list_submissions", { novel_id: "p" })).json();
    expect(out.recipients).toEqual([expect.objectContaining({
      id: mine.recipient, name: "Ada", wants: { query_letter: true, synopsis: true, sample: "First 3 chapters" }, usually_replies_in_days: 56,
    })]);
    expect(out.letters.map((l: { id: string }) => l.id)).toEqual([mine.letter]);
    expect(out.submissions).toEqual([expect.objectContaining({
      id: mine.submission, recipient: "Ada", status: "requested", sent_on: "2026-03-03",
      sent: {
        milestone: { id: "m", name: "Draft 3", deleted: false },
        sample: "First 3 chapters",
        letters: [{ letter_id: mine.letter, name: "Ada query", kind: "query", snapshot_id: mine.snapshot }],
      },
      replies: [{ kind: "request", on_day: "2026-04-01", note: "Asked for the full" }],
    })]);
    const text = JSON.stringify(out);
    expect(text).not.toContain("Bea");
    expect(text).not.toContain("removed");
    expect(text).not.toContain("old bio");
    expect((await tool("list_submissions", { novel_id: "nope" })).isError).toBe(true);
  });

  it("reads a letter now, or as it was sent, and refuses another novel's copy", async () => {
    const mine = await seed("p", "Ada");
    const theirs = await seed("q", "Bea");
    expect((await tool("read_letter", { letter_id: mine.letter })).json()).toMatchObject({ name: "Ada query", content: "Dear Ada, edited later." });
    expect((await tool("read_letter", { letter_id: mine.letter, snapshot_id: mine.snapshot })).json())
      .toMatchObject({ content: "Dear Ada, as sent.", snapshot: { id: mine.snapshot, reason: "sent" } });
    const refused = await tool("read_letter", { letter_id: mine.letter, snapshot_id: theirs.snapshot });
    expect(refused.isError).toBe(true);
    expect(refused.text).not.toContain("Bea");
    expect((await tool("read_letter", { letter_id: "missing" })).isError).toBe(true);
  });

  it("doesn't read a deleted letter", async () => {
    const letter = await request<{ id: string }>("POST", "/api/projects/p/letters", { kind: "other", name: "Bio" });
    await request("PUT", `/api/letters/${letter.id}/text`, { content: "Me.", base_version: 0 });
    await request("DELETE", `/api/letters/${letter.id}`);
    expect((await tool("read_letter", { letter_id: letter.id })).isError).toBe(true);
  });
});
