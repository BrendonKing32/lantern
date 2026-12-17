# Documentation

Use this page to find Lantern's setup, user, and development documentation. Operational steps
remain in the [README](../README.md); this index links to them rather than repeating them.

## Setup and deployment

- [One-time setup](../README.md#one-time-setup) covers dependencies, Cloudflare access, and database setup.
- [Deploy](../README.md#deploy) covers production deployment, previews, and optional GitHub deploys.
- [`wrangler.toml`](../wrangler.toml) defines the Worker, bindings, and deployment settings.

## Local development

- [Local development](../README.md#local-development) explains how to run the UI and API with local data.
- [Trying the MCP connector locally](../README.md#trying-it-locally) covers local connector setup.
- [`CLAUDE.md`](../CLAUDE.md#commands) lists the available development and validation commands.

## User manual

The [README's Using it section](../README.md#using-it) is the user manual. It documents Lantern's
writing, revision, review, export, and other features.

## Roadmap

[`roadmap.md`](roadmap.md) tracks shipped work and proposed work in priority order. Update it when
an item ships or the order changes.

## Design specs and their lifecycle

[`design/`](design/) contains implementation specs for larger features. The roadmap describes
the planned work; each item becomes a spec before implementation and is tracked through issues,
with one pull request per step. Follow only the step named by the issue. When work ships, record
that in the roadmap; retain the spec as the design record. If a spec conflicts with the code,
report the conflict rather than redesigning the feature.

## Migrations

[`migrations/`](../migrations/) contains ordered, numbered D1 SQL migrations. Never edit or
renumber a migration that has shipped; add a new migration for later changes.

## Testing

Run `npm test`, `npm run typecheck`, and `npx vite build` before a pull request. Run
`npm run test:e2e` for browser coverage. See [`CLAUDE.md`](../CLAUDE.md#commands) for command
details and [CI](../.github/workflows/ci.yml) for the checks run on pushes and pull requests.

## Backups and restores

The README's [Backups](../README.md#backups) section explains scheduled backups and
[Restore](../README.md#restore) covers recovery procedures. The restore utility is
[`scripts/restore-backup.mjs`](../scripts/restore-backup.mjs).
