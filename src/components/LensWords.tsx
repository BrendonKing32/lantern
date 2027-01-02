import { useRef, useState } from "react";
import { lensWord, NOT_A_LENS_WORD } from "../../shared/lensWords";

interface Props {
  /** The list, or null while it hasn't been read on this device. */
  words: string[] | null;
  /** Add to the list, or remove from it. False if it didn't happen; the bar says why. */
  onChange: (word: string, add: boolean) => Promise<boolean>;
  onError: (message: string) => void;
}

/** The writer's own list, in the My words lens's Options. */
export function LensWords({ words, onChange, onError }: Props) {
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const add = async () => {
    if (!text.trim()) return field.current?.focus();
    const word = lensWord(text);
    if (word === null) return onError(NOT_A_LENS_WORD);
    if (words?.includes(word)) return onError(`“${word}” is already in My words.`);
    if (!(await onChange(word, true))) return;
    setText((now) => (now === text ? "" : now));
    field.current?.focus();
  };
  return (
    <>
      <form className="lens-words-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input
          ref={field}
          className="text-field"
          aria-label="Word or phrase"
          placeholder="Word or phrase"
          autoCapitalize="none"
          autoComplete="off"
          enterKeyHint="done"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn">Add</button>
      </form>
      {words && words.length > 0 && (
        <section className="lens-ignored" aria-label="My words, in every novel">
          <h3>In every novel</h3>
          <ul>
            {words.map((word) => (
              <li key={word}>
                <span>{word}</span>
                <button
                  className="btn btn-quiet"
                  aria-label={`Remove: ${word}`}
                  // Its button goes with it, so focus moves to the field.
                  onClick={() => void onChange(word, false).then((done) => { if (done) field.current?.focus({ preventScroll: true }); })}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
