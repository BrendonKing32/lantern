import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LockStatus } from "../../shared/types";
import worker from "../index";
import type { Env } from "../env";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;

beforeEach(() => {
  vi.useRealTimers();
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
});

/** A browser: keeps the lock cookie the Worker sets, as a real one would. */
function device() {
  let jar: string | null = null;
  const call = async (path: string, method = "GET", data?: unknown) => {
    const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      headers: jar ? { cookie: jar } : {},
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env);
    const set = res.headers.get("set-cookie");
    if (set) {
      const [pair] = set.split(";");
      jar = pair.endsWith("=") ? null : pair;
    }
    return res;
  };
  return { call, cookie: () => jar, forget: () => void (jar = null) };
}

async function setPasscode(d: ReturnType<typeof device>, passcode = "lamp oil", extra: object = {}) {
  const res = await d.call("/api/lock", "PUT", { passcode, ...extra });
  expect(res.status).toBe(200);
  return res;
}

describe("the lock", () => {
  it("lets every request through while no passcode is set", async () => {
    const d = device();
    expect((await d.call("/api/projects")).status).toBe(200);
    expect(await (await d.call("/api/lock")).json()).toEqual({ enabled: false, unlocked: true, idle_minutes: 0, pin: false, retry_after: null });
  });

  it("refuses the API once locked, until the passcode is typed", async () => {
    const d = device();
    const set = await setPasscode(d);
    expect(set.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
    expect(set.headers.get("set-cookie")).toMatch(/Secure/);
    expect((await d.call("/api/projects")).status).toBe(200);

    await d.call("/api/lock/lock", "POST");
    const refused = await d.call("/api/projects");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "locked" });
    expect((await d.call("/api/chapters/x", "PUT", { content: "", baseVersion: 0 })).status).toBe(403);
    expect(await (await d.call("/api/lock")).json()).toMatchObject({ enabled: true, unlocked: false });

    const wrong = await d.call("/api/lock/unlock", "POST", { passcode: "lamp" });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ code: "wrong_passcode" });

    expect((await d.call("/api/lock/unlock", "POST", { passcode: "lamp oil" })).status).toBe(200);
    expect((await d.call("/api/projects")).status).toBe(200);
  });

  it("keeps the passcode only as a salted hash", async () => {
    await setPasscode(device());
    const row = db.raw.prepare("SELECT * FROM lock_settings").get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain("lamp oil");
  });

  it("treats a device without the cookie as locked, so deleting it doesn't help", async () => {
    const d = device();
    await setPasscode(d);
    d.forget();
    expect((await d.call("/api/projects")).status).toBe(403);
    expect((await device().call("/api/projects")).status).toBe(403);
    // A made-up cookie is no better.
    const forged = await worker.fetch(new Request("https://lantern.test/api/projects", { headers: { cookie: "lantern_lock=abc" } }), env);
    expect(forged.status).toBe(403);
  });

  it("locks one device without locking the others", async () => {
    const a = device();
    const b = device();
    await setPasscode(a);
    await b.call("/api/lock/unlock", "POST", { passcode: "lamp oil" });
    await a.call("/api/lock/lock", "POST");
    expect((await a.call("/api/projects")).status).toBe(403);
    expect((await b.call("/api/projects")).status).toBe(200);
  });

  it("keeps other devices unlocked when the passcode changes, and the new passcode unlocks them", async () => {
    const a = device();
    const b = device();
    await setPasscode(a);
    await b.call("/api/lock/unlock", "POST", { passcode: "lamp oil" });
    expect((await a.call("/api/lock", "PUT", { passcode: "new wick", current: "wrong" })).status).toBe(403);
    await setPasscode(a, "new wick", { current: "lamp oil" });
    expect((await a.call("/api/projects")).status).toBe(200);
    expect((await b.call("/api/projects")).status).toBe(200);
    await b.call("/api/lock/lock", "POST");
    expect((await b.call("/api/lock/unlock", "POST", { passcode: "lamp oil" })).status).toBe(403);
    expect((await b.call("/api/lock/unlock", "POST", { passcode: "new wick" })).status).toBe(200);
    expect((await a.call("/api/projects")).status).toBe(200);
  });

  it("needs the current passcode to remove it, and an unlocked device to change settings", async () => {
    const a = device();
    await setPasscode(a);
    expect((await a.call("/api/lock", "DELETE", { current: "nope" })).status).toBe(403);
    await a.call("/api/lock/lock", "POST");
    expect((await a.call("/api/lock", "PUT", { idle_minutes: 0 })).status).toBe(403);
    expect((await a.call("/api/lock", "DELETE", { current: "lamp oil" })).status).toBe(403);
    await a.call("/api/lock/unlock", "POST", { passcode: "lamp oil" });
    expect((await a.call("/api/lock", "DELETE", { current: "lamp oil" })).status).toBe(200);
    expect((await device().call("/api/projects")).status).toBe(200);
  });

  it("locks a device that goes unused past the auto-lock time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const d = device();
    await setPasscode(d, "lamp oil", { idle_minutes: 5 });
    vi.setSystemTime(new Date("2026-12-01T10:04:00Z"));
    expect((await d.call("/api/lock/active", "POST")).status).toBe(200);
    vi.setSystemTime(new Date("2026-12-01T10:10:00Z"));
    expect((await d.call("/api/projects")).status).toBe(200);
    vi.setSystemTime(new Date("2026-12-01T10:17:00Z"));
    expect((await d.call("/api/projects")).status).toBe(403);
  });

  it("makes the writer wait after too many wrong passcodes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const d = device();
    await setPasscode(d);
    await d.call("/api/lock/lock", "POST");
    const tries = await Promise.all(Array.from({ length: 8 }, () => d.call("/api/lock/unlock", "POST", { passcode: "guess" })));
    expect(tries.filter((r) => r.status === 403)).toHaveLength(5);
    const waited = tries.filter((r) => r.status === 429);
    expect(waited).toHaveLength(3);
    expect(await waited[0].json()).toMatchObject({ code: "wait", retryAfter: 30 });

    // Even the right passcode waits its turn.
    expect((await d.call("/api/lock/unlock", "POST", { passcode: "lamp oil" })).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-01T10:00:31Z"));
    expect((await d.call("/api/lock/unlock", "POST", { passcode: "lamp oil" })).status).toBe(200);
    expect(await (await d.call("/api/lock")).json() as LockStatus).toMatchObject({ unlocked: true, retry_after: null });
  });

  it("keeps a number PIN, says so while locked, and unlocks with it", async () => {
    const d = device();
    expect((await d.call("/api/lock", "PUT", { passcode: "1234a6", pin: true })).status).toBe(400);
    // Six digits at least, though four characters still make a passcode.
    const short = await d.call("/api/lock", "PUT", { passcode: "24680", pin: true });
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ error: "Use at least 6 digits for the PIN." });
    expect((await d.call("/api/lock", "PUT", { passcode: "lamp", pin: "yes" })).status).toBe(400);
    expect(await (await setPasscode(d, "246810", { pin: true })).json()).toMatchObject({ pin: true });
    await d.call("/api/lock/lock", "POST");
    expect(await (await device().call("/api/lock")).json()).toMatchObject({ enabled: true, unlocked: false, pin: true });
    expect(await (await d.call("/api/lock/unlock", "POST", { passcode: "246810" })).json()).toMatchObject({ unlocked: true, pin: true });

    // Changing the auto-lock time keeps the PIN; switching type needs a new passcode.
    expect(await (await d.call("/api/lock", "PUT", { idle_minutes: 5 })).json()).toMatchObject({ pin: true, idle_minutes: 5 });
    expect((await d.call("/api/lock", "PUT", { idle_minutes: 5, pin: false })).status).toBe(400);
    expect((await d.call("/api/lock", "PUT", { passcode: "lamp oil", current: "246810" })).status).toBe(400);
    expect(await (await setPasscode(d, "lamp oil", { pin: false, current: "246810" })).json()).toMatchObject({ pin: false });
    expect(await (await d.call("/api/lock")).json()).toMatchObject({ pin: false });

    expect(await (await d.call("/api/lock", "DELETE", { current: "lamp oil" })).json()).toMatchObject({ enabled: false, pin: false });
  });

  it("refuses an auto-lock time that isn't offered", async () => {
    const d = device();
    expect((await d.call("/api/lock", "PUT", { passcode: "lamp oil", idle_minutes: 7 })).status).toBe(400);
    expect((await d.call("/api/lock", "PUT", { passcode: "abc" })).status).toBe(400);
  });
});
