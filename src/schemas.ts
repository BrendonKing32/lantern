// The shapes the app expects back from the API, checked at runtime by api.ts.

import {
  PRINT_TRIMS,
  type Publication,
  BIBLE_KINDS,
  type CaptureResult,
  type Cut,
  DIALECTS,
  type Act,
  type AiStatus,
  type Attachment,
  type AttachmentUsage,
  type BackupRun,
  type BackupStatus,
  type OffsiteRun,
  type OffsiteStatus,
  type BibleEntry,
  type EntryRelationship,
  type NovelSeriesGuide,
  PLAN_KINDS,
  type PlanSearch,
  type SeriesEntry,
  type SeriesSearchPage,
  type SeriesEntryMentions,
  type SeriesTimeline,
  type LockStatus,
  type BibleEntryDraft,
  type BookCheckEvent,
  type BookCheckResult,
  type ChangelogEntry,
  type ChapterReading,
  type ChapterStops,
  type ChapterMeta,
  type ChapterSceneLabels,
  type ChapterVersion,
  type ChapterWithContent,
  type ClaudeChange,
  type ClaudeDraft,
  type CheckResult,
  type DeletedChapter,
  type DeletedProject,
  type Dialect,
  type MarginNote,
  type Outline,
  type Milestone,
  type MilestoneChapter,
  type RevisionRound,
  type ProjectAnalytics,
  type RevisionPass,
  type NextNote,
  type ProjectDetail,
  type ProjectSummary,
  type ProjectTask,
  type Series,
  type Submission,
  type SubmissionReply,
  type SubmissionsDue,
  REPLY_KINDS,
  type Letter,
  type LetterWithContent,
  LETTER_KINDS,
  type Recipient,
  RECIPIENT_KINDS,
  SAMPLE_UNITS,
  type BookLength,
  type BookStructure,
  type SaveResult,
  type SceneMeta,
  type SplitResult,
  type SceneListing,
  type Payoff,
  type PlotThread,
  type RevokedShareLink,
  type ShareComment,
  type ShareLink,
  type ShareQuestion,
  type SharedChapter,
  type SharedProject,
  type Snapshot,
  type SnapshotWithContent,
  type Stats,
} from "../shared/types";
import type { ProseIgnored } from "../shared/proseIgnored";
import type { HiddenName, StyleSheet } from "../shared/styleSheet";
import type { SpellingChoice } from "../shared/spellings";
import { array, boolean, type Check, literal, nullable, number, object, optional, ShapeError, string, tagged, withDefault } from "./validate";

export const ok = object({ ok: literal(true) });
export const projectTask: Check<ProjectTask> = object({
  id: string, project_id: string, title: string, notes: string, due_date: nullable(string),
  priority: literal("low", "normal", "high"), chapter_id: nullable(string), scene_id: nullable(string),
  completed_at: nullable(string), created_at: string, updated_at: string,
});
export const publication: Check<Publication> = object({
  title_page: string, copyright: string, dedication: string, epigraph: string,
  acknowledgements: string, about_author: string,
  author: string, series: string, language: string,
  trim: literal(...PRINT_TRIMS.map((trim) => trim.id)),
  cover_id: nullable(string), version: number,
});

const hiddenAlias = object({ id: string, alias: string });
const hiddenName: Check<HiddenName> = (value, path) => (typeof value === "string" ? value : hiddenAlias(value, path));
export const styleSheet: Check<StyleSheet> = object({ rules: string, hidden: array(hiddenName), version: number });

export const changelogEntry: Check<ChangelogEntry> = object({
  number,
  title: string,
  merged_at: string,
  url: string,
});

export const marginNote: Check<MarginNote> = object({
  id: string,
  project_id: string,
  chapter_id: string,
  quote: string,
  prefix: string,
  suffix: string,
  body: string,
  author: literal("writer", "claude", "reader"),
  resolved_at: nullable(string),
  created_at: string,
  updated_at: string,
  share_id: nullable(string),
  reader_name: string,
  share_label: nullable(string),
});

