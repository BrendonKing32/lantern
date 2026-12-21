import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import worker from "./index";
import type { Env } from "./env";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The backup restore script signs in to Cloudflare Access with a service token, which can't hold
// an unlocked session. These tests run with Access configured (no DEV_BYPASS) and JWTs signed by a
// test key, to show the lock lets that token restore backup files and nothing else.
// See docs/design/restore-while-locked.md.

const keys = vi.hoisted(() => ({ set: null as JWTVerifyGetKey | null }));
vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  // Access's signing keys, served from this test's key rather than fetched.
  return { ...actual, createRemoteJWKSet: () => ((...args: Parameters<JWTVerifyGetKey>) => keys.set!(...args)) as JWTVerifyGetKey };
});

const TEAM = "team.example.com";
const AUD = "lantern-aud";
const BACKUP = "2026-12-01T03-17-00-000Z";
const CHAPTER_KEY = "projects/p1/chapters/c1.md";

let privateKey: CryptoKey;
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  keys.set = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "test" }] });
});

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  const backups = memoryR2();
  const prefix = `backups/${BACKUP}/`;
  await backups.put(`${prefix}manifest.json`, JSON.stringify({ created_at: "2026-12-01T03:17:00.000Z", chapter_count: 1, r2_object_count: 1 }));
  await backups.put(`${prefix}r2-objects.json`, JSON.stringify([CHAPTER_KEY]));
  await backups.put(`${prefix}r2/${CHAPTER_KEY}`, "The lamp was lit.");
  await bucket.put(CHAPTER_KEY, "The lamp went out.");
  env = { DB: db, BUCKET: bucket, BACKUPS: backups, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD } as unknown as Env;
});

const sign = (claims: Record<string, unknown>) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(`https://${TEAM}`)
    .setAudience(AUD)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

/** The restore script: an Access service token, named by its Client ID, with no email. */
async function serviceToken() {
  const jwt = await sign({ common_name: "abc123.access", sub: "", type: "app" });
  return (path: string, method = "GET", data?: unknown) =>
    worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      headers: { "Cf-Access-Jwt-Assertion": jwt },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env);
}

