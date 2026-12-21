import { AwsClient } from "aws4fetch";
import { mapConcurrent } from "../shared/concurrency";
import { BACKUP_ID, readBackup, restorableKey, type BackupEnv } from "./backups";

/**
 * The off-site copy: each complete nightly backup in `lantern-backups`, pushed to an
 * S3-compatible bucket at another provider. Files are stored by content, so a night uploads
 * only what changed since the last. The Worker lists, reads and writes there, and never deletes.
 * See docs/design/offsite-backup.md.
 */

/** The hourly cron that runs the push; `wrangler.toml` lists it beside the nightly backup's. */
export const OFFSITE_CRON = "47 * * * *";

/** Most files and bytes one run uploads; a bigger push carries on in the next hourly run. */
export const OFFSITE_MAX_OBJECTS = 300;
export const OFFSITE_MAX_BYTES = 300 * 1024 * 1024;
const UPLOADS_AT_ONCE = 4;
const RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const BACKUP_PREFIX = "backups/";

export interface OffsiteEnv {
  /** The S3 endpoint, https only, e.g. https://s3.us-west-004.backblazeb2.com. */
  OFFSITE_ENDPOINT?: string;
  OFFSITE_BUCKET?: string;
  /** The bucket's region; "auto" when the provider ignores it. */
  OFFSITE_REGION?: string;
  /** What the shelf calls the provider, e.g. "Backblaze B2". */
  OFFSITE_NAME?: string;
  OFFSITE_ACCESS_KEY_ID?: string;
  OFFSITE_SECRET_ACCESS_KEY?: string;
}

const REQUIRED = ["OFFSITE_ENDPOINT", "OFFSITE_BUCKET", "OFFSITE_ACCESS_KEY_ID", "OFFSITE_SECRET_ACCESS_KEY"] as const;

export type OffsiteConfig =
  | { state: "off" }
  | { state: "incomplete"; problem: string }
  | { state: "on"; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };

/**
 * Whether the off-site copy is set up. It is off when none of the settings is set, and incomplete
 * when only some are, or the endpoint isn't https. The problem names a setting, never a value.
 */
export function offsiteConfig(env: OffsiteEnv): OffsiteConfig {
  const value = (name: (typeof REQUIRED)[number]) => env[name]?.trim() ?? "";
  const missing = REQUIRED.filter((name) => !value(name));
  if (missing.length === REQUIRED.length) return { state: "off" };
  if (missing.length) return { state: "incomplete", problem: `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing` };
  const endpoint = value("OFFSITE_ENDPOINT").replace(/\/+$/, "");
  if (!/^https:\/\/[^/?#\s]+$/i.test(endpoint)) {
    return { state: "incomplete", problem: "OFFSITE_ENDPOINT must be an https:// address with no path" };
  }
  return {
    state: "on",
    endpoint,
    bucket: value("OFFSITE_BUCKET"),
    region: env.OFFSITE_REGION?.trim() || "auto",
    accessKeyId: value("OFFSITE_ACCESS_KEY_ID"),
    secretAccessKey: value("OFFSITE_SECRET_ACCESS_KEY"),
  };
}

/** What the shelf calls the provider: OFFSITE_NAME, else the endpoint's host. */
export function offsiteName(env: OffsiteEnv): string {
  const name = env.OFFSITE_NAME?.trim();
  if (name) return name;
  try {
    return new URL(env.OFFSITE_ENDPOINT?.trim() ?? "").host || "the off-site bucket";
  } catch {
    return "the off-site bucket";
  }
}

type Reason = "not_configured" | "refused" | "unreachable" | "failed";

/** A push that stopped. The message is safe to log: an S3 error code and HTTP status at most. */
export class OffsiteError extends Error {
  constructor(readonly reason: Reason, message: string) {
    super(message);
  }
}

// ---------- S3 ----------

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

function xmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? xmlText(match[1]) : null;
}

class S3Bucket {
  private readonly client: AwsClient;

