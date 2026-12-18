// The real Worker for the browser tests: wrangler dev on its own port, with an empty local
// D1 and R2 in .wrangler/e2e so the tests never touch your local data. Playwright starts it
// (see playwright.config.ts); Vite's /api proxy points at it through LANTERN_API_URL.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

// playwright.sw.config.ts runs a second Worker beside it, serving the production build.
export const E2E_API_PORT = Number(process.env.E2E_API_PORT ?? 8788);
const PERSIST = process.env.E2E_PERSIST ?? ".wrangler/e2e";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

rmSync(PERSIST, { recursive: true, force: true });
mkdirSync("dist", { recursive: true }); // wrangler's [assets] directory; the UI comes from Vite, except under playwright.sw.config.ts

const migrate = spawnSync(npx, ["wrangler", "d1", "migrations", "apply", "lantern-db", "--local", "--persist-to", PERSIST], {
  stdio: "inherit",
  env: { ...process.env, CI: "true" }, // no confirmation prompt
});
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

const dev = spawn(npx, [
  "wrangler", "dev",
  "--ip", "127.0.0.1",
  "--port", String(E2E_API_PORT),
  "--persist-to", PERSIST,
  // Skip Cloudflare Access, as `npm run dev:api` does with .dev.vars.
  "--var", "DEV_BYPASS:true",
  // The connector's OAuth must see the loopback origin, not the production route.
  "--local-upstream", `127.0.0.1:${E2E_API_PORT}`,
], { stdio: "inherit" });

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => dev.kill(signal));
dev.on("exit", (code) => process.exit(code ?? 0));
