import { useState, type Dispatch, type SetStateAction } from "react";
import type { ChapterMeta, SaveResult } from "../../shared/types";

/** The open chapter's text as Search sees it: the editor's latest, which may not be saved yet. */
export interface SearchChapter {
  id: string;
  content: string;
  version: number;
}

/**
 * The chapter text Search works on, taken from the editor as Search opens and kept in step with
 * its replacements. Kept by the novel view, as before.
 */
export function useSearchChapter(
  onSaved: (id: string, info: SaveResult, replaced?: boolean) => void,
  setLive: Dispatch<SetStateAction<Record<string, number>>>,
) {
  const [searchText, setSearchText] = useState<SearchChapter | null>(null);

  /** Take the editor's text for the open chapter, if the editor is showing it. */
  const captureSearchText = (chapter: ChapterMeta | undefined, text: string | undefined) =>
    setSearchText(text !== undefined && chapter ? { id: chapter.id, content: text, version: chapter.version } : null);

  const onReplaced = (id: string, info: SaveResult, content: string) => {
    onSaved(id, info, true);
    setLive((current) => ({ ...current, [id]: info.word_count }));
    setSearchText((current) => current?.id === id ? { ...current, content, version: info.version } : current);
  };

  return { searchText, captureSearchText, onReplaced };
}
