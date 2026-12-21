// Prune old nights from Lantern's off-site copy, from your own machine. The Worker never deletes
// off-site, so the bucket keeps every night until you run this. It needs a key that can delete,
// which you keep here and never give to the Worker.
//
//   OFFSITE_ACCESS_KEY_ID=… OFFSITE_SECRET_ACCESS_KEY=… node scripts/offsite-prune.mjs \
//     --endpoint https://s3.us-west-004.backblazeb2.com --bucket lantern-offsite --keep-days 30
//
// It keeps every night from the last --keep-days days and always the newest night, and shows what
// it would delete. Add --yes to delete it.

import { pathToFileURL } from "node:url";
import { bucketOptions, completeNights, nightTime, offsiteBucket, parseFlags, readManifest } from "./offsite-s3.mjs";

const DAY_MS = 86_400_000;
const DELETES_AT_ONCE = 4;

const USAGE = `Usage: node scripts/offsite-prune.mjs --endpoint <url> --bucket <name> [--region <region>] [--keep-days <days>] [--yes]

  --endpoint   The off-site bucket's S3 endpoint, e.g. https://s3.us-west-004.backblazeb2.com
  --bucket     The off-site bucket, e.g. lantern-offsite
  --region     The bucket's region, or leave it out for "auto"
  --keep-days  Keep every night from this many days back (default 30). The newest is always kept.
  --yes        Delete. Without it, the script only shows what it would delete.

The key is read from OFFSITE_ACCESS_KEY_ID and OFFSITE_SECRET_ACCESS_KEY, and must be able to delete.`;

export function parseArgs(args) {
  const flags = parseFlags(args, { booleans: ["yes"], values: ["endpoint", "bucket", "region", "keep-days"] }, USAGE);
  const days = flags["keep-days"] === undefined ? 30 : Number(flags["keep-days"]);
  if (!Number.isInteger(days) || days < 1) throw new Error(`--keep-days must be a whole number of days, 1 or more.\n\n${USAGE}`);
  return { ...flags, keepDays: days };
}

/**
 * Work out which nights and files to delete, and delete them with --yes. Only files that a pruned
 * night uses and no kept night uses are deleted; files no manifest names (a push still under way)
 * are left alone. Returns what it deleted, or would delete.
 */
export async function prune(flags, { env = process.env, fetch: fetchFn = globalThis.fetch, log = console.log, now = Date.now() } = {}) {
  const bucket = offsiteBucket(bucketOptions(flags, env), fetchFn);
  const nights = await completeNights(bucket);
  if (!nights.length) {
    log("The off-site copy has no complete night, so there's nothing to prune.");
    return { nights: [], files: [] };
  }
  const cutoff = now - flags.keepDays * DAY_MS;
  const [newest, ...rest] = nights;
  const kept = [newest, ...rest.filter((id) => nightTime(id) >= cutoff)];
  const pruned = rest.filter((id) => nightTime(id) < cutoff);

  const keptFiles = new Set();
  for (const id of kept) {
    for (const object of (await readManifest(bucket, id)).objects) keptFiles.add(`objects/${object.key}/${object.md5}`);
  }
  const prunedFiles = new Set();
  for (const id of pruned) {
    for (const object of (await readManifest(bucket, id)).objects) {
      const key = `objects/${object.key}/${object.md5}`;
      if (!keptFiles.has(key)) prunedFiles.add(key);
    }
  }
  const stored = new Set(await bucket.list("objects/"));
  const files = [...prunedFiles].filter((key) => stored.has(key)).sort();

  log(`Keeping ${kept.length} ${kept.length === 1 ? "night" : "nights"}, from ${kept.at(-1)} to ${newest}.`);
  if (!pruned.length) {
    log(`No night is older than ${flags.keepDays} days, so there's nothing to prune.`);
    return { nights: [], files: [] };
  }
  log(`${flags.yes ? "Deleting" : "Would delete"} ${pruned.length} ${pruned.length === 1 ? "night" : "nights"}, from ${pruned.at(-1)} to ${pruned[0]},`);
  log(`and ${files.length} ${files.length === 1 ? "file" : "files"} that only they use.`);
  if (!flags.yes) {
    log("Nothing was deleted. Run again with --yes to delete these.");
    return { nights: pruned, files };
  }

  // Each night's manifest goes first, so a night that's partly deleted never looks complete.
  for (const id of pruned) {
    await bucket.delete(`nights/${id}/manifest.json`);
    await bucket.delete(`nights/${id}/database.sql`);
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(DELETES_AT_ONCE, files.length) }, async () => {
    while (next < files.length) await bucket.delete(files[next++]);
  }));
  log(`Done. Deleted ${pruned.length} ${pruned.length === 1 ? "night" : "nights"} and ${files.length} ${files.length === 1 ? "file" : "files"}.`);
  return { nights: pruned, files };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await prune(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