export const cut: Check<Cut> = object({
  id: string, project_id: string, chapter_id: nullable(string), chapter_title: string,
  body: string, word_count: number, note: string, put_back_at: nullable(string),
  created_at: string, updated_at: string,
});

export const projectSummary: Check<ProjectSummary> = object({
  id: string,
  title: string,
  created_at: string,
  updated_at: string,
  archived_at: nullable(string),
  chapter_count: number,
  word_count: number,
});

export const series: Check<Series> = object({
  id: string,
  title: string,
  position: number,
  created_at: string,
  updated_at: string,
  project_ids: array(string),
});

export const projectRef = object({ id: string, title: string });

export const importResult = object({ projectId: string, firstChapterId: string, chapters: number, words: number });

export const captureResult: Check<CaptureResult> = object({ kind: literal("note", "scene"), id: string });

export const milestone: Check<Milestone> = object({
  id: string, project_id: string, name: string, note: string,
  word_count: number, chapter_count: number, created_at: string,
});

const milestoneChapterFields = {
  milestone_id: string, chapter_id: string, position: number, title: string,
  act_title: nullable(string), version: number, word_count: number,
};
export const milestoneChapter: Check<MilestoneChapter> = object(milestoneChapterFields);
export const milestoneChapterWithContent = object({ ...milestoneChapterFields, content: string });

export const revisionRound: Check<RevisionRound> = object({
  id: string, project_id: string, name: string, note: string, cut_percent: nullable(number), milestone_id: nullable(string),
  start_words: number, end_words: nullable(number), started_at: string, finished_at: nullable(string),
  done_chapter_ids: array(string),
});

export const projectArchived = object({ id: string, archived_at: nullable(string) });

export const dialect: Check<Dialect> = literal(...DIALECTS.map((d) => d.id));

const chapterFields = {
  id: string,
  project_id: string,
  title: string,
  synopsis: string,
  revision_status: literal("drafting", "revising", "done"),
  position: number,
  word_count: number,
  version: number,
  updated_at: string,
  act_id: nullable(string),
};

export const chapterMeta: Check<ChapterMeta> = object(chapterFields);

/** `POST /api/chapters/:id/split`. A join answers with one `chapterMeta`. */
export const splitResult: Check<SplitResult> = object({ first: chapterMeta, second: chapterMeta });

export const act: Check<Act> = object({ id: string, project_id: string, title: string, position: number });

export const nextNote: Check<NextNote> = object({ chapter_id: nullable(string), body: string, updated_at: string });

export const projectDetail: Check<ProjectDetail> = object({
  project: object({
    id: string,
    title: string,
    created_at: string,
    updated_at: string,
    target_words: nullable(number),
    target_date: nullable(string),
    dialect,
    archived_at: optional(nullable(string)),
  }),
  chapters: array(chapterMeta),
  acts: array(act),
  next_note: withDefault(nullable(nextNote), () => null),
});

export const outline: Check<Outline> = object({ acts: array(act), chapters: array(chapterMeta) });

export const chapterWithContent: Check<ChapterWithContent> = object({ ...chapterFields, content: string });

export const chapterVersion: Check<ChapterVersion> = object({ id: string, version: number, word_count: number, updated_at: string });

export const bibleEntry: Check<BibleEntry> = object({
  id: string,
  project_id: string,
  kind: literal(...BIBLE_KINDS),
  name: string,
  aliases: array(string),
  body: string,
  born: withDefault(string, () => ""),
  created_at: string,
  updated_at: string,
});

export const seriesEntry: Check<SeriesEntry> = object({
  id: string,
  series_id: string,
  kind: literal(...BIBLE_KINDS),
  name: string,
  aliases: array(string),
  body: string,
  born: withDefault(string, () => ""),
  created_at: string,
  updated_at: string,
});

export const novelSeriesGuide: Check<NovelSeriesGuide> = object({
  series: nullable(object({ id: string, title: string })),
  entries: array(seriesEntry),
});

