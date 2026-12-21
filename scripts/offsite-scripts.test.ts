import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { runScheduledBackup } from "../worker/backups";
import { runScheduledOffsitePush } from "../worker/offsite";
import { memoryR2, sqliteD1 } from "../worker/testing/d1";
import { allowMd5Digest, fakeS3, md5Hex } from "../worker/testing/s3";
import { download, parseArgs as downloadArgs } from "./offsite-download.mjs";
import { prune, parseArgs as pruneArgs } from "./offsite-prune.mjs";

const OFFSITE = {
  OFFSITE_ENDPOINT: "https://s3.example.test",
  OFFSITE_BUCKET: "lantern-offsite",
  OFFSITE_REGION: "auto",
  OFFSITE_ACCESS_KEY_ID: "key-id",
  OFFSITE_SECRET_ACCESS_KEY: "secret",
};
const KEY_ENV = { OFFSITE_ACCESS_KEY_ID: "key-id", OFFSITE_SECRET_ACCESS_KEY: "secret" };
const BUCKET_FLAGS = { endpoint: "https://s3.example.test", bucket: "lantern-offsite" };
const quiet = { env: KEY_ENV, log: () => {} };

let s3: ReturnType<typeof fakeS3>;
let env: Env;
let live: ReturnType<typeof memoryR2>;