/** A browser signed in to Access as the writer, keeping the lock cookie the Worker sets. */
async function browser() {
  const jwt = await sign({ email: "writer@example.com", sub: "user-1", type: "app" });
  let jar: string | null = null;
  return async (path: string, method = "GET", data?: unknown) => {
    const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      headers: { "Cf-Access-Jwt-Assertion": jwt, ...(jar ? { cookie: jar } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env);
    const set = res.headers.get("set-cookie");
    if (set) {
      const [pair] = set.split(";");
      jar = pair.endsWith("=") ? null : pair;
    }
    return res;
  };
}

/** Sets a passcode from one browser, which stays unlocked; returns it. */
async function lockedLantern() {
  const writer = await browser();
  expect((await writer("/api/lock", "PUT", { passcode: "lamp oil" })).status).toBe(200);
  return writer;
}

const restoreRoutes = [
  ["GET", "/api/backups/status"],
  ["GET", `/api/backups/${BACKUP}`],
  ["POST", `/api/backups/${BACKUP}/restore-files`],
  ["GET", "/api/backups/offsite"],
  ["POST", `/api/backups/offsite/${BACKUP}/fetch`],
] as const;

const lockRows = () => ({
  settings: db.raw.prepare("SELECT * FROM lock_settings").all(),
  sessions: db.raw.prepare("SELECT * FROM lock_sessions ORDER BY token_hash").all(),
});

/** Every private route in worker/index.ts, with its parameters filled in. */
function privateRoutes(): Array<[string, string]> {
  const source = readFileSync(join(process.cwd(), "worker", "index.ts"), "utf8");
  const table = source.slice(source.indexOf("const routes:"), source.indexOf("const publicRoutes:"));
  const found = [...table.matchAll(/\["(GET|POST|PUT|PATCH|DELETE)", "(\/api\/[^"]*)"/g)]
    .map(([, method, path]) => [method, path.replace(/:\w+/g, "x")] as [string, string]);
  expect(found.length).toBeGreaterThan(50);
  return found;
}

describe("restoring a backup while Lantern is locked", () => {
  it("lets the restore script's service token read the backup and restore its files", async () => {
    await lockedLantern();
    const script = await serviceToken();

    expect((await script("/api/backups/status")).status).toBe(200);
    const backup = await script(`/api/backups/${BACKUP}`);
    expect(backup.status).toBe(200);
    expect(await backup.json()).toMatchObject({ id: BACKUP, object_count: 1 });

    const restored = await script(`/api/backups/${BACKUP}/restore-files`, "POST", { confirm: BACKUP, offset: 0, limit: 100 });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ restored: 1, total: 1, next: null });
    expect(await new Response(bucket.objects.get(CHAPTER_KEY) as unknown as BodyInit).text()).toBe("The lamp was lit.");
  });

  it("lets that service token reach the off-site restore routes too", async () => {
    await lockedLantern();
    const script = await serviceToken();
    // No off-site copy is set up here, so each answers that, rather than that Lantern is locked.
    for (const [path, method, data] of [
      ["/api/backups/offsite", "GET", undefined],
      ["/api/backups/offsite/2026-12-02T03-17-00-000Z/fetch", "POST", { confirm: "2026-12-02T03-17-00-000Z" }],
    ] as const) {
      const res = await script(path, method, data);
      expect(res.status).toBe(409);
      expect((await res.json() as { error: string }).error).toContain("No off-site copy is set up");
    }
  });

  it("refuses that service token on every other private route while locked, and never unlocks it", async () => {
    await lockedLantern();
    const script = await serviceToken();
    const open = new Set(["GET /api/lock", "POST /api/lock/unlock", "POST /api/lock/lock"]);
    const restore = new Set([
      "GET /api/backups/status",
      "GET /api/backups/x",
      "POST /api/backups/x/restore-files",
      "GET /api/backups/offsite",
      "POST /api/backups/offsite/x/fetch",
    ]);

    for (const [method, path] of privateRoutes()) {
      const route = `${method} ${path}`;
      if (open.has(route) || restore.has(route)) continue;
      const res = await script(path, method, method === "GET" ? undefined : {});
      expect({ route, status: res.status }).toEqual({ route, status: 403 });
      expect(await res.json()).toMatchObject({ code: "locked" });
    }

    // Restoring gives it no session: the app still reads as locked for it.
    await script(`/api/backups/${BACKUP}/restore-files`, "POST", { confirm: BACKUP });
    expect(await (await script("/api/lock")).json()).toMatchObject({ enabled: true, unlocked: false });
    expect((await script("/api/projects")).status).toBe(403);
  });

  it("still refuses a locked browser on the restore routes", async () => {
    await lockedLantern();
    const other = await browser();
    for (const [method, path] of restoreRoutes) {
      const res = await other(path, method, method === "POST" ? { confirm: BACKUP } : undefined);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "locked" });
    }
    expect(await new Response(bucket.objects.get(CHAPTER_KEY) as unknown as BodyInit).text()).toBe("The lamp went out.");
  });

  it("keeps the passcode and unlocked devices as they were", async () => {
    const writer = await lockedLantern();
    const before = lockRows();
    expect(before.settings).toHaveLength(1);
    expect(before.sessions).toHaveLength(1);

    const script = await serviceToken();
    expect((await script(`/api/backups/${BACKUP}/restore-files`, "POST", { confirm: BACKUP })).status).toBe(200);

    expect(lockRows()).toEqual(before);
    expect((await writer("/api/projects")).status).toBe(200);
  });

  it("doesn't treat an Access identity without a Client ID as the restore script", async () => {
    await lockedLantern();
    const jwt = await sign({ sub: "", type: "app" });
    const res = await worker.fetch(new Request(`https://lantern.test/api/backups/${BACKUP}`, {
      headers: { "Cf-Access-Jwt-Assertion": jwt },
    }), env);
    expect(res.status).toBe(403);
  });
});
