import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { basicSetup as setup } from "@uiw/react-codemirror";
import { selectAll } from "@codemirror/commands";
import { EditorState, type StateEffect } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup, proseLanguage, prosePresentation, proseTheme } from "../editorSetup";
import { entriesChanged, wikilinkMarks } from "../wikilinkEditor";
import { minimalChange } from "../minimalChange";
import { ownerAttachments } from "../attachments";
import { caretIn, paneFrame, readPlace, showPlace, type TextPlace } from "../textPlace";
import { useFitInDesk } from "../splitPane";
import {
  findReference, parseReference, readReferenceChapter, referenceLabel, referenceValue, unsavedMoved,
  type OutlineGroup, type Reference, type ReferenceText,
} from "../reference";
import { chapterPlaces } from "../../shared/relationships";
import { BIBLE_KINDS, type Attachment, type BibleEntry, type EntryRelationship, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { isSeriesEntry } from "../../shared/wikilinks";
import { KIND_LABEL } from "./BibleView";
import { EntryPeekBody, type PeekRelated } from "./EntryPeekBody";
import type { ReferenceMemory } from "./useReference";

/** A chapter's place in the editor, or how far an entry is scrolled. */
export type ReferenceScroll = StateEffect<unknown> | number;

type Memory = MutableRefObject<ReferenceMemory | null>;

interface Props {
  reference: Reference | null;
  outline: OutlineGroup[];
  /** The chapter's version in the novel's chapter list: a newer one means its text has changed. */
  version: number;
  /** The chapter in the pane is the one open in Write. */
  writing: boolean;
  /** The chapter open in Write. */
  writingId: string | undefined;
  /** The novel's own entries and its series', for the picker. */
  entries: BibleEntry[];
  seriesEntries: SeriesEntry[];
  seriesTitle?: string;
  /** Both of those, the novel's first, for the links in a chapter. */
  linkEntries: GuideEntry[];
  /** False while a guide is still loading, when an entry that isn't there yet may still come. */
  entriesLoaded: boolean;
  /** How the entries relate. */
  relationships: EntryRelationship[];
  attachments: Attachment[];
  /** A panel lies over the pane, so Escape is for the panel. */
  covered: boolean;
  memory: Memory;
  /** True when the pane has just been opened, and its picker should take focus. */
  focusPicker: MutableRefObject<boolean>;
  /** Counts the times something was opened here, so opening what's already showing moves focus too. */
  opened: number;
  /** Filled in while a chapter's text is showing: where it is, for Swap. */
  chapterPlace: MutableRefObject<(() => TextPlace) | null>;
  onSwap: () => void;
  onChoose: (reference: Reference | null) => void;
  onOpenChapter: (id: string) => void;
  onEditEntry: (entry: GuideEntry) => void;
  onOpenLink: (name: string) => void;
  /** Show a related entry in the pane. */
  onShowEntry: (id: string) => void;
  /** Open an entry in the novel's Story Guide. */
  onOpenEntry: (id: string) => void;
  onClose: () => void;
}

/** A chapter or guide entry to read beside the page. Nothing here changes it. */
export const ReferencePane = memo(function ReferencePane({
  reference, outline, version, writing, writingId, entries, seriesEntries, seriesTitle, linkEntries, entriesLoaded, relationships, attachments,
  covered, memory, focusPicker, opened, chapterPlace, onSwap, onChoose, onOpenChapter, onEditEntry, onOpenLink, onShowEntry, onOpenEntry, onClose,
}: Props) {
  const aside = useRef<HTMLElement>(null);
  useFitInDesk(aside, true);
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!focusPicker.current) return;
    focusPicker.current = false;
    picker.current?.focus({ preventScroll: true });
  }, [focusPicker, opened]);

  const found = findReference(reference, outline, linkEntries, entriesLoaded);
  const { state } = found;
  const chapters = useMemo(() => chapterPlaces(outline.flatMap((group) => group.chapters)), [outline]);
  // A chapter that hasn't opened here may not open in Write either, so Swap waits for its text.
  const [readable, setReadable] = useState(false);
  return (
    <aside
      ref={aside}
      className="history beside-page reference"
      aria-label={referenceLabel(found)}
      onKeyDown={(e) => {
        // Closing the find bar, or a picture, comes first; so does a panel over the pane.
        if (e.key !== "Escape" || e.defaultPrevented || covered) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <header className="history-head">
        <select
          ref={picker}
          className="reference-picker"
          aria-label="Reference"
          value={reference && (state === "chapter" || state === "entry") ? referenceValue(reference) : ""}
          onChange={(e) => onChoose(parseReference(e.target.value))}
        >
          <option value="">Choose a chapter or entry…</option>
          {outline.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {group.chapters.map((c) => (
                <option key={c.id} value={referenceValue({ kind: "chapter", id: c.id })}>{c.number}. {c.title}</option>
              ))}
            </optgroup>
          ))}
          {BIBLE_KINDS.map((kind) => (
            <EntryOptions key={kind} label={KIND_LABEL[kind]} entries={entries.filter((e) => e.kind === kind)} />
          ))}
          <EntryOptions label={seriesTitle ? `From the series “${seriesTitle}”` : "From the series"} entries={seriesEntries} />
        </select>
        <button className="icon-btn" aria-label="Close reference" title="Close (Esc)" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>
      {state === "chapter" && (
        <ReferenceChapter
          key={found.chapter.id}
          id={found.chapter.id}
          version={version}
          writing={writing}
          entries={linkEntries}
          memory={memory}
          place={chapterPlace}
          onReadable={setReadable}
          onOpenLink={onOpenLink}
        />
      )}
      {state === "entry" && (
        <ReferenceEntry
          key={found.entry.id}
          entry={found.entry}
          seriesTitle={seriesTitle}
          attachments={attachments}
          memory={memory}
          onEdit={onEditEntry}
          related={{ relationships, entries: linkEntries, chapters, openChapterId: writingId, onShowEntry, onOpenEntry }}
        />
      )}
      {state === "waiting" && <p className="reference-message page-loading">Opening entry…</p>}
      {state === "deleted" && (
        <p className="reference-message" role="status">
          This {found.kind} was deleted. Choose something else.
        </p>
      )}
      {((state === "chapter" && !writing) || state === "entry") && (
        <footer className="reference-foot">
          {state === "chapter" ? (
            <>
              <button className="btn" disabled={!readable} title="Write in this chapter, and keep the one you're writing here" onClick={onSwap}>
                Swap
              </button>
              <button className="btn" onClick={() => onOpenChapter(found.chapter.id)}>Open in Write</button>
            </>
          ) : (
            <button className="btn" onClick={() => onEditEntry(found.entry)}>
              {isSeriesEntry(found.entry) ? "Edit in the series guide" : "Edit in the Story Guide"}
            </button>
          )}
        </footer>
      )}
    </aside>
  );
});