  constructor(private readonly config: Extract<OffsiteConfig, { state: "on" }>) {
    // Each request is sent once; a failed run is tried again by the next hourly cron.
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: "s3",
      region: config.region,
      retries: 0,
    });
  }

  private url(key = "", query?: Record<string, string>): string {
    const path = key.split("/").map(encodeURIComponent).join("/");
    const url = new URL(`${this.config.endpoint}/${encodeURIComponent(this.config.bucket)}${key ? `/${path}` : ""}`);
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
    return url.toString();
  }

  private async send(
    method: "GET" | "PUT",
    url: string,
    init: { headers?: Record<string, string>; body?: BodyInit; missingIsNull?: boolean } = {},
  ): Promise<Response | null> {
    const request = await this.client.sign(url, {
      method,
      headers: { "x-amz-content-sha256": "UNSIGNED-PAYLOAD", ...init.headers },
      body: init.body,
    });
    let response: Response;
    try {
      response = await fetch(request);
    } catch {
      throw new OffsiteError("unreachable", `off-site backup failed: couldn't reach the provider (${method})`);
    }
    if (response.status === 404 && init.missingIsNull) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      const code = xmlTag(await response.text().catch(() => ""), "Code")?.replace(/[^\w.-]/g, "").slice(0, 64) || "no code";
      const reason = response.status === 401 || response.status === 403 ? "refused" : "failed";
      throw new OffsiteError(reason, `off-site backup failed: ${method} answered ${response.status} ${code}`);
    }
    return response;
  }

  /** Every key under a prefix. */
  async list(prefix: string): Promise<Set<string>> {
    const keys = new Set<string>();
    let token: string | null = null;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix, "max-keys": "1000" };
      if (token) query["continuation-token"] = token;
      const xml = await (await this.send("GET", this.url("", query)))!.text();
      for (const match of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.add(xmlText(match[1]));
      token = xmlTag(xml, "IsTruncated") === "true" ? xmlTag(xml, "NextContinuationToken") : null;
    } while (token);
    return keys;
  }

  /** Read one file, or null when there's none with that key. */
  async get(key: string): Promise<Response | null> {
    return this.send("GET", this.url(key), { missingIsNull: true });
  }

  /** Upload one file. Content-MD5 makes the provider refuse a body that arrived damaged. */
  async put(key: string, body: ReadableStream | string, size: number, md5: ArrayBuffer, contentType: string): Promise<void> {
    await this.send("PUT", this.url(key), {
      headers: { "content-md5": base64(md5), "content-type": contentType },
      body: fixedLength(body, size),
    });
  }
}

declare const FixedLengthStream: (new (length: number) => TransformStream) | undefined;

// Workers send a stream of unknown length chunked, which S3 refuses; FixedLengthStream sends
// Content-Length instead, so a 20 MB attachment streams from R2 without sitting in memory.
function fixedLength(body: ReadableStream | string, size: number): BodyInit {
  if (typeof body === "string" || typeof FixedLengthStream === "undefined") return body;
  const fixed = new FixedLengthStream(size);
  body.pipeTo(fixed.writable).catch(() => {
    // The upload's own response reports the failure.
  });
  return fixed.readable;
}

// ---------- the push ----------

export interface OffsitePushResult {
  backupId: string;
  state: "done" | "partial";
  uploaded: number;
  uploadedBytes: number;
  remaining: number;
}

interface ManifestObject {
  key: string;
  md5: string;
  size: number;
  http_metadata: R2HTTPMetadata;
  custom_metadata: Record<string, string>;
}

async function latestCompleteBackup(db: D1Database): Promise<string | null> {
  return db.prepare("SELECT id FROM backup_runs WHERE complete = 1 ORDER BY started_at DESC LIMIT 1").first<string>("id");
}

async function alreadyPushed(db: D1Database, backupId: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 AS done FROM offsite_runs WHERE backup_id = ? AND state = 'done' LIMIT 1")
    .bind(backupId).first("done"));
}

function md5Of(object: R2Object, what: string): ArrayBuffer {
  const md5 = object.checksums?.md5;
  if (!md5) throw new OffsiteError("failed", `off-site backup: ${what} has no MD5`);
  return md5;
}

/**
 * Push the latest complete nightly backup off-site, as far as one run's limits allow. Returns null
 * when there's nothing to do: the off-site copy is off, there is no complete backup yet, or the
 * latest one is already pushed. In those cases no request is made.
 */
