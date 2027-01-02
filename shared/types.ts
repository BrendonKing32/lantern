export const MATTER_PAGES = [
  { id: "title_page", label: "Title page" },
  { id: "copyright", label: "Copyright" },
  { id: "dedication", label: "Dedication" },
  { id: "epigraph", label: "Epigraph" },
  { id: "acknowledgements", label: "Acknowledgements" },
  { id: "about_author", label: "About the author" },
] as const;
export type MatterPage = (typeof MATTER_PAGES)[number]["id"];
export const PRINT_TRIMS = [
  { id: "5x8", label: "5 x 8 inches", width: 360, height: 576 },
  { id: "5.5x8.5", label: "5.5 x 8.5 inches", width: 396, height: 612 },
  { id: "6x9", label: "6 x 9 inches", width: 432, height: 648 },
  { id: "a5", label: "A5", width: 419.53, height: 595.28 },
] as const;
export type PrintTrim = (typeof PRINT_TRIMS)[number]["id"];
export type Publication = Record<MatterPage, string> & {
  author: string;
  series: string;
  language: string;
  trim: PrintTrim;
  cover_id: string | null;
  version: number;
};
export const DEFAULT_PUBLICATION: Publication = {
  title_page: "", copyright: "", dedication: "", epigraph: "",
  acknowledgements: "", about_author: "",
  author: "", series: "", language: "en", trim: "6x9", cover_id: null, version: 0,
};

export interface ChangelogEntry {
  number: number;
  title: string;
  merged_at: string;
  url: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  chapter_count: number;
  word_count: number;
}

/** An ordered group of the writer's novels. */
export interface Series {
  id: string;
  title: string;
  /** Shelf order among series. */
  position: number;
  created_at: string;
  updated_at: string;
  /** Novels in book order, archived ones included and soft-deleted ones left out. */
  project_ids: string[];
}

export type BibleKind = "character" | "place" | "thing" | "note";
export const BIBLE_KINDS: BibleKind[] = ["character", "place", "thing", "note"];

export interface BibleEntry {
  id: string;
  project_id: string;
  kind: BibleKind;
  name: string;
  aliases: string[];
  body: string;
  /** When a character was born, in the writer's words (shared/ages.ts). Kept, unused, on other kinds. */
  born: string;
  created_at: string;
  updated_at: string;
}

/** An entry in a series' shared Story Guide: the same fields as a novel's, owned by the series. */
export interface SeriesEntry {
  id: string;
  series_id: string;
  kind: BibleKind;
  name: string;
  aliases: string[];
  body: string;
  /** When a character was born, in the writer's words (shared/ages.ts). Kept, unused, on other kinds. */
  born: string;
  created_at: string;
  updated_at: string;
}

/** Either kind of Story Guide entry. Series entries are told apart by `series_id`. */
export type GuideEntry = BibleEntry | SeriesEntry;

/** The series guide a novel's [[links]] fall back to, or no series when it's in none. */
export interface NovelSeriesGuide {
  series: { id: string; title: string } | null;
  entries: SeriesEntry[];
}

/** Two Story Guide entries joined by a few of the writer's words (docs/design/relationships.md). */
export interface EntryRelationship {
  id: string;
  /** Which guide it belongs to, and so where it can be changed. */
  owner: "novel" | "series";
  /** The entries' ids. `label` reads from the first: Mara is "sister of" Tom. */
  from: string;
  to: string;
  label: string;
  /** The words read from the second entry, or "" for none. */
  back_label: string;
  /** The first and last chapters in which it holds, or null for no limit; always null for a series'. */
  from_chapter_id: string | null;
  until_chapter_id: string | null;
}

/** A novel as series search and the series timeline see it. */
export interface SeriesBook {
  id: string;
  title: string;
  /** Its place in the series' book order, counting archived novels, from 1. */
  book: number;
  archived: boolean;
}

/** One match in a series search. The novel is in the page's `books`. */
export interface SeriesSearchMatch {
  project_id: string;
  chapter_id: string;
  chapter_title: string;
  /** The chapter's number in its own novel, from 1. */
  chapter: number;
  /** The line of the saved chapter text the match is on, from 1. */
  line: number;
  /** The match with some of its line around it, for the result list. */
  excerpt: string;
  /** Exact text around the match, from the saved chapter, for finding it in the editor. */
  quote: string;
  /** Which copy of `quote` in the saved chapter this is, from 0, when the same stretch repeats. */
  occurrence: number;
}

