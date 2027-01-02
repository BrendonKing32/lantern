# Backups and restores

## Nightly backups

Lantern writes a daily backup to a separate, private R2 bucket. Before the
first deploy with backups enabled, create it:

```sh
npx wrangler r2 bucket create lantern-backups
```

The Worker runs the backup at 03:17 UTC. Each complete backup contains a
restorable SQL export of the D1 database (all but four tables, below), every object in
`lantern-manuscripts` (including chapter history and attachments), and a
manifest. Attachments are included with each nightly copy, so the 1 GB
attachment limit can use about 30 GB across the 30 days of retained backups.
Backups older than 30 days are deleted. A backup is marked complete only when
it is a consistent snapshot of both stores: after copying the objects, the
Worker exports the database again and lists the bucket again, and it writes
the manifest only if the second export is identical to the first and every
object (chapters and history alike) still has the version that was copied,
with none added or removed. Any change to a database row or a manuscript
object during the run leaves it incomplete; the next scheduled run tries
again. An incomplete run has no manifest and should not be used for recovery.

The backup leaves out four tables on purpose: `backup_runs` and `offsite_runs`
(the records of the backups and off-site pushes themselves), and the lock's `lock_settings` and `lock_sessions`, so
a restore keeps your current passcode and unlocked devices. When a migration
adds a table, add it to `TABLES` in `worker/backups.ts` (with a `DELETE` in the
export) or to `EXCLUDED_TABLES` with the reason it's safe to lose;
`worker/backups.test.ts` fails until you do.

