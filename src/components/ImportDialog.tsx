import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { countWords } from "../../shared/wordcount";
import { api, describeError } from "../api";
import {
  chapterToFrontMatter, defaultRule, frontMatterToChapter, ImportFileError, mergeWithPrevious, planFor, planStats,
  rename, renameAct, splitAt, splitOptions, type ChapterRef, type ImportPlan, type ImportWarning, type ParsedFile, type SplitRule,
} from "../import";
import { stripMarkers } from "../import/comments";
import { importRequest, paragraphStarts, type ImportResult } from "../import/request";

// Reading .docx and .zip files needs a zip library, so the reader loads only
// when a file is chosen. Importing needs a connection anyway.
const loadImportReader = () => import("../import/read");

interface Props {
  /** Add the chapters to the end of this novel; without it, the import makes a new novel. */
  project?: { id: string; title: string };
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}

const ACCEPT = ".docx,.md,.markdown,.txt,.zip";

const ruleLabel = (rule: SplitRule): string => {
  switch (rule.kind) {
    case "heading": return `Heading ${rule.level}`;
    case "chapter-lines": return "“Chapter …” lines";
    case "page-breaks": return "Page breaks";
    case "none": return "One chapter";
  }
};
const ruleKey = (rule: SplitRule) => (rule.kind === "heading" ? `heading-${rule.level}` : rule.kind);

const WARNING_LABELS: Record<ImportWarning["kind"], string> = {
  image: "images", table: "tables", footnote: "footnotes", comment: "Word comments",
  "tracked-change": "tracked changes (insertions kept, deletions dropped)", field: "fields", unknown: "other items",
};

const firstLine = (content: string) => stripMarkers(content).split("\n").find((line) => line.trim())?.trim().slice(0, 120) ?? "";
const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

