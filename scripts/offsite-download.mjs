// Download one night of Lantern's off-site copy as plain files, without Lantern or Cloudflare:
// every manuscript file under <folder>/r2/<key> and the database export as <folder>/database.sql,
// each checked against its MD5. Chapters come out as plain .md files under
// r2/projects/<novel id>/chapters/, readable in any editor; database.sql holds their titles.
//
//   OFFSITE_ACCESS_KEY_ID=… OFFSITE_SECRET_ACCESS_KEY=… node scripts/offsite-download.mjs \
//     --endpoint https://s3.us-west-004.backblazeb2.com --bucket lantern-offsite --night <id> --out <folder>
//
// Leave out --night to list the complete nights.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { bucketOptions, completeNights, md5Hex, offsiteBucket, parseFlags, readManifest } from "./offsite-s3.mjs";

const USAGE = `Usage: node scripts/offsite-download.mjs --endpoint <url> --bucket <name> [--region <region>] [--night <id> --out <folder>]

  --endpoint  The off-site bucket's S3 endpoint, e.g. https://s3.us-west-004.backblazeb2.com
  --bucket    The off-site bucket, e.g. lantern-offsite
  --region    The bucket's region, or leave it out for "auto"
  --night     The night to download, e.g. 2026-12-04T03-17-00-000Z. Leave it out to list them.
  --out       The folder to download into. It's made if it doesn't exist.

The key is read from OFFSITE_ACCESS_KEY_ID and OFFSITE_SECRET_ACCESS_KEY.`;

export function parseArgs(args) {
  const flags = parseFlags(args, { values: ["endpoint", "bucket", "region", "night", "out"] }, USAGE);
  if (flags.night && !flags.out) throw new Error(`--out is required with --night.\n\n${USAGE}`);
  return flags;
}

/** List the nights, or download one. Returns the number of files written. */
export async function download(flags, { env = process.env, fetch: fetchFn = globalThis.fetch, log = console.log } = {}) {
  const bucket = offsiteBucket(bucketOptions(flags, env), fetchFn);
  if (!flags.night) {
    const nights = await completeNights(bucket);
    if (!nights.length) log("The off-site copy has no complete night yet.");
    else {
      log("Complete nights, newest first:");
      for (const id of nights) log(`  ${id}`);
    }
    return 0;
  }

  const id = flags.night;
  const manifest = await readManifest(bucket, id);
  const out = resolve(flags.out);
  log(`Night ${id}: ${manifest.objects.length} files, ${manifest.chapter_count} chapters, ${manifest.attachment_count} attachments.`);

  const write = async (relative, bytes) => {
    const path = join(out, relative);
    // Keys were checked to be Lantern's own, but make sure nothing lands outside the folder.
    if (!path.startsWith(out + sep)) throw new Error(`${relative} would be written outside ${out}, so the download stopped.`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  };
  const fetchChecked = async (key, md5, name) => {
    const bytes = await bucket.get(key);
    if (!bytes) throw new Error(`${name} is missing from the off-site copy, so the download stopped. Try another night.`);
    if (md5Hex(bytes) !== md5) throw new Error(`${name} doesn't match its MD5, so it may be damaged. The download stopped; try another night.`);
    return bytes;
  };

  let written = 0;
  for (const object of manifest.objects) {
    await write(join("r2", ...object.key.split("/")), await fetchChecked(`objects/${object.key}/${object.md5}`, object.md5, object.key));
    written += 1;
    if (written % 100 === 0) log(`  ${written} of ${manifest.objects.length} files`);
  }
  await write("database.sql", await fetchChecked(`nights/${id}/database.sql`, manifest.database_md5, "database.sql"));
  written += 1;
  log(`Done. ${manifest.objects.length} files and database.sql are in ${out}, each matching its MD5.`);
  return written;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await download(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
