// The lock, enforced here rather than in the browser: while a passcode is set,
// a device may use the private API only with an unlocked session, kept in an
// HttpOnly cookie that page scripts and developer tools' console can't read.
// Locking ends the session; deleting the cookie only leaves the device locked.
// A forgotten passcode is cleared from the Cloudflare account (see README).
import type { LockStatus } from "../../shared/types";
import { isIdleChoice, isPin, MAX_PASSCODE, MIN_PASSCODE, MIN_PIN } from "../../shared/lock";
import type { Env } from "../env";
import { body, HttpError, json, now as isoNow } from "../http";

const COOKIE = "lantern_lock";
// Workers cap PBKDF2 at 100,000 iterations; this stays well inside the CPU
// limit. The hash never leaves D1, and guesses through the API are rate limited.
const ITERATIONS = 50_000;
const FREE_TRIES = 5;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 60 * 60_000;
/** The app locks itself first; the Worker allows for its activity pings arriving late. */
const IDLE_GRACE_MS = 90_000;
const TOUCH_MS = 15_000;
/** A device not used for this long has to be unlocked again. */
const SESSION_MAX_IDLE_MS = 30 * 24 * 60 * 60_000;
const BODY_LIMIT = 4096;

export const LOCKED_MESSAGE = "Lantern is locked. Type your passcode to unlock it.";
const WRONG_MESSAGE = "That passcode isn't right. Try again.";

interface Settings {
  salt: string;
  hash: string;
  iterations: number;
  idle_minutes: number;
  pin: number;
  retry_at: number;
}

const settings = (env: Env) =>
  env.DB.prepare("SELECT salt, hash, iterations, idle_minutes, pin, retry_at FROM lock_settings WHERE id = 1").first<Settings>();

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(passcode: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return new Uint8Array(bits);
}

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function readCookie(req: Request): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=") || null;
  }
  return null;
}

