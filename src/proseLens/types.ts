import type { TextRange } from "../../shared/dialogue";
import type { Link } from "../../shared/wikilinks";

// A prose lens gets a chapter's text and returns the places to mark. It can't reach the editor,
// the network or storage. See docs/design/prose-lens.md.

export interface Finding {
  /** Offsets in the chapter text as written. */
  from: number;
  to: number;
  /** Shown in the bar. */
  note: string;
  mark: "word" | "short" | "medium" | "long" | "run" | "quiet";
  /** False for marks that only colour the page: not counted, and Next passes over them. */
  stop: boolean;
  /** The word Ignore would add, or absent if this can't be ignored. */
  word?: string;
  /** The entry on the writer's own list this is marked for. */
  entry?: string;
}

export interface LensOptions {
  skipDialogue: boolean;
  /** How far apart two uses of a word can be and still echo, in words. */
  echoDistance: 30 | 75 | 150;
}

export interface LensInput {
  /** The chapter as written. */
  text: string;
  /** The same length, with markdown blanked out (readableText). */
  readable: string;
  dialogue: TextRange[];
  links: Link[];
  /** Lowercased words from Story Guide names and aliases. */
  names: Set<string>;
  /** Lowercased words the writer told this lens to leave alone. */
  ignored: Set<string>;
  /** The writer's own words and phrases, as lensWord keeps them. Only My words reads them. */
  own: string[];
  options: LensOptions;
}

export interface Lens {
  id: "filter" | "echoes" | "rhythm" | "adverbs" | "dialogue" | "own";
  label: string;
  /** Which options its bar shows. */
  options: (keyof LensOptions)[];
  /** Whether the novel's dictionary words join its names, so they aren't marked either. */
  skipsDictionary?: boolean;
  /** Whether it marks the writer's own list, which its Options then edit, or only offers to add to it. */
  ownList?: "marks" | "adds";
  /** What the bar says before a stop is chosen, if not "14 marked". Gets the stops' count, and every finding. */
  tally?: (count: number, findings: Finding[]) => string;
  /** What the bar says when there are no stops, if not "None in this chapter." */
  none?: string;
  /** Findings in order of `from`. */
  find: (input: LensInput) => Finding[];
}
