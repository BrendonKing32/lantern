# Working on Lantern

Lantern is a single-writer markdown novel app on Cloudflare. The React + CodeMirror 6 front end is in
`src/`; one Cloudflare Worker API is in `worker/`; shared code is in `shared/`. Chapter text lives in
R2 and metadata in D1. The README introduces Lantern to
the general public; the user manual is `docs/user-guide.md`.

## Commands

```sh
cp .dev.vars.example .dev.vars   # DEV_BYPASS=true skips Cloudflare Access locally
npm run db:migrate:local         # apply migrations to local D1 (.wrangler/)
npm run dev:api                  # Worker API + local D1/R2 on :8787
npm run dev                      # Vite UI on :5173, proxies /api to :8787
npm test                         # Vitest unit and Worker tests
npx vitest run src/sync.test.ts  # run one test file
npx vitest run -t "name"         # run tests matching a name
npm run test:e2e                 # Playwright; Vite :5174 and Worker :8788 with empty local D1/R2
npm run typecheck                # app (tsconfig.app.json) and Worker (tsconfig.worker.json)
npx vite build
```

Node >= 22 (`.nvmrc`); Worker tests rely on `node:sqlite`. Before a PR, `npm test`,
`npm run typecheck`, and `npx vite build` must pass. CI (`.github/workflows/ci.yml`) also runs
Playwright tests.

To try the MCP connector locally, run `npx wrangler dev --local-upstream 127.0.0.1:8787` and point
an OAuth-capable MCP client at `http://127.0.0.1:8787/mcp`.

## Architecture

- **Front end:** `src/api.ts` is the API client; responses are validated with Zod schemas in
  `src/schemas.ts`. Client-side routing is in `src/router.ts`.
- **Worker:** `worker/index.ts` is the entry point and route table. `routes` require auth;
  `publicRoutes` serve unlisted review/share links. It maps `HttpError`/`AiError` to JSON, handles
  non-API static assets and MCP/OAuth paths, and runs the daily cron (milestone cleanup, then R2
  backup in `worker/backups.ts`). Feature handlers live in `worker/handlers/`.
- **Auth and configuration:** Cloudflare Access is verified by `worker/auth.ts` using the
  `Cf-Access-Jwt-Assertion` JWT, and fails closed if Access is not configured. `DEV_BYPASS=true`
  skips auth locally. Bindings and `[vars]` (AI model, limits, MCP redirect hosts) are in
  `wrangler.toml`.
- **Storage:** chapter text is plain `.md` in R2, one object per chapter; History snapshots, AI
  drafts, and milestone copies use separate R2 keys. Metadata (projects, chapter order, titles,
  word counts, versions, scenes, story guide, notes, etc.) is in D1. Key helpers are in
  `worker/db.ts`; OAuth grants are in `OAUTH_KV`.
- **Shared code:** `shared/` contains API types, word counting, wikilinks (`[[Name]]` /
  `[[Name|shown]]`), scene-break parsing, acts, anchors, and draft replay.
- **Offline-first:** text edits are kept as IndexedDB drafts (`src/local.ts`) and synced by
  `src/sync.ts`. Structural actions (create, rename, reorder, move) require a connection and must
  say so when offline.
- **Built-in Claude:** `worker/ai.ts` wraps Anthropic calls with daily call limits, a monthly budget
  reserved before each call, size caps, and a call log. Handlers are in `worker/handlers/claude.ts`.
- **MCP connector:** `worker/mcp/` implements the Worker OAuth server (`oauth.ts`, using
  `@cloudflare/workers-oauth-provider`) and tools (`tools.ts`, write tools in `writes.ts`). Connector
  chapter edits go to per-chapter **AI drafts** (`worker/handlers/claudeDrafts.ts`), never directly
  to chapter text; the author accepts or discards them. Edits must name the version read and quote
  passages that appear exactly once.
  Telemetry must never log tool arguments, manuscript text, or tokens.

## Tests and changes

- Tests sit beside code (`foo.ts` → `foo.test.ts`) and use Vitest. Worker tests use the real-SQLite
  D1 double and in-memory R2 in `worker/testing/d1.ts`, which applies every migration. Test the
  Worker's real SQL, not mocks. `cloudflare:workers` is aliased to `test/cloudflare-workers.ts`.
- Browser tests in `e2e/` run against the real Worker from `scripts/e2e-api.mjs`, covering the real
  save path. Use `e2e/lantern.ts` to create novels through the API and `e2e/connector.ts` to create
  AI drafts through the MCP connector.
- Migrations are numbered SQL files in `migrations/`, applied in order. Never edit a shipped
  migration; add a new one with a one-line comment explaining why.
- A change to a shared type in `shared/types.ts` needs the matching schema change in
  `src/schemas.ts`, or the client rejects the response.
- Chapter text is the author's. Never rewrite, reformat, or normalize it unless the feature is
  explicitly about that. Every server-side chapter-text change must first snapshot the previous text
  into History (`snapshotBeforeSave` in `worker/handlers/history.ts`) and refuse to save if it cannot.
- Saves are version-checked: claim `version + 1` with `WHERE version = ?` and roll back on failure;
  follow `saveChapter` in `worker/handlers/chapters.ts`.
- Daily words count only the author's own writing. Restores, moves, and AI edits (even accepted
  edits) add 0.
- Styling uses tokens in `src/styles/base/tokens.css` and `src/styles/base/themes.css`. Add no new
  colours; every theme, including light Parchment, must stay readable. `src/styles.css` imports the
  files under `src/styles/` in cascade order; keep that order when moving or adding rules.
- When an issue points to a design spec in `docs/design/`, follow it and do only the named step. If
  the spec conflicts with the code, say so in the PR description rather than redesigning.

## Writing and commits

- Use plain, direct sentences from the writer's side of the screen. Name UI labels as shown
  (**Scenes**, **History**, **Story Guide**) and bold them.
- Errors say what happened and what to do next, without apologizing.
- Update `docs/user-guide.md` (or `docs/ai-connector.md` for the connector) whenever user-visible
  behaviour changes. Older specs call this the README's **Using it** section. Keep the README short
  and free of jargon; change it only when its overview is no longer true.
- Commit subjects are imperative sentences describing the change for the writer, e.g. "Let scenes
  exist on their own, outside any chapter". Do not use `feat:`-style prefixes. The body has a short
  summary followed by bullets per area (migration, API, UI, connector).