function cookie(req: Request, value: string, maxAge: number): string {
  // Local development runs over plain HTTP, where a Secure cookie wouldn't be kept.
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function withCookie(res: Response, value: string): Response {
  res.headers.append("set-cookie", value);
  return res;
}

/** This device's session, if it's still unlocked. Drops one that timed out. */
async function liveSession(req: Request, env: Env, s: Settings, at: number): Promise<{ id: string; last_seen: number } | null> {
  const token = readCookie(req);
  if (!token) return null;
  const id = await sha256(token);
  const row = await env.DB.prepare("SELECT last_seen FROM lock_sessions WHERE token_hash = ?").bind(id).first<{ last_seen: number }>();
  if (!row) return null;
  const idleLimit = s.idle_minutes > 0 ? s.idle_minutes * 60_000 + IDLE_GRACE_MS : SESSION_MAX_IDLE_MS;
  if (at - row.last_seen > idleLimit) {
    await env.DB.prepare("DELETE FROM lock_sessions WHERE token_hash = ?").bind(id).run();
    return null;
  }
  return { id, last_seen: row.last_seen };
}

/** Refuses every private request from a locked device. Each one counts as use. */
export async function requireUnlocked(req: Request, env: Env): Promise<void> {
  const s = await settings(env);
  if (!s) return;
  const at = Date.now();
  const session = await liveSession(req, env, s, at);
  if (!session) throw new HttpError(403, LOCKED_MESSAGE, { code: "locked" });
  if (at - session.last_seen >= TOUCH_MS) {
    await env.DB.prepare("UPDATE lock_sessions SET last_seen = ? WHERE token_hash = ?").bind(at, session.id).run();
  }
}

function retryAfter(s: Settings | null, at: number): number | null {
  return s && s.retry_at > at ? Math.ceil((s.retry_at - at) / 1000) : null;
}

async function status(req: Request, env: Env): Promise<LockStatus> {
  const s = await settings(env);
  const at = Date.now();
  return {
    enabled: !!s,
    unlocked: !s || !!(await liveSession(req, env, s, at)),
    idle_minutes: s?.idle_minutes ?? 0,
    pin: !!s?.pin,
    retry_after: retryAfter(s, at),
  };
}

function waitMessage(seconds: number): string {
  const wait = seconds >= 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
  return `Too many wrong passcodes. Wait ${wait} and try again.`;
}

/**
 * Checks a passcode. Each try is counted before the check, in one statement,
 * so guesses sent side by side can't slip past the limit; a right one clears the count.
 */
async function checkPasscode(env: Env, passcode: string): Promise<boolean> {
  const at = Date.now();
  const claimed = await env.DB.prepare(
    `UPDATE lock_settings SET
       failed_attempts = failed_attempts + 1,
       retry_at = CASE WHEN failed_attempts + 1 >= ?1
         THEN ?2 + MIN(?3, ?4 << MIN(failed_attempts + 1 - ?1, 7)) ELSE 0 END
     WHERE id = 1 AND retry_at <= ?2
     RETURNING salt, hash, iterations`,
  ).bind(FREE_TRIES, at, MAX_DELAY_MS, BASE_DELAY_MS).first<Pick<Settings, "salt" | "hash" | "iterations">>();
  if (!claimed) {
    const s = await settings(env);
    const seconds = retryAfter(s, at);
    if (!s) throw new HttpError(409, "There's no passcode set. Reload the page.");
    throw new HttpError(429, waitMessage(seconds ?? 1), { code: "wait", retryAfter: seconds ?? 1 });
  }
  const ok = sameBytes(await derive(passcode, fromBase64(claimed.salt), claimed.iterations), fromBase64(claimed.hash));
  if (ok) await env.DB.prepare("UPDATE lock_settings SET failed_attempts = 0, retry_at = 0 WHERE id = 1").run();
  return ok;
}

async function requirePasscode(env: Env, passcode: unknown): Promise<void> {
  if (typeof passcode !== "string" || !passcode || !(await checkPasscode(env, passcode))) {
    throw new HttpError(403, WRONG_MESSAGE, { code: "wrong_passcode" });
  }
}

/** A new unlocked session for this device. */
async function newSession(env: Env, at: number) {
  const token = toBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return {
    token,
    insert: env.DB.prepare("INSERT INTO lock_sessions (token_hash, created_at, last_seen) VALUES (?, ?, ?)").bind(await sha256(token), at, at),
  };
}

const SESSION_COOKIE_AGE = 400 * 24 * 60 * 60;

// GET /api/lock — open while locked, so the app knows to show the lock screen.
export async function getLock(req: Request, env: Env): Promise<Response> {
  return json(await status(req, env));
}

// POST /api/lock/unlock — open while locked.
export async function unlockLock(req: Request, env: Env): Promise<Response> {
  const input = await body<{ passcode?: unknown }>(req, BODY_LIMIT);
  if (!(await settings(env))) return json(await status(req, env));
  await requirePasscode(env, input.passcode);
  const at = Date.now();
  const session = await newSession(env, at);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM lock_sessions WHERE last_seen < ?").bind(at - SESSION_MAX_IDLE_MS),
    session.insert,
  ]);
  const s = await settings(env);
  const res = json({ enabled: true, unlocked: true, idle_minutes: s?.idle_minutes ?? 0, pin: !!s?.pin, retry_after: null } satisfies LockStatus);
  return withCookie(res, cookie(req, session.token, SESSION_COOKIE_AGE));
}

