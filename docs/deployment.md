# Cloudflare setup and deployment

The R2 bucket and D1 database already exist in your Cloudflare account and are
wired up in `wrangler.toml`.

## One-time setup

```sh
npm install
npx wrangler login
npm run db:migrate          # creates the tables in lantern-db
```

### Protect it with Cloudflare Access (before the first deploy)

1. In the Cloudflare dashboard, go to **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Set the application domain to `lantern.bkbuilds.dev`. Add a policy: **Allow**, then under Include choose **Emails** and enter your email.
3. Save, then open the application's **Overview** and copy the **Application Audience (AUD) tag**.
4. Find your team domain under **Zero Trust → Settings**. It looks like `yourteam.cloudflareaccess.com`.
5. Put both values in `wrangler.toml` under `[vars]`:
   ```toml
   ACCESS_TEAM_DOMAIN = "yourteam.cloudflareaccess.com"
   ACCESS_AUD = "the-aud-tag"
   ```

The Worker checks the Access token on every private API call. It refuses
private API requests while those two values are empty, so a deploy before this
step stays locked. Review links use separate, limited public endpoints.

### Allow unlisted manuscript reviews

Review links are public bearer links, so Cloudflare Access must let those paths
through without weakening the private app. Add Access **Bypass** applications
for `lantern.bkbuilds.dev/share/*`, `lantern.bkbuilds.dev/api/share/*`, and
`lantern.bkbuilds.dev/assets/*`, each with an **Everyone** policy. Do not bypass
`/api/*` broadly: only `/api/share/*` serves a valid review link without sign-in.
The `/assets/*` path exposes only the app's built JavaScript and styles; the
manuscript is returned only after the share token is checked by the Worker.

### Allow installing as an app

The manifest and app icons contain no private data. If Cloudflare Access blocks
Chromium from fetching them when you install Lantern as an app, add Access
**Bypass** applications for `lantern.bkbuilds.dev/manifest.webmanifest` and
`lantern.bkbuilds.dev/icons/*`, each with an **Everyone** policy. Keep the
writing app and private API protected. Safari uses the icon at
`/icons/apple-touch-icon.png`.

## Deploy

```sh
npm run deploy
```

This builds the app, applies any new database migrations to `lantern-db`, and
publishes it at `lantern.bkbuilds.dev`. The custom domain is created
automatically because bkbuilds.dev is on Cloudflare. The `workers.dev` URL is
turned off. Cloudflare Access protects the writing app and private API; the
explicitly bypassed paths above serve unlisted reviews.

Pull request Previews do get a `workers.dev` link (`preview_urls = true`), so
you can try a change before merging it. A Preview has none of the production
bindings or Access values, so it shows the app but its private API refuses
every request. To keep Preview links private too, open the Worker in the
Cloudflare dashboard, go to **Settings → Domains & Routes**, and select
**Enable Cloudflare Access** for Preview URLs.

To share a Preview with someone who can't sign in to Access, leave Access on
for Previews and add a **Bypass** application for just that Preview's hostname:
**Zero Trust → Access → Applications → Add an application → Self-hosted**, set
the domain to the exact Preview host (for example
`pr-42-lantern.<your-subdomain>.workers.dev`, as shown on the pull request),
and add a policy with action **Bypass** and Include **Everyone**. Access
prefers an exact hostname over the `*-lantern…` wildcard, so only that Preview
opens without sign-in. Use the branch or pull request alias, not a version URL,
so the link keeps working as you push. Delete the Bypass application when
you're done sharing. This exposes nothing private: a Preview has no bindings,
so it holds no manuscripts, and its private API refuses every request. To let
people in without opening the Preview to everyone, add an **Allow** policy
with their emails to the Preview Access application instead, and turn on the
**One-time PIN** login method so they can sign in with a code sent to their
email.

Workers Builds creates those Previews. Set its deploy command for
non-production branches (**Settings → Builds**) to `npm run preview`. That
runs `wrangler preview` and retries it up to three times when Cloudflare's API
fails on its side, such as `internal server error [code: 10500]`. Other errors
fail the build straight away.

### Automatic deploys from GitHub (optional)

Every push and pull request runs the **CI** workflow (tests, typecheck and
build). The **Deploy** workflow publishes `main` to Cloudflare, but it stays
off until you turn it on:

1. Create a Cloudflare API token (**My Profile → API Tokens → Create Token**)
   using the **Edit Cloudflare Workers** template, and add **Account → D1 →
   Edit**, **Account → Workers R2 Storage → Edit** and **Account → Workers KV
   Storage → Edit** permissions.
2. In the GitHub repo, go to **Settings → Secrets and variables → Actions**
   and add:
   - Secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (the account
     ID is on your Cloudflare dashboard's overview page)
   - Variable: `CLOUDFLARE_DEPLOY` set to `true`

After that, merging to `main` applies any new migrations and deploys.

The values in `wrangler.toml` (database ID, Access team domain, and AUD tag)
are identifiers, not secrets, so they're fine to commit. Real secrets go in
GitHub secrets or `wrangler secret put`, never in the repo.

If you set up the [off-site copy](backups.md#off-site-copy) of the nightly
backups, its key is two more secrets, `OFFSITE_ACCESS_KEY_ID` and
`OFFSITE_SECRET_ACCESS_KEY`, set with `npx wrangler secret put`. The endpoint,
bucket and region go in `[vars]`.

## Changelog

The shelf's **Changelog** lists pull requests merged into `main`, newest
first, directly from GitHub. It needs a connection, and opening a pull request
requires GitHub access to this private repository.

1. Create a fine-grained GitHub personal access token limited to this
   repository with **Pull requests: Read-only** permission.
2. Run `npx wrangler secret put GITHUB_CHANGELOG_TOKEN` and paste the token.
   For local development, put it in the ignored `.dev.vars` file instead.

The Worker keeps the token server-side and serves the PR history only through
the Access-protected private API. Without the secret, the page explains that
the changelog needs configuring. Rotate the token when it expires.