function EntryOptions({ label, entries }: { label: string; entries: GuideEntry[] }) {
  if (!entries.length) return null;
  return (
    <optgroup label={label}>
      {entries.map((e) => (
        <option key={e.id} value={referenceValue({ kind: "entry", id: e.id })}>{e.name}</option>
      ))}
    </optgroup>
  );
}

function ReferenceEntry({ entry, seriesTitle, attachments, memory, onEdit, related }: {
  entry: GuideEntry;
  seriesTitle?: string;
  attachments: Attachment[];
  memory: Memory;
  onEdit: (entry: GuideEntry) => void;
  related: PeekRelated;
}) {
  const [viewing, setViewing] = useState<string | null>(null);
  const own = useMemo(() => ownerAttachments(attachments, { entry_id: entry.id }), [attachments, entry.id]);
  const body = useRef<HTMLDivElement>(null);
  const key = `entry:${entry.id}`;
  useLayoutEffect(() => {
    const at = memory.current;
    if (at?.key === key && typeof at.scroll === "number" && body.current) body.current.scrollTop = at.scroll;
  }, [key, memory]);
  return (
    // Focusable, so the arrow keys can scroll long notes.
    <div ref={body} className="history-body" tabIndex={0} role="group" aria-label={entry.name}
      onScroll={(e) => { memory.current = { key, scroll: e.currentTarget.scrollTop }; }}>
      <EntryPeekBody
        entry={entry}
        seriesTitle={seriesTitle}
        attachments={own}
        viewing={viewing}
        onViewing={setViewing}
        onEdit={() => onEdit(entry)}
        related={related}
      />
    </div>
  );
}

/** How often to see whether unsaved writing on screen has been saved in the background. */
const UNSAVED_CHECK = 3000;