/** One page of a series search through saved chapter text, in book and reading order. */
export interface SeriesSearchPage {
  /** The novels searched, in book order. */
  books: SeriesBook[];
  /** Archived novels in the series that were left out. */
  archived_left_out: number;
  /** Chapters in the novels searched. */
  chapters: number;
  /** Chapters searched so far, counting earlier pages. */
  searched: number;
  matches: SeriesSearchMatch[];
  /** Pass back as `cursor` for the next page; null when the search reached the end. */
  next_cursor: string | null;
}

/** A series entry's name that a novel's own entry also uses, so links there reach that entry. */
export interface HiddenName {
  name: string;
  /** The novel entry it links to there. */
  by: string;
}

/** One chapter that mentions a series entry. The novel is in the page's `books`. */
export interface SeriesEntryMention {
  project_id: string;
  chapter_id: string;
  chapter_title: string;
  /** The chapter's number in its own novel, from 1. */
  chapter: number;
  /** [[Links]] to the entry by a name it still has in that novel. */
  links: number;
  /** Those names in running text, outside any link. */
  plain: number;
}

/** One page of a series entry's **Mentioned in**, from saved chapter text, in book and reading order. */
export interface SeriesEntryMentions {
  /** The novels looked through, in book order. */
  books: SeriesBook[];
  /** Archived novels in the series that were left out. */
  archived_left_out: number;
  /** Chapters to read: those of the novels where at least one of the entry's names is its own. */
  chapters: number;
  /** Chapters read so far, counting earlier pages. */
  searched: number;
  /** Novels whose own entries use some of the entry's names; those names aren't counted there. */
  hidden: { project_id: string; names: HiddenName[] }[];
  mentions: SeriesEntryMention[];
  /** Pass back as `cursor` for the next page; null when the list reached the end. */
  next_cursor: string | null;
}

/** A scene card as the series timeline sees it. */
export interface SeriesTimelineScene {
  id: string;
  project_id: string;
  chapter_id: string | null;
  title: string;
  summary: string;
  pov: string;
  location: string;
  characters: string;
  /** Order within its chapter, or among the novel's unassigned cards. */
  position: number;
  story_time: string;
  story_minutes: number | null;
}

/** Every scene card in a series' novels, with the chapters and novels to order them by. */
export interface SeriesTimeline {
  books: SeriesBook[];
  archived_left_out: number;
  /** Live chapters of those novels, each novel's in chapter order. */
  chapters: { id: string; project_id: string; title: string; position: number }[];
  scenes: SeriesTimelineScene[];
  /** Every name the novels' own entries use. On that novel's cards they don't mean the series' entry. */
  own_names: { project_id: string; name: string }[];
}

/** What a planning search looks through, in the order its results come. */
export const PLAN_KINDS = [
  "synopsis", "scene", "note", "feedback", "entry", "series_entry", "relationship", "thread", "cut", "letter", "task",
] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

/** One item outside the chapters that a search found (docs/design/search-everything.md). */
export interface PlanMatch {
  /** A reader's passage comment is a "note", as it opens in **Notes**; "feedback" is on a whole chapter. */
  kind: PlanKind;
  /** The item's own id. A synopsis has its chapter's. */
  id: string;
  /** The item's name, its chapter's title for a synopsis, note, comment or cut, or the two names in a relationship. */
  title: string;
  /**
   * Which field matched first, as the item's own type names it: "summary", "story_time", "aliases",
   * "body", "quote". A letter's text is "content".
   */
  field: string;
  /** The first match with some of the text around it. */
  excerpt: string;
  /** Matches in all of the item's fields. */
  matches: number;
  /** The chapter of a note, comment or cut, to open it there. Null for other kinds, and when that chapter is deleted. */
  chapter_id: string | null;
  /** Whether a note or comment is resolved, or a to-do item is done. */
  done: boolean;
}

/** A search of everything in a novel but its chapters' text. */
export interface PlanSearch {
  results: PlanMatch[];
  /** The kinds with more items than were sent. */
  more: PlanKind[];
}

/** What quick capture on the shelf makes: a Story Guide note or an unassigned scene card. */
export type CaptureKind = "note" | "scene";

/** The object a quick capture made, returned again for a retry of the same capture. */
export interface CaptureResult {
  kind: CaptureKind;
  id: string;
}

export type AttachmentKind = "image" | "pdf";

export interface Attachment {
  id: string;
  project_id: string;
  entry_id: string | null;
  scene_id: string | null;
  name: string;
  caption: string;
  kind: AttachmentKind;
  content_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  has_thumb: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface AttachmentUsage {
  used: number;
  limit: number;
  per_file: number;
}

export const RECIPIENT_KINDS = ["agent", "publisher", "magazine", "competition", "other"] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];
export const SAMPLE_UNITS = ["", "chapters", "pages", "words"] as const;
export type SampleUnit = (typeof SAMPLE_UNITS)[number];

