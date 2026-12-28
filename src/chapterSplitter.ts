import { retryable } from "./deferred";

// Finding where a chapter divides needs the Markdown parser, so it loads when the writer first
// splits or joins, as src/sceneParser.ts does. Nothing in the app may import these statically.
export const chapterSplitterLoader = retryable(async () => {
  const [split, join, scenes] = await Promise.all([
    import("../shared/splitChapter"), import("../shared/joinChapters"), import("../shared/scenes"),
  ]);
  return { ...split, ...join, ...scenes };
});
