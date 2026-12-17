# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Lantern is a single-writer markdown novel app on Cloudflare. The README is both the user manual and the setup guide; `.github/copilot-instructions.md` holds the same conventions summarized below.
See [`docs/README.md`](docs/README.md) for a navigation index to setup, development, design,
and maintenance documentation.

## Commands

```sh
cp .dev.vars.example .dev.vars   # DEV_BYPASS=true skips Cloudflare Access locally
npm run db:migrate:local         # apply migrations to local D1 (.wrangler/)
npm run dev:api                  # Worker API + local D1/R2 on :8787
npm run dev                      # Vite UI with hot reload on :5173, proxies /api to :8787

npm test                         # Vitest (all unit + Worker tests)
npx vitest run src/sync.test.ts  # one file
npx vitest run -t "name"         # tests matching a name
npm run test:e2e                 # Playwright tests in e2e/ (starts Vite on :5174 and a real Worker with empty local D1/R2 on :8788)
npm run typecheck                # tsc for app (tsconfig.app.json) and Worker (tsconfig.worker.json)
npx vite build
```

Before a PR, `npm test`, `npm run typecheck` and `npx vite build` must pass; CI (`.github/workflows/ci.yml`) also runs the Playwright tests. Node >= 22 (`.nvmrc`); Worker tests rely on `node:sqlite`.

To try the MCP connector locally: `npx wrangler dev --local-upstream 127.0.0.1:8787` and point an OAuth-capable MCP client at `http://127.0.0.1:8787/mcp`.

## Architecture

- **Front end (`src/`)**: React + CodeMirror 6, served as static assets. `src/api.ts` is the API client; every response is validated with the zod schemas in `src/schemas.ts`. Client-side routing is in `src/router.ts`.
- **Worker (`worker/`)**: one Cloudflare Worker. `worker/index.ts` is the entry point and route table (`routes` behind auth, `publicRoutes` for unlisted review/share links), maps `HttpError`/`AiError` to JSON responses, and runs the daily cron (milestone cleanup, then R2 backup in `worker/backups.ts`). Handlers live in `worker/handlers/`, one module per feature. Non-`/api/` paths go to static assets, except the MCP/OAuth paths.
- **Auth**: Cloudflare Access sits in front; `worker/auth.ts` verifies the `Cf-Access-Jwt-Assertion` JWT and fails closed if Access isn't configured. `DEV_BYPASS=true` short-circuits it locally.
- **Storage**: chapter text is plain `.md` in R2 (one object per chapter; History snapshots, AI drafts and milestone copies are separate R2 keys, see the key helpers in `worker/db.ts`). Metadata (projects, chapter order, titles, word counts, versions, scenes, story guide, notes…) is in D1. OAuth grants are in the `OAUTH_KV` namespace. Bindings and `[vars]` (AI model, limits, MCP redirect hosts) are in `wrangler.toml`.
- **Shared (`shared/`)**: code used by both sides — `types.ts` (API types), word counting, wikilinks (`[[Name]]` / `[[Name|shown]]`), scene-break parsing, acts, anchors, draft replay.
- **Offline-first**: text edits are kept as IndexedDB drafts (`src/local.ts`) and synced by `src/sync.ts`. Structural actions (create, rename, reorder, move) require a connection and must say so when offline.
- **Built-in Claude**: `worker/ai.ts` wraps every Anthropic call with a daily call limit, a monthly budget reserved before each call, size caps and a call log. Handlers in `worker/handlers/claude.ts`.
- **MCP connector (`worker/mcp/`)**: the Worker is its own OAuth server (`oauth.ts`, on `@cloudflare/workers-oauth-provider`); tools in `tools.ts`, write tools in `writes.ts`. Connector edits to chapter text never touch the chapter: they go into a per-chapter **AI draft** (`worker/handlers/claudeDrafts.ts`) that the author accepts or discards. Edits must name the version read and quote passages that appear exactly once. Telemetry must never log tool arguments, manuscript text or tokens.
- **Design specs** for larger features live in `docs/design/`. When a task points to one, follow it and do only the named step; if the spec conflicts with the code, say so rather than redesigning.

## Conventions

- **Browser tests** (`e2e/`) run against the real Worker from `scripts/e2e-api.mjs`, so they cover the actual save path. Use the helpers in `e2e/lantern.ts` to make novels through the API, and `e2e/connector.ts` to make AI drafts through the MCP connector as a client would.
- **Tests sit beside the code** (`foo.ts` → `foo.test.ts`). Worker tests use the real-SQLite D1 double and in-memory R2 in `worker/testing/d1.ts`, which applies every migration — test the real SQL, not mocks. `cloudflare:workers` is aliased to `test/cloudflare-workers.ts` in Vitest.
- **Migrations**: numbered SQL files in `migrations/`, applied in order. Never edit a shipped migration; add a new one starting with a one-line comment saying why.
- **Shared type changes**: a change in `shared/types.ts` needs the matching change in `src/schemas.ts`, or the client rejects the response.
- **Chapter text is the author's.** Never rewrite, reformat or normalize it unless the feature is explicitly about that. Every server-side change to chapter text first snapshots the previous text into History (`snapshotBeforeSave` in `worker/handlers/history.ts`) and refuses to save if it can't.
- **Saves are version-checked**: claim `version + 1` with `WHERE version = ?` and roll back on failure; follow `saveChapter` in `worker/handlers/chapters.ts`.
- **Daily words** count only the author's own writing. Restores, moves and AI edits (even once accepted) add 0.
- **Styling** uses the tokens in `src/styles.css`. Add no new colours; every theme, including light Parchment, must stay readable.

## Writing (README, UI copy, errors)

- Plain, direct sentences from the writer's side of the screen. Name things as the app shows them (**Scenes**, **History**, **Story Guide**), bold for UI labels.
- Errors say what happened and what to do next, without apologizing.
- Update the README's **Using it** section whenever user-visible behaviour changes.

## Commits

- Subject: an imperative sentence describing the change for the writer, e.g. "Let scenes exist on their own, outside any chapter". No `feat:`-style prefixes.
- Body: a short summary, then bullets per area (migration, API, UI, connector).
