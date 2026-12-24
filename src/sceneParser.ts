import { retryable } from "./deferred";

// Splitting a chapter into scenes needs a Markdown parser (marked), which is too big to hold
// back opening a chapter. It loads on its own the first time the editor asks for it, and is
// warmed with the deferred views (src/deferredViews.ts) so scene labels still work offline.
// Nothing in the app may import shared/scenes statically, or marked joins the editor's chunk again.

export type SceneParser = typeof import("../shared/scenes");

export const sceneParserLoader = retryable(() => import("../shared/scenes"));

/** The parser if it has loaded; otherwise starts loading it and returns undefined. */
export function sceneParser(): SceneParser | undefined {
  const parser = sceneParserLoader.loaded();
  if (!parser) void sceneParserLoader.load().catch(() => {});
  return parser;
}
