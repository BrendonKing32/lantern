import { StateEffect, StateField, type ChangeDesc, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import type { Sentence } from "./readAloud";

export const readAloudShown = StateEffect.define<Sentence | null>();

const readingMark = Decoration.mark({ class: "cm-reading" });

export function readAloudDecorations(
  host: {
    map: (changes: ChangeDesc) => void;
    manualScroll: () => void;
  },
): Extension {
  const field = StateField.define<Sentence | null>({
    create: () => null,
    update(sentence, transaction) {
      if (sentence && transaction.docChanged) {
        const from = transaction.changes.mapPos(sentence.from, -1);
        const to = transaction.changes.mapPos(sentence.to, 1);
        sentence = to > from ? { ...sentence, from, to } : null;
      }
      for (const effect of transaction.effects) {
        if (effect.is(readAloudShown)) sentence = effect.value;
      }
      return sentence;
    },
    provide: (stateField) => EditorView.decorations.from(stateField, (sentence) =>
      sentence && sentence.to > sentence.from ? Decoration.set([readingMark.range(sentence.from, sentence.to)]) : Decoration.none,
    ),
  });
  return [
    field,
    ViewPlugin.fromClass(class {
      private readonly wheel = () => host.manualScroll();
      private readonly touch = () => host.manualScroll();
      private readonly pointer = (event: PointerEvent) => {
        const scroller = this.view.scrollDOM;
        if (event.offsetX >= scroller.clientWidth - 18 || event.offsetY >= scroller.clientHeight - 18) host.manualScroll();
      };
      constructor(private readonly view: EditorView) {
        view.scrollDOM.addEventListener("wheel", this.wheel, { passive: true });
        view.scrollDOM.addEventListener("touchmove", this.touch, { passive: true });
        view.scrollDOM.addEventListener("pointerdown", this.pointer);
      }
      update(update: import("@codemirror/view").ViewUpdate) {
        if (update.docChanged) queueMicrotask(() => host.map(update.changes));
      }
      destroy() {
        this.view.scrollDOM.removeEventListener("wheel", this.wheel);
        this.view.scrollDOM.removeEventListener("touchmove", this.touch);
        this.view.scrollDOM.removeEventListener("pointerdown", this.pointer);
      }
    }),
  ];
}
