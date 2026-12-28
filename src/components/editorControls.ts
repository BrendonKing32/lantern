import type { TextPlace } from "../textPlace";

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
  /**
   * What is on screen and the caret, for **Swap**. `kept` is the top it was last opened at, if it
   * was. Null if the editor isn't ready.
   */
  onScreen?: (kept?: number | null) => TextPlace | null;
  /** Show the chapter as `onScreen` gave it. False if the editor isn't ready. */
  showAt?: (place: TextPlace) => boolean;
  /** Put the keyboard back in the chapter, leaving the caret and the scroll where they are. */
  focus?: () => void;
  addNote?: () => void;
  /** Move the selected passage out of the chapter and into the novel's cuts. */
  setAside?: () => void;
  /** Put a cut's text in at the caret, or after the selection. False if the chapter can't be changed now. */
  putBack?: (body: string) => boolean;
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
