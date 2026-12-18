# Restore a backup while Lantern is locked

> **Status: Shipped** — [PR #305](https://github.com/BrendonKing32/lantern/pull/305).
> This is the original spec; use the current code and README for shipped behavior. The gap was
> found by [PR #295](https://github.com/BrendonKing32/lantern/pull/295) while checking that every D1 table
> is backed up or deliberately left out.

Restoring the nightly backup is the emergency path. Today it only works with the lock turned off:
while a passcode is set, the Worker refuses `scripts/restore-backup.mjs` with 403 `locked`, and
[Backups and restores](../backups.md) tells the writer to remove the passcode, restore, and set it
again. A restore shouldn't require weakening the lock first.

## How the lock is enforced today

- `worker/auth.ts` verifies the Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) on every private
  request and fails closed if Access isn't configured. It returns the token's `email`, or
  `"unknown"` when there is none. `DEV_BYPASS=true` skips it locally.
- `worker/index.ts` then calls `requireUnlocked` (`worker/handlers/lock.ts`) for every private
  route except the three in `openWhileLocked` (`GET /api/lock`, `POST /api/lock/unlock`,
  `POST /api/lock/lock`).
- `requireUnlocked` does nothing while no passcode is set (`lock_settings` is empty). Otherwise it
  needs the `lantern_lock` HttpOnly cookie to match a live row in `lock_sessions`, and refuses with
  403 `locked` if not. Only typing the passcode (`POST /api/lock/unlock`) or setting the first one
  creates a session.

## Which identity the restore uses

The script signs in to Access with a **service token** (`CF-Access-Client-Id` and
`CF-Access-Client-Secret`), allowed by a **Service Auth** policy on Lantern's Access application.
Access then sends the Worker a JWT signed like any other, but with no `email` claim; it carries the
token's Client ID as `common_name` instead. A person signing in through a browser always gets a JWT
with their `email`. The Worker can tell the two apart after verifying the signature, and neither
can be forged without Access's signing key.

The service token has no cookie and never will: it can't hold an unlocked session, so the lock
refuses it on every route.

## The exemption

The lock check is skipped only when **both** hold:

1. The request carries a verified Access JWT for a service token: no `email`, a non-empty
   `common_name`. A browser identity, an `"unknown"` identity without `common_name`, and the local
   `DEV_BYPASS` identity don't qualify.
2. The route is one of the three the script calls, matched by handler rather than by path text:
   - `GET /api/backups/status` (to find the last complete backup when `--backup` is left out)
   - `GET /api/backups/:id` (to show what the backup holds before asking)
   - `POST /api/backups/:id/restore-files` (to copy the files back, in batches)

Everything else is unchanged for that token: every other private route still answers 403 `locked`
while a passcode is set. The exemption doesn't create a session, set a cookie, touch
`lock_sessions`, or change `GET /api/lock`, so nothing about it unlocks the app, on any device.
`POST /api/lock/unlock` still needs the passcode, as it does for anyone.

A browser on a locked device is still refused on the restore routes too, so someone at an
unattended, Access-signed-in computer can't overwrite the manuscript with an old backup.

The risk this accepts: a service token the Access policy allows can restore backup files while the
app is locked. That token can already reach the whole private API whenever no passcode is set, and
the docs already say to delete it (or its policy) once the restore is done. Restoring files puts
back a backup's own text; it reveals nothing to the caller beyond the counts the script prints.

No separate restore credential is needed: Access already distinguishes the service token, and the
writer creates it only for a restore.

## What stays the same

- The current passcode and unlocked devices survive a restore. `lock_settings` and `lock_sessions`
  are deliberately left out of the nightly backup (`EXCLUDED_TABLES` in `worker/backups.ts`), so
  the database step doesn't touch them, and the file step only writes to R2.
- The script, its flags and its service-token setup don't change.
- Locally, with `DEV_BYPASS=true`, there's no Access identity to check, so the lock still refuses
  the script while a passcode is set. Practise a restore without a local passcode.

## Tests

Worker tests on the real-SQLite D1 double (`worker/testing/d1.ts`), with Access configured and
JWTs signed by a test key, check that while a passcode is set:

- a service token can read the backup status and the backup, and restore its files;
- the same service token is refused with 403 `locked` on every other private route in the route
  table (apart from the three that are open while locked), including `PUT /api/lock`;
- a browser identity, without an unlocked session, is refused on the three restore routes;
- `lock_settings` and `lock_sessions` are unchanged after the restore, and an unlocked browser
  stays unlocked.

## Docs

- Remove the "remove the passcode first" step from [Backups and restores](../backups.md) and say
  the restore works while Lantern is locked, without unlocking it.
- Mention in the README's **Lock** text that a backup restore still works while locked.
