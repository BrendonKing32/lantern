# A second backup provider: implementation spec

> **Status: Shipped** — step 1 in [PR #338](https://github.com/BrendonKing32/lantern/pull/338), step 2 in [PR #339](https://github.com/BrendonKing32/lantern/pull/339), step 3 in [PR #341](https://github.com/BrendonKing32/lantern/pull/341), and step 4 in [PR #350](https://github.com/BrendonKing32/lantern/pull/350).

Lantern's nightly backup ([`docs/backups.md`](../backups.md), `worker/backups.ts`) writes a
consistent copy of D1 and every manuscript object to the `lantern-backups` R2 bucket. That bucket
is in the same Cloudflare account, so it doesn't protect against losing that account: a locked or
deleted account, a billing failure, or someone else getting into it. Today the only copy outside
Cloudflare is **Download everything**, which the writer has to remember to do.

This spec adds an **off-site copy**: the Worker pushes each complete nightly backup to an
S3-compatible bucket at another provider (Backblaze B2, AWS S3, Wasabi and others). Each night's
push uploads only files that changed. The Worker can add files to the off-site bucket but can't
delete anything there, so someone with access to the Cloudflare account can't wipe both copies.
The off-site copy is optional: with nothing configured, Lantern behaves exactly as it does today.

Implement one numbered step per pull request, in order. Each must leave `main` working:
`npm test`, `npm run typecheck` and `npx vite build` pass, and the tests named in the step pass.
Update the README's **Using it** section and `docs/backups.md` as each step says. If the code no
longer matches this spec, describe the difference in the pull request rather than redesigning
around it. Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

No step reads, writes or reformats chapter text in `lantern-manuscripts` except step 3's restore,
which uses the existing restore path unchanged. No step adds to daily words.

## What happens today

- The cron `17 3 * * *` runs milestone cleanup, the attachment sweep, then `runScheduledBackup`.
  `createBackup` exports D1, copies every object in `BUCKET` to
  `backups/<id>/r2/<key>` in `BACKUPS`, exports D1 again and lists `BUCKET` again, and writes
  `database.sql`, `r2-objects.json` and, last, `manifest.json` only if nothing changed while it
  copied. Backups older than 30 days are deleted. Each run is recorded in `backup_runs`.
- `GET /api/backups/status` feeds the line at the foot of the shelf (`backupNotice` in
  `src/backupStatus.ts`), which warns after two days without a complete backup.
- `scripts/restore-backup.mjs` restores files through `GET /api/backups/:id` and
  `POST /api/backups/:id/restore-files`, signed in with an Access service token that may reach
  only those routes while Lantern is locked (`restoreWhileLocked` in `worker/index.ts`).
- Manuscript objects are small: chapters are capped at 5 MB, attachments at 20 MB each and 1 GB
  in total (`worker/handlers/attachments.ts`).

## Decisions

1. **One kind of provider: S3-compatible.** Most storage providers accept the S3 API with
   Signature Version 4. Supporting only that covers Backblaze B2, AWS S3, Wasabi, Google Cloud
   Storage (interoperability keys) and self-hosted MinIO, without a client per provider. Sign
   requests with [`aws4fetch`](https://github.com/mhart/aws4fetch). It is small, has no
   dependencies, is built for Workers, and also runs in Node for the scripts. Don't write a
   SigV4 implementation.
2. **Configuration.** Non-secret settings are `[vars]` in `wrangler.toml`, left blank in the
   repo:
   - `OFFSITE_ENDPOINT`: the S3 endpoint, `https://` only, e.g.
     `https://s3.us-west-004.backblazeb2.com`;
   - `OFFSITE_BUCKET` and `OFFSITE_REGION` (`auto` when the provider ignores it);
   - `OFFSITE_NAME`: what the shelf calls it, e.g. "Backblaze B2".

   The key is two secrets, `OFFSITE_ACCESS_KEY_ID` and `OFFSITE_SECRET_ACCESS_KEY`, set with
   `wrangler secret put`. The off-site copy is on only when the endpoint, bucket and both secrets
   are all set. If only some are set, the run logs "off-site backup not configured: missing X",
   naming the setting but never a value, and the shelf says so (step 2). An endpoint that isn't
   `https://` is refused the same way.
3. **What gets pushed: complete nightly backups, nothing else.** The push copies from a complete
   backup in `BACKUPS` (one with `manifest.json`), never from the live bucket. Each backup is
   already a consistent snapshot, so the off-site copy is too, and the push never competes with
   the writer's saves.
4. **Only what changed.** The off-site bucket holds:
   - `objects/<key>/<md5>`: one file per distinct content of each manuscript object, named by
     its R2 key and the MD5 of its content. An unchanged chapter re-copied each night has the
     same MD5, so it is uploaded once. The MD5 is the backup copy's `checksums.md5`, which R2
     stores for single-part uploads (the backup writes each object in one `put`). If an object
     has none, the run fails with "off-site backup: <key> has no MD5" rather than uploading it
     under a guessed name.
   - `nights/<backup-id>/database.sql`: that night's SQL export, as written.
   - `nights/<backup-id>/manifest.json`, written last:
     `{ format: 1, backup_id, created_at, chapter_count, attachment_count, database_md5,
     objects: [{ key, md5, size, http_metadata, custom_metadata }] }`. The metadata is what
     `restoreObjects` needs to put each object back as it was (chapter versions, content types,
     attachment names).

   A night counts on the off-site side only once its manifest exists, so an interrupted push
   never looks complete, just as with the nightly backup.
5. **Integrity.** Every upload sends `Content-MD5` (the base64 of the MD5), so the provider
   refuses a body that arrived damaged. Upload with `x-amz-content-sha256: UNSIGNED-PAYLOAD`
   over HTTPS and a `FixedLengthStream`, so a 20 MB attachment streams from R2 to the provider
   without being buffered in memory. If a provider refuses unsigned payloads, the pull request
   should say which one and hash the body instead (objects are at most 20 MB).
6. **When it runs.** Add a second cron, `47 * * * *` (hourly). `scheduled` dispatches on
   `controller.cron`: the 03:17 cron runs exactly what it runs now, and the hourly cron runs only
   the off-site push. Each hourly run:
   1. finds the latest complete local backup (from `backup_runs`) and returns at once, without
      any network request, if `offsite_runs` already records it as pushed;
   2. lists `objects/` in the off-site bucket (1,000 keys a page) to learn what is already
      there;
   3. uploads missing objects, at most 300 objects or 300 MB in one run, four at a time;
   4. when none are missing, uploads `database.sql` and then `manifest.json`.

   A first push of a large novel (1 GB of attachments) finishes over a few hourly runs, and later
   nights usually need a handful of uploads. If the push falls behind by more than a night, it
   moves to the latest complete backup rather than pushing every night in between: the off-site
   copy is for disaster recovery, and the 30 local nights cover the rest.
7. **The Worker can't delete off-site.** The off-site key needs only list, read and write. The
   Worker never sends `DELETE`, and never writes to a key that already exists, apart from
   retrying a failed upload of the same content. The setup instructions (step 1) show how to make
   a key without delete rights for B2 and S3, and recommend turning on the provider's object
   versioning or object lock where it has one. So a compromised Cloudflare account can add files
   to the off-site bucket but can't remove the nights already there. Old nights are removed by
   the writer, from their own machine, with a separate key that can delete (step 4).
8. **No encryption by Lantern.** Files go over HTTPS and sit in a private bucket. Turn on the
   provider's encryption at rest. Lantern doesn't encrypt them itself: the key would have to live
   somewhere other than Cloudflare to be any use when Cloudflare is gone, and a single writer who
   loses that key loses the backup. If a writer wants this later, it needs its own spec.
9. **Records.** A new table `offsite_runs` (migration `0042_offsite_runs.sql`) holds one row per
   push attempt: `id`, `backup_id`, `started_at`, `finished_at`, `state` (`done`, `partial` or
   `failed`), `uploaded`, `uploaded_bytes`, `remaining`, and `reason` (`not_configured`,
   `refused`, `unreachable` or `failed`). Keep 30 days of rows and always the latest `done` one,
   as `backup_runs` does. Add it to `EXCLUDED_TABLES` in `worker/backups.ts`, with the reason that
   it records the off-site pushes themselves.
10. **Logs and privacy.** Log "off-site backup failed" with the S3 error code and HTTP status
    only. Never log keys, secrets, signed URLs or request bodies. Object keys contain only ids,
    never text, but log counts rather than lists of keys. Nothing new is reachable through review
    links, exports or the MCP connector.
11. **Costs.** An off-site night with no changes costs one list pass and two small uploads. The
    off-site bucket grows with every distinct version of every file and keeps them until the
    writer prunes. For a novelist that is mostly text, plus attachments as they change. The
    setup docs give a rough figure: with B2, a few GB costs cents a month.

## 1. Push complete backups off-site

Decisions 1–7 and 9–11: `worker/offsite.ts` (the push), `worker/offsite.test.ts`, the hourly cron
and its dispatch in `worker/index.ts`, `[vars]` and the cron in `wrangler.toml`, the migration, the
`aws4fetch` dependency and the `EXCLUDED_TABLES` entry. No UI.

### Tests

`worker/offsite.test.ts`, on the real-SQLite D1 double and in-memory R2, with `fetch` replaced by
an in-memory S3 that records requests. The R2 double needs `checksums.md5` on stored objects; add
it there.

- Nothing configured: no request is made and no row is written. Partly configured: one
  `not_configured` row naming what's missing, with no secret value anywhere in it or the log.
- A first push uploads every object, then `database.sql`, then `manifest.json`, in that order.
  Each upload is signed and carries `Content-MD5`. The manifest lists every object with its MD5,
  size and metadata.
- A second night with one changed chapter uploads one object plus the night's two files.
- A run that hits the 300-object limit records `partial` with `remaining`, writes no manifest,
  and the next run finishes the job.
- An upload the provider refuses (403 or a bad digest) records `failed` or `refused` and writes no
  manifest. A run while the latest backup is already pushed makes no request.
- No request ever uses `DELETE`. An object without an MD5 fails the run with a clear message.
- The 03:17 cron runs exactly what it ran before, and the hourly cron runs only the push.
- `worker/backups.test.ts` passes with `offsite_runs` in `EXCLUDED_TABLES`.

### Docs

Add **Off-site copy** to `docs/backups.md`: what it protects against, setting it up with
Backblaze B2 (bucket, a key restricted to that bucket without delete rights, object lock or
versioning) and with AWS S3 (a bucket policy or IAM policy allowing `s3:ListBucket`,
`s3:GetObject` and `s3:PutObject` only), the `[vars]` and secrets, and what it costs. Add the
two secrets to `docs/deployment.md`. Add one sentence to the README's backup paragraph saying an
off-site copy can be set up, with a link to `docs/backups.md`.

## 2. Show the off-site copy on the shelf

- `BackupStatus` in `shared/types.ts`, with its schema in `src/schemas.ts`, gains
  `offsite: null | { name: string; last_done: { backup_id; finished_at } | null; last_run:
  { state; reason; remaining } | null }`. It is `null` when the off-site copy isn't configured at
  all, and then the shelf shows nothing new.
- `backupNotice` gains a second line for the off-site copy:
  - "Off-site copy at Backblaze B2: the backup from Dec 20." when it's up to date;
  - "Off-site copy at Backblaze B2: catching up, 120 files to go." while a push is partial;
  - a warning when no night has been pushed for three days: say which, then either
    "Lantern couldn't sign in to Backblaze B2. Check the off-site key." (`refused`), "Lantern
    couldn't reach Backblaze B2." (`unreachable`), "The off-site copy isn't fully set up:
    OFFSITE_BUCKET is missing." (`not_configured`), or "Look for “off-site backup failed” in
    the Worker's logs." (`failed`).

  Three days rather than two, because a first push can take several hourly runs after the
  night's backup.
- Tests: `src/backupStatus.test.ts` covers each line and the three-day boundary. The existing
  backup lines are unchanged when `offsite` is `null`.
- README (**Using it**), the backup paragraph: the foot of the shelf also says when the off-site
  copy last caught up, if one is set up.

## 3. Restore from the off-site copy through Lantern

This is for when Cloudflare is still usable: the same account, or a new account with Lantern
deployed again and the same off-site settings.

- `GET /api/backups/offsite` lists the complete off-site nights (those with a manifest), newest
  first, with their dates and counts.
- `POST /api/backups/offsite/:id/fetch` with `{ confirm: id, offset, limit }` copies a night
  into `BACKUPS` as an ordinary complete backup: each object to `backups/<id>/r2/<key>` with its
  stored metadata, after checking its MD5, then `database.sql`, `r2-objects.json` and, last,
  `manifest.json`. It works in batches of at most 200 and can be run again. If a local backup with
  that id already exists and is complete, it answers 409 and changes nothing.
- Both routes join `restoreWhileLocked`, so the restore script's service token can use them, as
  with the existing restore routes.
- `scripts/restore-backup.mjs` gains `--offsite <night>`. It fetches the night into
  `lantern-backups`, prints the existing database step for that backup id, and then restores the
  files exactly as `--backup` does. `--offsite` without a value lists the nights and asks which.
- Tests: `worker/offsite.test.ts` covers fetching a pushed night back into `BACKUPS` and then
  `readBackup` and `restoreObjects` on it (a full round trip, chapter versions and attachment
  names intact). It also covers a damaged object (MD5 mismatch, 422), a missing night (404), an
  existing local backup (409), batching and re-running. `scripts/restore-backup.test.ts` covers
  the new flag.
- Docs: in `docs/backups.md`, **Restore from the off-site copy**, for both cases (same account, or
  a new one: deploy as in `docs/deployment.md`, create the buckets, set the same off-site vars and
  secrets, apply migrations, then run the script). Add a drill to **Practise first** against
  MinIO running locally.

## 4. Read and prune the off-site copy without Lantern

These are two Node scripts that use only the off-site bucket, for when Lantern can't run at all
and for housekeeping. They read their key from `OFFSITE_ACCESS_KEY_ID` and
`OFFSITE_SECRET_ACCESS_KEY` in the environment, and the endpoint and bucket from flags.

- `scripts/offsite-download.mjs --night <id> --out <folder>` downloads `database.sql` and every
  file in that night to `<folder>/r2/<key>` and checks each MD5. Chapters come out as plain `.md`
  files under `projects/<novel id>/chapters/`, readable in any editor, and `database.sql` holds the
  titles. It doesn't need Cloudflare at all.
- `scripts/offsite-prune.mjs --keep-days 30` lists the nights, keeps those from the last 30 days
  and always the newest one, and works out which `objects/` files no kept manifest uses. It shows
  what it would delete and deletes only with `--yes`. It needs a key that can delete, which the
  docs say to keep on the writer's machine and never give to the Worker.
- Tests: each script against the in-memory S3 from step 1: download with MD5 checks (a mismatch
  stops it and names the file), prune keeping the newest night, a dry run deleting nothing, and an
  object shared by a kept and a pruned night surviving.
- Docs: `docs/backups.md` gains **Read the off-site copy without Lantern** and **Prune old
  off-site nights**. The roadmap marks the item shipped.

## Out of scope

- Pushing to more than one off-site provider, or to non-S3 services (Google Drive, Dropbox,
  GitHub).
- Encrypting files before upload (decision 8).
- Restoring a single novel from the off-site copy. Restore the whole app, or use
  **Download everything** for one novel.
- Scheduling **Download everything** or pushing its ZIP anywhere.
