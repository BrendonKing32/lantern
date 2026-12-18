import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ProjectTask } from "../../shared/types";
import worker from "../index";
import type { Env } from "../env";
import { createMcpServer } from "../mcp/server";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("p", "Novel", ts, ts);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("other", "Other", ts, ts);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)").run("c", "p", "Chapter", ts, ts);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)").run("other-c", "other", "Other", ts, ts);
  db.raw.prepare("INSERT INTO scenes (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)").run("s", "p", "Scene", ts, ts);
});
const request = (path: string, method = "GET", data?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
}), env);

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

describe("project tasks", () => {
  it("creates, edits, completes, reopens and deletes a task", async () => {
    const created = await request("/api/projects/p/tasks", "POST", { title: "Revise opening", notes: "Check tone", due_date: "2026-02-28", priority: "high", chapter_id: "c" });
    expect(created.status).toBe(201);
    const task = await created.json() as ProjectTask;
    expect(task).toMatchObject({ title: "Revise opening", notes: "Check tone", due_date: "2026-02-28", priority: "high", chapter_id: "c", completed_at: null });
    expect(await (await request("/api/projects/p/tasks")).json()).toEqual([task]);
    const complete = await (await request(`/api/tasks/${task.id}`, "PATCH", { completed: true, chapter_id: null, scene_id: "s" })).json() as ProjectTask;
    expect(complete).toMatchObject({ completed_at: expect.any(String), scene_id: "s", chapter_id: null });
    expect(await (await request(`/api/tasks/${task.id}`, "PATCH", { completed: false, due_date: null })).json()).toMatchObject({ completed_at: null, due_date: null });
    expect((await request(`/api/tasks/${task.id}`, "DELETE")).status).toBe(200);
    expect(await (await request("/api/projects/p/tasks")).json()).toEqual([]);
  });

  it("rejects invalid dates, fields, and links outside the project", async () => {
    for (const data of [{ title: " " }, { title: "x", due_date: "2026-02-30" }, { title: "x", priority: "urgent" }, { title: "x", chapter_id: "other-c" }, { title: "x", chapter_id: "c", scene_id: "s" }]) {
      expect((await request("/api/projects/p/tasks", "POST", data)).status).toBe(400);
    }
    expect((await request("/api/projects/missing/tasks")).status).toBe(404);
  });

  it("keeps a task when its linked scene is deleted", async () => {
    const task = await (await request("/api/projects/p/tasks", "POST", { title: "Check scene", scene_id: "s" })).json() as ProjectTask;
    expect((await request("/api/scenes/s", "DELETE")).status).toBe(200);
    expect(await (await request("/api/projects/p/tasks")).json()).toMatchObject([{ id: task.id, title: "Check scene", scene_id: null }]);
  });

  it("lets read-only clients list tasks and write-enabled clients create and update, but not delete", async () => {
    const read = await connect(false);
    const write = await connect(true);
    const readNames = (await read.listTools()).tools.map((t) => t.name);
    expect(readNames).toContain("list_tasks");
    expect(readNames).not.toContain("create_task");
    expect(readNames).not.toContain("update_task");
    expect((await write.listTools()).tools.map((t) => t.name)).not.toContain("delete_task");
    const created = await write.callTool({ name: "create_task", arguments: { novel_id: "p", title: "Review scene", scene_id: "s", priority: "high" } });
    expect(created.isError).not.toBe(true);
    const task = JSON.parse((created.content as { text: string }[])[0].text) as ProjectTask;
    const updated = await write.callTool({ name: "update_task", arguments: { task_id: task.id, completed: true } });
    expect(JSON.parse((updated.content as { text: string }[])[0].text)).toMatchObject({ completed_at: expect.any(String) });
    const list = await read.callTool({ name: "list_tasks", arguments: { novel_id: "p" } });
    expect(JSON.parse((list.content as { text: string }[])[0].text)).toMatchObject({ tasks: [{ id: task.id, scene_id: "s", completed_at: expect.any(String) }], next_offset: null });
    await write.callTool({ name: "create_task", arguments: { novel_id: "p", title: "Another" } });
    const first = await read.callTool({ name: "list_tasks", arguments: { novel_id: "p", limit: 1 } });
    const page = JSON.parse((first.content as { text: string }[])[0].text);
    expect(page).toMatchObject({ tasks: [expect.any(Object)], next_offset: 1 });
    const next = await read.callTool({ name: "list_tasks", arguments: { novel_id: "p", limit: 1, offset: page.next_offset } });
    const last = JSON.parse((next.content as { text: string }[])[0].text);
    expect(last).toMatchObject({ tasks: [expect.any(Object)], next_offset: null });
    expect(last.tasks[0].id).not.toBe(page.tasks[0].id);
  });
});
