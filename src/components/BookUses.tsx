import { useMemo } from "react";
import { excerptOf, type PhraseUse } from "../bookHabits";
import { readableText } from "../proseLens/readable";

/** Uses of a phrase or spelling with the words around each, under its chapter. */
export function BookUses<U extends PhraseUse>({ uses, texts, titleOf, onOpen, noteOf }: {
  uses: U[]; texts: string[]; titleOf: (chapter: number) => string; onOpen: (use: U) => void;
  /** A word or two to mark a use with. */
  noteOf?: (use: U) => string | null;
}) {
  const groups = useMemo(() => {
    const byChapter = new Map<number, U[]>();
    for (const use of uses) byChapter.set(use.chapter, [...(byChapter.get(use.chapter) ?? []), use]);
    return [...byChapter].map(([chapter, inChapter]) => {
      const readable = readableText(texts[chapter]);
      return { chapter, uses: inChapter.map((use) => ({ use, excerpt: excerptOf(readable, use) })) };
    });
  }, [uses, texts]);
  return (
    <div className="habits-uses">
      {groups.map(({ chapter, uses: inChapter }) => (
        <div key={chapter}>
          <h5>{titleOf(chapter)}</h5>
          <ol className="book-scenes">
            {inChapter.map(({ use, excerpt }) => {
              const note = noteOf?.(use);
              return (
                <li key={use.from}>
                  <button className="book-scene habits-use" onClick={() => onOpen(use)}>
                    <span>{excerpt.before}<strong>{excerpt.text}</strong>{excerpt.after}</span>
                    {note && <span className="book-mark">{note}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}
