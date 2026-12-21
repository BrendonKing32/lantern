import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import type { Env } from "./env";
import { readBackup, restoreObjects, runScheduledBackup } from "./backups";
import { OFFSITE_CRON, offsiteConfig, offsiteName, runScheduledOffsitePush } from "./offsite";
import { backupStatus } from "./handlers/backups";
import type { BackupStatus } from "../shared/types";
import { memoryR2, sqliteD1 } from "./testing/d1";
import { allowMd5Digest, fakeS3, md5Base64, md5Hex } from "./testing/s3";

const SECRET = "s3cr3t-value-never-logged";
const KEY_ID = "key-id-123";
const CONFIGURED = {
  OFFSITE_ENDPOINT: "https://s3.example.test",
  OFFSITE_BUCKET: "lantern-offsite",
  OFFSITE_REGION: "us-west-004",
  OFFSITE_ACCESS_KEY_ID: KEY_ID,
  OFFSITE_SECRET_ACCESS_KEY: SECRET,
};

function setup(vars: Record<string, string> = CONFIGURED) {
  const db = sqliteD1();
  const BUCKET = memoryR2();
  const BACKUPS = memoryR2();
  const env = { DB: db, BUCKET, BACKUPS, ...vars } as unknown as Env;
  return { db, BUCKET, BACKUPS, env };
}

function addChapter(bucket: ReturnType<typeof memoryR2>, id: string, text: string) {
  return bucket.put(`projects/p1/chapters/${id}.md`, text, {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    customMetadata: { version: "3" },
  });
}

const offsiteRuns = (db: ReturnType<typeof sqliteD1>) =>
  db.raw.prepare("SELECT backup_id, state, uploaded, remaining, reason FROM offsite_runs ORDER BY started_at").all();

let s3: ReturnType<typeof fakeS3>;
beforeEach(() => {
  s3 = fakeS3();
  vi.stubGlobal("fetch", s3.fetch);
  allowMd5Digest();
});