export async function pushOffsite(env: BackupEnv & OffsiteEnv): Promise<OffsitePushResult | null> {
  const config = offsiteConfig(env);
  if (config.state === "off") return null;
  if (config.state === "incomplete") throw new OffsiteError("not_configured", `off-site backup not configured: ${config.problem}`);

  const backupId = await latestCompleteBackup(env.DB);
  if (!backupId || await alreadyPushed(env.DB, backupId)) return null;
  const backup = await readBackup(env.BACKUPS, backupId);
  if (!backup) throw new OffsiteError("failed", `off-site backup: backup ${backupId} is no longer in lantern-backups`);
  const local = `${BACKUP_PREFIX}${backupId}/`;
  const s3 = new S3Bucket(config);
  const night = `nights/${backupId}/`;

  const nightFiles = await s3.list(night);
  if (nightFiles.has(`${night}manifest.json`)) {
    return { backupId, state: "done", uploaded: 0, uploadedBytes: 0, remaining: 0 };
  }

  const objects = await mapConcurrent(backup.keys, 8, async (key): Promise<ManifestObject & { md5Bytes: ArrayBuffer }> => {
    const head = await env.BACKUPS.head(`${local}r2/${key}`);
    if (!head) throw new OffsiteError("failed", `off-site backup: backup ${backupId} is missing a file`);
    const md5Bytes = md5Of(head, key);
    return {
      key,
      md5: hex(md5Bytes),
      md5Bytes,
      size: head.size,
      http_metadata: head.httpMetadata ?? {},
      custom_metadata: head.customMetadata ?? {},
    };
  });

  const stored = await s3.list("objects/");
  const missing = objects.filter((object) => !stored.has(`objects/${object.key}/${object.md5}`));
  const batch: typeof missing = [];
  let batchBytes = 0;
  for (const object of missing) {
    if (batch.length >= OFFSITE_MAX_OBJECTS || (batch.length && batchBytes + object.size > OFFSITE_MAX_BYTES)) break;
    batch.push(object);
    batchBytes += object.size;
  }

  let uploaded = 0;
  let uploadedBytes = 0;
  await mapConcurrent(batch, UPLOADS_AT_ONCE, async (object) => {
    const source = await env.BACKUPS.get(`${local}r2/${object.key}`);
    if (!source?.body) throw new OffsiteError("failed", "off-site backup: a file vanished from lantern-backups while pushing");
    const contentType = object.http_metadata.contentType || "application/octet-stream";
    await s3.put(`objects/${object.key}/${object.md5}`, source.body, object.size, object.md5Bytes, contentType);
    uploaded += 1;
    uploadedBytes += object.size;
  });

  const remaining = missing.length - batch.length;
  if (remaining > 0) return { backupId, state: "partial", uploaded, uploadedBytes, remaining };

  const database = await env.BACKUPS.head(`${local}database.sql`);
  if (!database) throw new OffsiteError("failed", `off-site backup: backup ${backupId} has no database.sql`);
  const databaseMd5 = md5Of(database, "database.sql");
  if (!nightFiles.has(`${night}database.sql`)) {
    const source = await env.BACKUPS.get(`${local}database.sql`);
    if (!source?.body) throw new OffsiteError("failed", `off-site backup: backup ${backupId} has no database.sql`);
    await s3.put(`${night}database.sql`, source.body, database.size, databaseMd5, "application/sql; charset=utf-8");
    uploaded += 1;
    uploadedBytes += database.size;
  }

  const manifest = JSON.stringify({
    format: 1,
    backup_id: backupId,
    created_at: backup.created_at,
    chapter_count: backup.chapter_count,
    attachment_count: backup.attachment_count,
    database_md5: hex(databaseMd5),
    objects: objects.map(({ md5Bytes: _, ...object }) => object),
  });
  const manifestBytes = new TextEncoder().encode(manifest);
  // MD5 is one of the digests Workers' Web Crypto offers, beyond the standard ones.
  const manifestMd5 = await crypto.subtle.digest("MD5", manifestBytes);
  await s3.put(`${night}manifest.json`, manifest, manifestBytes.byteLength, manifestMd5, "application/json; charset=utf-8");
  uploaded += 1;
  uploadedBytes += manifestBytes.byteLength;
  return { backupId, state: "done", uploaded, uploadedBytes, remaining: 0 };
}

/**
 * The hourly push, with its outcome recorded in `offsite_runs`. Nothing is recorded when there was
 * nothing to do. A failed run is logged without keys, secrets, URLs or file names.
 */
export async function runScheduledOffsitePush(env: BackupEnv & OffsiteEnv, started = new Date()): Promise<void> {
  let result: OffsitePushResult | null = null;
  let failure: OffsiteError | null = null;
  try {
    result = await pushOffsite(env);
  } catch (e) {
    failure = e instanceof OffsiteError ? e : new OffsiteError("failed", "off-site backup failed: unexpected error");
    if (!(e instanceof OffsiteError)) console.error("off-site backup failed", e instanceof Error ? e.name : "error");
  }
  if (!result && !failure) return;
  if (failure) console.error(failure.message);
  else if (result) console.log(`off-site backup ${result.state}: ${result.uploaded} files uploaded, ${result.remaining} to go`);
  try {
    await recordOffsiteRun(env.DB, started, new Date(), result, failure);
  } catch (e) {
    console.error("couldn't record the off-site backup run", e instanceof Error ? e.name : "error");
  }
}

