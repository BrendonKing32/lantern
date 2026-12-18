# Backups and restores

## Nightly backups

Lantern writes a daily backup to a separate, private R2 bucket. Before the
first deploy with backups enabled, create it:

```sh
npx wrangler r2 bucket create lantern-backups
```

The Worker runs the backup at 03:17 UTC. Each complete backup contains a
restorable SQL export of the D1 database (all but three tables, below), every object in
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

The backup leaves out three tables on purpose: `backup_runs` (the record of
the backups themselves), and the lock's `lock_settings` and `lock_sessions`, so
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
doesn't protect against loss of the entire Cloudflare account. For a copy
outside Cloudflare, use **Download everything** at the foot of the shelf now
and then (see [Using it](../README.md#using-it)) and keep the zip somewhere
else.

## Restore from a downloaded manuscript

To restore a novel from **Download everything**, choose **Import a manuscript**
on the shelf, pick the ZIP, then choose the novel and press **Restore**. This
creates a new copy, including its **Story Guide**, **Scenes**, margin notes,
letters, attachments, recipients, submissions and publication pages and
settings. It never overwrites an existing novel. See [Using it](../README.md#using-it)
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