The foot of the shelf says when the last complete backup ran. If none has
completed for two days, it turns into a warning that says why: no run at all
(check the Worker's **Triggers** and that `lantern-backups` exists), something
changed while it copied, or a failure. For a failure, open the Worker's
**Logs** in the Cloudflare dashboard (`[observability]` in `wrangler.toml`
keeps them) and look for `scheduled backup failed`.

The backup bucket is separate but in the same Cloudflare account, so it helps
recover from accidental changes or loss of the primary bucket/database; it
doesn't protect against loss of the entire Cloudflare account. For that, set
up an [off-site copy](#off-site-copy), or use **Download everything** at the
foot of the shelf now and then (see the [user guide](user-guide.md#download-everything)) and keep
the zip somewhere else.

## Off-site copy

The off-site copy protects against losing the Cloudflare account itself: a
locked or deleted account, a billing failure, or someone else getting into it.
Once it's set up, the Worker copies each complete nightly backup to a bucket at
another provider that speaks the S3 API, such as Backblaze B2, AWS S3 or Wasabi.
It's optional: with nothing set up, Lantern behaves as before.

How it works:

- Every hour at :47, the Worker checks for a complete nightly backup it
  hasn't pushed yet. When there's none, it makes no request at all.
- Files are stored by their content, as `objects/<key>/<md5>`, so a chapter
  that didn't change is uploaded once and reused by every later night. Each
  night adds `nights/<backup id>/database.sql` and, last,
  `nights/<backup id>/manifest.json`, which lists every file in that night
  with its MD5 and metadata. A night without a manifest is incomplete.
- One run uploads at most 300 files or 300 MB. A first push with many
  attachments carries on over the next few hours; after that, a night usually
  needs a handful of uploads. If the push falls more than a night behind, it
  moves to the newest backup rather than pushing every night in between.
- Every upload sends its MD5, so the provider refuses a file that arrived
  damaged.
- The Worker never deletes anything off-site, and its key shouldn't be able
  to. Someone who gets into your Cloudflare account can add files to the
  off-site bucket but can't remove the nights already there.
- Lantern doesn't encrypt the files itself. They travel over HTTPS and sit in
  a private bucket; turn on the provider's encryption at rest.

### Set it up with Backblaze B2

1. In B2, create a private bucket, e.g. `lantern-offsite`. Leave **Object
   Lock** on if it's offered. Turn on **Encryption** (SSE-B2).
2. Make a key that can list, read and write that bucket but not delete. The
   web page's **Read and Write** keys can delete, so use the
   [B2 command-line tool](https://www.backblaze.com/docs/cloud-storage-command-line-tools):

   ```sh
   b2 key create --bucket lantern-offsite lantern-worker listBuckets,listFiles,readFiles,writeFiles
   ```

   It prints a key ID and an application key. Keep them for step 4.
3. The bucket's page shows its **Endpoint**, e.g.
   `s3.us-west-004.backblazeb2.com`. The region is the middle part,
   `us-west-004`.
4. Fill in the settings below.

### Set it up with AWS S3

1. Create a private bucket, e.g. `lantern-offsite`, with **Block all public
   access** and **Bucket Versioning** on. Default encryption (SSE-S3) is on for
   new buckets.
2. Create an IAM user for the Worker with only this policy, and an access key
   for it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::lantern-offsite" },
       { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject"], "Resource": "arn:aws:s3:::lantern-offsite/*" }
     ]
   }
   ```

3. The endpoint is `s3.<region>.amazonaws.com`, e.g.
   `s3.eu-west-2.amazonaws.com` with region `eu-west-2`.
4. Fill in the settings below.

### Settings

In `wrangler.toml`, under `[vars]`:

```toml
OFFSITE_ENDPOINT = "https://s3.us-west-004.backblazeb2.com"
OFFSITE_BUCKET = "lantern-offsite"
OFFSITE_REGION = "us-west-004"
OFFSITE_NAME = "Backblaze B2"
```

Then store the key as two secrets, pasting each value when asked:

```sh
npx wrangler secret put OFFSITE_ACCESS_KEY_ID
npx wrangler secret put OFFSITE_SECRET_ACCESS_KEY
```

Deploy. The first push starts at the next :47 after a complete nightly
backup. The off-site copy is on only when the endpoint, the bucket and both
secrets are set. If only some are, each run logs `off-site backup not
configured` with the name of the missing setting. An endpoint must start with
`https://`.

To check on it, look at the foot of the shelf. Under the backup line, a second
line names the last backup copied off-site, or how many files are left while it
catches up. If no night has been copied for three days, the line turns into a
warning that says why: Lantern couldn't sign in (check the key), couldn't reach
the provider, or something else failed. A setup with a missing setting is
flagged at once, with the setting's name. The `OFFSITE_NAME` setting is what
the line calls the provider; without it, the line uses the endpoint's host.

For more detail, open the Worker's **Logs** in the Cloudflare dashboard. Each
push logs how many files it uploaded and how many are left. A failure logs
`off-site backup failed` with the provider's error code and HTTP status: a 403
usually means the key is wrong or lacks a permission.

### What it costs

An hour with nothing new costs nothing. A night's push costs a listing of the
off-site bucket and a few small uploads. The bucket grows with every version of
every file and keeps them all, since the Worker never deletes. For a novelist
that's mostly text, plus attachments when they change: a few GB, which costs
cents a month at Backblaze B2 or AWS S3.

### Read the off-site copy without Lantern

If Lantern can't run at all, `scripts/offsite-download.mjs` downloads one night
straight from the off-site bucket, with no Cloudflare account. It needs Node
and a clone of this repository (`npm ci` once), and a key that can read the
bucket. Leave out `--night` to list the complete nights:

```sh
OFFSITE_ACCESS_KEY_ID=<key id> OFFSITE_SECRET_ACCESS_KEY=<secret> \
  node scripts/offsite-download.mjs --endpoint https://s3.us-west-004.backblazeb2.com \
  --bucket lantern-offsite --region us-west-004 --night <night> --out lantern-night
```

Every file is checked against its MD5. A damaged or missing file stops the
download and names it, so you can try another night. Chapters come out as plain
`.md` files under `lantern-night/r2/projects/<novel id>/chapters/`, readable in
any editor. `lantern-night/database.sql` holds the novel and chapter titles and
everything else. To rebuild Lantern from it, deploy as in
[Deployment](deployment.md), then run
`npx wrangler d1 execute lantern-db --remote --file lantern-night/database.sql`
and use [Restore from the off-site copy](#restore-from-the-off-site-copy) for
the files. If the import stops with `statement too long`, see
[Restore the database](#1-restore-the-database).

### Prune old off-site nights

The Worker never deletes off-site, so the bucket keeps every night. Now and
then, prune old nights from your own machine with
`scripts/offsite-prune.mjs`. It needs a key that can delete, which you keep on
your machine and never give to the Worker. In B2, make one with
`b2 key create --bucket lantern-offsite lantern-prune listBuckets,listFiles,readFiles,deleteFiles`;
in AWS, a user whose policy also allows `s3:DeleteObject`.

```sh
OFFSITE_ACCESS_KEY_ID=<key id> OFFSITE_SECRET_ACCESS_KEY=<secret> \
  node scripts/offsite-prune.mjs --endpoint https://s3.us-west-004.backblazeb2.com \
  --bucket lantern-offsite --region us-west-004 --keep-days 30
```

It keeps every night from the last `--keep-days` days (30 if you leave it out)
and always the newest night, however old. It shows which nights it would
delete and how many files only those nights use, and deletes nothing until you
run it again with `--yes`. A file that a kept night also uses is kept, and so
is a file no night names yet, such as one from a push still under way. Each
night's manifest is deleted first, so a night that's partly deleted never looks
complete.

With object lock or versioning on, deleted files stay as old versions until the
lock ends or a lifecycle rule removes them. That's what protects the copy, and
it means pruning frees space later rather than at once.

## Restore from a downloaded manuscript

To restore a novel from **Download everything**, choose **Import a manuscript**
on the shelf, pick the ZIP, then choose the novel and press **Restore**. This
creates a new copy, including its **Story Guide**, **Scenes**, margin notes,
letters, attachments, recipients, submissions, publication pages and
settings, and style sheet rules. It never overwrites an existing novel. See the [user guide](user-guide.md#download-everything)
for limits and older-ZIP compatibility.

## Restore the app from a nightly backup

The steps below restore the whole app from the nightly backup, including
History and milestones. Stop writing in Lantern while restoring, on every
device. Choose a backup folder in `lantern-backups` that contains
`manifest.json`, and use its name as `<backup-id>`. A restore has two steps:
the database, then the manuscript files.

### 1. Restore the database

The SQL file replaces the app's current rows, so review it first, and make sure
the database migrations are already applied:

```sh
npx wrangler r2 object get lantern-backups/backups/<backup-id>/database.sql --remote --file database.sql
npx wrangler d1 execute lantern-db --remote --file database.sql
```

If the import stops with `statement too long`, the backup is from before Lantern
split records too long for D1, such as a very long **Story Guide** entry. A failed
import leaves the database as it was. Split them, then import the file the script
names, `database.split.sql`:

```sh
node scripts/split-long-sql.mjs database.sql
npx wrangler d1 execute lantern-db --remote --file database.split.sql
```

### 2. Restore the files

`scripts/restore-backup.mjs` asks the Worker to copy the backup's files back
into `lantern-manuscripts`: chapters, History, AI drafts, milestones,
attachments and letters. The Worker does the copying, so each file keeps its
stored chapter version, content type and name (`wrangler r2 object put` can't
keep those). Files that match overwrite the current ones; files made since the
backup are left alone. The script runs on any machine with Node.

The script has to get past Cloudflare Access, which needs a service token:

1. In **Zero Trust → Access → Service auth → Service Tokens**, create a token
   and copy its Client ID and Client Secret.
2. In Lantern's Access application, add a policy with the action **Service
   Auth** that includes that service token.
3. Run the script with the token's values:

   ```sh
   LANTERN_ACCESS_CLIENT_ID=<client-id> LANTERN_ACCESS_CLIENT_SECRET=<client-secret> \
     node scripts/restore-backup.mjs --url https://lantern.bkbuilds.dev --backup <backup-id>
   ```

   In PowerShell, set the two values with
   `$env:LANTERN_ACCESS_CLIENT_ID = "<client-id>"` (and the same for the
   secret), then run the `node` line.

The script works while Lantern is locked, so keep your passcode. The Worker
lets the service token reach only the backup routes the script uses; it can't
read your writing or unlock Lantern, and your passcode and unlocked devices stay
as they are. (Locally there's no service token, so practise without a
passcode set.)

Leave out `--backup` to use the last complete backup shown on the shelf. It
shows what the backup holds and asks you to type the backup id before it
changes anything. It restores in batches and can be run again if it stops
partway. The token can reach Lantern's whole private API, so delete it (or the
policy) once you're done.

A restore replaces what's there without a History copy. The nightly backup
before it still holds that state as of that night, if you need to go back.

### Practise first

The same steps work locally, with no token: start the Worker with
`mkdir -p dist && npx wrangler dev --test-scheduled`, write a little, open
`http://127.0.0.1:8787/cdn-cgi/handler/scheduled` to make a backup, change the
chapter, then run the script with `--url http://127.0.0.1:8787` and use
`--local` in place of `--remote` for the database step.

## Restore from the off-site copy

Use this when `lantern-backups` has lost the night you need, or the whole
Cloudflare account is gone. The restore script asks the Worker to copy a night
from the [off-site copy](#off-site-copy) back into `lantern-backups`, checking
every file's MD5, and then restores it exactly as above. A damaged or missing
file stops the copy, names the file, and leaves no complete backup behind, so
you can choose another night.

**In the same Cloudflare account**, nothing needs setting up: the Worker
already has the off-site settings and key.

**In a new Cloudflare account**, deploy Lantern again first:

1. Follow [Deployment](deployment.md): create `lantern-db`, `lantern-manuscripts`
   and `lantern-backups`, set up Cloudflare Access, and deploy, which applies
   the migrations.
2. Fill in the same `OFFSITE_` settings in `wrangler.toml` and set the two
   secrets again. A key that can only read is enough for restoring.
3. Create the Access service token and policy described in
   [Restore the files](#2-restore-the-files).

Then run the script with `--offsite`. Leave out the night to list the complete
ones and choose:

```sh
LANTERN_ACCESS_CLIENT_ID=<client-id> LANTERN_ACCESS_CLIENT_SECRET=<client-secret> \
  node scripts/restore-backup.mjs --url https://lantern.bkbuilds.dev --offsite
```

The script copies the night into `lantern-backups/backups/<night>/`, then
prints the two `wrangler` commands that restore the database from it. Run them
in another terminal, then come back and type the night's id to restore the
files. Don't use `--yes` here, or the files are restored before you've had the
chance to restore the database. If the script stops partway, run it again: a
night already copied in full is used as it is.

A night older than 30 days counts as expired in `lantern-backups`, and the next
nightly backup deletes it. Restore it the same day you copy it, or copy it
again.

### Practise with the off-site copy

Use a separate practice bucket, so test nights don't mix with real ones. Put
its `OFFSITE_` settings and key in `.dev.vars`, start the local Worker with
`mkdir -p dist && npx wrangler dev --test-scheduled`, write a little, and open
`http://127.0.0.1:8787/cdn-cgi/handler/scheduled` to make a backup. Then open
`http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=47+*+*+*+*` to push it.
Delete the backup's folder from the local `lantern-backups` (or the whole
`.wrangler/state` folder, then `npm run db:migrate:local`), and run the script
with `--url http://127.0.0.1:8787 --offsite`, using `--local` in place of
`--remote` for the database step.

## Check the off-site copy works

Do this once after setting up the off-site copy, and again after changing
provider. A copy that has never been read back can't be trusted. The tests
run the off-site code against a stand-in for S3, so the first real check is
yours. Part A runs the Worker on your machine against a practice bucket,
which shows most problems within minutes. Part B checks the deployed Worker
against the real bucket.

If a step fails, note the step's number and the log line or the script's
message. Log lines and messages name the provider's error code and status,
never your key, so they're safe to share. Never share the key itself.

### Part A: on your machine, with a practice bucket

1. **Make a practice bucket and two keys.** Create a second private bucket,
   e.g. `lantern-offsite-practice`, exactly as in
   [Set it up with Backblaze B2](#set-it-up-with-backblaze-b2) or
   [AWS S3](#set-it-up-with-aws-s3). Make the Worker's key, which can't
   delete, and the prune key, which can (see
   [Prune old off-site nights](#prune-old-off-site-nights)), both limited to
   this bucket.
2. **Point the local Worker at it.** Add to `.dev.vars`, with the Worker's
   key:

   ```sh
   OFFSITE_ENDPOINT=https://s3.us-west-004.backblazeb2.com
   OFFSITE_BUCKET=lantern-offsite-practice
   OFFSITE_REGION=us-west-004
   OFFSITE_NAME=Practice bucket
   OFFSITE_ACCESS_KEY_ID=<worker key id>
   OFFSITE_SECRET_ACCESS_KEY=<worker secret>
   ```

3. **Start it and write something.** Run `npm run db:migrate:local`,
   `mkdir -p dist && npx wrangler dev --test-scheduled` and, in another
   terminal, `npm run dev`. At `http://localhost:5173`, make a novel with two
   or three chapters, and attach a picture to one of them so a larger file is
   pushed too.
4. **Make a nightly backup.** Open
   `http://127.0.0.1:8787/cdn-cgi/handler/scheduled`. The `wrangler dev`
   terminal logs the backup.
5. **Push it.** Open
   `http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=47+*+*+*+*`.
   - ✅ The terminal logs `off-site backup done: N files uploaded, 0 to go`.
   - ❌ `answered 403 …`: the key is wrong or lacks a permission. Check it,
     restart `wrangler dev`, and push again.
   - ❌ `answered 400 …` or `301 …`, or `couldn't reach the provider`:
     the provider refused the request itself (for example its address
     style or the MD5 header). This is the case only a real provider can
     show. Note the whole line.
   - ❌ `has no MD5`: the local backup gave no checksum to upload with.
     Note the whole line.
6. **Push again with nothing new.** Open the same address again.
   - ✅ The terminal logs nothing about the off-site copy: a run with nothing
     new sends no request.
7. **Change one chapter and push again.** Edit one chapter, wait for it to
   save, then repeat steps 4 and 5.
   - ✅ The log says only a couple of files were uploaded: the changed
     chapter and the night's database. Unchanged chapters and the picture
     aren't sent again.
8. **Check the shelf.** On the shelf at `http://localhost:5173`, the foot
   shows a second line, "Off-site copy at Practice bucket: the backup from …",
   naming the backup from step 7.
9. **Read it back without Lantern.** Run
    `scripts/offsite-download.mjs` with the Worker's key and no `--night`.
    - ✅ It lists two nights, newest first. A night is the backup's time, so
      both are from today.

    Run it again with `--night <newest> --out practice-night`.
    - ✅ It finishes without a damaged or missing file.
    - ✅ The chapters under `practice-night/r2/projects/*/chapters/` open in
      any editor and match what you wrote, including the edit from step 7.
    - ✅ The picture opens.
    - ✅ `practice-night/database.sql` mentions the novel's title.
10. **Restore through Lantern.** Follow
    [Practise with the off-site copy](#practise-with-the-off-site-copy)
    from deleting the local backup's folder onwards.
    - ✅ The novel comes back with its chapters, the step 7 edit and the
      picture.
**A day or more later**, pruning can be checked. It only prunes nights older
than a day, and always keeps the newest.

11. **Push one more night.** Start both again and repeat steps 4 and 5.
12. **Check the Worker's key can't delete.** Run the prune script with the
    Worker's key, `--keep-days 1` and `--yes`:

    ```sh
    OFFSITE_ACCESS_KEY_ID=<worker key id> OFFSITE_SECRET_ACCESS_KEY=<worker secret> \
      node scripts/offsite-prune.mjs --endpoint https://s3.us-west-004.backblazeb2.com \
      --bucket lantern-offsite-practice --region us-west-004 --keep-days 1 --yes
    ```

    - ✅ It lists the two older nights to delete, then stops with a 403 at the
      first delete. Listing the nights (step 9) still shows all three.
    - ❌ It deletes anything: the Worker's key can delete. Make a new one
      without delete permission and put it on the Worker before Part B.
13. **Prune with the prune key.** Run the same command with the prune key
    and without `--yes`.
    - ✅ It says it would delete the two older nights and keep today's, and
      deletes nothing.

    Run it again with `--yes`, then list the nights.
    - ✅ Only today's night is left, and downloading it as in step 9 still
      works, picture included.

When Part A passes, remove the `OFFSITE_` lines from `.dev.vars`, so local
practice doesn't push to a real bucket by mistake.

### Part B: the deployed Worker and the real bucket

1. **Set it up for real.** Make the real bucket and the Worker's key, fill in
   [Settings](#settings), set the two secrets and deploy.
2. **Check the settings are seen.** On the shelf, the second line reads "the
   first copy starts within an hour of the next complete backup". If it names
   a missing setting instead, that setting or secret didn't reach the Worker.
3. **Wait for the first push.** The nightly backup runs at 03:17 UTC and the
   push at the next :47. Under the Worker's **Logs** in the Cloudflare
   dashboard, look for `off-site backup done` or, for a large first push,
   `off-site backup partial: … to go` once an hour until it's done.
4. **Check the shelf the next day.** The second line names last night's
   backup and has no warning.
5. **Read one night back.** Run step 9 of Part A against the real bucket and
   check that a chapter you know well matches. You don't need to restore it.
6. **Mark the calendar.** Repeat Part B's step 5 every few months, and
   whenever the shelf warns.
