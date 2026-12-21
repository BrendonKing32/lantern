// The off-site bucket, as the scripts that read and prune it see it: list, read and delete over
// the S3 API, signed with the key in OFFSITE_ACCESS_KEY_ID and OFFSITE_SECRET_ACCESS_KEY.
// These scripts don't need Lantern or Cloudflare at all.

import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";

export const BACKUP_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

export const md5Hex = (bytes) => createHash("md5").update(bytes).digest("hex");

/** A backup id such as 2026-12-20T03-17-00-000Z, as the time it was made, in milliseconds. */
export function nightTime(id) {
  const match = /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(id);
  return match ? Date.parse(`${match[1]}${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN;
}

/** Read --endpoint, --bucket and --region from parsed flags, and the key from the environment. */
export function bucketOptions(flags, env) {
  const endpoint = (flags.endpoint ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/?#\s]+$/i.test(endpoint)) throw new Error("--endpoint must be an https:// address with no path, e.g. https://s3.us-west-004.backblazeb2.com.");
  if (!flags.bucket) throw new Error("--bucket is required.");
  const accessKeyId = env.OFFSITE_ACCESS_KEY_ID;
  const secretAccessKey = env.OFFSITE_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("Set OFFSITE_ACCESS_KEY_ID and OFFSITE_SECRET_ACCESS_KEY to the off-site key.");
  return { endpoint, bucket: flags.bucket, region: flags.region || "auto", accessKeyId, secretAccessKey };
}

const xmlText = (value) =>
  value
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");

const xmlTag = (xml, tag) => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? xmlText(match[1]) : null;
};

export function offsiteBucket(options, fetchFn = globalThis.fetch) {
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    service: "s3",
    region: options.region,
    retries: 0,
  });

  const url = (key = "", query = {}) => {
    const path = key.split("/").map(encodeURIComponent).join("/");
    const u = new URL(`${options.endpoint}/${encodeURIComponent(options.bucket)}${key ? `/${path}` : ""}`);
    for (const [name, value] of Object.entries(query)) u.searchParams.set(name, value);
    return u.toString();
  };

  async function send(method, target, { missingIsNull = false } = {}) {
    const request = await client.sign(target, { method, headers: { "x-amz-content-sha256": "UNSIGNED-PAYLOAD" } });
    let response;
    try {
      response = await fetchFn(request);
    } catch {
      throw new Error(`Couldn't reach ${new URL(options.endpoint).host}. Check the address and your connection.`);
    }
    if (response.status === 404 && missingIsNull) return null;
    if (!response.ok) {
      const code = xmlTag(await response.text().catch(() => ""), "Code") || "no code";
      const hint = response.status === 401 || response.status === 403 ? " Check the key, and that it may do this." : "";
      throw new Error(`The off-site bucket answered ${method} with ${response.status} ${code}.${hint}`);
    }
    return response;
  }

  return {
    /** Every key under a prefix, in order. */
    async list(prefix) {
      const keys = [];
      let token = null;
      do {
        const query = { "list-type": "2", prefix, "max-keys": "1000" };
        if (token) query["continuation-token"] = token;
        const xml = await (await send("GET", url("", query))).text();
        for (const match of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.push(xmlText(match[1]));
        token = xmlTag(xml, "IsTruncated") === "true" ? xmlTag(xml, "NextContinuationToken") : null;
      } while (token);
      return keys;
    },
    /** A file's bytes, or null when there's none with that key. */
    async get(key) {
      const response = await send("GET", url(key), { missingIsNull: true });
      return response ? new Uint8Array(await response.arrayBuffer()) : null;
    },
    async delete(key) {
      await send("DELETE", url(key));
    },
  };
}

/** The ids of the complete nights (those with a manifest), newest first. */
export async function completeNights(bucket) {
  return (await bucket.list("nights/"))
    .map((key) => /^nights\/([^/]+)\/manifest\.json$/.exec(key)?.[1])
    .filter((id) => id && BACKUP_ID.test(id))
    .sort()
    .reverse();
}

/** A night's manifest, checked enough to trust its keys and MD5s. */
export async function readManifest(bucket, id) {
  const bytes = await bucket.get(`nights/${id}/manifest.json`);
  if (!bytes) throw new Error(`There's no complete off-site night ${id}.`);
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    manifest = null;
  }
  const safeKey = (key) => typeof key === "string" && key.startsWith("projects/") &&
    key.split("/").every((part) => part !== "" && part !== "." && part !== "..");
  if (!manifest || manifest.format !== 1 || manifest.backup_id !== id || !Array.isArray(manifest.objects) ||
    !/^[0-9a-f]{32}$/.test(manifest.database_md5 ?? "") ||
    !manifest.objects.every((o) => safeKey(o?.key) && /^[0-9a-f]{32}$/.test(o?.md5 ?? ""))) {
    throw new Error(`Off-site night ${id} has a manifest these scripts can't read.`);
  }
  return manifest;
}

/** Simple flag parsing: --name value, and bare --name for the boolean flags given. */
export function parseFlags(args, { booleans = [], values = [] }, usage) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, "");
    if (!args[i].startsWith("--")) throw new Error(`Unexpected ${args[i]}.\n\n${usage}`);
    if (booleans.includes(name)) flags[name] = true;
    else if (values.includes(name)) {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value.\n\n${usage}`);
      flags[name] = value;
    } else throw new Error(`Unknown option ${args[i]}.\n\n${usage}`);
  }
  return flags;
}
