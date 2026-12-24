import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../worker/index";
import { runScheduledBackup } from "../worker/backups";
import { runScheduledOffsitePush } from "../worker/offsite";
import { memoryR2 } from "../worker/testing/d1";
import { allowMd5Digest, fakeS3 } from "../worker/testing/s3";
import { sqliteD1 } from "../worker/testing/d1";
import { parseArgs, restore } from "./restore-backup.mjs";

// An R2 double that keeps bodies, versions and both kinds of metadata, as a restore must.
function metadataBucket() {
  type Stored = { text: string; version: string; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> };
  const objects = new Map<string, Stored>();
  let nextVersion = 1;
  const bucket = {
    objects,
    async put(key: string, value: string | ReadableStream, options: R2PutOptions = {}) {
      const text = typeof value === "string" ? value : await new Response(value).text();
      objects.set(key, {
        text,
        version: `v${nextVersion++}`,
        httpMetadata: options.httpMetadata as R2HTTPMetadata | undefined,
        customMetadata: options.customMetadata,
      });
      return {};
    },
    async get(key: string) {
      const stored = objects.get(key);
      if (!stored) return null;
      return {
        key,
        version: stored.version,
        body: new Response(stored.text).body,
        text: async () => stored.text,
        httpMetadata: stored.httpMetadata,
        customMetadata: stored.customMetadata,
      };
    },
    /** Metadata only, as R2's head(): no body to read. */
    async head(key: string) {
      const stored = objects.get(key);
      if (!stored) return null;
      return { key, version: stored.version, httpMetadata: stored.httpMetadata, customMetadata: stored.customMetadata };
    },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return {
        objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, { version }]) => ({ key, version })),
        truncated: false,
      };
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
  };
  return bucket;
}

const CHAPTER = "projects/p/chapters/c.md";
const ATTACHMENT = "projects/p/attachments/a";
const LIVE_FILES: [string, string, R2PutOptions][] = [
  [CHAPTER, "It was a dark night.", { httpMetadata: { contentType: "text/markdown; charset=utf-8" }, customMetadata: { version: "3" } }],
  ["projects/p/chapters/c/history/h1.md", "It was a night.", { httpMetadata: { contentType: "text/markdown; charset=utf-8" } }],
  ["projects/p/chapters/c/claude-draft.md", "It was a dark, stormy night.", {}],
  ["projects/p/milestones/m/c.md", "First draft text.", { customMetadata: { version: "2" } }],
  [ATTACHMENT, "png bytes", { httpMetadata: { contentType: "image/png" }, customMetadata: { name: "harbour map.png" } }],
  ["projects/p/letters/l.md", "Dear Agent,", {}],
];

async function setup() {
  const db = sqliteD1();
  db.raw.exec(`
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026-11-01T00:00:00.000Z', '2026');
    INSERT INTO chapters (id, project_id, title, position, version, created_at, updated_at) VALUES ('c', 'p', 'One', 0, 3, '2026', '2026');
  `);
  const live = metadataBucket();
  const backups = metadataBucket();
  for (const [key, text, options] of LIVE_FILES) await live.put(key, text, options);
  const env = {
    DB: db,
    BUCKET: live,
    BACKUPS: backups,
    ASSETS: { fetch: async () => new Response() },
    DEV_BYPASS: "true",
  } as unknown as Env;
  await runScheduledBackup(env, new Date("2026-12-04T03:17:00.000Z"));
  const fetch = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env, {} as ExecutionContext);
  return { db, live, backups, env, fetch };
}

const quiet = { log: () => {}, env: {} };
const ID = "2026-12-04T03-17-00-000Z";

