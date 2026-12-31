# Development

You need Node 22 or later.

## Run Lantern on your computer

```sh
npm install
cp .dev.vars.example .dev.vars   # skips the Cloudflare Access sign-in locally
npm run db:migrate:local         # creates the local database
npm run dev:api                  # API plus local storage on :8787
```

Leave that running, and in a second terminal:

```sh
npm run dev                      # UI with hot reload on :5173 (proxies /api)
```

Then open `http://localhost:5173`. Local data is simulated and lives in `.wrangler/`. It never
touches a real bucket or database.

## Tests

```sh
npm test            # unit and Worker tests
npm run typecheck
npx vite build
npm run test:e2e    # browser tests
```

The browser tests start their own Worker on :8788 with an empty database and bucket in
`.wrangler/e2e`, and the UI on :5174, so they don't touch your local data or a dev server you have
running. They cover writing that must never be lost: autosave and reload, writing offline, two
devices saving the same chapter, accepting and discarding an AI draft, and a reader's comment from
a review link.

## Screenshots

The README's pictures come from a made-up novel, never a real manuscript. To retake them after the
app changes, start the browser tests' Worker and UI in two terminals:

```sh
node scripts/e2e-api.mjs
LANTERN_API_URL=http://127.0.0.1:8788 npx vite --host 127.0.0.1 --port 5174 --strictPort
```

Then run `node scripts/screenshots.mjs`. It writes to `docs/images/` and removes the novel afterward.

## How it's built

- **Front end:** React, TypeScript, and CodeMirror 6, served as static assets.
- **API:** a Cloudflare Worker. `worker/index.ts` is the entry point and route table; handlers
  live in `worker/handlers/`, one module per feature.
- **Text:** plain `.md` files in R2 (`lantern-manuscripts`), one per chapter.
- **Metadata:** D1 (`lantern-db`), holding projects, chapter order, titles, word counts, and
  versions.
- **Login:** Cloudflare Access in front of the app.

[`.github/copilot-instructions.md`](../.github/copilot-instructions.md) has the full architecture
notes, coding rules and commands.