function ReferenceChapter({ id, version, writing, entries, memory, place, onReadable, onOpenLink }: {
  id: string;
  version: number;
  writing: boolean;
  entries: GuideEntry[];
  memory: Memory;
  place: Props["chapterPlace"];
  onReadable: (readable: boolean) => void;
  onOpenLink: (name: string) => void;
}) {
  const key = `chapter:${id}`;
  const [text, setText] = useState<ReferenceText | null>(() => (memory.current?.key === key && memory.current.text) || null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // One chapter per component (it's keyed by id), and only the latest read counts: a save that
  // finishes during a read changes `version`, which drops that read and starts another.
  useEffect(() => {
    let live = true;
    readReferenceChapter(id, version, writing).then(
      (next) => {
        if (!live) return;
        memory.current = { ...(memory.current?.key === key ? memory.current : { key }), text: next };
        setText((now) => (now && now.content === next.content && now.unsaved === next.unsaved ? now : next));
        setFailed(false);
      },
      () => { if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [id, key, version, writing, attempt, memory]);

  // Writing left by a closed chapter is also saved by the sync queue, which doesn't update the
  // novel's chapter list. Watch the draft on this device while it's what is showing.
  const unsaved = text?.unsaved ? text.content : null;
  useEffect(() => {
    if (unsaved === null || writing) return;
    let live = true;
    const timer = window.setInterval(() => {
      void unsavedMoved(id, unsaved).then((moved) => { if (live && moved) setAttempt((n) => n + 1); });
    }, UNSAVED_CHECK);
    return () => { live = false; window.clearInterval(timer); };
  }, [id, unsaved, writing]);

  const readable = text !== null && !failed;
  useLayoutEffect(() => {
    onReadable(readable);
    return () => onReadable(false);
  }, [readable, onReadable]);

  if (failed) {
    return (
      <div className="reference-message" role="alert">
        <p>This chapter didn't open. Check your connection, then try again.</p>
        <button className="btn" onClick={() => { setFailed(false); setText(null); setAttempt((n) => n + 1); }}>
          Try again
        </button>
      </div>
    );
  }
  if (!text) return <p className="reference-message page-loading">Opening chapter…</p>;
  return (
    <>
      {(text.unsaved || writing) && (
        <p className="reference-note" role="status">
          {text.unsaved ? "Includes writing not saved yet." : "You're writing in this chapter. This is the last saved copy."}
        </p>
      )}
      <ReadingPage text={text.content} entries={entries} onOpenLink={onOpenLink} memory={memory} memoryKey={key} place={place} />
    </>
  );
}

const readingTheme = EditorView.theme({
  "&": { height: "100%" },
  // The pane scrolls on its own, unlike the page, which scrolls with the desk.
  ".cm-scroller": { overflow: "auto" },
  ".cm-content": { padding: "1.25rem clamp(1.5rem, 6%, 3rem) 3rem" },
  // Nothing to write here, so no caret.
  ".cm-cursor": { display: "none" },
});

/** A chapter's text as the page shows it, to read, search and copy. */
function ReadingPage({ text, entries, onOpenLink, memory, memoryKey, place }: {
  text: string;
  entries: GuideEntry[];
  onOpenLink: (name: string) => void;
  memory: Memory;
  memoryKey: string;
  place: Props["chapterPlace"];
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ text, entries, onOpenLink });
  latest.current = { text, entries, onOpenLink };

  useLayoutEffect(() => {
    const kept = memory.current?.key === memoryKey ? memory.current : null;
    const v = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: latest.current.text,
        extensions: [
          readingTheme,
          setup({ ...basicSetup, history: false, defaultKeymap: false }),
          keymap.of([{ key: "Mod-a", run: selectAll }]),
          proseLanguage,
          EditorView.lineWrapping,
          proseTheme,
          prosePresentation,
          wikilinkMarks({ entries: () => latest.current.entries, open: (name) => latest.current.onOpenLink(name) }),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.updateListener.of(({ selectionSet, docChanged, state }) => {
            if ((!selectionSet && !docChanged) || memory.current?.key !== memoryKey) return;
            const { anchor, head } = state.selection.main;
            memory.current = { ...memory.current, caret: { anchor, head } };
          }),
          // Text that isn't editable can't take focus by itself, and find needs it to.
          EditorView.contentAttributes.of({ tabindex: "0", "aria-label": "Reference text", "aria-readonly": "true" }),
        ],
      }),
      scrollTo: typeof kept?.scroll === "object" ? (kept.scroll as ReturnType<EditorView["scrollSnapshot"]>) : undefined,
    });
    view.current = v;
    const remember = () => {
      if (memory.current?.key === memoryKey) memory.current = { ...memory.current, scroll: v.scrollSnapshot() };
    };
    v.scrollDOM.addEventListener("scroll", remember, { passive: true });
    // After a swap the chapter opens where it was in the page; after that, where it was here.
    const swapped = kept?.swapped;
    const caret = kept?.caret ?? swapped?.caret;
    const held = swapped && caret && !kept?.scroll ? showPlace(v, () => paneFrame(v), { top: swapped.top, caret }) : null;
    if (!held && caret) v.dispatch({ selection: caretIn(v.state.doc.length, caret) });
    place.current = () => held?.current()
      ?? readPlace(v, paneFrame(v), memory.current?.key === memoryKey ? memory.current.swapped?.top : undefined, true);
    return () => {
      v.scrollDOM.removeEventListener("scroll", remember);
      view.current = null;
      place.current = null;
      held?.stop();
      v.destroy();
    };
  }, [memory, memoryKey, place]);

  // Newer text replaces only what changed, so the scroll and selection stay put.
  useEffect(() => {
    const v = view.current;
    const shown = v?.state.doc.toString();
    if (!v || shown === undefined || shown === text) return;
    v.dispatch({ changes: minimalChange(shown, text) });
    if (memory.current?.key === memoryKey) memory.current = { ...memory.current, scroll: v.scrollSnapshot() };
  }, [text, memory, memoryKey]);

  useEffect(() => view.current?.dispatch({ effects: entriesChanged.of(null) }), [entries]);

  return <div ref={parent} className="reference-text" />;
}
