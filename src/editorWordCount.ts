import type { ChangeSet, Text } from "@codemirror/state";
import { countWords } from "../shared/wordcount";

// Keep in sync with countWords: these can start transformations that span
// lines or join text. Without them, complete lines can be counted separately.
const complexMarkdown = /[<`\[]/g;

function markers(text: string): number {
  return [...text.matchAll(complexMarkdown)].length;
}

export class EditorWordCount {
  private words: number | null = null;
  private markerCount: number | null = null;

  constructor(public doc: Text) {}

  count(): number {
    if (this.words === null) {
      const text = this.doc.toString();
      this.words = countWords(text);
      this.markerCount = markers(text);
    }
    return this.words;
  }

  update(changes: ChangeSet, doc: Text): void {
    if (this.markerCount === null) {
      this.doc = doc;
      return;
    }

    let markerCount = this.markerCount;
    let fromA = this.doc.length, toA = 0, fromB = doc.length, toB = 0;
    changes.iterChanges((startA, endA, startB, endB, inserted) => {
      markerCount += markers(inserted.toString()) - markers(this.doc.sliceString(startA, endA));
      fromA = Math.min(fromA, startA);
      toA = Math.max(toA, endA);
      fromB = Math.min(fromB, startB);
      toB = Math.max(toB, endB);
    });

    if (this.words !== null && this.markerCount === 0 && markerCount === 0 && !changes.empty) {
      const before = this.doc.sliceString(this.doc.lineAt(fromA).from, this.doc.lineAt(toA).to);
      const after = doc.sliceString(doc.lineAt(fromB).from, doc.lineAt(toB).to);
      this.words += countWords(after) - countWords(before);
    } else if (!changes.empty) {
      this.words = null;
    }
    this.markerCount = markerCount;
    this.doc = doc;
  }
}
