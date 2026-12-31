# Documentation

New to Lantern? Start with the [project overview](../README.md).

## Using Lantern

- [User guide](user-guide.md): every feature, from writing to export.
- [Connect an AI client](ai-connector.md): what Claude, ChatGPT and other AI apps can do in
  Lantern, and how your text is kept safe.

## Setup and operations

- [Cloudflare setup and deployment](deployment.md): first-time setup, sign-in, previews and
  automatic deploys.
- [Backups and restores](backups.md): nightly backups, the off-site copy, and recovery.
- [Built-in Claude setup](ai-setup.md): the Anthropic API key and spending limits.
- [MCP setup](mcp-setup.md): connecting AI apps, and trying the connector locally.
- [`wrangler.toml`](../wrangler.toml) defines the Worker, bindings, and deployment settings.

## Development

- [Development](development.md): run Lantern locally, run the tests, and see how it's built.
- [`.github/copilot-instructions.md`](../.github/copilot-instructions.md): architecture, commands
  and coding rules.
- [CI](../.github/workflows/ci.yml): the checks run on pushes and pull requests.

### Roadmap

[`roadmap.md`](roadmap.md) tracks shipped work and proposed work in priority order. Update it when
an item ships or the order changes.

### Design specs and their lifecycle

[`design/`](design/) contains implementation specs for larger features. The roadmap describes
the planned work; each item becomes a spec before implementation and is tracked through issues,
with one pull request per step. Follow only the step named by the issue. When work ships, record
that in the roadmap; retain the spec as the design record. If a spec conflicts with the code,
report the conflict rather than redesigning the feature.

### Migrations

[`migrations/`](../migrations/) contains ordered, numbered D1 SQL migrations. Never edit or
renumber a migration that has shipped; add a new migration for later changes.