afterEach(() => {
  // The Worker's key can't delete off-site, and it never tries to.
  expect(s3.requests.filter((r) => !["GET", "PUT"].includes(r.method))).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("off-site configuration", () => {
  it("is off with nothing set, and names what's missing or wrong without values", () => {
    expect(offsiteConfig({})).toEqual({ state: "off" });
    expect(offsiteConfig({ OFFSITE_REGION: "auto", OFFSITE_NAME: "Backblaze B2" })).toEqual({ state: "off" });
    expect(offsiteConfig({ ...CONFIGURED, OFFSITE_BUCKET: " " }))
      .toEqual({ state: "incomplete", problem: "OFFSITE_BUCKET is missing" });
    expect(offsiteConfig({ OFFSITE_ACCESS_KEY_ID: KEY_ID, OFFSITE_SECRET_ACCESS_KEY: SECRET }))
      .toEqual({ state: "incomplete", problem: "OFFSITE_ENDPOINT, OFFSITE_BUCKET are missing" });
    expect(offsiteConfig({ ...CONFIGURED, OFFSITE_ENDPOINT: "http://s3.example.test" }))
      .toEqual({ state: "incomplete", problem: "OFFSITE_ENDPOINT must be an https:// address with no path" });
    expect(offsiteConfig({ ...CONFIGURED, OFFSITE_REGION: "" })).toMatchObject({ state: "on", region: "auto" });
  });
});

describe("pushing nightly backups off-site", () => {
  it("does nothing at all when the off-site copy isn't set up", async () => {
    const { db, BUCKET, env } = setup({});
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env);
    expect(s3.fetch).not.toHaveBeenCalled();
    expect(offsiteRuns(db)).toEqual([]);
  });

  it("records a partly set-up copy as not configured, naming the setting but no value", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, BUCKET, env } = setup({ ...CONFIGURED, OFFSITE_BUCKET: "" });
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env);
    expect(s3.fetch).not.toHaveBeenCalled();
    expect(offsiteRuns(db)).toEqual([{ backup_id: null, state: "failed", uploaded: 0, remaining: null, reason: "not_configured" }]);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("off-site backup not configured: OFFSITE_BUCKET is missing");
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(KEY_ID);
  });

  it("pushes every file, then the database, then the manifest, each signed and with its MD5", async () => {
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await addChapter(BUCKET, "c2", "Chapter two, with “quotes”.");
    await BUCKET.put("projects/p1/attachments/a1", "PNG bytes", {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { name: "Map.png" },
    });
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    const backupId = "2026-12-20T03-17-00-000Z";

    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));

    const puts = s3.puts();
    expect(puts).toHaveLength(5);
    expect(puts.slice(0, 3).sort()).toEqual([
      `objects/projects/p1/attachments/a1/${md5Hex("PNG bytes")}`,
      `objects/projects/p1/chapters/c1.md/${md5Hex("Chapter one.")}`,
      `objects/projects/p1/chapters/c2.md/${md5Hex("Chapter two, with “quotes”.")}`,
    ]);
    expect(puts.slice(3)).toEqual([`nights/${backupId}/database.sql`, `nights/${backupId}/manifest.json`]);
    for (const request of s3.requests) {
      expect(request.headers.get("authorization")).toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=${KEY_ID}/\\d{8}/us-west-004/s3/aws4_request`));
      expect(request.headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
    }
    for (const request of s3.requests.filter((r) => r.method === "PUT")) {
      expect(request.headers.get("content-md5")).toBe(md5Base64(request.body));
    }
    expect(s3.objects.get(`objects/projects/p1/attachments/a1/${md5Hex("PNG bytes")}`)?.contentType).toBe("image/png");

    const sql = s3.objects.get(`nights/${backupId}/database.sql`)!.body;
    expect(sql).toContain("-- Lantern D1 backup.");
    const manifest = JSON.parse(s3.objects.get(`nights/${backupId}/manifest.json`)!.body);
    expect(manifest).toMatchObject({
      format: 1,
      backup_id: backupId,
      created_at: "2026-12-20T03:17:00.000Z",
      database_md5: md5Hex(sql),
    });
    expect(manifest.objects).toHaveLength(3);
    expect(manifest.objects).toContainEqual({
      key: "projects/p1/attachments/a1",
      md5: md5Hex("PNG bytes"),
      size: 9,
      http_metadata: { contentType: "image/png" },
      custom_metadata: { name: "Map.png" },
    });
    expect(manifest.objects).toContainEqual(expect.objectContaining({
      key: "projects/p1/chapters/c2.md",
      size: new TextEncoder().encode("Chapter two, with “quotes”.").byteLength,
      custom_metadata: { version: "3" },
    }));
    expect(offsiteRuns(db)).toEqual([{ backup_id: backupId, state: "done", uploaded: 5, remaining: 0, reason: null }]);
  });

  it("uploads only what changed on a later night, and nothing once a night is pushed", async () => {
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await addChapter(BUCKET, "c2", "Chapter two.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));

    // The next hour, with the same backup, makes no request at all.
    s3.requests.length = 0;
    s3.fetch.mockClear();
    await runScheduledOffsitePush(env, new Date("2026-12-20T04:47:00Z"));
    expect(s3.fetch).not.toHaveBeenCalled();

    await addChapter(BUCKET, "c2", "Chapter two, revised.");
    await runScheduledBackup(env, new Date("2026-12-21T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-21T03:47:00Z"));
    expect(s3.puts()).toEqual([
      `objects/projects/p1/chapters/c2.md/${md5Hex("Chapter two, revised.")}`,
      "nights/2026-12-21T03-17-00-000Z/database.sql",
      "nights/2026-12-21T03-17-00-000Z/manifest.json",
    ]);
    const manifest = JSON.parse(s3.objects.get("nights/2026-12-21T03-17-00-000Z/manifest.json")!.body);
    expect(manifest.objects.map((o: { key: string; md5: string }) => [o.key, o.md5]).sort()).toEqual([
      ["projects/p1/chapters/c1.md", md5Hex("Chapter one.")],
      ["projects/p1/chapters/c2.md", md5Hex("Chapter two, revised.")],
    ]);
    expect(offsiteRuns(db).map((run) => (run as { state: string }).state)).toEqual(["done", "done"]);
  });

  it("reads every page of the off-site listing", async () => {
    s3 = fakeS3({ pageSize: 2 });
    vi.stubGlobal("fetch", s3.fetch);
    const { BUCKET, env } = setup();
    for (let i = 0; i < 5; i++) await addChapter(BUCKET, `c${i}`, `Chapter ${i}.`);
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));
    await addChapter(BUCKET, "c0", "Chapter zero, revised.");
    await runScheduledBackup(env, new Date("2026-12-21T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-21T03:47:00Z"));
    expect(s3.puts().filter((key) => key.startsWith("objects/"))).toHaveLength(6);
  });

  it("stops at the run's limit without a manifest, and finishes in the next run", async () => {
    const { db, BUCKET, env } = setup();
    for (let i = 0; i < 302; i++) await addChapter(BUCKET, `c${i}`, `Chapter ${i}.`);
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    const night = "nights/2026-12-20T03-17-00-000Z/";

    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));
    expect(s3.puts()).toHaveLength(300);
    expect([...s3.objects.keys()].filter((key) => key.startsWith(night))).toEqual([]);
    expect(offsiteRuns(db)).toEqual([
      { backup_id: "2026-12-20T03-17-00-000Z", state: "partial", uploaded: 300, remaining: 2, reason: null },
    ]);

    s3.requests.length = 0;
    await runScheduledOffsitePush(env, new Date("2026-12-20T04:47:00Z"));
    expect(s3.puts()).toHaveLength(4);
    expect(s3.puts().slice(2)).toEqual([`${night}database.sql`, `${night}manifest.json`]);
    expect(JSON.parse(s3.objects.get(`${night}manifest.json`)!.body).objects).toHaveLength(302);
    expect(offsiteRuns(db).at(-1)).toMatchObject({ state: "done", uploaded: 4, remaining: 0 });
  });

  it("records a refused key, a damaged upload and an unreachable provider, with no manifest", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));

    s3.answer = () => new Response("<Error><Code>AccessDenied</Code><Message>no</Message></Error>", { status: 403 });
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));

    s3.answer = null;
    const listing = s3.fetch.getMockImplementation()!;
    s3.fetch.mockImplementation(async (input: Request) => {
      if (input.method !== "PUT") return listing(input);
      s3.requests.push({ method: "PUT", key: "", query: new URLSearchParams(), headers: input.headers, body: "" });
      return new Response("<Error><Code>BadDigest</Code></Error>", { status: 400 });
    });
    await runScheduledOffsitePush(env, new Date("2026-12-20T04:47:00Z"));

    s3.fetch.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    await runScheduledOffsitePush(env, new Date("2026-12-20T05:47:00Z"));

    expect(offsiteRuns(db)).toEqual([
      { backup_id: "2026-12-20T03-17-00-000Z", state: "failed", uploaded: 0, remaining: null, reason: "refused" },
      { backup_id: "2026-12-20T03-17-00-000Z", state: "failed", uploaded: 0, remaining: null, reason: "failed" },
      { backup_id: "2026-12-20T03-17-00-000Z", state: "failed", uploaded: 0, remaining: null, reason: "unreachable" },
    ]);
    expect([...s3.objects.keys()].filter((key) => key.endsWith("manifest.json"))).toEqual([]);
    const logged = errors.mock.calls.map((call) => String(call[0]));
    expect(logged).toEqual([
      "off-site backup failed: GET answered 403 AccessDenied",
      "off-site backup failed: PUT answered 400 BadDigest",
      "off-site backup failed: couldn't reach the provider (GET)",
    ]);
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(new RegExp(`${SECRET}|${KEY_ID}|chapters|s3\\.example`));
  });

  it("fails clearly, uploading nothing, when a backed-up file has no MD5", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, BUCKET, BACKUPS, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    const head = BACKUPS.head.bind(BACKUPS);
    BACKUPS.head = async (key: string) => {
      const object = await head(key);
      return object && key.endsWith("c1.md") ? { ...object, checksums: {} as never } : object;
    };
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));
    expect(s3.puts()).toEqual([]);
    expect(offsiteRuns(db)).toEqual([
      { backup_id: "2026-12-20T03-17-00-000Z", state: "failed", uploaded: 0, remaining: null, reason: "failed" },
    ]);
    expect(String(errors.mock.calls[0][0])).toBe("off-site backup: projects/p1/chapters/c1.md has no MD5");
  });

  it("counts a night whose manifest is already off-site as pushed, without uploading again", async () => {
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));
    // A restored database no longer remembers the push; the manifest off-site still does.
    db.raw.exec("DELETE FROM offsite_runs");
    s3.requests.length = 0;
    await runScheduledOffsitePush(env, new Date("2026-12-20T04:47:00Z"));
    expect(s3.puts()).toEqual([]);
    expect(offsiteRuns(db)).toEqual([
      { backup_id: "2026-12-20T03-17-00-000Z", state: "done", uploaded: 0, remaining: 0, reason: null },
    ]);
  });

  it("keeps a month of runs and always the latest done one", async () => {
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");
    await runScheduledBackup(env, new Date("2026-10-01T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-10-01T03:47:00Z"));
    db.raw.exec(`INSERT INTO offsite_runs (id, backup_id, started_at, finished_at, state, reason)
      VALUES ('2026-10-02T00:00:00.000Z', NULL, '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z', 'failed', 'refused')`);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    s3.answer = () => new Response("", { status: 403 });
    await runScheduledOffsitePush({ ...env, OFFSITE_BUCKET: "" } as Env, new Date("2026-12-20T03:47:00Z"));
    expect(errors).toHaveBeenCalled();
    expect(db.raw.prepare("SELECT started_at, state FROM offsite_runs ORDER BY started_at").all()).toEqual([
      { started_at: "2026-10-01T03:47:00.000Z", state: "done" },
      { started_at: "2026-12-20T03:47:00.000Z", state: "failed" },
    ]);
  });
});

describe("off-site status for the shelf", () => {
  const status = async (env: Env): Promise<BackupStatus> =>
    (await backupStatus(new Request("http://x/api/backups/status"), env)).json();

  it("is null when no off-site copy is set up", async () => {
    const { env } = setup({ OFFSITE_REGION: "auto" });
    expect((await status(env)).offsite).toBeNull();
  });

  it("names the provider, or the endpoint's host when it has no name", () => {
    expect(offsiteName({ ...CONFIGURED, OFFSITE_NAME: "Backblaze B2" })).toBe("Backblaze B2");
    expect(offsiteName(CONFIGURED)).toBe("s3.example.test");
    expect(offsiteName({ OFFSITE_ENDPOINT: "not a url" })).toBe("the off-site bucket");
  });

  it("gives the setting that's missing, never a value", async () => {
    const { env } = setup({ ...CONFIGURED, OFFSITE_BUCKET: "", OFFSITE_NAME: "Backblaze B2" });
    const offsite = (await status(env)).offsite;
    expect(offsite).toEqual({
      name: "Backblaze B2",
      problem: "OFFSITE_BUCKET is missing",
      last_done: null,
      last_run: null,
      first_run_at: null,
    });
    expect(JSON.stringify(offsite)).not.toMatch(new RegExp(`${SECRET}|${KEY_ID}`));
  });

  it("reports the last done push, the latest run and the first on record", async () => {
    const { BUCKET, env } = setup({ ...CONFIGURED, OFFSITE_NAME: "Backblaze B2" });
    for (let i = 0; i < 301; i++) await addChapter(BUCKET, `c${i}`, `Chapter ${i}.`);
    await runScheduledBackup(env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-20T03:47:00Z"));
    await runScheduledOffsitePush(env, new Date("2026-12-20T04:47:00Z"));
    await addChapter(BUCKET, "c0", "Chapter zero, revised.");
    await runScheduledBackup(env, new Date("2026-12-21T03:17:00Z"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    s3.answer = () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    await runScheduledOffsitePush(env, new Date("2026-12-21T03:47:00Z"));

    expect((await status(env)).offsite).toEqual({
      name: "Backblaze B2",
      problem: null,
      last_done: {
        backup_id: "2026-12-20T03-17-00-000Z",
        started_at: "2026-12-20T04:47:00.000Z",
        finished_at: expect.any(String),
        state: "done",
        reason: null,
        remaining: 0,
      },
      last_run: {
        backup_id: "2026-12-21T03-17-00-000Z",
        started_at: "2026-12-21T03:47:00.000Z",
        finished_at: expect.any(String),
        state: "failed",
        reason: "refused",
        remaining: null,
      },
      first_run_at: "2026-12-20T03:47:00.000Z",
    });
  });
});

describe("fetching an off-site night back into lantern-backups", () => {
  const NIGHT = "2026-12-20T03-17-00-000Z";
  const FILES: [string, string, { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> }][] = [
    ["projects/p1/chapters/c1.md", "Chapter one.", { httpMetadata: { contentType: "text/markdown; charset=utf-8" }, customMetadata: { version: "3" } }],
    ["projects/p1/chapters/c1/history/h1.md", "Chapter.", {}],
    ["projects/p1/attachments/a1", "PNG bytes", { httpMetadata: { contentType: "image/png" }, customMetadata: { name: "harbour map.png" } }],
  ];

  /** A night pushed off-site from one account, and a second, empty account to bring it back into. */
  async function pushedNight() {
    const first = setup();
    for (const [key, text, options] of FILES) await first.BUCKET.put(key, text, options);
    await runScheduledBackup(first.env, new Date("2026-12-20T03:17:00Z"));
    await runScheduledOffsitePush(first.env, new Date("2026-12-20T03:47:00Z"));
    const sql = first.BACKUPS.objects.get(`backups/${NIGHT}/database.sql`) as string;
    const fresh = setup({ ...CONFIGURED, OFFSITE_NAME: "Backblaze B2" });
    const call = (path: string, method = "GET", data?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), { ...fresh.env, DEV_BYPASS: "true" } as Env, {} as ExecutionContext);
    return { ...fresh, sql, call };
  }

  async function fetchAll(call: Awaited<ReturnType<typeof pushedNight>>["call"], limit: number) {
    let offset: number | null = 0;
    const batches = [];
    while (offset !== null) {
      const res = await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT, offset, limit });
      expect(res.status).toBe(200);
      const batch = await res.json() as { fetched: number; total: number; next: number | null };
      batches.push(batch);
      offset = batch.next;
    }
    return batches;
  }

  it("lists complete nights, newest first, and leaves out one still being pushed", async () => {
    const { call } = await pushedNight();
    s3.objects.set("nights/2026-12-21T03-17-00-000Z/database.sql", { body: "partial", contentType: null });
    const res = await call("/api/backups/offsite");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      nights: [{ id: NIGHT, created_at: "2026-12-20T03:17:00.000Z", chapter_count: 0, attachment_count: 0, object_count: 3 }],
    });
  });

  it("copies a night back in batches, then restores it with chapter versions and attachment names intact", async () => {
    const { env, BUCKET, BACKUPS, sql, call } = await pushedNight();
    const batches = await fetchAll(call, 2);
    expect(batches).toEqual([{ fetched: 2, total: 3, next: 2 }, { fetched: 1, total: 3, next: null }]);
    expect(BACKUPS.objects.get(`backups/${NIGHT}/database.sql`)).toEqual(new TextEncoder().encode(sql));

    const backup = await readBackup(env.BACKUPS, NIGHT);
    expect(backup).toMatchObject({ id: NIGHT, created_at: "2026-12-20T03:17:00.000Z" });
    expect(backup!.keys.sort()).toEqual(FILES.map(([key]) => key).sort());
    await restoreObjects(env, backup!, 0, 100);
    for (const [key, text, options] of FILES) {
      const restored = await BUCKET.get(key);
      expect(BUCKET.objects.get(key)).toBe(text);
      expect(restored?.customMetadata ?? {}).toEqual(options.customMetadata ?? {});
      expect(restored?.httpMetadata?.contentType).toBe(options.httpMetadata?.contentType);
    }
  });

  it("can run again from the start after stopping partway", async () => {
    const { env, call } = await pushedNight();
    expect((await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT, offset: 0, limit: 1 })).status).toBe(200);
    expect(await readBackup(env.BACKUPS, NIGHT)).toBeNull();
    await fetchAll(call, 200);
    expect(await readBackup(env.BACKUPS, NIGHT)).not.toBeNull();
  });

  it("refuses a damaged or missing file, and copies no manifest", async () => {
    const { env, call } = await pushedNight();
    const chapter = `objects/projects/p1/chapters/c1.md/${md5Hex("Chapter one.")}`;
    s3.objects.set(chapter, { body: "Chapter one, garbled.", contentType: null });
    const damaged = await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT });
    expect(damaged.status).toBe(422);
    expect((await damaged.json() as { error: string }).error).toContain("doesn't match its MD5");

    s3.objects.delete(chapter);
    const missing = await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT });
    expect(missing.status).toBe(422);
    expect((await missing.json() as { error: string }).error).toContain("is missing projects/p1/chapters/c1.md");
    expect(await readBackup(env.BACKUPS, NIGHT)).toBeNull();
  });

  it("refuses a missing night, a backup already in lantern-backups, and a request without confirm", async () => {
    const { call } = await pushedNight();
    const other = "2026-01-01T03-17-00-000Z";
    expect((await call(`/api/backups/offsite/${other}/fetch`, "POST", { confirm: other })).status).toBe(404);
    expect((await call("/api/backups/offsite/not-a-night/fetch", "POST", { confirm: "not-a-night" })).status).toBe(404);
    expect((await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { offset: 0 })).status).toBe(400);

    await fetchAll(call, 200);
    const again = await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT });
    expect(again.status).toBe(409);
    expect((await again.json() as { error: string }).error).toContain("already has a complete backup");
  });

  it("refuses a manifest that names a key outside Lantern's own", async () => {
    const { call } = await pushedNight();
    const key = `nights/${NIGHT}/manifest.json`;
    const manifest = JSON.parse(s3.objects.get(key)!.body);
    manifest.objects[0].key = "projects/p1/../../escape";
    s3.objects.set(key, { body: JSON.stringify(manifest), contentType: null });
    const res = await call(`/api/backups/offsite/${NIGHT}/fetch`, "POST", { confirm: NIGHT });
    expect(res.status).toBe(422);
    expect(((await (await call("/api/backups/offsite")).json()) as { nights: unknown[] }).nights).toEqual([]);
  });

  it("says when no off-site copy is set up, or the provider refuses the key", async () => {
    const { env } = setup({});
    const res = await worker.fetch(new Request("https://lantern.test/api/backups/offsite"), { ...env, DEV_BYPASS: "true" } as Env, {} as ExecutionContext);
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toContain("No off-site copy is set up");

    const { call } = await pushedNight();
    s3.answer = () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    const refused = await call("/api/backups/offsite");
    expect(refused.status).toBe(502);
    expect((await refused.json() as { error: string }).error).toBe("Lantern couldn't sign in to Backblaze B2. Check the off-site key.");
  });
});

describe("the hourly and nightly crons", () => {
  async function runCron(cron: string, env: Env) {
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    worker.scheduled({ cron, scheduledTime: Date.now(), noRetry() {} } as ScheduledController, env, ctx);
    await Promise.all(waits);
  }

  it("runs only the off-site push hourly, and only the nightly backup at 03:17", async () => {
    const { db, BUCKET, env } = setup();
    await addChapter(BUCKET, "c1", "Chapter one.");

    await runCron("17 3 * * *", env);
    expect(s3.fetch).not.toHaveBeenCalled();
    expect(db.raw.prepare("SELECT complete FROM backup_runs").all()).toEqual([{ complete: 1 }]);

    await runCron(OFFSITE_CRON, env);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM backup_runs").get()).toEqual({ n: 1 });
    expect(s3.puts().at(-1)).toMatch(/^nights\/.*\/manifest\.json$/);
    expect(offsiteRuns(db)).toMatchObject([{ state: "done" }]);
  });
});
