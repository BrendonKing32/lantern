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
