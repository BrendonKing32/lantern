export type SaveState =
  | "loading"
  | "saved"
  | "editing"
  | "saving"
  | "offline"
  | "conflict"
  | "signedout"
  | "error";

export interface EditorControls {
  /** The text on screen, unsaved writing included. */
  text: () => string;
  saveForMilestone?: () => Promise<void>;
  restore?: (content: string) => Promise<void>;
  /**
   * Select and scroll to a quoted passage: the copy numbered `occurrence` (from 0) if it
   * appears more than once. False if it isn't in the chapter.
   */
  reveal: (quote: string, occurrence?: number) => boolean;
  revealScene: (index: number) => boolean;
  /** Where the writer is: the selection, to come back to later. */
  place: () => EditorPlace | null;
  /** Put the selection back where it was and bring it into view. False if the editor isn't ready. */
  returnTo: (place: EditorPlace) => boolean;
  addNote?: () => void;
  /** Read the chapter aloud from the caret, or just the selection. */
  readAloud?: () => void;
  /** Open the first grammar problem after the caret in the bar. */
  grammarProblems?: () => void;
  /** The shortcut: start reading, or pause and resume while reading. */
  toggleReadAloud?: () => void;
}

export interface EditorPlace {
  anchor: number;
  head: number;
}
