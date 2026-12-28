import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api, describeError } from "../api";
import { cache } from "../local";
import { navigate } from "../router";
import { arrangeChapters } from "../../shared/acts";
import type { Act, ChapterMeta, ChapterRevisionStatus, DeletedChapter, Dialect, Outline, ProjectDetail } from "../../shared/types";

interface Options {
  projectId: string;
  detail: ProjectDetail | null;
  setDetail: Dispatch<SetStateAction<ProjectDetail | null>>;
  /** Fetches the novel again, to put back what the server has. */
  load: () => void;
  /** The open chapter. */
  selectedId: string | undefined;
  /** A chapter's words as counted on this page, which may be ahead of the server's. */
  wordsFor: (c: ChapterMeta) => number;
  /** Opens a chapter. */
  select: (id: string) => void;
}

/**
 * Changes to the novel's chapters, acts, title and dialect, and its **Recently deleted** list.
 *
 * `rename`, `remove`, `onStartAct` and `setChapterStatus` go to the memoized chapter rows, so they
 * keep their identity while the writer types. The others are new on every render.
 */
export function useNovelOutline({ projectId, detail, setDetail, load, selectedId, wordsFor, select }: Options) {
  const [trash, setTrash] = useState<DeletedChapter[]>([]);
  const [renamingActId, setRenamingActId] = useState<string | null>(null);
  const chapters = detail?.chapters ?? [];
  // Novels saved on this device before acts existed have none.
  const acts = detail?.acts ?? [];
  const wordsForRef = useRef(wordsFor);
  wordsForRef.current = wordsFor;
  const now = useRef({ detail, selectedId });
  now.current = { detail, selectedId };

  // Only listed online; offline the section stays hidden.
  const loadTrash = useCallback(() => api.deletedChapters(projectId).then(setTrash).catch(() => {}), [projectId]);
  useEffect(() => void loadTrash(), [loadTrash]);

  const addChapter = async () => {
    try {
      const ch = await api.createChapter(projectId, `Chapter ${chapters.length + 1}`);
      setDetail((d) => (d ? { ...d, chapters: [...d.chapters, ch] } : d));
      select(ch.id);
    } catch (e) {
      alert(describeError(e));
    }
  };

  /**
   * Put the book in this order, with chapters in these acts and the acts in
   * this order. Each act's chapters are kept together, as the server does.
   */
  const arrange = async (
    chapterIds: string[],
    chapterActs: Record<string, string | null>,
    actIds: string[] = acts.map((a) => a.id),
  ) => {
    if (!detail) return;
    const nextActs = actIds.map((id, i) => ({ ...acts.find((a) => a.id === id)!, position: i }));
    const next = arrangeChapters(
      chapterIds.map((id, i) => {
        const c = chapters.find((x) => x.id === id)!;
        return { ...c, act_id: id in chapterActs ? chapterActs[id] : (c.act_id ?? null), position: i };
      }),
      nextActs,
    );
    setDetail((d) => (d ? { ...d, chapters: next, acts: nextActs } : d));
    try {
      await api.reorder(
        projectId,
        next.map((c) => c.id),
        acts.length ? { actIds, chapterActs: Object.fromEntries(next.map((c) => [c.id, c.act_id])) } : undefined,
      );
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  // On the corkboard a moved card joins the act of the card it was dropped on.
  const reorderFromBoard = (ids: string[], movedId: string, overId: string) => {
    const over = chapters.find((c) => c.id === overId);
    void arrange(ids, { [movedId]: over?.act_id ?? null });
  };

  // The server's word on acts and chapter order, keeping what this page knows
  // about each chapter's text.
  const applyOutline = (o: Outline) =>
    setDetail((d) => {
      if (!d) return d;
      const local = new Map(d.chapters.map((c) => [c.id, c]));
      return {
        ...d,
        acts: o.acts,
        chapters: o.chapters.map((c) => {
          const mine = local.get(c.id);
          return mine ? { ...mine, position: c.position, act_id: c.act_id } : c;
        }),
      };
    });

  const startAct = async (chapterId: string | null) => {
    try {
      const o = await api.createAct(projectId, undefined, chapterId);
      const known = new Set(acts.map((a) => a.id));
      applyOutline(o);
      setRenamingActId(o.acts.find((a) => !known.has(a.id))?.id ?? null);
    } catch (e) {
      alert(describeError(e));
    }
  };

  // The first act takes the whole book; later ones start empty at the end.
  const addAct = () => void startAct(acts.length === 0 && chapters.length ? chapters[0].id : null);

  const renameAct = async (id: string, title: string) => {
    setDetail((d) => (d ? { ...d, acts: (d.acts ?? []).map((a) => (a.id === id ? { ...a, title } : a)) } : d));
    try {
      await api.renameAct(id, title);
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  const moveAct = (id: string, by: -1 | 1) => {
    const ids = acts.map((a) => a.id);
    const from = ids.indexOf(id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    void arrange(chapters.map((c) => c.id), {}, ids);
  };

  const removeAct = async (act: Act) => {
    if (!confirm(`Remove the act “${act.title}”? Its chapters stay where they are in the book.`)) return;
    try {
      applyOutline(await api.deleteAct(act.id));
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  const rename = useCallback(async (id: string, title: string) => {
    setDetail((d) =>
      d ? { ...d, chapters: d.chapters.map((c) => (c.id === id ? { ...c, title } : c)) } : d,
    );
    try {
      await api.updateChapter(id, { title });
    } catch (e) {
      alert(describeError(e));
      load();
    }
  }, [load, setDetail]);

  const setChapterStatus = useCallback(async (id: string, revision_status: ChapterRevisionStatus) => {
    try {
      const updated = await api.updateChapter(id, { revision_status });
      setDetail((d) => d ? { ...d, chapters: d.chapters.map((c) => c.id === id ? { ...c, revision_status: updated.revision_status } : c) } : d);
      await cache.setChapterStatus(projectId, id, updated.revision_status);
    } catch (e) {
      alert(describeError(e));
    }
  }, [projectId, setDetail]);

  const setSynopsis = async (id: string, synopsis: string) => {
    setDetail((d) =>
      d ? { ...d, chapters: d.chapters.map((c) => (c.id === id ? { ...c, synopsis } : c)) } : d,
    );
    try {
      await api.updateChapter(id, { synopsis });
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  // The dialect belongs to the novel, so every device checks it the same way.
  const changeDialect = async (next: Dialect) => {
    if (!detail || next === (detail.project.dialect ?? "american")) return;
    setDetail((d) => (d ? { ...d, project: { ...d.project, dialect: next } } : d));
    try {
      await api.setDialect(projectId, next);
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  const removeChapter = async (c: ChapterMeta) => {
    if (chapters.length === 1) {
      alert("A novel needs at least one chapter.");
      return;
    }
    if (!confirm(`Delete “${c.title}”? It moves to Recently deleted under the chapter list, where you can restore it.`)) return;
    try {
      await api.deleteChapter(c.id);
      setTrash((t) => [{ id: c.id, title: c.title, word_count: wordsForRef.current(c), deleted_at: new Date().toISOString() }, ...t]);
      setDetail((d) => (d ? { ...d, chapters: d.chapters.filter((x) => x.id !== c.id) } : d));
      // The book as it is now: a chapter may have been saved, or another opened, while waiting.
      const { detail: book, selectedId: openId } = now.current;
      if (!book) return;
      const idx = book.chapters.findIndex((x) => x.id === c.id);
      const rest = book.chapters.filter((x) => x.id !== c.id);
      void cache.setProject({ ...book, chapters: rest });
      if (c.id === openId) navigate(projectId, rest[Math.max(0, idx - 1)]?.id, true);
    } catch (e) {
      alert(describeError(e));
    }
  };

  // Stable for the memoized chapter rows, while always calling the latest of each.
  const latest = useRef({ startAct, removeChapter });
  latest.current = { startAct, removeChapter };
  const onStartAct = useCallback((id: string) => void latest.current.startAct(id), []);
  const remove = useCallback((c: ChapterMeta) => latest.current.removeChapter(c), []);

  const restoreChapter = async (c: DeletedChapter) => {
    try {
      const ch = await api.restoreChapter(c.id);
      setTrash((t) => t.filter((x) => x.id !== c.id));
      setDetail((d) => (d ? { ...d, chapters: [...d.chapters.filter((x) => x.id !== ch.id), ch] } : d));
      select(ch.id);
    } catch (e) {
      alert(describeError(e));
    }
  };

  const renameProject = async (title: string) => {
    const t = title.trim();
    if (!detail || !t || t === detail.project.title) return;
    setDetail({ ...detail, project: { ...detail.project, title: t } });
    try {
      await api.renameProject(projectId, t);
    } catch (e) {
      alert(describeError(e));
      load();
    }
  };

  return {
    /** **Recently deleted**, newest first. */
    trash, loadTrash,
    addChapter, rename, remove, restoreChapter, setChapterStatus, setSynopsis,
    arrange, reorderFromBoard,
    /** An act just created here, open for naming until `doneRenamingAct`. */
    renamingActId,
    doneRenamingAct: () => setRenamingActId(null),
    onStartAct, addAct, renameAct, moveAct, removeAct,
    renameProject, changeDialect,
  };
}