export const entryRelationship: Check<EntryRelationship> = object({
  id: string,
  owner: literal("novel", "series"),
  from: string,
  to: string,
  label: string,
  back_label: string,
  from_chapter_id: withDefault(nullable(string), () => null),
  until_chapter_id: withDefault(nullable(string), () => null),
});

const seriesBook = object({ id: string, title: string, book: number, archived: boolean });

export const seriesSearchPage: Check<SeriesSearchPage> = object({
  books: array(seriesBook),
  archived_left_out: number,
  chapters: number,
  searched: number,
  matches: array(object({
    project_id: string,
    chapter_id: string,
    chapter_title: string,
    chapter: number,
    line: number,
    excerpt: string,
    quote: string,
    occurrence: number,
  })),
  next_cursor: nullable(string),
});

export const planSearch: Check<PlanSearch> = object({
  results: array(object({
    kind: literal(...PLAN_KINDS),
    id: string,
    title: string,
    field: string,
    excerpt: string,
    matches: number,
    chapter_id: nullable(string),
    done: boolean,
  })),
  more: array(literal(...PLAN_KINDS)),
});

export const seriesEntryMentions: Check<SeriesEntryMentions> = object({
  books: array(seriesBook),
  archived_left_out: number,
  chapters: number,
  searched: number,
  hidden: array(object({ project_id: string, names: array(object({ name: string, by: string })) })),
  mentions: array(object({
    project_id: string,
    chapter_id: string,
    chapter_title: string,
    chapter: number,
    links: number,
    plain: number,
  })),
  next_cursor: nullable(string),
});

export const seriesTimeline: Check<SeriesTimeline> = object({
  books: array(seriesBook),
  archived_left_out: number,
  chapters: array(object({ id: string, project_id: string, title: string, position: number })),
  scenes: array(object({
    id: string,
    project_id: string,
    chapter_id: nullable(string),
    title: string,
    summary: string,
    pov: string,
    location: string,
    characters: withDefault(string, () => ""),
    position: number,
    story_time: string,
    story_minutes: nullable(number),
  })),
  own_names: withDefault(array(object({ project_id: string, name: string })), () => []),
});

export const attachment: Check<Attachment> = object({
  id: string,
  project_id: string,
  entry_id: nullable(string),
  scene_id: nullable(string),
  name: string,
  caption: string,
  kind: literal("image", "pdf"),
  content_type: string,
  bytes: number,
  width: nullable(number),
  height: nullable(number),
  has_thumb: boolean,
  position: number,
  created_at: string,
  updated_at: string,
});

export const attachmentUsage: Check<AttachmentUsage> = object({
  used: number,
  limit: number,
  per_file: number,
});

export const recipient: Check<Recipient> = object({
  id: string,
  project_id: string,
  kind: literal(...RECIPIENT_KINDS),
  name: string,
  organisation: string,
  submit_at: string,
  wants_query: boolean,
  wants_synopsis: boolean,
  sample_unit: literal(...SAMPLE_UNITS),
  sample_amount: nullable(number),
  response_days: nullable(number),
  no_reply_means_no: boolean,
  exclusive: boolean,
  closed: boolean,
  notes: string,
  position: number,
  created_at: string,
  updated_at: string,
});

const letterFields = {
  id: string,
  project_id: string,
  kind: literal(...LETTER_KINDS),
  name: string,
  word_count: number,
  version: number,
  position: number,
  created_at: string,
  updated_at: string,
};
export const letter: Check<Letter> = object(letterFields);
export const letterWithContent: Check<LetterWithContent> = object({ ...letterFields, content: string });

export const submissionReply: Check<SubmissionReply> = object({
  id: string,
  submission_id: string,
  kind: literal(...REPLY_KINDS),
  on_day: string,
  note: string,
  created_at: string,
});

