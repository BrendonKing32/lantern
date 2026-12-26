// A page left open across deploys can ask for a built file the server no longer has. Trying
// again can't help then; only reloading can. The app page names the current entry script, and
// that name changes with every build, so comparing it with this page's own tells the two apart.

const entryPattern = /<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/;

/** The entry script this page was opened with; undefined in dev, where nothing is hashed. */
function ownEntry(): string | undefined {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]');
  return script?.getAttribute("src") ?? undefined;
}

/**
 * Whether the server now has a different build from the one this page is running. False when
 * that can't be told: offline, or signed out and sent to the sign-in page.
 */
export async function appUpdated(entry = ownEntry()): Promise<boolean> {
  if (!entry) return false;
  try {
    const res = await fetch("/", { cache: "no-store" });
    if (!res.ok) return false;
    const current = entryPattern.exec(await res.text())?.[1];
    return current !== undefined && current !== entry;
  } catch {
    return false;
  }
}