/** Lantern makes a nightly backup on that day and pushes it off-site. */
async function night(day: string, chapters: Record<string, string>) {
  for (const [id, text] of Object.entries(chapters)) {
    await live.put(`projects/p1/chapters/${id}.md`, text, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
  }
  await runScheduledBackup(env, new Date(`${day}T03:17:00Z`));
  await runScheduledOffsitePush(env, new Date(`${day}T03:47:00Z`));
  expect(s3.objects.has(`nights/${day}T03-17-00-000Z/manifest.json`)).toBe(true);
}

beforeEach(() => {
  s3 = fakeS3();
  vi.stubGlobal("fetch", s3.fetch);
  allowMd5Digest();
  live = memoryR2();
  env = { DB: sqliteD1(), BUCKET: live, BACKUPS: memoryR2(), ...OFFSITE } as unknown as Env;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("downloading a night without Lantern", () => {
  let out: string;
  beforeEach(async () => {
    out = await mkdtemp(join(tmpdir(), "lantern-offsite-"));
  });
  afterEach(async () => {
    await rm(out, { recursive: true, force: true });
  });

  it("lists the complete nights, newest first", async () => {
    await night("2026-12-19", { c1: "One." });
    await night("2026-12-20", { c1: "One, revised." });
    const log = vi.fn();
    expect(await download({ ...BUCKET_FLAGS }, { env: KEY_ENV, log })).toBe(0);
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      "Complete nights, newest first:",
      "  2026-12-20T03-17-00-000Z",
      "  2026-12-19T03-17-00-000Z",
    ]);
  });

  it("writes every chapter as a plain file, and the database export, each matching its MD5", async () => {
    await night("2026-12-20", { c1: "It was a dark night.", c2: "Morning came." });
    s3.requests.length = 0;
    const written = await download({ ...BUCKET_FLAGS, night: "2026-12-20T03-17-00-000Z", out }, quiet);
    expect(written).toBe(3);
    expect(await readFile(join(out, "r2/projects/p1/chapters/c1.md"), "utf8")).toBe("It was a dark night.");
    expect(await readFile(join(out, "r2/projects/p1/chapters/c2.md"), "utf8")).toBe("Morning came.");
    const sql = await readFile(join(out, "database.sql"), "utf8");
    expect(sql).toBe(s3.objects.get("nights/2026-12-20T03-17-00-000Z/database.sql")!.body);
    // Only reads: the download never writes to or deletes from the off-site bucket.
    expect(new Set(s3.requests.map((r) => r.method))).toEqual(new Set(["GET"]));
  });

  it("stops at a damaged or missing file and names it", async () => {
    await night("2026-12-20", { c1: "It was a dark night." });
    const key = `objects/projects/p1/chapters/c1.md/${md5Hex("It was a dark night.")}`;
    s3.objects.set(key, { body: "It was a dark nigh", contentType: null });
    await expect(download({ ...BUCKET_FLAGS, night: "2026-12-20T03-17-00-000Z", out }, quiet))
      .rejects.toThrow("projects/p1/chapters/c1.md doesn't match its MD5");
    s3.objects.delete(key);
    await expect(download({ ...BUCKET_FLAGS, night: "2026-12-20T03-17-00-000Z", out }, quiet))
      .rejects.toThrow("projects/p1/chapters/c1.md is missing from the off-site copy");
    await expect(download({ ...BUCKET_FLAGS, night: "2026-01-01T03-17-00-000Z", out }, quiet))
      .rejects.toThrow("There's no complete off-site night 2026-01-01T03-17-00-000Z.");
  });

  it("reads its options and needs the key", async () => {
    expect(downloadArgs(["--endpoint", "https://s3.example.test", "--bucket", "b", "--night", "n", "--out", "o"]))
      .toEqual({ endpoint: "https://s3.example.test", bucket: "b", night: "n", out: "o" });
    expect(() => downloadArgs(["--night", "n"])).toThrow("--out is required with --night");
    expect(() => downloadArgs(["--yes"])).toThrow("Unknown option --yes");
    await expect(download({ ...BUCKET_FLAGS }, { env: {}, log: () => {} })).rejects.toThrow("Set OFFSITE_ACCESS_KEY_ID and OFFSITE_SECRET_ACCESS_KEY");
    await expect(download({ endpoint: "http://s3.example.test", bucket: "b" }, quiet)).rejects.toThrow("--endpoint must be an https:// address");
  });
});

describe("pruning old nights", () => {
  const NOW = Date.parse("2026-12-21T12:00:00Z");
  const objectKey = (id: string, text: string) => `objects/projects/p1/chapters/${id}.md/${md5Hex(text)}`;

  async function threeNights() {
    // c1 never changes, so every night shares its file; c2 changes each night.
    await night("2026-10-01", { c1: "Unchanged.", c2: "October." });
    await night("2026-11-01", { c2: "November." });
    await night("2026-12-20", { c2: "December." });
  }

  it("shows what it would delete and deletes nothing without --yes", async () => {
    await threeNights();
    const before = [...s3.objects.keys()].sort();
    const log = vi.fn();
    const result = await prune(pruneArgs([...flagList(), "--keep-days", "30"]), { env: KEY_ENV, log, now: NOW });
    expect(result).toEqual({
      nights: ["2026-11-01T03-17-00-000Z", "2026-10-01T03-17-00-000Z"],
      files: [objectKey("c2", "November."), objectKey("c2", "October.")].sort(),
    });
    expect([...s3.objects.keys()].sort()).toEqual(before);
    expect(s3.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(log).toHaveBeenCalledWith("Nothing was deleted. Run again with --yes to delete these.");
  });

  it("deletes old nights and the files only they use, keeping files a kept night shares", async () => {
    await threeNights();
    // A push under way: a file no manifest names yet.
    s3.objects.set(objectKey("c3", "Pending."), { body: "Pending.", contentType: null });

    await prune(pruneArgs([...flagList(), "--keep-days", "30", "--yes"]), { ...quiet, now: NOW });

    expect([...s3.objects.keys()].sort()).toEqual([
      "nights/2026-12-20T03-17-00-000Z/database.sql",
      "nights/2026-12-20T03-17-00-000Z/manifest.json",
      objectKey("c1", "Unchanged."),
      objectKey("c2", "December."),
      objectKey("c3", "Pending."),
    ].sort());
    // Each pruned night's manifest went before anything else of it.
    const deletes = s3.requests.filter((r) => r.method === "DELETE").map((r) => r.key);
    expect(deletes.indexOf("nights/2026-10-01T03-17-00-000Z/manifest.json"))
      .toBeLessThan(deletes.indexOf("nights/2026-10-01T03-17-00-000Z/database.sql"));
    expect(deletes.indexOf("nights/2026-11-01T03-17-00-000Z/manifest.json")).toBeLessThan(deletes.indexOf(objectKey("c2", "November.")));
  });

  it("always keeps the newest night, however old", async () => {
    await threeNights();
    const result = await prune(pruneArgs([...flagList(), "--keep-days", "1", "--yes"]), { ...quiet, now: Date.parse("2027-06-01T00:00:00Z") });
    expect(result.nights).toEqual(["2026-11-01T03-17-00-000Z", "2026-10-01T03-17-00-000Z"]);
    expect(s3.objects.has("nights/2026-12-20T03-17-00-000Z/manifest.json")).toBe(true);
    expect(s3.objects.has(objectKey("c1", "Unchanged."))).toBe(true);
  });

  it("reads its options", () => {
    expect(pruneArgs(flagList())).toMatchObject({ keepDays: 30 });
    expect(() => pruneArgs([...flagList(), "--keep-days", "0"])).toThrow("--keep-days must be a whole number");
    expect(() => pruneArgs([...flagList(), "--keep-days"])).toThrow("--keep-days needs a value");
  });

  function flagList() {
    return ["--endpoint", "https://s3.example.test", "--bucket", "lantern-offsite"];
  }
});

// Downloaded files never land outside the folder, even if a manifest names an odd key.
describe("download folder safety", () => {
  it("refuses a manifest with a key outside Lantern's own", async () => {
    await night("2026-12-20", { c1: "One." });
    const key = "nights/2026-12-20T03-17-00-000Z/manifest.json";
    const manifest = JSON.parse(s3.objects.get(key)!.body);
    manifest.objects[0].key = "projects/../../../etc/passwd";
    s3.objects.set(key, { body: JSON.stringify(manifest), contentType: null });
    const out = await mkdtemp(join(tmpdir(), "lantern-offsite-"));
    try {
      await expect(download({ ...BUCKET_FLAGS, night: "2026-12-20T03-17-00-000Z", out }, quiet))
        .rejects.toThrow("has a manifest these scripts can't read");
      expect(await readdir(out)).toEqual([]);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});
