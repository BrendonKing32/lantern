import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import { api, ApiError, describeError } from "../api";
import { cache } from "../local";
import { isNetworkError } from "../sync";
import { basicSetup, proseExtensions } from "../editorSetup";
import { grammar, recheckGrammar } from "../grammar";
import { onGrammarListsChange } from "../grammarLists";
import { countWords } from "../../shared/wordcount";
import type { BibleEntry, Dialect, LetterKind, LetterMeta, LetterWithContent, SaveResult } from "../../shared/types";
import { copyLetter, letterDocx, letterFilename } from "../export/letter";
import { HistoryPanel } from "./HistoryPanel";

interface Props {
  projectId: string;
  projectTitle: string;
  entries: BibleEntry[];
  grammarOn: boolean;
  dialect: Dialect;
  offline: boolean;
}

interface LetterDraft {
  content: string;
  base_version: number;
  saved_at: number;
}

const draftKey = (id: string) => `lantern:letter-draft:${id}`;

function readDraft(id: string): LetterDraft | null {
  const raw = localStorage.getItem(draftKey(id));
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof value !== "object" || value === null ||
    typeof (value as LetterDraft).content !== "string" ||
    !Number.isSafeInteger((value as LetterDraft).base_version) ||
    (value as LetterDraft).base_version < 0 ||
    !Number.isFinite((value as LetterDraft).saved_at)
  ) return null;
  return value as LetterDraft;
}