/** An agent, publisher, magazine or competition the novel may go to: the **Where to submit** list. */
export interface Recipient {
  id: string;
  project_id: string;
  kind: RecipientKind;
  name: string;
  organisation: string;
  submit_at: string;
  wants_query: boolean;
  wants_synopsis: boolean;
  sample_unit: SampleUnit;
  sample_amount: number | null;
  response_days: number | null;
  no_reply_means_no: boolean;
  exclusive: boolean;
  closed: boolean;
  notes: string;
  position: number;
  created_at: string;
  updated_at: string;
}

/** The fields a writer can set on a recipient. */
export type RecipientFields = Omit<Recipient, "id" | "project_id" | "position" | "created_at" | "updated_at">;

export const LETTER_KINDS = ["query", "synopsis", "other"] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];

/** A query letter, synopsis or other short document kept with a novel, apart from its chapters. */
export interface Letter {
  id: string;
  project_id: string;
  kind: LetterKind;
  name: string;
  word_count: number;
  version: number;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface LetterWithContent extends Letter {
  content: string;
}

export const REPLY_KINDS = ["request", "rejection", "offer", "no_reply", "withdrawn", "nudge"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];
export type SubmissionStatus = "waiting" | "requested" | "answered" | "rejected" | "offer" | "no_reply" | "withdrawn";

/** Something recorded against a submission. */
export interface SubmissionReply {
  id: string;
  submission_id: string;
  kind: ReplyKind;
  on_day: string;
  note: string;
  created_at: string;
}

/** One sending of the novel to one recipient on one day: a record of what was sent. */
export interface Submission {
  id: string;
  project_id: string;
  recipient_id: string;
  recipient_name: string;
  follows_id: string | null;
  sent_on: string;
  reply_due: string | null;
  exclusive: boolean;
  milestone_id: string | null;
  milestone_name: string;
  /** Whether the milestone still exists. */
  milestone_deleted: boolean;
  sample: string;
  query_snapshot_id: string | null;
  synopsis_snapshot_id: string | null;
  other_snapshot_ids: string[];
  note: string;
  status: SubmissionStatus;
  created_at: string;
  updated_at: string;
  /** Live replies, in day order. */
  replies: SubmissionReply[];
  /** Each letter as sent: its History copy and the letter it came from. */
  sent_letters: { snapshot_id: string; letter_id: string; name: string; kind: LetterKind }[];
}

/** For the shelf: each novel's overdue replies and requests not yet answered. */
export interface SubmissionsDue {
  project_id: string;
  overdue: number;
  to_send: number;
}

/** One nightly backup, as recorded when it ended. */
export interface BackupRun {
  /** Its directory in the backup bucket, which is also its restore id. */
  id: string;
  started_at: string;
  finished_at: string;
  complete: boolean;
  /** Why it stopped short: Lantern changed while it copied, or something failed. */
  reason: "changed" | "failed" | null;
  object_count: number | null;
  chapter_count: number | null;
}

/** One push of a nightly backup to the off-site bucket, as recorded when it ended. */
export interface OffsiteRun {
  /** The nightly backup it pushed; null when it stopped before choosing one. */
  backup_id: string | null;
  started_at: string;
  finished_at: string;
  state: "done" | "partial" | "failed";
  /** Why a failed push stopped. */
  reason: "not_configured" | "refused" | "unreachable" | "failed" | null;
  /** Files still to upload after a partial push. */
  remaining: number | null;
}

/** For the shelf: how the off-site copy of the backups has gone. */
export interface OffsiteStatus {
  /** What the shelf calls the provider: OFFSITE_NAME, or the endpoint's host. */
  name: string;
  /** Set while the settings are only partly filled in: which one is missing or wrong, never a value. */
  problem: string | null;
  last_done: OffsiteRun | null;
  last_run: OffsiteRun | null;
  /** The oldest push on record, so a new setup isn't warned before it has had time to catch up. */
  first_run_at: string | null;
}

/** For the shelf: how the backups have gone. */
export interface BackupStatus {
  last_run: BackupRun | null;
  last_complete: BackupRun | null;
  /** When the first novel was made, so a new install isn't warned before its first night. */
  first_project_at: string | null;
  /** The off-site copy, or null when none is set up. */
  offsite: OffsiteStatus | null;
}

/** The lock as the Worker sees it for this device. */
export interface LockStatus {
  /** A passcode is set. */
  enabled: boolean;
  /** This device may use the API: no passcode, or it was unlocked and hasn't timed out. */
  unlocked: boolean;
  /** Minutes without use before a device locks itself; 0 is never. */
  idle_minutes: number;
  /** The passcode is a number PIN, so the lock screen shows a keypad. */
  pin: boolean;
  /** Seconds until the passcode can be tried again after too many wrong ones. */
  retry_after: number | null;
}

/** On the Book page, a chapter or scene unusual for this book: twice or half the median. */
export type Length = "short" | "long" | null;

/** A passage of chapter text on the Book page, named after its in-text card when it has one. */
export interface StructureScene {
  passage_index: number;
  words: number;
  length: Length;
  /** The in-text card on this passage, or null. */
  card_id: string | null;
  title: string | null;
  status: SceneStatus | null;
  /** The card's point of view and location, trimmed, or "" with no card. */
  pov: string;
  location: string;
  dialogue_words: number;
}

export interface StructureChapter {
  id: string;
  title: string;
  act_id: string | null;
  revision_status: ChapterRevisionStatus;
  /** chapters.word_count, so the page agrees with the chapter list. */
  words: number;
  /** Null also for empty chapters. */
  length: Length;
  /** One per passage, in order. */
  scenes: StructureScene[];
  /** Cards in this chapter not tied to a passage, any status. */
  not_in_text: number;
  dialogue_words: number;
}

/** One point of view's or location's part of the book, from scene cards. */
export interface ShareRow {
  /** The entry's name; with no entry, the spelling used on the most words (ties: the first in reading order). */
  name: string;
  /** The Story Guide entry the name means, the novel's or its series', or null. */
  entry_id: string | null;
  /** Words of its passages. */
  words: number;
  /** Passages with it. */
  scenes: number;
  /** Cards with it not tied to a passage, any status. */
  not_in_text: number;
  /** Chapter ids where it has at least one passage, in reading order. */
  chapters: string[];
  /** Longest run between two of its passages, or from the start or to the end of the book. Points of view only. */
  absence: { words: number; after_chapter: string | null; before_chapter: string | null } | null;
}

/** The manuscript measured as it stands: the **Book** tab of **Analytics**. */
export interface CharacterAppearances {
  /** The entry's name; with no entry, the first spelling in reading order. */
  name: string;
  /** The Story Guide entry the name means, the novel's or its series', or null. */
  entry_id: string | null;
  scenes: { chapter_id: string; passage_index: number }[];
  longest_gap: { words: number; next: CharacterAppearances["scenes"][number] } | null;
}

export interface BookStructure {
  words: number;
  median_chapter: number | null;
  median_scene: number | null;
  /** Whether the book has enough chapters (5) or scenes (8) with text for marks. */
  marks_chapters: boolean;
  marks_scenes: boolean;
  /** In order; chapters with no act are not an act. */
  acts: { id: string; title: string; words: number }[];
  chapters: StructureChapter[];
  status: Record<ChapterRevisionStatus, { chapters: number; words: number }>;
  /** Count of all cards, in the text or not. */
  scene_status: Record<SceneStatus, number>;
  /** Cards with no chapter, any status. */
  unassigned: number;
  /** By words, descending. */
  pov: ShareRow[];
  locations: ShareRow[];
  characters: CharacterAppearances[];
  /** Words in passages with a card: the base for shares. */
  carded_words: number;
  /** Words in carded passages with no point of view / location, and in passages with no card. */
  no_pov_words: number;
  no_location_words: number;
  uncarded_words: number;
  dialogue_words: number;
}

/** An AI-suggested Bible entry, shown for author review before it is saved. */
export interface BibleEntryDraft {
  name: string;
  kind: BibleKind;
  aliases: string[];
  body: string;
  source_quote: string;
  rationale: string;
  model: string;
  cost_usd: number;
}

export interface DeletedProject {
  id: string;
  title: string;
  deleted_at: string;
  chapter_count: number;
  word_count: number;
}

export interface DeletedChapter {
  id: string;
  title: string;
  word_count: number;
  deleted_at: string;
}

export type ChapterRevisionStatus = "drafting" | "revising" | "done";

export interface ChapterMeta {
  id: string;
  project_id: string;
  title: string;
  synopsis: string;
  revision_status: ChapterRevisionStatus;
  position: number;
  word_count: number;
  version: number;
  updated_at: string;
  /** The act this chapter is in, or null for none. */
  act_id: string | null;
}

/** A named group of chapters: an act, a part, a book within the book. */
export interface Act {
  id: string;
  project_id: string;
  title: string;
  position: number;
}

/** The novel's acts and chapters, in book order. */
export interface Outline {
  acts: Act[];
  chapters: ChapterMeta[];
}

/** A story line the writer follows through a novel (docs/design/plot-threads.md). */
export interface PlotThread {
  id: string;
  project_id: string;
  name: string;
  note: string;
  position: number;
  created_at: string;
  updated_at: string;
}

/** One of a scene card's threads: the thread's id, and whether this scene resolves it. */
export interface SceneThread {
  id: string;
  resolves: boolean;
}

/** A clue, a secret or a promise that one scene plants and a later one pays off (docs/design/payoffs.md). */
export interface Payoff {
  id: string;
  project_id: string;
  name: string;
  note: string;
  /** The writer means never to pay it off. */
  left_open: boolean;
  created_at: string;
  updated_at: string;
}

/** What a scene does for an item: plants it, reminds the reader of it, or pays it off. */
export type PayoffRole = "plant" | "remind" | "pay";

/** One of a scene card's marks: the item's id, and what this scene does for it. */
export interface ScenePayoff {
  id: string;
  role: PayoffRole;
}

export type SceneStatus = "planned" | "drafted" | "revising" | "done";

export interface SceneMeta {
  id: string;
  project_id: string;
  /** The chapter this scene is placed in, or null while it's unassigned. */
  chapter_id: string | null;
  title: string;
  summary: string;
  pov: string;
  location: string;
  /** Explicit character tags, separated by commas. */
  characters: string;
  status: SceneStatus;
  position: number;
  in_text: boolean;
  word_count: number;
  excerpt: string;
  passage_index: number | null;
  unconfirmed: boolean;
  unlinked_at: string | null;
  /** Title of the card holding this recently merged passage, when known. */
  merged_into: string | null;
  /** When the scene happens in the story, as the writer typed it (see shared/storyTime.ts). */
  story_time: string;
  /** How long it lasts in the story, as typed. */
  story_duration: string;
  /** story_time as Lantern reads it: null when it can't be placed on the timeline. */
  story_kind: "date" | "day" | null;
  story_at: number | null;
  story_precision: "day" | "part" | "minute" | null;
  /** story_duration in minutes, or null. */
  story_minutes: number | null;
  /** The plot threads this card carries, in the novel's thread order. */
  threads: SceneThread[];
  /** What this card plants, repeats and pays off, in the order the items were added. */
  payoffs: ScenePayoff[];
  created_at: string;
  updated_at: string;
}

export interface ScenePlaceholder {
  chapter_id: string;
  passage_index: number;
  words: number;
  excerpt: string;
}

export interface SceneListing {
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
}

/** One chapter's scene labels: the text, version and title they were matched against, and its cards. */
export interface ChapterSceneLabels {
  chapter: { id: string; title: string; version: number };
  text: string;
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
}

/** The English a novel is written in, for grammar and spelling checks. */
export const DIALECTS = [
  { id: "american", name: "US English" },
  { id: "british", name: "UK English" },
] as const;
export type Dialect = (typeof DIALECTS)[number]["id"];

export interface ProjectInfo {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  target_words: number | null;
  target_date: string | null;
  dialect: Dialect;
}

export interface ProjectDetail {
  /** `archived_at` is missing from details cached before it was sent. */
  project: ProjectInfo & { archived_at?: string | null };
  chapters: ChapterMeta[];
  acts: Act[];
  /** The note left for next time, or null. Missing from details cached before there was one. */
  next_note?: NextNote | null;
}

/** One line the writer leaves for the next time they open a novel (docs/design/next-time-note.md). Private, and outside the book. */
export interface NextNote {
  /** The chapter it was written in, which may be in Recently deleted; null once that chapter is gone for good. */
  chapter_id: string | null;
  body: string;
  updated_at: string;
}

export interface Milestone {
  id: string;
  project_id: string;
  name: string;
  note: string;
  word_count: number;
  chapter_count: number;
  created_at: string;
}

export interface MilestoneChapter {
  milestone_id: string;
  chapter_id: string;
  position: number;
  title: string;
  act_title: string | null;
  version: number;
  word_count: number;
}

/** A pass through the book with one aim (docs/design/revision-rounds.md). At most one is open at a time. */
export interface RevisionRound {
  id: string;
  project_id: string;
  /** The aim, in the writer's words. */
  name: string;
  note: string;
  /** How much of the book to cut, or null when the aim isn't length. */
  cut_percent: number | null;
  /** The milestone saved when it began, or null once that's deleted. */
  milestone_id: string | null;
  /** The book's length when it began, and when it finished. */
  start_words: number;
  end_words: number | null;
  started_at: string;
  finished_at: string | null;
  /** Ticked chapters, in the order they were ticked. Some may be in Recently deleted. */
  done_chapter_ids: string[];
}

export interface ChapterWithContent extends ChapterMeta {
  content: string;
}

/** A chapter's version without its text: what an open editor checks before downloading it again. */
export interface ChapterVersion {
  id: string;
  version: number;
  word_count: number;
  updated_at: string;
}

export interface MarginNote {
  id: string;
  project_id: string;
  chapter_id: string;
  quote: string;
  prefix: string;
  suffix: string;
  body: string;
  author: "writer" | "claude" | "reader";
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  /** Set only on a reader's passage comment: the review link it came through. */
  share_id: string | null;
  /** The name a reader gave, possibly empty. Empty for writer and Claude notes. */
  reader_name: string;
  /** The review link's label, for a reader's passage comment. */
  share_label: string | null;
}

/** A passage the writer set aside from a chapter (docs/design/cuts.md). Private, and outside the book. */
export interface Cut {
  id: string;
  project_id: string;
  /** The chapter it was cut from, which may be in Recently deleted; null once that chapter is gone for good. */
  chapter_id: string | null;
  /** The chapter's title when the passage was cut. */
  chapter_title: string;
  /** The selected characters, exactly. */
  body: string;
  word_count: number;
  note: string;
  /** When it was last put back in the book, or null. */
  put_back_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaveResult {
  version: number;
  word_count: number;
  updated_at: string;
  /** Net words written today across every novel, after this save. */
  today_words?: number;
}

/** Both halves of a chapter that was split, as they are now. */
export interface SplitResult {
  first: ChapterMeta;
  second: ChapterMeta;
}

export interface DayWords {
  day: string; // YYYY-MM-DD, the writer's local date
  words: number;
}

export interface Stats {
  daily_goal: number | null;
  today: number;
  revised_today: number;
  streak_counts_revision: boolean;
  /** Consecutive days meeting the goal (or writing anything, with no goal), counting today once it's met. */
  streak: number;
  best_streak: number;
  /** Every day with writing in the last 12 weeks, oldest first. */
  days: DayWords[];
}

export interface AnalyticsDay {
  day: string;
  words: number;
  revised: number;
}

export interface AnalyticsChapter {
  id: string;
  title: string;
  word_count: number;
  revision_status: ChapterRevisionStatus;
  updated_at: string;
  stalled: boolean;
  open_notes: number;
}

export interface AnalyticsPattern {
  period: number;
  words: number;
  revised: number;
  saves: number;
}

export interface AnalyticsSessions {
  count: number;
  median_minutes: number | null;
  /** Null under 2 hours of longer sessions, or when the range is mostly revision. */
  words_per_hour: number | null;
  /** Revised words outnumber net words in the range's sessions. */
  mostly_revision: boolean;
  lengths: { under_15: number; to_45: number; to_90: number; over_90: number };
  longest: { started_at: string; minutes: number; words: number } | null;
}

export interface AnalyticsChapterActivity {
  /** Null for the **Deleted chapters** row. */
  chapter_id: string | null;
  /** "" for the **Deleted chapters** row. */
  title: string;
  words: number;
  revised: number;
  saves: number;
  /** The latest save's `occurred_at`. */
  last_at: string;
}

/** Bests in the range, from net words per day in this novel. Each is null without positive net words. */
export interface AnalyticsRecords {
  best_day: { day: string; words: number } | null;
  /** `start` is the week's Monday. */
  best_week: { start: string; words: number } | null;
  /** The most days in a row with positive net words; ignores the daily goal. */
  longest_run: { start: string; end: string; days: number } | null;
}

/** **How the book grew**: the novel's length over time, worked out from its copies in **History**. */
export interface BookLength {
  /** How far apart the points are. */
  bucket: "day" | "week";
  /** The length at the end of each day, in order. The first is `since` and the last is today, as it is now. */
  points: { day: string; words: number }[];
  /** The length at the end of each month (`YYYY-MM`), and now for this one. */
  months: { month: string; words: number }[];
  /** Oldest first, each with the length it was saved at. */
  milestones: { id: string; name: string; day: string; words: number }[];
  /** The first day the lengths can be known. */
  since: string;
}

/** How far back **Analytics → Writing** looks: a number of days, or the novel's first day. */
export type AnalyticsRange = 30 | 90 | 365 | "all";
export const ANALYTICS_RANGES: readonly AnalyticsRange[] = [30, 90, 365, "all"];

export interface ProjectAnalytics {
  range: AnalyticsRange;
  /** The first day the cards, chart and patterns count. */
  since: string;
  /** What one entry in `days` covers; each entry is keyed by its first day. */
  bucket: "day" | "week" | "month";
  /** The first day with a recorded writing time, or null if none. */
  patterns_since: string | null;
  project_words: number;
  target_words: number | null;
  target_date: string | null;
  period_words: number;
  period_revised: number;
  active_days: number;
  average_per_active_day: number;
  projected_date: string | null;
  deadline_pace: {
    recent_weekly: number | null;
    needed: number | null;
    days: number;
  } | null;
  days: AnalyticsDay[];
  chapters: AnalyticsChapter[];
  weekday: AnalyticsPattern[];
  hours: AnalyticsPattern[];
  /** Autosaves in the range by chapter, most worked on first; deleted chapters last, as one row. */
  chapter_activity: AnalyticsChapterActivity[];
  /** Saves grouped into sittings: a pause of more than 30 minutes starts a new one. */
  sessions: AnalyticsSessions;
  records: AnalyticsRecords;
}

export type RevisionPassItem =
  | {
      kind: "note";
      id: string;
      chapter_id: string;
      chapter_title: string;
      quote: string;
      body: string;
      author: "writer" | "claude";
      created_at: string;
    }
  | {
      kind: "feedback";
      feedback_kind: "chapter" | "passage";
      id: string;
      chapter_id: string;
      chapter_title: string;
      reader_name: string;
      body: string;
      quote: string | null;
      share_label: string;
      created_at: string;
    }
  | {
      /** A reader's answer to a question on a review link. It has no id: the question's and `answer_key` find it. */
      kind: "answer";
      question_id: string;
      answer_key: string;
      /** Null for a question at the end of the book. */
      chapter_id: string | null;
      chapter_title: string | null;
      question: string;
      reader_name: string;
      body: string;
      share_label: string;
      created_at: string;
      /** When the reader last changed it. */
      updated_at: string;
    }
  | {
      kind: "finding";
      check_id: string;
      check_type: "chapter" | "book";
      finding_index: number;
      finding_kind: string;
      chapter_id: string;
      chapter_title: string;
      quote: string;
      detail: string;
      suggestion: string;
      created_at: string;
    }
  | {
      kind: "draft";
      id: string;
      chapter_id: string;
      chapter_title: string;
      version: number;
      word_count: number;
      updated_at: string;
      created_at: string;
    };

export interface RevisionPass {
  items: RevisionPassItem[];
}

/** One change Claude made through the connector, for More → Changes by Claude. */
export interface ClaudeChange {
  id: string;
  created_at: string;
  action: string;
  target_kind: "chapter" | "entry" | "scene" | "act";
  target_id: string;
  chapter_id: string | null;
  summary: string;
  detail: string;
}

/**
 * Changes Claude made to a chapter's text through the connector. They stay
 * here, outside the chapter, until the author accepts or discards them.
 */
export type DraftOp =
  | { kind: "replace"; old_text: string; new_text: string }
  | { kind: "append"; text: string }
  | { kind: "set"; text: string };

export interface ClaudeDraft {
  chapter_id: string;
  /** The draft's own version; each edit by Claude adds one. */
  version: number;
  /** The chapter version the draft began from. */
  base_version: number;
  word_count: number;
  ops: DraftOp[];
  created_at: string;
  updated_at: string;
  content: string;
  /** The chapter text the draft began from, if it is still available. */
  base_text: string | null;
}

/**
 * Why a copy was kept. "claude": the text as it was before Claude edited it through the connector,
 * or before the author accepted Claude's draft.
 */
/** Why a History copy was kept. Letters use auto, restore, conflict and sent. */
export type SnapshotReason = "auto" | "restore" | "conflict" | "replace" | "claude" | "move" | "sent";

export interface Snapshot {
  id: string;
  version: number;
  word_count: number;
  reason: SnapshotReason;
  created_at: string;
}

export interface SnapshotWithContent extends Snapshot {
  content: string;
}

export interface ShareLink {
  id: string;
  label: string;
  milestone_id: string | null;
  milestone_name: string | null;
  track_progress: number;
  created_at: string;
  feedback_count: number;
  question_count: number;
}

/** A revoked link kept in Share because readers answered its questions. */
export interface RevokedShareLink {
  id: string;
  label: string;
  created_at: string;
  revoked_at: string;
  question_count: number;
}

/** Reader feedback: a comment on a whole chapter, or a passage comment (a margin note). */
export interface ShareComment {
  kind: "chapter" | "passage";
  id: string;
  chapter_id: string;
  chapter_title: string;
  share_id: string;
  share_label: string;
  display_name: string;
  body: string;
  /** The quoted passage, for a passage comment. */
  quote: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface SharedProject {
  project: { title: string };
  label: string;
  /** Whether this link records how far readers get. The reader page says so when it does. */
  track_progress: boolean;
  chapters: Pick<ChapterMeta, "id" | "title" | "word_count">[];
}

/** A question as a reader is sent it: only with the chapter it is asked after. */
export interface SharedQuestion {
  id: string;
  body: string;
}

export interface SharedChapter {
  id: string;
  title: string;
  content: string;
  questions: SharedQuestion[];
}

/** One reader's answer, for the author only. Answers with the same key are from one reader. */
export interface ShareAnswer {
  answer_key: string;
  display_name: string;
  body: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A question a review link asks, as its author sees it. */
export interface ShareQuestion {
  id: string;
  /** The chapter it is asked after; null for the end of the book. */
  chapter_id: string | null;
  chapter_title: string | null;
  /** False when the link doesn't show that chapter, so no reader is asked it. */
  asked: boolean;
  body: string;
  created_at: string;
  answers: ShareAnswer[];
}

/** How far readers of one review link got in one chapter. Readers are numbered, never named. */
export interface ChapterReading {
  id: string;
  title: string;
  opened: number;
  finished: number;
  /** Each reader's furthest point, as a percentage of the chapter. */
  readers: { reader_no: number; percent: number }[];
  stops: { reader_no: number; percent: number; excerpt: string; note: string; updated_at: string }[];
}

/** Readers who marked "I stopped here" in a chapter, per review link. */
export interface ChapterStops {
  share_id: string;
  share_label: string;
  readers: number;
}

export interface AiCall {
  id: string;
  purpose: string;
  model: string;
  status: "pending" | "done" | "failed" | "unknown";
  input_tokens: number;
  output_tokens: number;
  /** Estimated; for a call that may or may not have been billed, the most it could have cost. */
  cost_usd: number;
  error: string | null;
  created_at: string;
}

export interface AiStatus {
  configured: boolean;
  model: string;
  daily_limit: number;
  used_last_24h: number;
  monthly_budget_usd: number;
  spent_this_month_usd: number;
  recent: AiCall[];
}

export type FindingKind = "contradiction" | "internal" | "new_fact";

export interface Finding {
  kind: FindingKind;
  /** A short passage copied exactly from the chapter. */
  quote: string;
  /** The bible entry involved, or "" if none. */
  entry: string;
  explanation: string;
  /** A possible fix, or "" if none. */
  suggestion: string;
}

export interface CheckResult {
  check_id?: string;
  done_findings?: number[];
  summary: string;
  findings: Finding[];
  /** Names of the bible entries that were sent with the chapter. */
  entries_checked: string[];
  model: string;
  cost_usd: number;
  checked_at: string;
}

export type BookFindingKind = "contradiction" | "timeline" | "bible";

export interface BookFinding {
  kind: BookFindingKind;
  /** The chapter the quote comes from. */
  chapter_id: string;
  chapter_title: string;
  /** A short passage copied exactly from that chapter. */
  quote: string;
  /** What it conflicts with, e.g. "Chapter 3" or "Bible: Mara". */
  conflicts_with: string;
  explanation: string;
  suggestion: string;
}

export interface BookCheckResult {
  check_id?: string;
  done_findings?: number[];
  summary: string;
  findings: BookFinding[];
  chapters_checked: number;
  words_checked: number;
  entries_checked: number;
  model: string;
  cost_usd: number;
  checked_at: string;
}

/** One line of the streamed reply to a whole-book check. */
export type BookCheckEvent =
  | { type: "started"; reserved_usd: number; chapters: number; words: number }
  | { type: "progress"; seconds: number }
  | { type: "result"; result: BookCheckResult }
  | { type: "error"; status: number; code: string; error: string };
export type TaskPriority = "low" | "normal" | "high";
export interface ProjectTask {
  id: string;
  project_id: string;
  title: string;
  notes: string;
  due_date: string | null;
  priority: TaskPriority;
  chapter_id: string | null;
  scene_id: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ProjectTaskInput = Pick<ProjectTask, "title" | "notes" | "due_date" | "priority" | "chapter_id" | "scene_id">;
