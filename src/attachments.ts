import type { Attachment, AttachmentUsage } from "../shared/types";

/** The owner of an attachment: one story guide entry or one scene card. */
export type AttachmentOwner = { entry_id: string } | { scene_id: string };

export const ATTACH_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,application/pdf";
export const OFFLINE_ATTACHMENTS = "Connect to the internet to change attachments.";

export const isOwner = (a: Attachment, owner: AttachmentOwner) =>
  "entry_id" in owner ? a.entry_id === owner.entry_id : a.scene_id === owner.scene_id;

/** An owner's attachments, in position order. */
export function ownerAttachments(list: Attachment[], owner: AttachmentOwner): Attachment[] {
  return list.filter((a) => isOwner(a, owner)).sort((a, b) => a.position - b.position);
}

/** The novel's list with one owner's attachments replaced by `next`. */
export function replaceOwner(list: Attachment[], owner: AttachmentOwner, next: Attachment[]): Attachment[] {
  return [...list.filter((a) => !isOwner(a, owner)), ...next];
}

/** How many attachments each owner id has, for counts in lists and on cards. */
export function attachmentCounts(list: Attachment[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of list) {
    const id = a.entry_id ?? a.scene_id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** The image with the lowest position, shown on a card. */
export const firstImage = (list: Attachment[]) => list.find((a) => a.kind === "image") ?? null;

/** "2.4 MB", "120 KB", "512 bytes". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, "") : Math.round(mb)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, "")} GB`;
}

export const countLabel = (n: number) => `${n} ${n === 1 ? "attachment" : "attachments"}`;

/** The line under the strip, with how much of the allowance is used. */
export function privacyLine(usage: AttachmentUsage | null): string {
  const base = "Attachments are private: they're not in exports, review links or search.";
  return usage ? `${base} ${formatBytes(usage.used)} of ${formatBytes(usage.limit)} used.` : base;
}

/** The delete confirm for an entry or card, naming its attachments when it has any. */
export function deleteConfirm(question: string, attachments: number): string {
  if (!attachments) return question;
  const these = attachments === 1 ? "Its attachment" : `Its ${attachments} attachments`;
  return `${question} ${these} will be deleted too.`;
}

/** The owner's list with `id` moved one place left (-1) or right (1), or null at an end. */
export function moveAttachment(list: Attachment[], id: string, step: -1 | 1): Attachment[] | null {
  const from = list.findIndex((a) => a.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= list.length) return null;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next.map((a, position) => ({ ...a, position }));
}

/** What the link peek shows: up to `cap` images, how many more, and the PDFs. */
export function peekAttachments(list: Attachment[], cap = 6) {
  const images = list.filter((a) => a.kind === "image");
  return { images: images.slice(0, cap), more: Math.max(0, images.length - cap), pdfs: list.filter((a) => a.kind === "pdf") };
}

/** The viewer's next index, stopping at the first and last. */
export const stepIndex = (index: number, length: number, step: -1 | 1) => Math.min(length - 1, Math.max(0, index + step));

export const describeAttachment = (a: Attachment) => a.caption.trim() || a.name;