export function LetterEditor({ projectId, projectTitle, entries, grammarOn, dialect, offline }: Props) {
  const [letters, setLetters] = useState<LetterMeta[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await api.letters(projectId);
      setLetters(list);
      setSelectedId((current) => current && list.some((letter) => letter.id === current) ? current : list[0]?.id ?? null);
      void cache.setLetters(projectId, list);
      setError(null);
    } catch (e) {
      if (!isNetworkError(e)) {
        setError(describeError(e));
        return;
      }
      const cached = await cache.letters(projectId);
      setLetters(cached);
      setSelectedId((current) => current && cached?.some((letter) => letter.id === current) ? current : cached?.[0]?.id ?? null);
      if (!cached) setError("The letter list isn't on this device yet. Connect to open it.");
    }
  }, [projectId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const create = async (kind: LetterKind, name: string) => {
    if (offline || !navigator.onLine) {
      setError("Adding a letter needs a connection.");
      return;
    }
    setWorking(true);
    try {
      const letter = await api.createLetter(projectId, kind, name);
      const next = [...(letters ?? []), letter];
      setLetters(next);
      void cache.setLetters(projectId, next);
      setSelectedId(letter.id);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setWorking(false);
    }
  };

  const updateMeta = (letter: LetterMeta) => {
    setLetters((list) => {
      const next = (list ?? []).map((old) => old.id === letter.id ? letter : old);
      void cache.setLetters(projectId, next);
      return next;
    });
  };

  const deleted = (id: string) => {
    const next = (letters ?? []).filter((letter) => letter.id !== id);
    setLetters(next);
    void cache.setLetters(projectId, next);
    void cache.forgetLetter(id);
    setSelectedId(next[0]?.id ?? null);
  };

  const remove = async (letter: LetterMeta) => {
    if (offline || !navigator.onLine) {
      setError("Deleting a letter needs a connection.");
      return;
    }
    if (!confirm(`Delete ${letter.name}? Its History is kept.`)) return;
    try {
      await api.deleteLetter(letter.id);
      try { localStorage.removeItem(draftKey(letter.id)); } catch { /* The soft-deleted draft won't be opened again. */ }
      deleted(letter.id);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const selected = letters?.find((letter) => letter.id === selectedId) ?? null;
  const hasQuery = letters?.some((letter) => letter.kind === "query");
  const hasSynopsis = letters?.some((letter) => letter.kind === "synopsis");

  return (
    <section className="letters-view" aria-label="Query and synopsis">
      <aside className="letters-list">
        <header className="letters-list-head">
          <h2>Query and synopsis</h2>
          <button className="btn btn-quiet" onClick={() => void create("other", "Untitled letter")} disabled={working || offline}>
            New letter
          </button>
        </header>
        {offline && <p className="letter-hint">Adding, renaming and deleting letters needs a connection. Text changes wait until you're online.</p>}
        {error && <p className="letter-error" role="alert">{error}</p>}
        {!letters && !error && <p className="letter-hint">Opening letters…</p>}
        {letters?.length ? (
          <ul className="letters-items">
            {letters.map((letter) => (
              <li key={letter.id} className="letters-row">
                <button className={`letters-item${selectedId === letter.id ? " is-on" : ""}`} onClick={() => setSelectedId(letter.id)}>
                  <span>{letter.name}</span>
                  <small>{letter.kind} · {letter.word_count.toLocaleString()} words</small>
                </button>
                <details className="letter-row-menu">
                  <summary aria-label={`Options for ${letter.name}`}>⋯</summary>
                  <button className="btn btn-quiet" onClick={() => void remove(letter)} disabled={offline}
                    title={offline ? "Deleting a letter needs a connection" : undefined}>Delete</button>
                </details>
              </li>
            ))}
          </ul>
        ) : null}
        {letters && (!letters.length || !hasQuery || !hasSynopsis) && (
          <div className="letter-start">
            {!letters.length && <p>Keep query letters and synopses with this novel, apart from the chapters.</p>}
            {!hasQuery && <button className="btn" onClick={() => void create("query", "Query letter")} disabled={working || offline}>Start a query letter</button>}
            {!hasSynopsis && <button className="btn" onClick={() => void create("synopsis", "Synopsis")} disabled={working || offline}>Start a synopsis</button>}
          </div>
        )}
      </aside>
      <main className="letter-main">
        {selected ? (
          <LetterDocument
            key={selected.id}
            letter={selected}
            projectTitle={projectTitle}
            entries={entries}
            grammarOn={grammarOn}
            dialect={dialect}
            offline={offline}
            onMeta={updateMeta}
          />
        ) : (
          <p className="letter-hint">Choose a letter, or start a query letter or synopsis.</p>
        )}
      </main>
    </section>
  );
}

interface DocumentProps extends Omit<Props, "projectId"> {
  letter: LetterMeta;
  onMeta: (letter: LetterMeta) => void;
}

export function LetterDocument({ letter: initial, projectTitle, entries, grammarOn, dialect, offline, onMeta }: DocumentProps) {
  const [letter, setLetter] = useState<LetterWithContent | null>(null);
  const [content, setContent] = useState("");
  const [status, setStatus] = useState("Opening");
  const [error, setError] = useState<string | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conflict, setConflict] = useState<{ version: number; content: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(initial.name);
  const [busy, setBusy] = useState(false);
  const baseVersion = useRef(initial.version);
  const contentRef = useRef("");
  const letterRef = useRef<LetterWithContent | null>(null);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const saving = useRef(false);
  const busyRetries = useRef(0);
  const editorView = useRef<EditorView | null>(null);
  const storageProblem = "This browser won't keep unsaved writing on this device, so the letter can't be edited here.";
  const host = useRef({ entries, dialect, projectId: initial.project_id });
  host.current = { entries, dialect, projectId: initial.project_id };
  const grammarExtension = useMemo(() => grammar({
    projectId: () => host.current.projectId,
    entries: () => host.current.entries,
    dialect: () => host.current.dialect,
  }), []);
  const extensions = useMemo(() => [
    ...proseExtensions,
    EditorView.contentAttributes.of({ "aria-label": "Letter text", spellcheck: grammarOn ? "false" : "true" }),
    ...(grammarOn ? [grammarExtension] : []),
  ], [grammarExtension, grammarOn]);

  const install = (data: LetterWithContent, draft: LetterDraft | null) => {
    const nextContent = draft?.content ?? data.content;
    letterRef.current = data;
    dirty.current = Boolean(draft && draft.content !== data.content);
    baseVersion.current = dirty.current ? draft!.base_version : data.version;
    contentRef.current = nextContent;
    setLetter(data);
    onMeta(data);
    setContent(nextContent);
    setName(data.name);
    if (draft && !dirty.current) {
      try { localStorage.removeItem(draftKey(initial.id)); } catch { setStorageFailed(true); }
    }
    setStatus(dirty.current ? (offline || !navigator.onLine ? "Not saved yet: offline" : "Writing") : "Saved");
    if (dirty.current && navigator.onLine && !offline) {
      timer.current = window.setTimeout(() => void saveRef.current(), 1000);
    }
  };
  const saveRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let active = true;
    const load = async () => {
      let cached = await cache.letter(initial.id);
      let data: LetterWithContent;
      try {
        data = await api.letter(initial.id);
        void cache.setLetter(data);
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        if (!cached) throw new Error("This letter isn't on this device yet. Connect to open it.");
        data = cached;
      }
      let draft: LetterDraft | null = null;
      try {
        draft = readDraft(initial.id);
      } catch {
        if (active) setStorageFailed(true);
      }
      if (active) install(data, draft);
    };
    void load().catch((e) => active && setError(describeError(e)));
    return () => {
      active = false;
      window.clearTimeout(timer.current);
    };
  // The key changes when another letter opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id]);

  const applySaved = (result: SaveResult, sent: string) => {
    const current = letterRef.current;
    if (!current) return;
    const next = { ...current, version: result.version, word_count: result.word_count, updated_at: result.updated_at };
    letterRef.current = next;
    setLetter(next);
    baseVersion.current = result.version;
    onMeta(next);
    void cache.setLetter({ ...next, content: sent });
    if (contentRef.current === sent) {
      dirty.current = false;
      try { localStorage.removeItem(draftKey(initial.id)); } catch { setStorageFailed(true); }
      setStatus("Saved");
    } else {
      try {
        localStorage.setItem(draftKey(initial.id), JSON.stringify({
          content: contentRef.current, base_version: result.version, saved_at: Date.now(),
        } satisfies LetterDraft));
      } catch {
        setStorageFailed(true);
      }
      timer.current = window.setTimeout(() => void saveRef.current(), 1000);
    }
  };

  const save = useCallback(async () => {
    if (!dirty.current || !letterRef.current || storageFailed) return;
    if (offline || !navigator.onLine) {
      setStatus("Not saved yet: offline");
      return;
    }
    if (conflict) return;
    if (saving.current) return;
    saving.current = true;
    const sent = contentRef.current;
    setStatus("Saving");
    try {
      const result = await api.saveLetter(initial.id, sent, baseVersion.current);
      busyRetries.current = 0;
      applySaved(result, sent);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const version = typeof e.data?.version === "number" ? e.data.version : baseVersion.current;
        const currentText = typeof e.data?.content === "string" ? e.data.content : "";
        setConflict({ version, content: currentText });
        setStatus("Choose a version");
      } else if (isNetworkError(e)) {
        setStatus("Not saved yet: offline");
      } else if (e instanceof ApiError && e.status === 423) {
        if (busyRetries.current < 3) {
          busyRetries.current++;
          setStatus("Saving");
          timer.current = window.setTimeout(() => void saveRef.current(), 1000);
        } else {
          busyRetries.current = 0;
          setStatus("Not saved");
          setError("Another save is finishing. Your draft is safe on this device; try again shortly.");
        }
      } else {
        setStatus("Not saved");
        setError(describeError(e));
      }
    } finally {
      saving.current = false;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflict, initial.id, offline, storageFailed]);
  saveRef.current = save;

  useEffect(() => {
    if (!offline && dirty.current) void saveRef.current();
  }, [offline]);

  useEffect(() => {
    const onOnline = () => {
      if (dirty.current) void saveRef.current();
    };
    const onOffline = () => {
      if (dirty.current) setStatus("Not saved yet: offline");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => onGrammarListsChange((projectId) => {
    if (projectId === initial.project_id && grammarOn && editorView.current) recheckGrammar(editorView.current);
  }), [grammarOn, initial.project_id]);

  const change = (next: string) => {
    contentRef.current = next;
    dirty.current = true;
    busyRetries.current = 0;
    setContent(next);
    try {
      localStorage.setItem(draftKey(initial.id), JSON.stringify({
        content: next,
        base_version: baseVersion.current,
        saved_at: Date.now(),
      } satisfies LetterDraft));
    } catch {
      setStorageFailed(true);
      setStatus("Not saved");
      setError(storageProblem);
      return;
    }
    setStatus(offline || !navigator.onLine ? "Not saved yet: offline" : "Writing");
    setError(null);
    window.clearTimeout(timer.current);
    if (!offline && navigator.onLine) timer.current = window.setTimeout(() => void saveRef.current(), 1000);
  };

  const resolveConflict = async (keepMine: boolean) => {
    if (!conflict || !letterRef.current) return;
    if (!keepMine) {
      const next = { ...letterRef.current, version: conflict.version, content: conflict.content };
      next.word_count = countWords(conflict.content);
      letterRef.current = next;
      baseVersion.current = conflict.version;
      contentRef.current = conflict.content;
      dirty.current = false;
      setLetter(next);
      onMeta(next);
      setContent(conflict.content);
      try { localStorage.removeItem(draftKey(initial.id)); } catch { setStorageFailed(true); }
      void cache.setLetter(next);
      setConflict(null);
      setStatus("Saved");
      return;
    }
    setBusy(true);
    try {
      const result = await api.saveLetter(initial.id, contentRef.current, conflict.version, "conflict");
      baseVersion.current = conflict.version;
      setConflict(null);
      applySaved(result, contentRef.current);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict({
          version: typeof e.data?.version === "number" ? e.data.version : conflict.version,
          content: typeof e.data?.content === "string" ? e.data.content : conflict.content,
        });
      } else {
        setError(describeError(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    setRenaming(false);
    if (!letter || name.trim() === letter.name || !name.trim()) {
      setName(letter?.name ?? initial.name);
      return;
    }
    if (offline || !navigator.onLine) {
      setError("Renaming a letter needs a connection.");
      setName(letter.name);
      return;
    }
    try {
      const updated = await api.updateLetter(letter.id, { name: name.trim() });
      const next = { ...letter, ...updated };
      setLetter(next);
      letterRef.current = next;
      void cache.setLetter({ ...next, content: contentRef.current });
      onMeta(updated);
    } catch (e) {
      setError(describeError(e));
      setName(letter.name);
    }
  };

  const restore = async (restored: string) => {
    if (!letter) return;
    if (dirty.current) {
      await saveRef.current();
      if (dirty.current || conflict) return;
    }
    setBusy(true);
    try {
      const result = await api.saveLetter(letter.id, restored, baseVersion.current, "restore");
      contentRef.current = restored;
      dirty.current = false;
      setContent(restored);
      applySaved(result, restored);
      setHistoryOpen(false);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const words = countWords(content);
  const pages = Math.ceil(words / 500);
  const copy = async () => {
    try {
      await copyLetter(content);
      setStatus("Copied");
    } catch (e) {
      setError(describeError(e));
    }
  };
  const exportWord = () => {
    if (!letter) return;
    const blob = new Blob([letterDocx(letter.name, content) as BlobPart], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = letterFilename(projectTitle, letter.name);
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  if (!letter) return <p className="letter-hint">{error ?? "Opening letter…"}</p>;

  return (
    <article className="letter-document">
      <header className="letter-document-head">
        {renaming ? (
          <input
            className="letter-name-input"
            autoFocus
            aria-label="Letter name"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void rename()}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") { setName(letter.name); setRenaming(false); }
            }}
          />
        ) : (
          <h2 onDoubleClick={() => !offline && setRenaming(true)} title={offline ? undefined : "Double-click to rename"}>
            {letter.name}
          </h2>
        )}
        <span className="desk-spacer" />
        <button className="btn btn-quiet" onClick={() => setHistoryOpen((open) => !open)} aria-pressed={historyOpen}>History</button>
        <button className="btn btn-quiet" onClick={() => void copy()}>Copy</button>
        {letter.kind !== "query" && <button className="btn btn-quiet" onClick={exportWord}>Export Word</button>}
      </header>
      <p className="letter-count">
        {words.toLocaleString()} words{letter.kind === "synopsis" ? ` · about ${pages.toLocaleString()} ${pages === 1 ? "page" : "pages"}` : ""}
        <span className="letter-save-state" role="status">{status}</span>
      </p>
      {(error || conflict) && (
        <div className="letter-notice" role={conflict ? "alert" : "status"}>
          {conflict ? (
            <>
              <p>This letter changed somewhere else. Choose which version to use.</p>
              <button className="btn" disabled={busy} onClick={() => void resolveConflict(true)}>Keep this device's version</button>
              <button className="btn btn-quiet" disabled={busy} onClick={() => void resolveConflict(false)}>Use the other version</button>
            </>
          ) : <p>{error}</p>}
        </div>
      )}
      {storageFailed && <p className="letter-notice" role="alert">{storageProblem}</p>}
      {historyOpen && (
        <HistoryPanel
          documentId={letter.id}
          title={letter.name}
          noun="letter"
          listHistory={api.listLetterHistory}
          readSnapshot={api.getLetterSnapshot}
          currentText={() => contentRef.current}
          canRestore={!conflict && !busy}
          onRestore={(text) => void restore(text)}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      <div className="letter-editor">
        <CodeMirror
          value={content}
          onChange={change}
          onCreateEditor={(view) => { editorView.current = view; }}
          extensions={[...extensions, EditorView.editable.of(!storageFailed && !conflict && !busy)]}
          basicSetup={basicSetup}
          aria-label="Letter text"
        />
      </div>
    </article>
  );
}