export function ImportDialog({ project, onClose, onImported }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [rule, setRule] = useState<SplitRule | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [withComments, setWithComments] = useState(true);
  // One id per attempt at the same plan, so "Try again" can't import twice.
  const importId = useRef<string | null>(null);

  // Opening in an effect without closing in its cleanup keeps the dialog open under StrictMode.
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);

  const options = useMemo(() => (parsed?.kind === "blocks" ? splitOptions(parsed) : []), [parsed]);
  const restore = plan?.restore;
  const stats = plan ? planStats(plan) : null;
  const canImport = stats && (restore
    ? !stats.tooLarge && !stats.tooManyChapters && !stats.largeChapters.length
    : stats.ok);
  // How many Word comments will arrive as notes: those in chapters being imported.
  const commentNotes = useMemo(() => (plan?.comments?.length ? importRequest(plan, "count").notes?.length ?? 0 : 0), [plan]);

  const change = (next: ImportPlan) => { importId.current = null; setPlan(next); };

  const choose = async (file: File | undefined) => {
    if (!file || busy) return;
    setError("");
    setPlan(null);
    setParsed(null);
    try {
      const { readImportFile } = await loadImportReader();
      const result = readImportFile(file.name, new Uint8Array(await file.arrayBuffer()));
      if (project && result.kind === "split" && result.restore) {
        throw new ImportFileError("A backup restores a whole novel as a new copy. Open Import a manuscript on the shelf instead.");
      }
      const chosen = result.kind === "blocks" ? defaultRule(result) : null;
      setFileName(file.name);
      setParsed(result);
      setRule(chosen);
      setOpened(null);
      importId.current = null;
      setPlan(planFor(result, chosen ?? undefined));
    } catch (e) {
      setError(e instanceof ImportFileError ? e.message : "This file couldn't be read. Check it opens on this device, then try again.");
    }
  };

  // A zip from Download everything holds several novels; import one at a time.
  const novels = parsed?.kind === "split" ? parsed.novels ?? [] : [];
  const pickNovel = (index: number) => {
    const novel = novels[index];
    if (!novel || novel.error || parsed?.kind !== "split") return;
    const next: ParsedFile = { ...parsed, title: novel.title, acts: novel.acts, restore: novel.restore, warnings: novel.warnings ?? [] };
    setParsed(next);
    setOpened(null);
    change(planFor(next));
  };

  const reSplit = (key: string) => {
    const option = options.find((o) => ruleKey(o.rule) === key);
    if (!parsed || !option) return;
    setRule(option.rule);
    change({ ...planFor(parsed, option.rule), title: plan?.title ?? parsed.title });
  };

  const send = async () => {
    if (!plan || !canImport || busy) return;
    if (!navigator.onLine) { setError("Importing needs a connection. Go online and try again."); return; }
    setBusy(true);
    setError("");
    importId.current ??= crypto.randomUUID();
    try {
      onImported(restore
        ? await api.restoreNovel({ importId: importId.current, title: plan.title, backup: restore })
        : await api.importManuscript(importRequest(plan, importId.current, project?.id, { comments: withComments })));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    void choose(event.dataTransfer.files[0]);
  };

  const chapterRow = (at: ChapterRef, isFirst: boolean) => {
    const chapter = plan!.acts[at.act].chapters[at.chapter];
    const key = `${at.act}:${at.chapter}`;
    const starts = opened === key ? paragraphStarts(chapter.content) : [];
    return (
      <li key={key} className="import-chapter">
        <div className="import-chapter-head">
          <input aria-label="Chapter title" value={chapter.title} maxLength={200} readOnly={!!restore}
            onChange={(e) => change(rename(plan!, at, e.target.value))} />
          <span className="import-meta">{plural(countWords(chapter.content), "word")}</span>
        </div>
        <p className="import-first-line">{firstLine(chapter.content) || "(empty)"}</p>
        {!restore && <div className="import-actions">
          <button type="button" className="btn btn-quiet" disabled={isFirst} onClick={() => change(mergeWithPrevious(plan!, at))}>Merge with previous</button>
          <button type="button" className="btn btn-quiet" aria-expanded={opened === key} onClick={() => setOpened(opened === key ? null : key)}>Split here…</button>
          <button type="button" className="btn btn-quiet" onClick={() => change(chapterToFrontMatter(plan!, at))}>Leave out</button>
        </div>}
        {opened === key && (
          <ol className="import-paragraphs">
            {starts.length === 0 && <li className="import-meta">This chapter is a single paragraph.</li>}
            {starts.map((offset) => (
              <li key={offset}>
                <button type="button" className="btn btn-quiet" onClick={() => { setOpened(null); change(splitAt(plan!, at, offset)); }}>Start a chapter here</button>
                <span>{firstLine(chapter.content.slice(offset))}</span>
              </li>
            ))}
          </ol>
        )}
      </li>
    );
  };

  let seen = 0;
  return (
    <dialog ref={ref} className="share-dialog import-dialog" onClose={onClose} aria-labelledby="import-title">
      <div className="share-dialog-body" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <header className="share-head">
          <div>
            <h2 id="import-title">{restore ? "Restore a novel" : project ? `Import chapters into “${project.title}”` : "Import a manuscript"}</h2>
            <p>Word (.docx), Markdown (.md or a Markdown .zip) or plain text (.txt). The file is read on this device; nothing is saved until you press <strong>{restore ? "Restore" : "Import"}</strong>.</p>
          </div>
          <button className="icon-btn" aria-label="Close import" onClick={() => ref.current?.close()}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>

        <label className="import-file">
          <span>{fileName ? `Reading “${fileName}”. Choose another file` : "Choose a file, or drop it here"}</span>
          <input type="file" accept={ACCEPT} disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
        </label>

        {plan && stats && (
          <>
            {novels.length > 1 && (
              <label className="import-field">Novel
                <select disabled={busy} value={novels.findIndex((n) => parsed?.kind === "split" && n.acts === parsed.acts)}
                  onChange={(e) => pickNovel(Number(e.target.value))}>
                  {novels.map((n, i) => <option key={i} value={i} disabled={!!n.error}>{n.title}{n.error ? " (can't restore)" : ""}</option>)}
                </select>
              </label>
            )}
            {novels.some((n) => n.error) && (
              <details className="import-details">
                <summary>Novels that can't be restored ({novels.filter((n) => n.error).length})</summary>
                <ul>{novels.filter((n) => n.error).map((n, i) => <li key={i}>{n.title}: {n.error}</li>)}</ul>
              </details>
            )}
            {!project && (
              <label className="import-field">Novel title
                <input value={plan.title} disabled={busy} maxLength={200} onChange={(e) => change({ ...plan, title: e.target.value })} />
              </label>
            )}
            {parsed?.kind === "blocks" && rule && (
              <label className="import-field">Chapters start at
                <select value={ruleKey(rule)} onChange={(e) => reSplit(e.target.value)}>
                  {options.map((o) => (
                    <option key={ruleKey(o.rule)} value={ruleKey(o.rule)}>
                      {ruleLabel(o.rule)}{o.rule.kind === "none" ? "" : ` (${plural(o.chapters, "chapter")})`}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {restore && <p className="share-note">
              Restores a new copy, never replaces an existing novel: {plural(restore.acts.length, "act")},{" "}
              {plural(restore.story_guide.length, "Story Guide entry")}, {plural(restore.scenes.length, "scene")},{" "}
              {plural(restore.margin_notes.length, "margin note")}, {plural(restore.cuts.length, "cut")}, {plural(restore.threads.length, "thread")}, {plural(restore.payoffs.length, "plant or payoff", "plants and payoffs")}, {plural(restore.relationships.length, "relationship")}, {plural(restore.letters.length, "letter")},{" "}
              {plural(restore.attachments.length, "attachment")}, {plural(restore.recipients.length, "recipient")},{" "}
              {plural(restore.submissions.length, "submission")}, {plural(restore.letter_snapshots.length, "sent-letter copy")}.
              {" "}Chapter layout stays fixed to keep scene and note anchors intact. History, milestones, review links,
              AI drafts and thumbnails aren't restored. Archived novels stay archived.
            </p>}
            <section aria-label="Chapters to import">
              {plan.acts.map((act, a) => (
                <div key={a} className="import-act">
                  {(act.title || plan.acts.length > 1) && (
                    <input className="import-act-title" aria-label="Act title" placeholder="No act" value={act.title}
                      maxLength={200} readOnly={!!restore} onChange={(e) => change(renameAct(plan, a, e.target.value))} />
                  )}
                  <ol className="import-chapters">
                    {act.chapters.map((_, c) => chapterRow({ act: a, chapter: c }, seen++ === 0))}
                  </ol>
                </div>
              ))}
            </section>

            {plan.frontMatter.length > 0 && (
              <details className="import-details">
                <summary>Left out ({plan.frontMatter.length})</summary>
                <ul className="import-chapters">
                  {plan.frontMatter.map((piece, i) => (
                    <li key={i} className="import-chapter">
                      <strong>{piece.title}</strong> <span className="import-meta">{plural(countWords(piece.content), "word")}</span>
                      <p className="import-first-line">{firstLine(piece.content)}</p>
                      <button type="button" className="btn btn-quiet" onClick={() => change(frontMatterToChapter(plan, i))}>Import as a chapter</button>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {commentNotes > 0 && (
              <label className="import-check">
                <input type="checkbox" checked={withComments} onChange={(e) => { importId.current = null; setWithComments(e.target.checked); }} />
                Word comments: {commentNotes.toLocaleString()}, imported as margin notes on their passages
              </label>
            )}

            {plan.warnings.length > 0 && (
              <details className="import-details">
                <summary>{restore ? "Backup notes" : "Not imported"} ({plan.warnings.reduce((n, w) => n + w.count, 0)})</summary>
                <ul>
                  {plan.warnings.map((w, i) => (
                    <li key={i}>
                      {w.where}: {w.count} {WARNING_LABELS[w.kind]}
                      {w.detail && <pre className="import-detail">{w.detail}</pre>}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <p className="share-note" role="status">
              {plural(stats.chapters, "chapter")}, {plural(stats.words, "word")}. Imported words don't count toward your daily goal or streak.
              {stats.tooManyChapters && " That's more than the 500 chapters Lantern can import at once."}
              {stats.tooLarge && " That's more than the 20 MB of text Lantern can import at once."}
              {stats.largeChapters.length > 0 && " A chapter is larger than 5 MB; split it before importing."}
            </p>
          </>
        )}

        {error && <p className="share-error" role="alert">{error}</p>}
        <footer className="share-footer">
          <button className="btn btn-quiet" onClick={() => ref.current?.close()}>Cancel</button>
          <button className="btn btn-lamp" disabled={!canImport || busy || (restore && !plan?.title.trim())} onClick={() => void send()}>
            {busy ? restore ? "Restoring novel…" : `Importing ${plural(stats?.chapters ?? 0, "chapter")}…` : error && plan ? "Try again" : restore ? "Restore" : "Import"}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