async function recordOffsiteRun(
  db: D1Database,
  started: Date,
  finished: Date,
  result: OffsitePushResult | null,
  failure: OffsiteError | null,
): Promise<void> {
  const cutoff = new Date(started.getTime() - RETENTION_DAYS * DAY_MS).toISOString();
  const backupId = result?.backupId ?? (failure?.reason === "not_configured" ? null : await latestCompleteBackup(db));
  await db.batch([
    db.prepare(
      `INSERT OR REPLACE INTO offsite_runs (id, backup_id, started_at, finished_at, state, uploaded, uploaded_bytes, remaining, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      started.toISOString(),
      backupId,
      started.toISOString(),
      finished.toISOString(),
      result?.state ?? "failed",
      result?.uploaded ?? 0,
      result?.uploadedBytes ?? 0,
      result ? result.remaining : null,
      failure?.reason ?? null,
    ),
    // Keep a month of runs, and always the latest done one, however old.
    db.prepare(
      `DELETE FROM offsite_runs WHERE started_at < ?
         AND id NOT IN (SELECT id FROM offsite_runs WHERE state = 'done' ORDER BY started_at DESC LIMIT 1)`,
    ).bind(cutoff),
  ]);
}

// ---------- fetching a night back ----------
// For restoring from the off-site copy through Lantern: a night is copied back into
// lantern-backups as an ordinary complete backup, then restored as any other.

/** A night in the off-site bucket, as the restore script lists them. */
export interface OffsiteNight {
  id: string;
  created_at: string;
  chapter_count: number;
  attachment_count: number;
  object_count: number;
}

/** A request about one night that can't go ahead; the message is for the writer. */
export class OffsiteNightError extends Error {
  constructor(readonly status: 404 | 409 | 422, message: string, readonly code?: "already_fetched") {
    super(message);
  }
}

interface NightManifest {
  backup_id: string;
  created_at: string;
  chapter_count: number;
  attachment_count: number;
  database_md5: string;
  objects: ManifestObject[];
}

const MD5_HEX = /^[0-9a-f]{32}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function s3For(env: OffsiteEnv): S3Bucket {
  const config = offsiteConfig(env);
  if (config.state === "off") throw new OffsiteError("not_configured", "No off-site copy is set up. Fill in the OFFSITE_ settings first.");
  if (config.state === "incomplete") throw new OffsiteError("not_configured", `The off-site copy isn't fully set up: ${config.problem}.`);
  return new S3Bucket(config);
}

async function readNightManifest(s3: S3Bucket, id: string): Promise<NightManifest | null> {
  const response = await s3.get(`nights/${id}/manifest.json`);
  if (!response) return null;
  const unreadable = () => new OffsiteNightError(422, `Off-site night ${id} has a manifest Lantern can't read. Choose another night.`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(await response.text());
  } catch {
    throw unreadable();
  }
  if (!isRecord(manifest) || manifest.format !== 1 || manifest.backup_id !== id || !Array.isArray(manifest.objects) ||
    typeof manifest.database_md5 !== "string" || !MD5_HEX.test(manifest.database_md5)) {
    throw unreadable();
  }
  const objects = manifest.objects.map((object: unknown): ManifestObject => {
    // A restore writes these keys to the live bucket, so only Lantern's own shapes are accepted.
    if (!isRecord(object) || !restorableKey(object.key) || typeof object.md5 !== "string" || !MD5_HEX.test(object.md5) ||
      !Number.isSafeInteger(object.size) || !isRecord(object.http_metadata) || !isRecord(object.custom_metadata)) {
      throw unreadable();
    }
    return object as unknown as ManifestObject;
  });
  return {
    backup_id: id,
    created_at: String(manifest.created_at),
    chapter_count: Number(manifest.chapter_count ?? 0),
    attachment_count: Number(manifest.attachment_count ?? 0),
    database_md5: manifest.database_md5,
    objects,
  };
}

/** The complete nights in the off-site bucket (those with a manifest), newest first. */
export async function listOffsiteNights(env: OffsiteEnv): Promise<OffsiteNight[]> {
  const s3 = s3For(env);
  const ids = [...await s3.list("nights/")]
    .map((key) => /^nights\/([^/]+)\/manifest\.json$/.exec(key)?.[1])
    .filter((id): id is string => !!id && BACKUP_ID.test(id))
    .sort()
    .reverse();
  const nights = await mapConcurrent(ids, UPLOADS_AT_ONCE, async (id) => {
    try {
      const manifest = await readNightManifest(s3, id);
      return manifest && {
        id,
        created_at: manifest.created_at,
        chapter_count: manifest.chapter_count,
        attachment_count: manifest.attachment_count,
        object_count: manifest.objects.length,
      };
    } catch (e) {
      // An unreadable night is left out of the list rather than hiding every other.
      if (e instanceof OffsiteNightError) return null;
      throw e;
    }
  });
  return nights.filter((night): night is OffsiteNight => !!night);
}

const HTTP_METADATA_FIELDS = ["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl"] as const;

function httpMetadataFrom(stored: R2HTTPMetadata): R2HTTPMetadata {
  const metadata: R2HTTPMetadata = {};
  for (const field of HTTP_METADATA_FIELDS) {
    if (typeof stored[field] === "string") metadata[field] = stored[field];
  }
  return metadata;
}

async function verifiedBytes(response: Response, md5: string, what: string, id: string): Promise<ArrayBuffer> {
  const bytes = await response.arrayBuffer();
  if (hex(await crypto.subtle.digest("MD5", bytes)) !== md5) {
    throw new OffsiteNightError(422, `${what} in off-site night ${id} doesn't match its MD5, so it may be damaged. Nothing more was copied; choose another night.`);
  }
  return bytes;
}

/**
 * Copy part of an off-site night into lantern-backups as backup `id`, checking each file's MD5.
 * The last part also copies the database export and writes the backup's manifest, so the backup
 * counts as complete only once every file is there. It can be run again from any offset.
 */
export async function fetchOffsiteNight(
  env: BackupEnv & OffsiteEnv,
  id: string,
  offset: number,
  limit: number,
): Promise<{ fetched: number; total: number; next: number | null }> {
  if (!BACKUP_ID.test(id)) throw new OffsiteNightError(404, `There's no off-site night ${id}.`);
  const local = `${BACKUP_PREFIX}${id}/`;
  if (await env.BACKUPS.head(`${local}manifest.json`)) {
    throw new OffsiteNightError(409, `lantern-backups already has a complete backup ${id}. Restore it as it is, without --offsite.`, "already_fetched");
  }
  const s3 = s3For(env);
  const manifest = await readNightManifest(s3, id);
  if (!manifest) throw new OffsiteNightError(404, `There's no complete off-site night ${id}. Leave out the night to list the ones there are.`);

  const part = manifest.objects.slice(offset, offset + limit);
  await mapConcurrent(part, UPLOADS_AT_ONCE, async (object) => {
    const response = await s3.get(`objects/${object.key}/${object.md5}`);
    if (!response) throw new OffsiteNightError(422, `Off-site night ${id} is missing ${object.key}. Choose another night.`);
    const bytes = await verifiedBytes(response, object.md5, object.key, id);
    await env.BACKUPS.put(`${local}r2/${object.key}`, new Uint8Array(bytes), {
      httpMetadata: httpMetadataFrom(object.http_metadata),
      customMetadata: Object.fromEntries(
        Object.entries(object.custom_metadata).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ),
    });
  });

  const done = offset + part.length;
  if (done < manifest.objects.length) return { fetched: part.length, total: manifest.objects.length, next: done };

  const database = await s3.get(`nights/${id}/database.sql`);
  if (!database) throw new OffsiteNightError(422, `Off-site night ${id} is missing database.sql. Choose another night.`);
  const sql = await verifiedBytes(database, manifest.database_md5, "database.sql", id);
  const keys = manifest.objects.map((object) => object.key);
  await env.BACKUPS.put(`${local}database.sql`, new Uint8Array(sql), {
    httpMetadata: { contentType: "application/sql; charset=utf-8" },
  });
  await env.BACKUPS.put(`${local}r2-objects.json`, JSON.stringify(keys), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  await env.BACKUPS.put(
    `${local}manifest.json`,
    JSON.stringify({
      format: 1,
      created_at: manifest.created_at,
      retention_days: RETENTION_DAYS,
      database_file: `${local}database.sql`,
      r2_objects_file: `${local}r2-objects.json`,
      r2_object_count: keys.length,
      chapter_count: manifest.chapter_count,
      attachment_count: manifest.attachment_count,
      fetched_from_offsite: true,
    }),
    { httpMetadata: { contentType: "application/json; charset=utf-8" } },
  );
  return { fetched: part.length, total: manifest.objects.length, next: null };
}
