import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiError,
  attachmentThumbUrl,
  attachmentUrl,
  describeError,
  INVALID_RESPONSE,
  streamBookCheck,
} from "./api";
import type { BookCheckEvent, BookCheckResult, ProjectSummary } from "../shared/types";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

afterEach(() => fetchMock.mockReset());

const json = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const summary: ProjectSummary = {
  id: "p1",
  title: "The Lighthouse",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  archived_at: null,
  chapter_count: 3,
  word_count: 1200,
};

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ApiError);
  return e as ApiError;
}

describe("request validation", () => {
  it("validates the private changelog response", async () => {
    const entry = {
      number: 62,
      title: "Improve contrast",
      merged_at: "2026-11-21T21:52:19Z",
      url: "https://github.com/BrendonKing32/lantern/pull/62",
    };
    fetchMock.mockResolvedValueOnce(json([entry])).mockResolvedValueOnce(json([{ ...entry, merged_at: null }]));
    await expect(api.changelog()).resolves.toEqual([entry]);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/changelog");
    expect((await failure(api.changelog())).data?.detail).toContain("merged_at");
  });

  it("requests and validates a planning search", async () => {
    const found = {
      results: [{ kind: "series_entry", id: "e", title: "Harbour", field: "body", excerpt: "the key", matches: 2, chapter_id: null, done: false }],
      more: ["cut"],
    };
    fetchMock.mockImplementation(async () => json(found));
    await expect(api.searchPlan("p", { query: "a & b?" })).resolves.toEqual(found);
    await api.searchPlan("p", { query: "É", matchCase: true });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/projects/p/search?q=a+%26+b%3F", "/api/projects/p/search?q=%C3%89&case=1",
    ]);
    fetchMock.mockImplementation(async () => json({ ...found, more: ["chapter"] }));
    expect((await failure(api.searchPlan("p", { query: "key" }))).data?.detail).toContain("more[0]");
  });

  it("requests and validates notes and their mutations", async () => {
    const note = { id: "n", project_id: "p", chapter_id: "c", quote: "words", prefix: "", suffix: "",
      body: "Private", author: "claude", resolved_at: null, created_at: "now", updated_at: "now",
      share_id: null, reader_name: "", share_label: null };
    fetchMock.mockResolvedValueOnce(json([note])).mockResolvedValueOnce(json(note))
      .mockResolvedValueOnce(json({ ...note, resolved_at: "now" })).mockResolvedValueOnce(json({ ok: true }));
    await expect(api.notes("c", false)).resolves.toEqual([note]);
    await api.createNote("c", { quote: "words", prefix: "", suffix: "", body: "Private" });
    await api.updateNote("n", { resolved: true });
    await api.deleteNote("n");
    expect(fetchMock.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
      ["/api/chapters/c/notes?resolved=0", "GET"], ["/api/chapters/c/notes", "POST"],
      ["/api/notes/n", "PATCH"], ["/api/notes/n", "DELETE"],
    ]);
    fetchMock.mockResolvedValueOnce(json([{ ...note, author: "someone" }]));
    expect((await failure(api.notes("c", true))).data?.code).toBe(INVALID_RESPONSE);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/chapters/c/notes?resolved=1");
  });
  it("requests and validates cuts and their changes", async () => {
    const cut = {
      id: "k", project_id: "p1", chapter_id: null, chapter_title: "One", body: " Kept. ", word_count: 1, note: "",
      put_back_at: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    };
    fetchMock.mockImplementation(async (_url, init) =>
      init?.method === "GET" ? json([cut]) : init?.method === "DELETE" ? json({ ok: true }) : json(cut));
    await expect(api.cuts("p1")).resolves.toEqual([cut]);
    await expect(api.createCut("p1", { id: "k", chapterId: "c1", body: " Kept. " })).resolves.toEqual(cut);
    await expect(api.updateCut("k", { putBack: true })).resolves.toEqual(cut);
    await expect(api.deleteCut("k")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([url, init]) => [init?.method, url, init?.body])).toEqual([
      ["GET", "/api/projects/p1/cuts", undefined],
      ["POST", "/api/projects/p1/cuts", JSON.stringify({ id: "k", chapterId: "c1", body: " Kept. " })],
      ["PATCH", "/api/cuts/k", JSON.stringify({ putBack: true })],
      ["DELETE", "/api/cuts/k", undefined],
    ]);
    fetchMock.mockImplementation(async () => json([{ ...cut, body: null }]));
    expect((await failure(api.cuts("p1"))).data).toMatchObject({ code: INVALID_RESPONSE });
  });

  it("requests and validates plot threads, and reads a card without any as having none", async () => {
    const thread = { id: "t", project_id: "p1", name: "The debt", note: "", position: 0, created_at: "now", updated_at: "now" };
    fetchMock.mockImplementation(async (url, init) =>
      init?.method === "DELETE" || String(url).endsWith("/order") ? json({ ok: true }) : json(init?.method === "GET" ? [thread] : thread));
    await expect(api.threads("p1")).resolves.toEqual([thread]);
    await expect(api.createThread("p1", { name: "The debt" })).resolves.toEqual(thread);
    await expect(api.updateThread("t", { note: "" })).resolves.toEqual(thread);
    await expect(api.reorderThreads("p1", ["t"])).resolves.toEqual({ ok: true });
    await expect(api.deleteThread("t")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([url, init]) => [init?.method, url, init?.body])).toEqual([
      ["GET", "/api/projects/p1/threads", undefined],
      ["POST", "/api/projects/p1/threads", JSON.stringify({ name: "The debt" })],
      ["PATCH", "/api/threads/t", JSON.stringify({ note: "" })],
      ["PUT", "/api/projects/p1/threads/order", JSON.stringify({ ids: ["t"] })],
      ["DELETE", "/api/threads/t", undefined],
    ]);

    const scene = {
      id: "s", project_id: "p1", chapter_id: null, title: "Ferry", summary: "", pov: "", location: "", characters: "", status: "planned",
      position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null, unconfirmed: false, unlinked_at: null, merged_into: null,
      story_time: "", story_duration: "", story_kind: null, story_at: null, story_precision: null, story_minutes: null, created_at: "", updated_at: "",
    };
    const tagged = { ...scene, id: "s2", threads: [{ id: "t", resolves: true }], payoffs: [{ id: "k", role: "remind" }] };
    fetchMock.mockImplementation(async () => json({ scenes: [scene, tagged], placeholders: [] }));
    expect((await api.scenes("p1")).scenes).toEqual([{ ...scene, threads: [], payoffs: [] }, tagged]);
    fetchMock.mockImplementation(async () => json({ scenes: [{ ...scene, threads: [{ id: "t", resolves: 1 }] }], placeholders: [] }));
    expect((await failure(api.scenes("p1"))).data).toMatchObject({ code: INVALID_RESPONSE });
    fetchMock.mockImplementation(async () => json({ scenes: [{ ...scene, payoffs: [{ id: "k", role: "hint" }] }], placeholders: [] }));
    expect((await failure(api.scenes("p1"))).data).toMatchObject({ code: INVALID_RESPONSE });
  });

  it("requests and validates plants and payoffs", async () => {
    const payoff = { id: "k", project_id: "p1", name: "The key", note: "", left_open: false, created_at: "now", updated_at: "now" };
    fetchMock.mockImplementation(async (_url, init) => json(init?.method === "GET" ? [payoff] : payoff));
    await expect(api.payoffs("p1")).resolves.toEqual([payoff]);
    await expect(api.createPayoff("p1", { name: "The key" })).resolves.toEqual(payoff);
    await expect(api.updatePayoff("k", { left_open: true })).resolves.toEqual(payoff);
    expect(fetchMock.mock.calls.map(([url, init]) => [init?.method, url, init?.body])).toEqual([
      ["GET", "/api/projects/p1/payoffs", undefined],
      ["POST", "/api/projects/p1/payoffs", JSON.stringify({ name: "The key" })],
      ["PATCH", "/api/payoffs/k", JSON.stringify({ left_open: true })],
    ]);
    fetchMock.mockImplementation(async () => json({ ok: true }));
    await expect(api.deletePayoff("k")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.lastCall).toEqual(["/api/payoffs/k", expect.objectContaining({ method: "DELETE" })]);
    fetchMock.mockImplementation(async () => json([{ ...payoff, left_open: 0 }]));
    expect((await failure(api.payoffs("p1"))).data).toMatchObject({ code: INVALID_RESPONSE });
  });

  it("uses the checked attachment API and sends uploads as multipart data", async () => {
    const attachment = {
      id: "a1", project_id: "p1", entry_id: "e1", scene_id: null, name: "Map.jpg", caption: "Map",
      kind: "image", content_type: "image/jpeg", bytes: 42, width: 640, height: 480,
      has_thumb: true, position: 0, created_at: "now", updated_at: "now",
    };
    fetchMock.mockResolvedValueOnce(json([attachment]))
      .mockResolvedValueOnce(json({ used: 42, limit: 1_073_741_824, per_file: 20_971_520 }))
      .mockResolvedValueOnce(json(attachment))
      .mockResolvedValueOnce(json(attachment))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ ok: true }));
    await expect(api.listAttachments("p1")).resolves.toEqual([attachment]);
    await expect(api.attachmentUsage()).resolves.toMatchObject({ used: 42 });
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "Map.jpg", { type: "text/plain" });
    await expect(api.uploadAttachment("p1", { entry_id: "e1" }, file, new Blob(["thumb"]), {
      width: 640, height: 480,
    }, "Map")).resolves.toEqual(attachment);
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[2];
    expect(uploadUrl).toBe("/api/projects/p1/attachments");
    expect(uploadInit?.method).toBe("POST");
    expect(uploadInit?.headers).toBeUndefined();
    const form = uploadInit?.body as FormData;
    expect(form.get("entry_id")).toBe("e1");
    expect(form.get("width")).toBe("640");
    expect(form.get("height")).toBe("480");
    expect(form.get("caption")).toBe("Map");
    expect(form.get("file")).toBeInstanceOf(File);
    expect(form.get("thumb")).toBeInstanceOf(Blob);
    await api.updateAttachment("a1", "New caption");
    await api.reorderAttachments({ entry_id: "e1" }, ["a1"]);
    await api.deleteAttachment("a1");
    expect(fetchMock.mock.calls.slice(3).map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/attachments/a1", "PATCH"],
      ["/api/attachments/order", "PUT"],
      ["/api/attachments/a1", "DELETE"],
    ]);
    expect(attachmentUrl("a/1")).toBe("/api/attachments/a%2F1");
    expect(attachmentThumbUrl("a1")).toBe("/api/attachments/a1/thumb");
  });
  it("sends a versioned chapter scene arrangement", async () => {
    fetchMock.mockResolvedValue(json({ version: 4, word_count: 3, updated_at: "now" }));
    await expect(api.arrangeScenes("c1", 3, ["b", "a"])).resolves.toMatchObject({ version: 4 });
    expect(fetchMock).toHaveBeenCalledWith("/api/chapters/c1/scenes/arrangement", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ baseVersion: 3, sceneIds: ["b", "a"] }),
    }));
  });
  it("returns a reply with the expected shape", async () => {
    fetchMock.mockResolvedValue(json([summary]));
    await expect(api.listProjects()).resolves.toEqual([summary]);
  });

  it("keeps fields the page doesn't know about", async () => {
    fetchMock.mockResolvedValue(json({ id: "p1", title: "T", created_at: "x", updated_at: "x" }));
    await expect(api.createProject("T")).resolves.toMatchObject({ id: "p1", created_at: "x" });
  });

  it("reports a reply that isn't JSON as an API error", async () => {
    fetchMock.mockResolvedValue(new Response("<!doctype html><title>Sign in</title>", { status: 200 }));
    const e = await failure(api.listProjects());
    expect(e.status).toBe(200);
    expect(e.data).toMatchObject({ code: INVALID_RESPONSE, detail: "not JSON" });
    expect(describeError(e)).toMatch(/couldn't read/);
  });

  it("reports an empty reply as an API error", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    const e = await failure(api.deleteProject("p1"));
    expect(e.data?.code).toBe(INVALID_RESPONSE);
  });

  it("names where a reply's shape went wrong", async () => {
    fetchMock.mockResolvedValue(json([summary, { ...summary, word_count: "1200" }]));
    const e = await failure(api.listProjects());
    expect(e.data).toMatchObject({ code: INVALID_RESPONSE });
    expect(e.data?.detail).toBe('[1].word_count: expected a number, got "1200"');
  });

  it("rejects a missing field in a nested object", async () => {
    fetchMock.mockResolvedValue(
      json({
        project: { id: "p1", title: "T", created_at: "x", updated_at: "x", target_words: null, target_date: null },
        chapters: [],
      }),
    );
    const e = await failure(api.getProject("p1"));
    expect(e.data?.detail).toBe('project.dialect: expected "american" or "british", got undefined');
  });

  it("rejects an object where a list was expected", async () => {
    fetchMock.mockResolvedValue(json({ projects: [summary] }));
    const e = await failure(api.listProjects());
    expect(e.data?.detail).toBe("response: expected an array, got an object");
  });

  it("rejects null where the type doesn't allow it", async () => {
    fetchMock.mockResolvedValue(
      json({ version: 2, word_count: 10, updated_at: "x", today_words: null }),
    );
    const e = await failure(api.saveChapter("c1", "text", 1));
    expect(e.data?.detail).toBe("today_words: expected a number, got null");
  });

  it("accepts null where the type allows it", async () => {
    fetchMock.mockResolvedValue(json(null));
    await expect(api.lastBookCheck("p1")).resolves.toBeNull();
  });

  it("still reports server errors with the server's message", async () => {
    fetchMock.mockResolvedValue(json({ error: "conflict", version: 5 }, 409));
    const e = await failure(api.saveChapter("c1", "text", 1));
    expect(e.status).toBe(409);
    expect(e.message).toBe("conflict");
    expect(e.data).toEqual({ error: "conflict", version: 5 });
  });

  it("doesn't trust an error reply's shape either", async () => {
    fetchMock.mockResolvedValue(json(["nope"], 500));
    const e = await failure(api.listProjects());
    expect(e.status).toBe(500);
    expect(e.data).toBeNull();
    fetchMock.mockResolvedValue(json({ error: { nested: true } }, 400));
    expect((await failure(api.listProjects())).message).not.toContain("[object");
  });

  it("leaves network failures as TypeErrors", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api.listProjects()).rejects.toBeInstanceOf(TypeError);
  });
});

