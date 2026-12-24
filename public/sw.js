// Lantern's service worker: keeps the app shell and its built files (fonts
// included, since they ship with the app) on this device so Lantern opens without a connection. It never touches /api
// (the app keeps its own data in IndexedDB), Cloudflare Access's /cdn-cgi, or
// the pages the Worker renders itself for the Claude connector's sign-in.

// v2: v1 could save the connector's consent page as the app shell.
const SHELL = "lantern-shell-v2";
const ASSETS = "lantern-assets-v1";
// Fonts used to come from Google Fonts into lantern-fonts-v1; it's no longer
// kept, so activating this version deletes it.
const KEEP = [SHELL, ASSETS];

// This deploy's built files, as paths under /assets/. The build writes the list
// here (vite.config.ts), so every deploy changes this file and installs a new
// service worker. Left null outside a build, which keeps every saved file.
const BUILD_ASSETS = null;
// Which files the last two deploys had, kept in the shell cache.
const BUILDS_KEY = "/.lantern-builds";

// Served by the Worker, not the app. The browser must load these itself: the
// sign-in's consent cookie is only kept on a real navigation, and none of
// them is the app shell, so none may be saved as it.
const PASS_THROUGH = ["/api/", "/cdn-cgi/", "/oauth/", "/.well-known/"];
const PASS_THROUGH_EXACT = ["/authorize", "/mcp"];

function passThrough(pathname) {
  return PASS_THROUGH_EXACT.includes(pathname) || PASS_THROUGH.some((prefix) => pathname.startsWith(prefix));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add("/"))
      .catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(pruneAssets)
      .catch(() => {})
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (passThrough(url.pathname)) return;
    if (req.mode === "navigate") return event.respondWith(page(req));
    if (url.pathname.startsWith("/assets/")) return event.respondWith(cacheFirst(ASSETS, req));
  }
});

// Built files are named for their contents, so each deploy adds new ones and
// the old ones would otherwise stay forever. Keep this deploy's and the one
// before it, so a page still open from the last deploy can load what it needs,
// and delete the rest.
async function pruneAssets() {
  if (!Array.isArray(BUILD_ASSETS)) return;
  const shell = await caches.open(SHELL);
  const saved = await shell.match(BUILDS_KEY);
  const builds = saved ? await saved.json().catch(() => []) : [];
  const last = Array.isArray(builds) ? builds[builds.length - 1] : undefined;
  const same = Array.isArray(last) && last.length === BUILD_ASSETS.length && last.every((p, i) => p === BUILD_ASSETS[i]);
  const kept = same ? builds.slice(-2) : [...(Array.isArray(last) ? [last] : []), BUILD_ASSETS];
  await shell.put(BUILDS_KEY, new Response(JSON.stringify(kept), { headers: { "Content-Type": "application/json" } }));

  const keep = new Set(kept.flat());
  const cache = await caches.open(ASSETS);
  const requests = await cache.keys();
  await Promise.all(
    requests.filter((req) => !keep.has(new URL(req.url).pathname)).map((req) => cache.delete(req)),
  );
}

// Pages: the network first, so a new deploy (or an Access sign-in redirect)
// always wins; the saved shell only when the network is unreachable.
async function page(req) {
  try {
    const res = await fetch(req);
    if (res.ok && res.type === "basic") {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put("/", copy));
    }
    return res;
  } catch {
    const cached = await caches.match("/", { cacheName: SHELL });
    return cached || Response.error();
  }
}

// Built files have content hashes in their names, so a saved copy never goes stale.
async function cacheFirst(name, req) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") cache.put(req, res.clone());
  return res;
}
