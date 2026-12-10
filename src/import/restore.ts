import { checkBackupReferences, MAX_RESTORE_BYTES, novelBackupSchema, restoreBackupSchema, RESTORE_SIZE_ERROR, type RestoreBackup } from "../../shared/restore";
import type { ImportAct, ImportWarning } from "./plan";

/** A manifest is authoritative; never fall back to a chapters-only import when it is damaged. */
export function readBackup(files: Record<string, Uint8Array>, manifest: string): {
  title: string; acts: ImportAct[]; restore: RestoreBackup; warnings: ImportWarning[];
} {
  const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  let raw: unknown;
  try { raw = JSON.parse(decode(files[manifest])); } catch {
    throw new Error("The backup's lantern.json couldn't be read. Keep the ZIP and download a fresh copy.");
  }
  const result = novelBackupSchema.safeParse(raw);
  if (!result.success) throw new Error("This backup has invalid or unsupported data. Keep the ZIP and download a fresh copy.");
  const b = result.data;
  checkBackupReferences(b);
  const folder = manifest.slice(0, -"lantern.json".length);
  const read = (file: string | null) => {
    if (!file || file.includes("\\") || file.startsWith("/") || file.split("/").some((s) => !s || s === "." || s === "..")) {
      throw new Error("A file is missing or has an invalid path in this backup. Keep the ZIP and download a fresh copy.");
    }
    const bytes = files[`${folder}${file}`];
    if (!bytes) throw new Error(`"${file}" is missing from this backup. Keep the ZIP and download a fresh copy.`);
    return bytes;
  };
  const content = (row: { file: string | null; content_length?: number; text_missing?: boolean }) => {
    if (row.text_missing) throw new Error(`"${row.file}" has missing text. Recover it from History or the nightly backup before downloading again.`);
    const bytes = read(row.file);
    let stored: string;
    try { stored = decode(bytes); } catch {
      throw new Error(`"${row.file}" couldn't be read as text. Keep the ZIP and download a fresh copy.`);
    }
    if (b.format_version === 1) return stored;
    if (row.content_length === undefined) throw new Error("This backup is missing its original text lengths. Download it again.");
    const original = stored.slice(0, row.content_length);
    if (original.length !== row.content_length || (stored !== original && stored !== `${original}\n`)) {
      throw new Error(`"${row.file}" doesn't match its backup data. Download the ZIP again.`);
    }
    return original;
  };
  const restoredResult = restoreBackupSchema.safeParse({
    ...b,
    chapters: b.chapters.map((c) => ({ ...c, content: content(c) })),
    letters: b.letters.map((l) => ({ ...l, content: content(l) })),
    letter_snapshots: b.letter_snapshots.map((s) => ({ ...s, content: content(s) })),
    attachments: b.attachments.map((a) => {
      const bytes = read(a.file);
      if (bytes.length !== a.bytes) throw new Error(`"${a.file}" doesn't match its saved size. Download the ZIP again.`);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { ...a, data: btoa(binary) };
    }),
  });
  if (!restoredResult.success) throw new Error("This backup exceeds Lantern's restore limits. Keep the ZIP and use the nightly backup restore.");
  const restored = restoredResult.data;
  if (new TextEncoder().encode(JSON.stringify({ backup: restored, title: b.project.title, importId: "0".repeat(36) })).length > MAX_RESTORE_BYTES) {
    throw new Error(RESTORE_SIZE_ERROR);
  }
  const acts: ImportAct[] = [];
  let previousAct: string | null | undefined;
  for (const c of restored.chapters) {
    if (!acts.length || c.act_id !== previousAct) {
      acts.push({ title: b.acts.find((a) => a.id === c.act_id)?.title ?? "", chapters: [] });
      previousAct = c.act_id;
    }
    acts[acts.length - 1].chapters.push({ title: c.title, content: c.content });
  }
  const warnings: ImportWarning[] = b.format_version === 1 ? [{
    kind: "unknown", count: 1, where: "Older backup",
    detail: "This older ZIP cannot distinguish original final newlines from added ones; stored newlines are kept. Sent-letter copies aren't included.",
  }] : [];
  const submissionIds = new Set(b.submissions.map((s) => s.id));
  const missingParents = b.submissions.filter((s) => s.follows_id && !submissionIds.has(s.follows_id)).length;
  if (missingParents) warnings.push({
    kind: "unknown", count: missingParents, where: "Submission follow-ups",
    detail: "These follow-ups refer to submissions that aren't in the ZIP (including deleted submissions). The follow-ups are kept without those links.",
  });
  return { title: b.project.title, acts, restore: restored, warnings };
}
