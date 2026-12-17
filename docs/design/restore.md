# Restore a novel from Download everything

> **Status: Shipped** — Roadmap item [“A copy outside Cloudflare”](../roadmap.md#manuscript-safety-and-independence); [PR #265](https://github.com/BrendonKing32/lantern/pull/265).
> This is the original restore spec; its steps describe the implementation
> plan, not outstanding work. Use the current code and README for shipped behavior.

The manuscript import spec covers chapters and Word comments, not a whole-novel restore.
This extension restores one novel at a time from the shelf ZIP, as a **new novel** only.

## Decisions

- Read and validate `lantern.json` and referenced files on the device. A manifest is
  authoritative: malformed or unsupported backups fail rather than importing a partial book.
  A damaged novel is unavailable with its reason in the preview; other healthy novels in
  the same ZIP can still be restored.
- Preview the novel and record counts. Keep chapter order and text fixed during restore,
  so scene and note anchors still refer to the same passages. The new novel can be renamed.
- Restore project settings, acts (including empty acts), chapter metadata, Story Guide,
  scenes and anchors, margin notes, letters, attachments, recipients, submissions and replies,
  and publication pages and settings (an optional `publication` in `lantern.json`, absent from
  earlier ZIPs; a cover whose image isn't in the ZIP is left out).
  Remap all IDs, including submission follow-ups. Scene character tags are names, not IDs.
- Current downloads omit sent-letter snapshots and add a final newline to chapter/letter
  files. Extend the download format to version 2 with original text lengths and sent-letter
  snapshot files/data. Continue reading version 1, preserving its stored text and explicitly
  warning that original final newlines and sent-letter copies cannot be recovered.
- Missing manuscript text or attachment files stop restoration with an actionable error.
  An empty novel is valid. Reader notes retain attribution but no live reader/review links.
  Submission deletion leaves follow-up IDs behind in the current app: when their parent
  isn't exported, restore keeps the follow-up without that link and shows a preview warning.
- Use a separate restore endpoint with an import UUID and content hash. Write R2 first,
  then all metadata and the import receipt in one D1 transaction. No partial novel is visible
  after failure; retries return the first result. Report storage failures and clean orphan
  objects best-effort. No daily words, writing activity or new History.
- Validate record shapes, uniqueness, cross-references, file paths and sizes before writes.
  Retain the manuscript limits (500 chapters, 20 MB chapter text, 5 MB per chapter);
  bound the entire restore request to 24 MB including base64 attachment data, with a clear
  limit message. (First set at 64 MB; measured, parsing a request that size alone took about
  the whole 128 MB a Worker has.) ZIP expansion on the device is also capped at 64 MB, including readable
  companion files and other novels in the shelf download. Retain the existing attachment
  file/type and shelf quota limits. At most 5,000 records per metadata list.

## Steps

1. The original plan was to commit this spec before implementation.
2. Add shared manifest/request validation, exact-text export metadata and sent-letter copies.
3. Add the device reader, fixed-layout restore preview and atomic Worker restore route.
4. Add round-trip, remapping, malformed-input, retry and failure tests; update README and roadmap.

## Tests

Export and restore a novel with every supported record and binary attachment, then compare
text, anchors and remapped relationships. Include repeated titles, empty acts/novels, loose
scenes, resolved/reader notes, sent-letter copies and submission follow-ups. Reject missing
files, invalid references, unsupported versions and excess sizes before writes. Inject R2
and D1 failures; verify no visible novel, explicit errors and retry without duplicates.
Run `npm test`, `npm run typecheck` and `npx vite build`.

## Out of scope

Restoring over an existing novel; restoring History, milestones, review/share links, reader
access, writing analytics, AI drafts or revision-check results; a second-provider backup push.
Milestone names on submissions survive, but links to unavailable milestones do not.
Thumbnails are not restored; originals survive and remain viewable.