export const submission: Check<Submission> = object({
  id: string,
  project_id: string,
  recipient_id: string,
  recipient_name: string,
  follows_id: nullable(string),
  sent_on: string,
  reply_due: nullable(string),
  exclusive: boolean,
  milestone_id: nullable(string),
  milestone_name: string,
  milestone_deleted: boolean,
  sample: string,
  query_snapshot_id: nullable(string),
  synopsis_snapshot_id: nullable(string),
  other_snapshot_ids: array(string),
  note: string,
  status: literal("waiting", "requested", "answered", "rejected", "offer", "no_reply", "withdrawn"),
  created_at: string,
  updated_at: string,
  replies: array(submissionReply),
  sent_letters: array(object({ snapshot_id: string, letter_id: string, name: string, kind: literal(...LETTER_KINDS) })),
});

export const submissionWarnings = object({ warnings: array(string) });
export const recordedSubmission = object({ submission, warnings: array(string) });
export const backupRun: Check<BackupRun> = object({
  id: string,
  started_at: string,
  finished_at: string,
  complete: boolean,
  reason: nullable(literal("changed", "failed")),
  object_count: nullable(number),
  chapter_count: nullable(number),
});
export const offsiteRun: Check<OffsiteRun> = object({
  backup_id: nullable(string),
  started_at: string,
  finished_at: string,
  state: literal("done", "partial", "failed"),
  reason: nullable(literal("not_configured", "refused", "unreachable", "failed")),
  remaining: nullable(number),
});
export const offsiteStatus: Check<OffsiteStatus> = object({
  name: string,
  problem: nullable(string),
  last_done: nullable(offsiteRun),
  last_run: nullable(offsiteRun),
  first_run_at: nullable(string),
});
export const backupStatus: Check<BackupStatus> = object({
  last_run: nullable(backupRun),
  last_complete: nullable(backupRun),
  first_project_at: nullable(string),
  offsite: nullable(offsiteStatus),
});
export const lockStatus: Check<LockStatus> = object({
  enabled: boolean,
  unlocked: boolean,
  idle_minutes: number,
  pin: boolean,
  retry_after: nullable(number),
});
export const submissionsDue: Check<SubmissionsDue> = object({ project_id: string, overdue: number, to_send: number });

const length = nullable(literal("short", "long"));
const sceneStatus = literal("planned", "drafted", "revising", "done");
const statusTotal = object({ chapters: number, words: number });
// A service worker or an older Worker may answer without entry_id.
const entryId = withDefault(nullable(string), () => null);
const shareRow = object({
  name: string,
  entry_id: entryId,
  words: number,
  scenes: number,
  not_in_text: number,
  chapters: array(string),
  absence: nullable(object({ words: number, after_chapter: nullable(string), before_chapter: nullable(string) })),
});
export const bookStructure: Check<BookStructure> = object({
  words: number,
  median_chapter: nullable(number),
  median_scene: nullable(number),
  marks_chapters: boolean,
  marks_scenes: boolean,
  acts: array(object({ id: string, title: string, words: number })),
  chapters: array(object({
    id: string,
    title: string,
    act_id: nullable(string),
    revision_status: literal("drafting", "revising", "done"),
    words: number,
    length,
    scenes: array(object({
      passage_index: number,
      words: number,
      length,
      card_id: nullable(string),
      title: nullable(string),
      status: nullable(sceneStatus),
      pov: string,
      location: string,
      dialogue_words: number,
    })),
    not_in_text: number,
    dialogue_words: number,
  })),
  status: object({ drafting: statusTotal, revising: statusTotal, done: statusTotal }),
  scene_status: object({ planned: number, drafted: number, revising: number, done: number }),
  unassigned: number,
  pov: array(shareRow),
  locations: array(shareRow),
  characters: array(object({
    name: string,
    entry_id: entryId,
    scenes: array(object({ chapter_id: string, passage_index: number })),
    longest_gap: nullable(object({ words: number, next: object({ chapter_id: string, passage_index: number }) })),
  })),
  carded_words: number,
  no_pov_words: number,
  no_location_words: number,
  uncarded_words: number,
  dialogue_words: number,
});