// A streamed reply that arrives in the given chunks.
function stream(chunks: string[]) {
  const enc = new TextEncoder();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(enc.encode(next));
    },
    cancel() {
      cancelled = true;
    },
  });
  return { response: new Response(body, { status: 200 }), cancelled: () => cancelled };
}

const result: BookCheckResult = {
  summary: "Mostly consistent.",
  findings: [
    {
      kind: "timeline",
      chapter_id: "c2",
      chapter_title: "Two",
      quote: "the next morning",
      conflicts_with: "Chapter 1",
      explanation: "Chapter 1 says a week passes.",
      suggestion: "",
    },
  ],
  chapters_checked: 2,
  words_checked: 5000,
  entries_checked: 4,
  model: "claude",
  cost_usd: 0.12,
  checked_at: "2026-01-01T00:00:00Z",
};

const line = (e: unknown) => `${JSON.stringify(e)}\n`;

describe("streamBookCheck", () => {
  it("delivers each valid event, even when lines are split across chunks", async () => {
    const started = line({ type: "started", reserved_usd: 0.5, chapters: 2, words: 5000 });
    const { response } = stream([started.slice(0, 10), started.slice(10) + line({ type: "progress", seconds: 10 }), line({ type: "result", result })]);
    fetchMock.mockResolvedValue(response);
    const events: BookCheckEvent[] = [];
    await streamBookCheck("p1", {}, (e) => events.push(e));
    expect(events.map((e) => e.type)).toEqual(["started", "progress", "result"]);
    expect(events[2]).toEqual({ type: "result", result });
  });

  it("stops at an event with an unknown type, before calling back", async () => {
    const s = stream([line({ type: "progress", seconds: 10 }), line({ type: "finished" }), line({ type: "result", result })]);
    fetchMock.mockResolvedValue(s.response);
    const onEvent = vi.fn();
    const e = await failure(streamBookCheck("p1", {}, onEvent));
    expect(e.data).toMatchObject({ code: INVALID_RESPONSE, detail: 'type: expected "started" or "progress" or "result" or "error", got "finished"' });
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(s.cancelled()).toBe(true);
  });

  it("rejects an event whose fields are the wrong shape", async () => {
    fetchMock.mockResolvedValue(stream([line({ type: "progress", seconds: "ten" })]).response);
    const onEvent = vi.fn();
    const e = await failure(streamBookCheck("p1", {}, onEvent));
    expect(e.data?.detail).toBe('seconds: expected a number, got "ten"');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("rejects a result whose findings are malformed", async () => {
    const bad = { ...result, findings: [{ ...result.findings[0], kind: "vibes" }] };
    fetchMock.mockResolvedValue(stream([line({ type: "result", result: bad })]).response);
    const onEvent = vi.fn();
    const e = await failure(streamBookCheck("p1", {}, onEvent));
    expect(e.data?.detail).toBe('result.findings[0].kind: expected "contradiction" or "timeline" or "bible", got "vibes"');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("rejects a line that isn't JSON", async () => {
    fetchMock.mockResolvedValue(stream(["{not json}\n"]).response);
    const onEvent = vi.fn();
    const e = await failure(streamBookCheck("p1", {}, onEvent));
    expect(e.data).toMatchObject({ code: INVALID_RESPONSE, detail: "not JSON" });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("rejects a reply cut off partway through a line", async () => {
    const full = line({ type: "result", result });
    fetchMock.mockResolvedValue(stream([line({ type: "progress", seconds: 10 }), full.slice(0, 40)]).response);
    const onEvent = vi.fn();
    const e = await failure(streamBookCheck("p1", {}, onEvent));
    expect(e.data?.code).toBe(INVALID_RESPONSE);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it("reports refusals before the stream starts like any other request", async () => {
    fetchMock.mockResolvedValue(json({ error: "Daily limit reached", code: "daily_limit" }, 429));
    const e = await failure(streamBookCheck("p1", {}, vi.fn()));
    expect(e.status).toBe(429);
    expect(e.message).toBe("Daily limit reached");
  });
});
