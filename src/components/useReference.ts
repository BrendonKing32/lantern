import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SPLIT_MEDIA } from "../draftSplit";
import { keepReference, readKeptReference, referenceOutline, type KeptReference, type OutlineGroup, type Reference, type ReferenceText } from "../reference";
import type { EditorControls } from "./editorControls";
import { useMediaQuery } from "./useMediaQuery";
import type { ReferenceScroll } from "./ReferencePane";
import type { GuideEntry, ProjectDetail } from "../../shared/types";

/**
 * What the pane last showed and where it was scrolled to. The pane is drawn inside the chapter's
 * editor, so it's made again when the writer opens another chapter, closes an AI draft or leaves
 * Focus mode; this puts it back as it was.
 */
export interface ReferenceMemory {
  key: string;
  text?: ReferenceText;
  scroll?: ReferenceScroll;
}

interface Options {
  projectId: string;
  detail: ProjectDetail | null;
  /** The chapter open in Write. */
  writingId: string | undefined;
  /** Focus mode hides the pane. */
  focus: boolean;
  controls: { current: EditorControls | null };
  /** What the pane's buttons and links do. The latest are used. */
  actions: {
    openChapter: (id: string) => void;
    editEntry: (entry: GuideEntry) => void;
    /** The entry a link's name reaches, or undefined. */
    linked: (name: string) => GuideEntry | undefined;
    /** Show the card for a name that has no entry yet. */
    offerEntry: (name: string) => void;
  };
}

/** The chapter or guide entry kept open beside the page, and whether there's room for it. */
export function useReference({ projectId, detail, writingId, focus, controls, actions }: Options) {
  const fits = useMediaQuery(SPLIT_MEDIA);
  const [kept, setKept] = useState<KeptReference>(() => readKeptReference(projectId));
  useEffect(() => keepReference(projectId, kept), [projectId, kept]);
  const memory = useRef<ReferenceMemory | null>(null);

  // Opening the pane moves focus to its picker. The pane takes the request as it's drawn, before
  // this effect drops it: if an AI draft has the space, the pane must not take focus when it
  // comes back later, while the writer is typing.
  const focusPicker = useRef(false);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    focusPicker.current = false;
  }, [kept]);

  const latest = useRef(actions);
  latest.current = actions;

  const askForFocus = useCallback(() => {
    focusPicker.current = true;
    setOpened((n) => n + 1);
  }, []);
  const show = useCallback((reference: Reference) => {
    askForFocus();
    setKept({ open: true, reference });
  }, [askForFocus]);
  const choose = useCallback((reference: Reference | null) => setKept({ open: true, reference }), []);
  const close = useCallback(() => {
    setKept((now) => ({ ...now, open: false }));
    controls.current?.focus?.();
  }, [controls]);
  const toggle = () => {
    if (kept.open) return close();
    askForFocus();
    setKept((now) => ({ ...now, open: true }));
  };
  const openChapter = useCallback((id: string) => latest.current.openChapter(id), []);
  const editEntry = useCallback((entry: GuideEntry) => latest.current.editEntry(entry), []);
  const openLink = useCallback((name: string) => {
    const entry = latest.current.linked(name);
    if (entry) show({ kind: "entry", id: entry.id });
    else latest.current.offerEntry(name);
  }, [show]);

  // The chapter list is new after every save, even of a chapter that isn't in the pane. Keeping
  // the outline while its titles, order and acts are the same leaves the pane alone.
  const chapters = detail?.chapters;
  const acts = detail?.acts;
  const lastOutline = useRef<OutlineGroup[]>([]);
  const outline = useMemo(() => {
    const next = referenceOutline(chapters ?? [], acts ?? []);
    if (JSON.stringify(next) !== JSON.stringify(lastOutline.current)) lastOutline.current = next;
    return lastOutline.current;
  }, [chapters, acts]);

  const { reference } = kept;
  const chapterId = reference?.kind === "chapter" ? reference.id : undefined;
  return {
    /** Whether the window is wide enough for two columns. */
    fits,
    open: kept.open,
    /** Whether to draw the pane beside the page. */
    shown: kept.open && fits && !focus,
    toggle,
    show,
    /** Stable while the writer types, so the memoized pane isn't drawn again. */
    pane: {
      reference,
      outline,
      version: chapters?.find((c) => c.id === chapterId)?.version ?? 0,
      writing: chapterId !== undefined && chapterId === writingId,
      memory,
      focusPicker,
      opened,
      onChoose: choose,
      onOpenChapter: openChapter,
      onEditEntry: editEntry,
      onOpenLink: openLink,
      onClose: close,
    },
  };
}