describe("restoring a backup's files", () => {
  it("puts every kind of file back with its metadata and keeps newer files", async () => {
    const { live, fetch } = await setup();
    const before = structuredClone([...live.objects].map(([key, { text, httpMetadata, customMetadata }]) => [key, { text, httpMetadata, customMetadata }]));
    // The disaster: a chapter overwritten, an attachment lost, and a file made since the backup.
    await live.put(CHAPTER, "ruined", { customMetadata: { version: "9" } });
    await live.delete(ATTACHMENT);
    await live.put("projects/p/chapters/c/history/h2.md", "written after the backup", {});

    const ask = vi.fn().mockResolvedValue(` ${ID}\n`);
    const restored = await restore({ url: "https://lantern.test", backup: "", yes: false }, { ...quiet, fetch, ask });

    expect(restored).toBe(LIVE_FILES.length);
    expect(ask).toHaveBeenCalledOnce();
    for (const [key, stored] of before as [string, object][]) {
      const { text, httpMetadata, customMetadata } = live.objects.get(key)!;
      expect({ text, httpMetadata, customMetadata }).toEqual(stored);
    }
    expect(live.objects.get(CHAPTER)?.customMetadata).toEqual({ version: "3" });
    expect(live.objects.get(ATTACHMENT)?.httpMetadata).toEqual({ contentType: "image/png" });
    expect(live.objects.get("projects/p/chapters/c/history/h2.md")?.text).toBe("written after the backup");
  });

  it("restores in batches", async () => {
    const { live, backups, env, fetch } = await setup();
    for (let i = 0; i < 150; i++) await live.put(`projects/p/chapters/c/history/extra${i}.md`, `copy ${i}`, {});
    await runScheduledBackup(env, new Date("2026-12-05T03:17:00.000Z"));
    for (const key of live.objects.keys()) await live.put(key, "lost", {});
    const log = vi.fn();

    const restored = await restore({ url: "https://lantern.test", backup: "2026-12-05T03-17-00-000Z", yes: true }, { env: {}, log, fetch });

    expect(restored).toBe(156);
    expect(log).toHaveBeenCalledWith("  100 of 156 restored");
    expect(live.objects.get("projects/p/chapters/c/history/extra149.md")?.text).toBe("copy 149");
    expect(backups.objects.size).toBeGreaterThan(0);
  });

  it("restores nothing when the typed id doesn't match", async () => {
    const { live, fetch } = await setup();
    await live.put(CHAPTER, "kept", {});

    await expect(restore({ url: "https://lantern.test", backup: ID, yes: false }, { ...quiet, fetch, ask: async () => "nope" }))
      .rejects.toThrow("The id didn't match, so nothing was restored.");
    expect(live.objects.get(CHAPTER)?.text).toBe("kept");
  });

  it("refuses a restore without the id as confirmation, and a backup that isn't there", async () => {
    const { fetch } = await setup();
    const post = (id: string, payload: unknown) =>
      fetch(`https://lantern.test/api/backups/${id}/restore-files`, { method: "POST", body: JSON.stringify(payload) });

    expect((await post(ID, { offset: 0 })).status).toBe(400);
    expect((await post(ID, { confirm: ID, limit: 500 })).status).toBe(400);
    const missing = await post("2026-01-01T00-00-00-000Z", { confirm: "2026-01-01T00-00-00-000Z" });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("There's no complete backup");
    expect((await fetch("https://lantern.test/api/backups/not-an-id")).status).toBe(404);
  });

  it("refuses a backup that lists a key outside Lantern's own", async () => {
    const { backups, fetch } = await setup();
    await backups.put(`backups/${ID}/r2-objects.json`, JSON.stringify(["projects/p/../../escape", ...LIVE_FILES.slice(1).map(([key]) => key)]));

    const res = await fetch(`https://lantern.test/api/backups/${ID}`);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("lists an object Lantern doesn't restore");
  });

  it("says when Cloudflare Access answers instead of Lantern, and sends the service token", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("<html>Sign in</html>", { status: 302, headers: { "content-type": "text/html" } }));
    await expect(restore(
      { url: "https://lantern.test", backup: ID, yes: true },
      { log: () => {}, fetch, env: { LANTERN_ACCESS_CLIENT_ID: "id.access", LANTERN_ACCESS_CLIENT_SECRET: "secret" } },
    )).rejects.toThrow("set LANTERN_ACCESS_CLIENT_ID and LANTERN_ACCESS_CLIENT_SECRET");
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "secret" });
  });

  it("reads its options", () => {
    expect(parseArgs(["--url", "https://lantern.test/", "--backup", ID, "--yes"])).toEqual({ url: "https://lantern.test", backup: ID, offsite: null, yes: true });
    expect(parseArgs(["--url", "x", "--offsite", ID])).toMatchObject({ backup: "", offsite: ID });
    expect(parseArgs(["--url", "x", "--offsite", "--yes"])).toMatchObject({ offsite: "", yes: true });
    expect(() => parseArgs(["--url", "x", "--backup", ID, "--offsite"])).toThrow("Use --backup or --offsite, not both");
    expect(() => parseArgs([])).toThrow("--url is required");
    expect(() => parseArgs(["--url", "x", "--force"])).toThrow("Unknown option --force");
  });
});

