import type { Env } from "../env";
import type { Handler, Params } from "../http";

/**
 * Run one of the app's GET handlers, as if the app had called its route, and return the JSON it
 * sends. Read tools use this so they show exactly what the app shows, with the same rules.
 */
export async function readViaApp<T>(
  handler: Handler,
  params: Params,
  env: Env,
  query: Record<string, string | undefined> = {},
): Promise<T> {
  const url = new URL("https://lantern.internal/");
  for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, value);
  const res = await handler(new Request(url, { method: "GET" }), env, params);
  return (await res.json()) as T;
}