export const bibleEntryDraft: Check<BibleEntryDraft> = object({
  name: string,
  kind: literal(...BIBLE_KINDS),
  aliases: array(string),
  body: string,
  source_quote: string,
  rationale: string,
  model: string,
  cost_usd: number,
});

export const checkResult: Check<CheckResult> = object({
  check_id: optional(string),
  done_findings: optional(array(number)),
  summary: string,
  findings: array(
    object({
      kind: literal("contradiction", "internal", "new_fact"),
      quote: string,
      entry: string,
      explanation: string,
      suggestion: string,
    }),
  ),
  entries_checked: array(string),
  model: string,
  cost_usd: number,
  checked_at: string,
});

export const bookCheckResult: Check<BookCheckResult> = object({
  check_id: optional(string),
  done_findings: optional(array(number)),
  summary: string,
  findings: array(
    object({
      kind: literal("contradiction", "timeline", "bible"),
      chapter_id: string,
      chapter_title: string,
      quote: string,
      conflicts_with: string,
      explanation: string,
      suggestion: string,
    }),
  ),
  chapters_checked: number,
  words_checked: number,
  entries_checked: number,
  model: string,
  cost_usd: number,
  checked_at: string,
});

export const bookCheckEvent: Check<BookCheckEvent> = tagged("type", {
  started: object({ type: literal("started"), reserved_usd: number, chapters: number, words: number }),
  progress: object({ type: literal("progress"), seconds: number }),
  result: object({ type: literal("result"), result: bookCheckResult }),
  error: object({ type: literal("error"), status: number, code: string, error: string }),
});

export const aiStatus: Check<AiStatus> = object({
  configured: boolean,
  model: string,
  daily_limit: number,
  used_last_24h: number,
  monthly_budget_usd: number,
  spent_this_month_usd: number,
  recent: array(
    object({
      id: string,
      purpose: string,
      model: string,
      status: literal("pending", "done", "failed", "unknown"),
      input_tokens: number,
      output_tokens: number,
      cost_usd: number,
      error: nullable(string),
      created_at: string,
    }),
  ),
});

export const aiTest = object({ ok: boolean, reply: string, model: string, ms: number, cost_usd: number });

export const stats: Check<Stats> = object({
  daily_goal: nullable(number),
  today: number,
  revised_today: number,
  streak_counts_revision: boolean,
  streak: number,
  best_streak: number,
  days: array(object({ day: string, words: number })),
});

export const bookLength: Check<BookLength> = object({
  bucket: literal("day", "week"),
  points: array(object({ day: string, words: number })),
  months: array(object({ month: string, words: number })),
  milestones: array(object({ id: string, name: string, day: string, words: number })),
  since: string,
});

export const projectAnalytics: Check<ProjectAnalytics> = object({
  range: literal(30, 90, 365, "all"),
  since: string,
  bucket: literal("day", "week", "month"),
  patterns_since: nullable(string),
  project_words: number,
  target_words: nullable(number),
  target_date: nullable(string),
  period_words: number,
  period_revised: number,
  active_days: number,
  average_per_active_day: number,
  projected_date: nullable(string),
  deadline_pace: nullable(object({ recent_weekly: nullable(number), needed: nullable(number), days: number })),
  days: array(object({ day: string, words: number, revised: number })),
  chapters: array(object({
    id: string,
    title: string,
    word_count: number,
    revision_status: literal("drafting", "revising", "done"),
    updated_at: string,
    stalled: boolean,
    open_notes: number,
  })),
  weekday: array(object({ period: number, words: number, revised: number, saves: number })),
  hours: array(object({ period: number, words: number, revised: number, saves: number })),
  chapter_activity: array(object({
    chapter_id: nullable(string),
    title: string,
    words: number,
    revised: number,
    saves: number,
    last_at: string,
  })),
  sessions: object({
    count: number,
    median_minutes: nullable(number),
    words_per_hour: nullable(number),
    mostly_revision: boolean,
    lengths: object({ under_15: number, to_45: number, to_90: number, over_90: number }),
    longest: nullable(object({ started_at: string, minutes: number, words: number })),
  }),
  records: object({
    best_day: nullable(object({ day: string, words: number })),
    best_week: nullable(object({ start: string, words: number })),
    longest_run: nullable(object({ start: string, end: string, days: number })),
  }),
});