describe("restoring from the off-site copy", () => {
  const OFFSITE = {
    OFFSITE_ENDPOINT: "https://s3.example.test",
    OFFSITE_BUCKET: "lantern-offsite",
    OFFSITE_REGION: "auto",
    OFFSITE_ACCESS_KEY_ID: "key-id",
    OFFSITE_SECRET_ACCESS_KEY: "secret",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The Cloudflare account is lost after a night reaches the off-site copy; Lantern is deployed anew. */
  async function newAccount() {
    const s3 = fakeS3();
    vi.stubGlobal("fetch", s3.fetch);
    allowMd5Digest();
    const old = { DB: sqliteD1(), BUCKET: metadataBucket(), BACKUPS: memoryR2(), ...OFFSITE } as unknown as Env;
    for (const [key, text, options] of LIVE_FILES) await (old.BUCKET as unknown as ReturnType<typeof metadataBucket>).put(key, text, options);
    await runScheduledBackup(old, new Date("2026-12-04T03:17:00.000Z"));
    await runScheduledOffsitePush(old, new Date("2026-12-04T03:47:00.000Z"));
    expect(s3.puts().at(-1)).toBe(`nights/${ID}/manifest.json`);

    const live = metadataBucket();
    const env = {
      DB: sqliteD1(),
      BUCKET: live,
      BACKUPS: memoryR2(),
      ASSETS: { fetch: async () => new Response() },
      DEV_BYPASS: "true",
      ...OFFSITE,
    } as unknown as Env;
    const fetch = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env, {} as ExecutionContext);
    return { live, fetch };
  }

  it("copies the night into lantern-backups, gives the database step, then restores every file", async () => {
    const { live, fetch } = await newAccount();
    const log = vi.fn();
    const ask = vi.fn().mockResolvedValue(ID);

    const restored = await restore({ url: "https://lantern.test", backup: "", offsite: ID, yes: false }, { env: {}, log, fetch, ask });

    expect(restored).toBe(LIVE_FILES.length);
    const lines = log.mock.calls.map(([line]) => line as string);
    expect(lines).toContain(`  ${LIVE_FILES.length} of ${LIVE_FILES.length} copied`);
    expect(lines).toContain(`  npx wrangler r2 object get lantern-backups/backups/${ID}/database.sql --remote --file database.sql`);
    // The database step comes before the prompt that restores the files.
    expect(ask).toHaveBeenCalledWith("Type the backup id to restore its files: ");
    for (const [key, text, options] of LIVE_FILES) {
      const stored = live.objects.get(key)!;
      expect(stored.text).toBe(text);
      expect(stored.customMetadata ?? {}).toEqual(options.customMetadata ?? {});
      expect(stored.httpMetadata?.contentType).toBe((options.httpMetadata as R2HTTPMetadata | undefined)?.contentType);
    }

    // Run again, it uses the copy already in lantern-backups.
    log.mockClear();
    await restore({ url: "https://lantern.test", backup: "", offsite: ID, yes: true }, { env: {}, log, fetch });
    expect(log).toHaveBeenCalledWith("  lantern-backups already has it complete; using that copy.");
  });

  it("lists the nights to choose from when none is named", async () => {
    const { live, fetch } = await newAccount();
    const log = vi.fn();
    const ask = vi.fn().mockResolvedValueOnce("1").mockResolvedValueOnce(ID);

    await restore({ url: "https://lantern.test", backup: "", offsite: "", yes: false }, { env: {}, log, fetch, ask });

    expect(log).toHaveBeenCalledWith(`  1. ${ID}  ${LIVE_FILES.length} files, 0 chapters, 0 attachments`);
    expect(ask).toHaveBeenNthCalledWith(1, "Type the number or id of the night to restore: ");
    expect(live.objects.get(CHAPTER)?.text).toBe("It was a dark night.");

    await expect(restore({ url: "https://lantern.test", backup: "", offsite: "", yes: true }, { env: {}, log, fetch, ask: async () => "7" }))
      .rejects.toThrow("That isn't one of the nights listed");
  });
});
