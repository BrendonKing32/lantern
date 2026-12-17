# MCP setup

Lantern's remote MCP connector is at `https://lantern.bkbuilds.dev/mcp`.
Before configuring a client, follow [Cloudflare setup and deployment](deployment.md)
to deploy the connector.

## How sign-in works

The Worker is its own OAuth server (`worker/mcp/oauth.ts`, built on
`@cloudflare/workers-oauth-provider`). When you connect, your client opens
`/authorize`, which stays **behind Cloudflare Access** like the rest of the
app, so you sign in exactly as you do now. Lantern then asks whether to allow
the connection and names where access will be sent. It only ever sends tokens
to the hosts in `MCP_REDIRECT_HOSTS` (`claude.ai`, `claude.com`, `chatgpt.com`,
`grok.com` and the Gemini app's `oauth-redirect.googleusercontent.com` in
`wrangler.toml`), or to exact callback URLs in `MCP_REDIRECT_URIS`. Other
destinations are refused. Host entries allow HTTPS only. Exact URLs allow
HTTPS, or HTTP on loopback for desktop clients; they don't allow wildcards,
credentials or fragments. Tokens last an hour and clients refresh them; a
connection unused for 30 days has to be approved again. Grants and tokens are
kept in the `OAUTH_KV` namespace, hashed or encrypted.

Worker logs include connector tool names, outcomes, durations and response
sizes, plus OAuth operation types and outcomes. They do not include tool
arguments, manuscript text or token values.

## Production setup

1. **Deploy.** The first `npm run deploy` creates the KV namespace
   `lantern-oauth-kv` by itself. If you deploy from GitHub, add **Workers KV
   Storage → Edit** to the API token first (see
   [automatic deploys](deployment.md#automatic-deploys-from-github-optional)).
2. **Let MCP clients reach the connector.** In **Zero Trust → Access →
   Applications**, add **Bypass** applications, each with an **Everyone**
   policy, for:
   - `lantern.bkbuilds.dev/mcp`
   - `lantern.bkbuilds.dev/oauth/*`
   - `lantern.bkbuilds.dev/.well-known/*`

   Do **not** bypass `/authorize`: Access is what makes it yours. `/mcp`
   refuses any request without a valid token, and the other paths only issue
   tokens to a sign-in that went through `/authorize`.
3. **Allow the client's callback.** The HTTPS hosts for Claude, ChatGPT, the
   Gemini app and grok.com are already allowed, and so is Gemini CLI's callback
   once you pin it to `http://localhost:7777/oauth/callback` (see step 4). For
   another hosted client, add its verified callback host to
   `MCP_REDIRECT_HOSTS` in `wrangler.toml`, keeping the existing hosts you use.
   For a desktop client such as Grok CLI or VS Code, copy its exact
   `redirect_uri` from the browser's `/authorize` URL into
   `MCP_REDIRECT_URIS`, then redeploy. Decode the query parameter first; for
   example, `http://127.0.0.1:33418/`. Multiple URLs are comma-separated. The
   port, path and query must match; if the client changes its callback port,
   update the URL and redeploy. Only allow callbacks from clients you trust
   with your manuscript. If Lantern refuses the callback, keep that browser
   tab open while you update the configuration, then reload it after deploying.
4. **Add Lantern in your client**, sign in through Access, and choose **Allow**:
   - **Claude:** add a custom connector with
     `https://lantern.bkbuilds.dev/mcp`.
   - **ChatGPT:** add a custom MCP app with that URL and OAuth authentication.
     Custom MCP access may need developer mode or workspace permission.
   - **Grok CLI:** run
     `grok mcp add --transport http lantern https://lantern.bkbuilds.dev/mcp`.
     This is a Grok CLI connection.
   - **Gemini:** in the Gemini web app, open **Settings → Connected Apps** (or
     **Personal Intelligence → Connected Apps**), choose **Add a custom app**
     under **Custom apps**, and enter that URL. Gemini registers itself, so
     leave the advanced client ID and secret fields empty. Custom apps need a
     personal Google Account in the US, and once connected they also work in
     the Gemini mobile app. Lantern's consent page names
     `oauth-redirect.googleusercontent.com` as where access goes; that is
     Google's callback for Gemini.
   - **Gemini CLI:** add Lantern to `~/.gemini/settings.json` with a fixed
     callback port, because Gemini CLI otherwise picks a random port that
     Lantern won't accept:

     ```json
     {
       "mcpServers": {
         "lantern": {
           "httpUrl": "https://lantern.bkbuilds.dev/mcp",
           "oauth": {
             "enabled": true,
             "redirectUri": "http://localhost:7777/oauth/callback"
           }
         }
       }
     }
     ```

     Then run `/mcp auth lantern` in Gemini CLI. If port 7777 is taken on your
     computer, pick another and put the same URL in `MCP_REDIRECT_URIS`.
   - **grok.com:** add a custom connector with that URL. Its callback,
     `https://grok.com/connectors-oauth-exchange-code/`, is already allowed.
   - **Copilot in VS Code:** add an HTTP server in your user MCP configuration:

     ```json
     {
       "servers": {
         "lantern": {
           "type": "http",
           "url": "https://lantern.bkbuilds.dev/mcp"
         }
       }
     }
     ```

     Start the server and complete its OAuth prompt. This is separate from
     configuring MCP for GitHub's cloud coding agent.
5. In a chat, enable Lantern's tools and ask something like "Read chapter 3 of
   my novel and tell me where the pacing drags."

To disconnect, remove Lantern in your client. To cut off every connection from
the server side immediately, delete the keys in the `lantern-oauth-kv`
namespace in the Cloudflare dashboard; clients will ask you to connect again.

## Trying it locally

```sh
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npx wrangler dev --local-upstream 127.0.0.1:8787
```

Point any MCP client that supports OAuth at `http://127.0.0.1:8787/mcp`. With
`DEV_BYPASS` the consent page appears without an Access sign-in, and clients
may call back to unconfigured loopback ports. Production requires exact
desktop callbacks in `MCP_REDIRECT_URIS`. (Use `127.0.0.1` with
`--local-upstream`: without it, the Worker sees the production hostname and
sends you to https.)