export const revisionPass: Check<RevisionPass> = object({
  items: array(tagged("kind", {
    note: object({
      kind: literal("note"), id: string, chapter_id: string, chapter_title: string, quote: string,
      body: string, author: literal("writer", "claude"), created_at: string,
    }),
    feedback: object({
      kind: literal("feedback"), feedback_kind: literal("chapter", "passage"), id: string,
      chapter_id: string, chapter_title: string, reader_name: string, body: string, quote: nullable(string),
      share_label: string, created_at: string,
    }),
    answer: object({
      kind: literal("answer"), question_id: string, answer_key: string, chapter_id: nullable(string),
      chapter_title: nullable(string), question: string, reader_name: string, body: string,
      share_label: string, created_at: string, updated_at: string,
    }),
    finding: object({
      kind: literal("finding"), check_id: string, check_type: literal("chapter", "book"),
      finding_index: number, finding_kind: string, chapter_id: string, chapter_title: string,
      quote: string, detail: string, suggestion: string, created_at: string,
    }),
    draft: object({
      kind: literal("draft"), id: string, chapter_id: string, chapter_title: string,
      version: number, word_count: number, updated_at: string, created_at: string,
    }),
  })),
});

export const goal = object({ daily_goal: nullable(number) });
export const streakRevision = object({ streak_counts_revision: boolean });

export const target = object({ target_words: nullable(number), target_date: nullable(string) });

export const dialectSetting = object({ dialect });

export const grammarLists = object({ words: array(string), ignored: array(string) });

export const proseIgnored: Check<ProseIgnored> = object({
  filter: array(string),
  echoes: array(string),
  adverbs: array(string),
  // An older Worker, during a deploy, doesn't send these.
  dialogue: withDefault(array(string), () => []),
  phrases: withDefault(array(string), () => []),
});

export const lensWords = object({ words: array(string) });

export const spellingChoices: Check<SpellingChoice[]> = array(object({ pair: string, keep: nullable(string) }));

export const deletedProject: Check<DeletedProject> = object({
  id: string,
  title: string,
  deleted_at: string,
  chapter_count: number,
  word_count: number,
});

export const deletedChapter: Check<DeletedChapter> = object({
  id: string,
  title: string,
  word_count: number,
  deleted_at: string,
});

export const saveResult: Check<SaveResult> = object({
  version: number,
  word_count: number,
  updated_at: string,
  today_words: optional(number),
});

export const sceneMeta: Check<SceneMeta> = object({
  id: string,
  project_id: string,
  chapter_id: nullable(string),
  title: string,
  summary: string,
  pov: string,
  location: string,
  characters: string,
  status: literal("planned", "drafted", "revising", "done"),
  position: number,
  in_text: boolean,
  word_count: number,
  excerpt: string,
  passage_index: nullable(number),
  unconfirmed: boolean,
  unlinked_at: nullable(string),
  merged_into: nullable(string),
  story_time: string,
  story_duration: string,
  story_kind: nullable(literal("date", "day")),
  story_at: nullable(number),
  story_precision: nullable(literal("day", "part", "minute")),
  story_minutes: nullable(number),
  threads: withDefault(array(object({ id: string, resolves: boolean })), () => []),
  payoffs: withDefault(array(object({ id: string, role: literal("plant", "remind", "pay") })), () => []),
  created_at: string,
  updated_at: string,
});

export const plotThread: Check<PlotThread> = object({
  id: string, project_id: string, name: string, note: string, position: number, created_at: string, updated_at: string,
});

