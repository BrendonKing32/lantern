// Background warming of the deferred views, so they open offline even if the writer never
// opened them online. The service worker keeps built files only once the page requests them
// (public/sw.js), so warming means requesting them while the service worker controls the
// page. Nothing here touches /api or manuscript text.

interface Events {
  addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
}

export interface WarmOptions {
  /** Each deferred view's loader. A loaded view resolves at once without a request. */
  loads: (() => Promise<unknown>)[];
  /** navigator.serviceWorker. */
  serviceWorker: Events & { readonly controller: unknown };
  /** Where "online" fires: window. */
  connection: Events;
  /**
   * Built files this page already has. Any it fetched before the service worker took control
   * (a first visit, say) were never saved, so they're requested again through it.
   */
  loadedAssets?: () => string[];
  fetch?: (url: string) => Promise<Response>;
  /** Waits until the page is idle. */
  idle?: () => Promise<void>;
  /** Attempts in all, counting the first; each retry waits for the connection to return. */
  attempts?: number;
}

/** Resolves true once everything is warmed, false after the last failed attempt. */
export async function warmDeferredViews({
  loads,
  serviceWorker,
  connection,
  loadedAssets = () => [],
  fetch = (url) => window.fetch(url),
  idle = () => Promise.resolve(),
  attempts = 3,
}: WarmOptions): Promise<boolean> {
  // Before the service worker controls the page, requests pass it by and nothing is saved.
  // On the first visit it takes control once installed (clients.claim in sw.js).
  if (!serviceWorker.controller) await once(serviceWorker, "controllerchange");
  await idle();

  for (let attempt = 1; ; attempt++) {
    if (await warmOnce(loads, loadedAssets, fetch)) return true;
    if (attempt >= attempts) return false;
    // One more try when the connection comes back, not a timed loop.
    await once(connection, "online");
  }
}

async function warmOnce(loads: (() => Promise<unknown>)[], loadedAssets: () => string[], fetch: (url: string) => Promise<Response>) {
  const views = await Promise.allSettled(loads.map((load) => load()));
  // A response that isn't ok is not saved (sw.js) and isn't a connection problem, so it
  // isn't retried; only a request that never got an answer is.
  const assets = await Promise.allSettled([...new Set(loadedAssets())].map((url) => fetch(url)));
  return [...views, ...assets].every((r) => r.status === "fulfilled");
}

function once(target: Events, type: string) {
  return new Promise<void>((resolve) => target.addEventListener(type, () => resolve(), { once: true }));
}

/** Same-origin built files (scripts, styles, fonts) this page has requested so far. */
export function pageAssets(origin = location.origin): string[] {
  return performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => {
      const url = new URL(name);
      return url.origin === origin && url.pathname.startsWith("/assets/");
    });
}

/** Resolves when the browser is idle, or after a few seconds at most. */
export function whenIdle(timeout = 5000): Promise<void> {
  return new Promise((resolve) => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(() => resolve(), { timeout });
    else setTimeout(resolve, 1000);
  });
}
