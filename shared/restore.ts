import { z } from "zod";
import { MAX_BORN_CHARS } from "./ages";
import { MAX_CUT_CHARS, MAX_CUT_NOTE_CHARS, MAX_CUTS } from "./cuts";
import { MAX_NEXT_NOTE_CHARS } from "./nextNote";
import { MAX_PAYOFF_NAME_CHARS, MAX_PAYOFF_NOTE_CHARS, MAX_PAYOFFS } from "./payoffs";
import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS, MAX_THREADS } from "./plotThreads";
import { MAX_RELATIONSHIP_LABEL_CHARS } from "./relationships";
import { MAX_HIDDEN_NAMES, MAX_HIDDEN_TEXT, MAX_STYLE_RULES_CHARS } from "./styleSheet";
import { canKeep, isSpellingPair, MAX_SPELLING_CHOICES } from "./spellings";
import { PRINT_TRIMS } from "./types";

/**
 * The restore request, including base64 attachment data. The Worker parses it as one JSON
 * document, so the text and its parsed copy are in memory together; measured near 64 MB, that
 * alone used up a Worker's 128 MB.
 */
export const MAX_RESTORE_BYTES = 24 * 1024 * 1024;
export const RESTORE_SIZE_ERROR = "This novel is larger than Lantern can restore at once (24 MB including attachments). Keep the ZIP and use the nightly backup restore instead.";
/** How far a ZIP may expand on this device, every novel and readable file in it included. */
export const MAX_ZIP_EXPANSION_BYTES = 64 * 1024 * 1024;
export const ZIP_SIZE_ERROR = "This ZIP is larger than Lantern can open at once (64 MB unpacked). Keep the ZIP and use the nightly backup restore instead.";
const id = z.string().min(1).max(200);
const text = z.string().max(5 * 1024 * 1024);
const int = z.number().int().safe();
const flag = z.union([z.literal(0), z.literal(1)]);
const date = z.string().max(40);
const row = { id, created_at: date, updated_at: date };
const position = int;
const file = z.string().min(1).max(1000).nullable();
const textFile = { file, content_length: int.nonnegative().optional(), text_missing: z.boolean().optional() };
const chapter = z.object({
  ...row, act_id: id.nullable(), title: text, synopsis: text, position,
  word_count: int.nonnegative(), version: int.nonnegative(),
  revision_status: z.enum(["drafting", "revising", "done"]), ...textFile,
});
const letter = z.object({
  ...row, kind: z.enum(["query", "synopsis", "other"]), name: text,
  word_count: int.nonnegative(), version: int.nonnegative(), position, ...textFile,
});
const snapshot = z.object({
  id, letter_id: id, kind: z.enum(["query", "synopsis", "other"]), name: text,
  version: int.nonnegative(), word_count: int.nonnegative(), reason: z.literal("sent"),
  created_at: date, ...textFile,
});
const attachment = z.object({
  ...row, entry_id: id.nullable(), scene_id: id.nullable(), name: text, caption: text,
  content_type: z.enum(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"]),
  bytes: int.nonnegative().max(20 * 1024 * 1024),
  width: int.positive().max(50_000).nullable(), height: int.positive().max(50_000).nullable(),
  position, file,
}).refine((a) => (a.entry_id === null) !== (a.scene_id === null), "An attachment needs one owner.");
const page = z.string().max(20_000);
const languageTag = z.string().min(1).max(80).refine((tag) => {
  try { return Intl.getCanonicalLocales(tag).length === 1; } catch { return false; }
}, "Use a language tag such as en or en-GB.");
/** Publication pages and settings (one per novel); absent from ZIPs made before they existed. */
const publication = z.object({
  title_page: page, copyright: page, dedication: page, epigraph: page, acknowledgements: page, about_author: page,
  author: z.string().max(120), series: z.string().max(120), language: languageTag,
  trim: z.enum(PRINT_TRIMS.map((t) => t.id) as [string, ...string[]]), cover_id: id.nullable(),
});
const hiddenText = z.string().min(1).max(MAX_HIDDEN_TEXT);
const list = <T extends z.ZodType>(schema: T) => z.array(schema).max(5000);

export const novelBackupSchema = z.object({
  format: z.literal("lantern-novel"),
  format_version: z.union([z.literal(1), z.literal(2)]),
  project: z.object({
    ...row, title: text, archived_at: date.nullable(), target_words: int.nonnegative().nullable(),
    target_date: date.nullable(), dialect: z.enum(["american", "british"]),
  }),
  acts: list(z.object({ ...row, title: text, position })),
  chapters: z.array(chapter).max(500),
  story_guide: list(z.object({
    ...row, kind: z.enum(["character", "place", "thing", "note"]), name: text,
    aliases: z.array(z.string().max(200)).max(1000), body: text,
    /** Absent from ZIPs made before it existed. */
    born: z.string().max(MAX_BORN_CHARS).default(""),
  })),
  /** Between two of the novel's entries; absent from ZIPs made before they existed. */
  relationships: list(z.object({
    ...row, from_id: id, to_entry_id: id,
    label: z.string().min(1).max(MAX_RELATIONSHIP_LABEL_CHARS), back_label: z.string().max(MAX_RELATIONSHIP_LABEL_CHARS),
    // One whose chapter isn't in the ZIP, such as a deleted one, is left out.
    from_chapter_id: id.nullable().default(null), until_chapter_id: id.nullable().default(null),
  }).refine((r) => r.from_id !== r.to_entry_id, "An entry can't be related to itself.")).default([]),
  scenes: list(z.object({
    ...row, chapter_id: id.nullable(), title: text, summary: text, pov: text, location: text,
    characters: text.default(""), status: z.enum(["planned", "drafted", "revising", "done"]), position,
    in_text: flag, anchor_head: text.nullable(), anchor_tail: text.nullable(),
    word_count: int.nonnegative(), unlinked_at: date.nullable(), unconfirmed: flag,
    story_time: text, story_duration: text, story_kind: z.enum(["date", "day"]).nullable(),
    story_at: int.nullable(), story_precision: z.enum(["day", "part", "minute"]).nullable(), story_minutes: int.nullable(),
  })),
  /** Plot threads and the cards that carry them; absent from ZIPs made before they existed. */
  threads: z.array(z.object({
    ...row, name: z.string().min(1).max(MAX_THREAD_NAME_CHARS), note: z.string().max(MAX_THREAD_NOTE_CHARS), position,
    scenes: list(z.object({ scene_id: id, resolves: flag })).default([]),
  })).max(MAX_THREADS).default([]),
  /** Plants and payoffs and the cards that carry them; absent from ZIPs made before they existed. */
  payoffs: z.array(z.object({
    ...row, name: z.string().min(1).max(MAX_PAYOFF_NAME_CHARS), note: z.string().max(MAX_PAYOFF_NOTE_CHARS), left_open: flag,
    scenes: list(z.object({ scene_id: id, role: z.enum(["plant", "remind", "pay"]) })).default([]),
  })).max(MAX_PAYOFFS).default([]),
  tasks: list(z.object({
    ...row, title: z.string().min(1).max(200), notes: z.string().max(4000),
    due_date: z.string().nullable(), priority: z.enum(["low", "normal", "high"]),
    chapter_id: id.nullable(), scene_id: id.nullable(), completed_at: date.nullable(),
  }).refine((t) => !(t.chapter_id && t.scene_id), "A task can link to a chapter or scene, not both.")).default([]),
  margin_notes: list(z.object({
    ...row, chapter_id: id, quote: text, prefix: text, suffix: text, body: text,
    author: z.enum(["writer", "claude", "reader"]), reader_name: text, resolved_at: date.nullable(),
  })),
  /** Passages set aside; absent from ZIPs made before they existed. */
  cuts: z.array(z.object({
    ...row, chapter_id: id.nullable(), chapter_title: text, body: z.string().min(1).max(MAX_CUT_CHARS),
    word_count: int.nonnegative(), note: z.string().max(MAX_CUT_NOTE_CHARS), put_back_at: date.nullable(),
  })).max(MAX_CUTS).default([]),
  /** The note left for next time; absent from ZIPs made before there was one. */
  next_note: z.object({ chapter_id: id.nullable(), body: z.string().min(1).max(MAX_NEXT_NOTE_CHARS), updated_at: date }).nullable().default(null),
  /** Which of two spellings the writer keeps; absent from ZIPs made before they existed. */
  spelling_choices: z.array(z.object({
    pair: z.string().refine(isSpellingPair, "Not a pair of spellings."), keep: z.string().nullable(), created_at: date,
  }).refine((c) => canKeep(c.pair, c.keep), "A choice keeps one of its two spellings, or both.")).max(MAX_SPELLING_CHOICES).default([]),
  letters: list(letter),
  attachments: list(attachment),
  recipients: list(z.object({
    ...row, kind: z.enum(["agent", "publisher", "magazine", "competition", "other"]), name: text,
    organisation: text, submit_at: text, wants_query: flag, wants_synopsis: flag,
    sample_unit: z.enum(["", "chapters", "pages", "words"]), sample_amount: int.nonnegative().nullable(),
    response_days: int.nonnegative().nullable(), no_reply_means_no: flag, exclusive: flag, closed: flag,
    notes: text, position,
  })),
  submissions: list(z.object({
    ...row, recipient_id: id, follows_id: id.nullable(), sent_on: date, reply_due: date.nullable(),
    exclusive: flag, milestone_id: id.nullable(), milestone_name: text, sample: text, note: text,
    status: z.enum(["waiting", "requested", "answered", "rejected", "offer", "no_reply", "withdrawn"]),
    query_snapshot_id: id.nullable().optional(), synopsis_snapshot_id: id.nullable().optional(),
    other_snapshot_ids: z.string().optional(),
    replies: list(z.object({
      id, submission_id: id, kind: z.enum(["request", "rejection", "offer", "no_reply", "withdrawn", "nudge"]),
      on_day: date, note: text, created_at: date,
    })),
  })),
  letter_snapshots: list(snapshot).default([]),
  publication: publication.nullable().default(null),
  /** Style rules and the names left out of the style sheet; absent from ZIPs made before they existed. */
  style_sheet: z.object({
    rules: z.string().max(MAX_STYLE_RULES_CHARS),
    hidden: z.array(z.union([hiddenText, z.object({ id: hiddenText, alias: hiddenText })])).max(MAX_HIDDEN_NAMES),
  }).nullable().default(null),
});

export const restoreBackupSchema = novelBackupSchema.extend({
  chapters: z.array(chapter.extend({ content: text })).max(500),
  letters: list(letter.extend({ content: z.string().max(50_000) })),
  letter_snapshots: list(snapshot.extend({ content: z.string().max(50_000) })).default([]),
  attachments: list(attachment.safeExtend({ data: z.string().max(28 * 1024 * 1024) })),
});
export type NovelBackup = z.infer<typeof novelBackupSchema>;
export type RestoreBackup = z.infer<typeof restoreBackupSchema>;

/** Validate all relationships before any storage is written, never silently drop a record. */
export function checkBackupReferences(b: NovelBackup): void {
  const ids = (rows: { id: string }[]) => {
    const set = new Set(rows.map((r) => r.id));
    if (set.size !== rows.length) throw new Error("The backup has duplicate record IDs. Download it again.");
    return set;
  };
  const acts = ids(b.acts), chapters = ids(b.chapters), entries = ids(b.story_guide), scenes = ids(b.scenes);
  ids(b.letters);
  const snapshots = ids(b.letter_snapshots), recipients = ids(b.recipients);
  ids(b.submissions);
  ids(b.margin_notes); ids(b.attachments); ids(b.submissions.flatMap((s) => s.replies));
  const ref = (value: string | null | undefined, set: Set<string>) => {
    if (value != null && !set.has(value)) throw new Error("The backup refers to a record that isn't included. Keep the ZIP and download a fresh copy.");
  };
  b.chapters.forEach((c) => ref(c.act_id, acts));
  b.scenes.forEach((s) => ref(s.chapter_id, chapters));
  ids(b.relationships);
  b.relationships.forEach((r) => { ref(r.from_id, entries); ref(r.to_entry_id, entries); });
  const onCards = (items: { id: string; name: string; scenes: { scene_id: string }[] }[], sameName: string) => {
    ids(items);
    // Names differ as the database compares them, which folds only A to Z.
    if (new Set(items.map((t) => t.name.replace(/[A-Z]/g, (c) => c.toLowerCase()))).size !== items.length) throw new Error(sameName);
    items.forEach((t) => {
      ids(t.scenes.map((s) => ({ id: s.scene_id })));
      t.scenes.forEach((s) => ref(s.scene_id, scenes));
    });
  };
  onCards(b.threads, "The backup has two threads with the same name. Download it again.");
  onCards(b.payoffs, "The backup has two plants and payoffs with the same name. Download it again.");
  ids(b.tasks);
  b.tasks.forEach((t) => { ref(t.chapter_id, chapters); ref(t.scene_id, scenes); });
  b.margin_notes.forEach((n) => ref(n.chapter_id, chapters));
  ids(b.cuts);
  b.cuts.forEach((c) => ref(c.chapter_id, chapters));
  ref(b.next_note?.chapter_id, chapters);
  ids(b.spelling_choices.map((c) => ({ id: c.pair })));
  b.attachments.forEach((a) => { ref(a.entry_id, entries); ref(a.scene_id, scenes); });
  const cover = b.publication?.cover_id;
  if (cover != null) {
    const attachment = b.attachments.find((a) => a.id === cover);
    if (!attachment) throw new Error("The backup refers to a record that isn't included. Keep the ZIP and download a fresh copy.");
    if (attachment.content_type !== "image/jpeg" && attachment.content_type !== "image/png") {
      throw new Error("The backup's EPUB cover isn't a JPEG or PNG. Keep the ZIP and download a fresh copy.");
    }
  }
  // Sent letters can outlive a letter in Trash; their metadata is kept in the snapshot.
  for (const s of b.submissions) {
    ref(s.recipient_id, recipients);
    // Deleting a submission leaves live follow-ups pointing to its now-unexported row.
    if (s.follows_id === s.id) throw new Error("A submission cannot follow itself.");
    ref(s.query_snapshot_id, snapshots); ref(s.synopsis_snapshot_id, snapshots);
    otherSnapshotIds(s.other_snapshot_ids).forEach((value) => ref(value, snapshots));
    s.replies.forEach((r) => {
      if (r.submission_id !== s.id) throw new Error("A reply belongs to a different submission.");
    });
  }
}

export function otherSnapshotIds(value: string | undefined): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(value ?? "[]"); } catch {
    throw new Error("The backup has invalid sent-letter references. Download it again.");
  }
  const result = z.array(id).max(5000).safeParse(parsed);
  if (!result.success) throw new Error("The backup has invalid sent-letter references.");
  return result.data;
}