export const payoff: Check<Payoff> = object({
  id: string, project_id: string, name: string, note: string, left_open: boolean, created_at: string, updated_at: string,
});

const scenePlaceholder = object({ chapter_id: string, passage_index: number, words: number, excerpt: string });

export const sceneListing: Check<SceneListing> = object({
  scenes: array(sceneMeta),
  placeholders: array(scenePlaceholder),
});

export const chapterSceneLabels: Check<ChapterSceneLabels> = object({
  chapter: object({ id: string, title: string, version: number }),
  text: string,
  scenes: array(sceneMeta),
  placeholders: array(scenePlaceholder),
});

const passageIndex: Check<number> = (value, path) => {
  const index = number(value, path);
  if (!Number.isInteger(index) || index < 0) throw new ShapeError(path, "a non-negative integer", value);
  return index;
};

export const sceneMoveResult = object({
  from: object({ version: number, word_count: number }),
  to: object({ version: number, word_count: number }),
  scene: sceneMeta,
  from_passage_index: passageIndex,
});

const snapshotFields = {
  id: string,
  version: number,
  word_count: number,
  reason: literal("auto", "restore", "conflict", "replace", "claude", "move", "sent"),
  created_at: string,
};

export const snapshot: Check<Snapshot> = object(snapshotFields);

export const snapshotWithContent: Check<SnapshotWithContent> = object({ ...snapshotFields, content: string });

const shareLinkFields = {
  id: string, label: string, milestone_id: nullable(string), milestone_name: nullable(string),
  track_progress: number, created_at: string, feedback_count: number, question_count: number,
};
export const shareLink: Check<ShareLink> = object(shareLinkFields);
export const revokedShareLink: Check<RevokedShareLink> = object({
  id: string, label: string, created_at: string, revoked_at: string, question_count: number,
});
export const shareCreated = object({ ...shareLinkFields, token: string });

export const claudeChange: Check<ClaudeChange> = object({
  id: string,
  created_at: string,
  action: string,
  target_kind: literal("chapter", "entry", "scene", "act"),
  target_id: string,
  chapter_id: nullable(string),
  summary: string,
  detail: string,
});

export const claudeDraft: Check<ClaudeDraft> = object({
  chapter_id: string,
  version: number,
  base_version: number,
  word_count: number,
  ops: array(tagged("kind", {
    replace: object({ kind: literal("replace"), old_text: string, new_text: string }),
    append: object({ kind: literal("append"), text: string }),
    set: object({ kind: literal("set"), text: string }),
  })),
  created_at: string,
  updated_at: string,
  content: string,
  base_text: nullable(string),
});

export const shareComment: Check<ShareComment> = object({
  kind: literal("chapter", "passage"),
  id: string,
  chapter_id: string,
  chapter_title: string,
  share_id: string,
  share_label: string,
  display_name: string,
  body: string,
  quote: nullable(string),
  resolved_at: nullable(string),
  created_at: string,
});

export const sharedProject: Check<SharedProject> = object({
  project: object({ title: string }),
  label: string,
  track_progress: boolean,
  chapters: array(object({ id: string, title: string, word_count: number })),
});

export const chapterReading: Check<ChapterReading> = object({
  id: string,
  title: string,
  opened: number,
  finished: number,
  readers: array(object({ reader_no: number, percent: number })),
  stops: array(object({ reader_no: number, percent: number, excerpt: string, note: string, updated_at: string })),
});

export const chapterStops: Check<ChapterStops> = object({ share_id: string, share_label: string, readers: number });

export const sharedChapter: Check<SharedChapter> = object({
  id: string, title: string, content: string, questions: array(object({ id: string, body: string })),
});

export const shareQuestion: Check<ShareQuestion> = object({
  id: string,
  chapter_id: nullable(string),
  chapter_title: nullable(string),
  asked: boolean,
  body: string,
  created_at: string,
  answers: array(object({
    answer_key: string, display_name: string, body: string, resolved_at: nullable(string), created_at: string, updated_at: string,
  })),
});