// POST /api/lock/lock — open while locked; ends this device's session.
export async function lockNow(req: Request, env: Env): Promise<Response> {
  const token = readCookie(req);
  if (token) await env.DB.prepare("DELETE FROM lock_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  const s = await settings(env);
  const res = json({
    enabled: !!s, unlocked: !s, idle_minutes: s?.idle_minutes ?? 0, pin: !!s?.pin, retry_after: retryAfter(s, Date.now()),
  } satisfies LockStatus);
  return withCookie(res, cookie(req, "", 0));
}

// POST /api/lock/active — the app's sign of use, so an idle timeout counts typing too.
export async function lockActive(): Promise<Response> {
  return json({ ok: true });
}

// PUT /api/lock — set or change the passcode, or the auto-lock time.
export async function setLock(req: Request, env: Env): Promise<Response> {
  const input = await body<{ current?: unknown; passcode?: unknown; pin?: unknown; idle_minutes?: unknown }>(req, BODY_LIMIT);
  if (input.idle_minutes !== undefined && !isIdleChoice(input.idle_minutes)) {
    throw new HttpError(400, "Choose one of the auto-lock times in Lock settings.");
  }
  if (input.pin !== undefined && typeof input.pin !== "boolean") {
    throw new HttpError(400, "Choose a number PIN or a passcode in Lock settings.");
  }
  const existing = await settings(env);
  const idle = (input.idle_minutes as number | undefined) ?? existing?.idle_minutes ?? 0;

  if (input.passcode === undefined) {
    if (!existing) throw new HttpError(400, "Set a passcode first.");
    if (input.pin !== undefined && input.pin !== !!existing.pin) {
      throw new HttpError(400, input.pin ? "Type a new PIN to switch to a number PIN." : "Type a new passcode to switch from a number PIN.");
    }
    await env.DB.prepare("UPDATE lock_settings SET idle_minutes = ?, updated_at = ? WHERE id = 1").bind(idle, isoNow()).run();
    return json(await status(req, env));
  }

  // Left out, a new passcode keeps the type the old one had.
  const pin = input.pin === undefined ? !!existing?.pin : input.pin === true;
  const min = pin ? MIN_PIN : MIN_PASSCODE;
  if (typeof input.passcode !== "string" || input.passcode.length < min || input.passcode.length > MAX_PASSCODE) {
    throw new HttpError(400, pin ? `Use at least ${MIN_PIN} digits for the PIN.` : `Use at least ${MIN_PASSCODE} characters for the passcode.`);
  }
  if (pin && !isPin(input.passcode)) throw new HttpError(400, "A PIN uses only the numbers 0 to 9.");
  if (existing) await requirePasscode(env, input.current);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(input.passcode, salt, ITERATIONS);
  const at = Date.now();
  const upsert = env.DB.prepare(
    `INSERT INTO lock_settings (id, salt, hash, iterations, idle_minutes, pin, failed_attempts, retry_at, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, 0, 0, ?)
     ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, iterations = excluded.iterations,
       idle_minutes = excluded.idle_minutes, pin = excluded.pin, failed_attempts = 0, retry_at = 0, updated_at = excluded.updated_at`,
  ).bind(toBase64(salt), toBase64(hash), ITERATIONS, idle, pin ? 1 : 0, isoNow());

  // A change keeps every device's session: a lock covers one device, so other devices stay as they are.
  // This device is already unlocked (requireUnlocked let the request through), so it keeps its cookie too.
  if (existing) {
    await upsert.run();
    return json({ enabled: true, unlocked: true, idle_minutes: idle, pin, retry_after: null } satisfies LockStatus);
  }

  // The first passcode: no device has a session yet, so drop any stale ones and start this device's.
  const session = await newSession(env, at);
  await env.DB.batch([upsert, env.DB.prepare("DELETE FROM lock_sessions"), session.insert]);
  const res = json({ enabled: true, unlocked: true, idle_minutes: idle, pin, retry_after: null } satisfies LockStatus);
  return withCookie(res, cookie(req, session.token, SESSION_COOKIE_AGE));
}

// DELETE /api/lock — remove the passcode, which turns the lock off on every device.
export async function clearLock(req: Request, env: Env): Promise<Response> {
  const input = await body<{ current?: unknown }>(req, BODY_LIMIT);
  if (await settings(env)) {
    await requirePasscode(env, input.current);
    await env.DB.batch([env.DB.prepare("DELETE FROM lock_settings"), env.DB.prepare("DELETE FROM lock_sessions")]);
  }
  const res = json({ enabled: false, unlocked: true, idle_minutes: 0, pin: false, retry_after: null } satisfies LockStatus);
  return withCookie(res, cookie(req, "", 0));
}
