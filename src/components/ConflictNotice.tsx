import { countWords } from "../../shared/wordcount";
import type { ChapterWithContent } from "../../shared/types";

interface Props {
  /** The chapter as it was saved somewhere else. */
  conflict: ChapterWithContent;
  onKeepMine: () => void;
  onUseTheirs: () => void;
}

/** Above the chapter while a version choice waits: keep this screen's text, or switch to the other. */
export function ConflictNotice({ conflict, onKeepMine, onUseTheirs }: Props) {
  return (
    <div className="conflict" role="alert">
      <p>
        <strong>This chapter was saved somewhere else</strong> (on another device, or through an AI connection) while
        you were writing here.
        The other version has {countWords(conflict.content).toLocaleString()} words.
      </p>
      <div className="conflict-actions">
        <button className="btn btn-lamp" onClick={onKeepMine}>
          Keep what's on this screen
        </button>
        <button className="btn" onClick={onUseTheirs}>
          Switch to the other version
        </button>
      </div>
    </div>
  );
}
