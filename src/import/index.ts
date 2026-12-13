export * from "./plan";
export { defaultRule, planFor, splitOptions, type ParsedFile, type SplitRule } from "./split";

/** A file Lantern can't import, with a message to show as is. */
export class ImportFileError extends Error {}
