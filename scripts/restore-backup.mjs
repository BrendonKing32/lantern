// Restore the manuscript files of a Lantern backup: chapters, History, AI drafts, milestones,
// attachments and letters, with their stored versions and content types.
//
//   node scripts/restore-backup.mjs --url https://lantern.example.com --backup <backup-id>
//
// Restore the database first (see Backups → Restore in the README). The Worker does the copying,
// so this runs on any machine with Node. Against a deployed Lantern it signs in to Cloudflare
// Access with a service token from LANTERN_ACCESS_CLIENT_ID and LANTERN_ACCESS_CLIENT_SECRET.
// Leave out --backup to use the last complete backup Lantern recorded.

import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

const BATCH = 100;

const USAGE = `Usage: node scripts/restore-backup.mjs --url <lantern url> [--backup <backup-id>] [--yes]

  --url     Lantern's address, e.g. https://lantern.example.com or http://127.0.0.1:8787
  --backup  The backup's folder name in lantern-backups, e.g. 2026-12-04T03-17-00-000Z.
            Leave it out to use the last complete backup Lantern recorded.
  --yes     Don't ask to type the backup id before overwriting files.`;

export function parseArgs(args) {
  const options = { url: "", backup: "", yes: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--yes") options.yes = true;
    else if (arg === "--url" || arg === "--backup") options[arg.slice(2)] = args[++i] ?? "";
    else throw new Error(`Unknown option ${arg}.\n\n${USAGE}`);
  }
  if (!options.url) throw new Error(`--url is required.\n\n${USAGE}`);
  options.url = options.url.replace(/\/+$/, "");
  return options;
}

function accessHeaders(env) {
  const id = env.LANTERN_ACCESS_CLIENT_ID;
  const secret = env.LANTERN_ACCESS_CLIENT_SECRET;
  return id && secret ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } : {};
}

async function call(fetchFn, url, headers, method, path, body) {
  const res = await fetchFn(`${url}${path}`, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new Error(
      `${url} didn't answer as Lantern's API (HTTP ${res.status}). If Cloudflare Access is in front of it, ` +
        "set LANTERN_ACCESS_CLIENT_ID and LANTERN_ACCESS_CLIENT_SECRET to a service token its policy allows.",
    );
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

/** Restore one backup's files. Returns the number restored. */
export async function restore(options, {
  fetch: fetchFn = globalThis.fetch,
  env = process.env,
  ask = askLine,
  log = console.log,
} = {}) {
  const headers = accessHeaders(env);
  let id = options.backup;
  if (!id) {
    const status = await call(fetchFn, options.url, headers, "GET", "/api/backups/status");
    id = status.last_complete?.id;
    if (!id) throw new Error("Lantern hasn't recorded a complete backup. Pass --backup with a folder name from lantern-backups.");
  }

  const backup = await call(fetchFn, options.url, headers, "GET", `/api/backups/${encodeURIComponent(id)}`);
  log(`Backup ${backup.id}, made ${backup.created_at}:`);
  log(`  ${backup.object_count} files, ${backup.chapter_count} chapters, ${backup.attachment_count} attachments.`);
  log("Restoring overwrites these files in lantern-manuscripts. Files made since the backup are kept.");
  if (!options.yes) {
    const typed = (await ask("Type the backup id to restore its files: ")).trim();
    if (typed !== backup.id) throw new Error("The id didn't match, so nothing was restored.");
  }

  let offset = 0;
  let restored = 0;
  for (;;) {
    const result = await call(fetchFn, options.url, headers, "POST", `/api/backups/${encodeURIComponent(backup.id)}/restore-files`, {
      confirm: backup.id,
      offset,
      limit: BATCH,
    });
    restored += result.restored;
    log(`  ${restored} of ${result.total} restored`);
    if (result.next === null) break;
    offset = result.next;
  }
  log(`Done. Restored ${restored} files from backup ${backup.id}.`);
  return restored;
}

async function askLine(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await restore(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
