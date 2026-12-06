# Performance implementation spec

This is the build spec for the first round of Lantern performance improvements.
Execute it one step at a time, each step as its own pull request.

Read the whole document once, then do only the step named by the issue or
pull request. Each step must leave `main` working and shippable:
`npm test`, `npm run typecheck`, and `npx vite build` must pass.

Repository conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
Do not redesign the feature or relax any consistency, offline, or chapter-text
rules to gain speed.

---

## 1. Decisions (fixed; do not revisit)

1. **Correctness comes before caching.** A cache or response must never make
   an editor show text or scene labels from a version different from the
   chapter it is editing.
2. **Network errors and API errors remain separate.** Offline fallbacks only
   apply to inability to reach the server; an HTTP/API error or invalid
   response is surfaced normally.
3. **Unsaved writing remains authoritative.** Performance changes must not
   replace the editor's unsaved text, skip its draft write, or weaken the
   version check on save.
4. **Scene listings stay consistent with chapter text.** A scene listing used
   to establish scene labels must describe the exact text and chapter version
   used for that baseline.
5. **Chapter text stays in R2 and in History.** There is no text migration,
   no alternate manuscript store, and no server-side rewrite of chapter text
   for performance.
6. **No UI behavior or copy change is required.** These steps improve loading
   and editing costs; they do not add progress bars or error screens.
7. **Measurements must be tied to real code.** Synthetic benchmarks can guide
   the implementation, but acceptance is based on request counts, cache reuse,
   correctness tests, and the existing test suite.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Chapter metadata** | The chapter row fields: id, title, synopsis, revision status, position, word count, version, updated time and act id. |
| **Chapter baseline** | The exact normalized chapter text and its chapter version used to match scene cards to passages. |
| **Scene label snapshot** | The baseline text, baseline chapter version, chapter title and scene cards held by the editor for scene-label decoration. |
| **Lightweight chapter cache** | IndexedDB metadata containing chapter ids and versions, but not chapter text or full chapter records. |
| **Conditional poll** | A call that first checks chapter metadata; it downloads chapter text only when the returned version differs from the open editor. |

## 3. Step 1: Chapter-scoped scene-label data

This step removes the whole-novel scene scan made when opening or returning to
a chapter.

### 3.1 API

Add a private route:

```text
GET /api/chapters/:id/scene-labels
```

The response shape is:

```ts
interface ChapterSceneLabels {
  chapter: {
    id: string;
    title: string;
    version: number;
  };
  text: string;
  scenes: SceneMeta[];
  placeholders: ScenePlaceholder[];
}
```

Add the matching zod schema in `src/schemas.ts` and the matching API method in
`src/api.ts`.

The response must return the exact R2 text that is paired with `scenes` and
`placeholders`. It must not use a stale chapter row to describe newer R2 text,
and it must return a 404 for missing or deleted chapters. Authorization and
route placement must follow the existing private chapter routes.

### 3.2 Worker behavior

Reuse the existing scene synchronization and matching logic. The endpoint may
call `reconcileChapter` and `afterChapterWrite`, but it must stop at the
single requested chapter and must not read or parse every chapter in the
project.

The response must use only scene cards belonging to that chapter, plus the
chapter's in-text and planned-card behavior already required by
`scenes-in-text.md`.

Do not add a second scene-matching implementation. Changes to matching rules
must remain in `shared/scenes.ts` and `worker/sceneSync.ts`.

### 3.3 Client behavior

Update `useLabelSnapshot` to use the chapter-scoped endpoint.

On success, hold:

- the exact baseline text,
- the baseline chapter version,
- the chapter title,
- cards for that chapter.

Before replacing the snapshot, recheck the open chapter text and version.
The existing stabilization pattern may remain: fetch the baseline, verify
that a subsequent read is unchanged, and retry only for a real consistency
failure. It must not compare against a snapshot from a different chapter.

Routine saves remain the same: replacing text only through a save or scene
move may trigger refresh. A single routine save must not call the
chapter-scoped endpoint repeatedly.

### 3.4 Tests

Add or update focused tests proving:

- switching chapters requests only the new chapter,
- returning from Scenes refreshes the chapter snapshot once,
- routine saves do not call the endpoint,
- replacements and cross-chapter moves do refresh,
- failed loads keep the previous snapshot,
- a chapter that changes between reads keeps retrying until the baseline is
  stable,
- the response shape is validated by the existing zod client path.

Do not remove the existing `src/components/ProjectView.test.tsx` coverage.

---

## 4. Step 2: Reuse reconciled R2 reads

This step removes duplicate R2 reads while preserving repair behavior.

### 4.1 Shared read helper

Add a read helper to `worker/db.ts` or its existing data-access neighborhood
that can reconcile a chapter row and return the R2 object/body together,
instead of requiring the same object to be opened again by the caller.

The helper must preserve the behavior of `reconcileChapter`:

- repair R2 metadata without overriding an in-progress move,
- avoid a separate text read when R2 metadata and D1 metadata already agree,
- count text and update D1 only when R2 is newer,
- retry if D1 changes concurrently,
- leave a moving chapter usable and return its current row when the move
  lock is active.

### 4.2 Consumers

Use the shared helper in:

- `getChapter`,
- the chapter-scoped scene-label endpoint,
- `sceneListing` for a chapter it is already reading,
- other direct chapter reads that reconcile and then open R2.

Avoid caching R2 objects across separate HTTP requests. The purpose is to
reuse the read within one request, not to keep a large manuscript object in
D1 or in an unbounded in-memory cache.

### 4.3 Tests

Add focused tests for:

- a normal read opens R2 once within one request,
- a reconciled R2 version is returned with updated row metadata,
- a concurrent D1 change is not lost,
- a move lock prevents an unsafe repair,
- missing R2 text still behaves as an empty chapter.

---

## 5. Step 3: Cache scene-label parsing

This step keeps repeated editor refreshes cheap.

### 5.1 Baseline parsing

In `src/sceneLabels.ts`, cache the result of `splitScenes` and scene matching
for a scene-label snapshot. Cache entries are keyed by:

- chapter id,
- baseline chapter version,
- baseline text,
- chapter title,
- eligible card ids and positions.

The baseline cache may retain only the parsed passages and matched labels
needed for the snapshot. It must not retain a second copy of the entire
chapter text.

The baseline must be recomputed when the scene listing or chapter snapshot
changes.

### 5.2 Incremental passage count

Replace the chapter poll timer's `splitScenes(text, title).length` call with a
cheaper count-only function if a count-only pass is measurably simpler.

The count-only function must:

- preserve top-level Markdown break behavior,
- match `splitScenes` for thematic breaks and empty headings,
- not count breaks inside block quotes, fences or lists,
- use the same normalization and fallback behavior,
- be tested against `splitScenes` over the existing scene test corpus.

The timer may continue to run once per second; it must not call the full
Markdown lexer and scene-anchor parser until the passage count differs or
another real scene-label refresh is triggered.

### 5.3 Tests

- cached baseline recomputation only after snapshot identity changes,
- baseline text and title changes invalidate it,
- card position changes invalidate only the scene match,
- the count-only function agrees with `splitScenes` for scene break cases,
- cache growth is bounded per open project or cleared on chapter change.

No timing assertion may be the only test. Correctness and invalidation must
be deterministic.

---

## 6. Step 4: Lightweight IndexedDB chapter versions

This step prevents project prefetch from loading every full chapter record
into memory.

### 6.1 IndexedDB shape

Add a lightweight store for project chapter versions. A suitable key is:

```text
chapterVersions:<projectId>
```

The value contains a map of chapter id to version:

```ts
Map<string, number>
```

It must not contain chapter text, drafts, excerpts or full
`ChapterWithContent` records.

Use the existing IndexedDB version bump pattern. The migration must work for
existing Lantern databases and private-mode/open-failure behavior.

### 6.2 Prefetch behavior

Keep the existing prefetch policy:

- at most four concurrent chapter downloads,
- only missing or stale versions,
- background work,
- network-error fallback behavior unchanged,
- no retries or cache writes for successful fetches in a stale prefetch epoch.

The prefetch reads lightweight project-scoped versions rather than
`chapters.versions()` reading every full record.

After a successful project load, update the lightweight index as chapter
metadata becomes known. After a chapter is fetched or saved, update one
chapter's entry rather than rewriting a novel's text cache for every chapter.

### 6.3 Invalidation

Existing chapter invalidation and restore semantics remain authoritative.
Keep the existing epoch guards:

- moved or deleted chapters invalidate cached text,
- an older in-flight prefetch cannot restore invalidated text,
- stale cached text may not overwrite a newer chapter version.

When invalidating a chapter, remove or invalidate both its text record and
lightweight version entry consistently.

### 6.4 Tests

Add tests proving:

- prefetch reads no full chapter content,
- project-scoped index updates one entry,
- a moved/invalidated chapter has no trustworthy cached version,
- a stale in-flight prefetch cannot restore text,
- existing `sync.test.ts` cases continue to pass,
- IndexedDB upgrade preserves existing drafts and chapter/cache stores.

---

## 7. Step 5: Conditional editor refreshes

This step avoids downloading complete chapter text every 30 seconds.

### 7.1 API

Add a private lightweight endpoint:

```text
GET /api/chapters/:id/version
```

Response:

```ts
interface ChapterVersion {
  id: string;
  version: number;
  word_count: number;
  updated_at: string;
}
```

Add zod and API client support. The endpoint must call
`reconcileChapter` before returning so R2 writes whose D1 metadata is stale
are reflected in the version.

### 7.2 Editor behavior

Replace the interval's full `api.getChapter(id)` with the lightweight version
check first.

The editor downloads `api.getChapter(id)` only when:

- the server version is greater than `version.current`,
- the local editor is quiet and not blocked,
- no save or remote-application operation is in progress.

When the version is unchanged, update no editor state and do not call
`rememberSaved`.

Visibility and focus checks use the same helper and must remain hidden when
the document is not visible. Claude-draft checks may remain separate.

Preserve the existing conflict and remote-edit behavior:

- unsaved writing sets the conflict path on the next save,
- remote text uses `minimalChange` only if the editor still equals
  `text.current`,
- otherwise remount/reload the editor state without losing data,
- remote updates are never counted as author revisions.

### 7.3 Tests

- unchanged version makes no full text request,
- changed version makes one full text request,
- focus and visibility checks use the same helper,
- a busy editor does not apply remote text,
- reconciliation of R2 metadata is reflected before the poll,
- an API error is not treated as a network fallback.

---

## 8. Verification

After each step:

- `npm test`
- `npm run typecheck`
- `npx vite build`

Before merging the complete change, run the additional repository checks
listed in [`.github/copilot-instructions.md`]. Browser smoke tests are
required when the step changes visible editor behavior or chapter switching.

Optional local measurements may compare before and after:

- scene-label switch: number and bytes of API responses,
- project prefetch: number of full IndexedDB chapter records read,
- open chapter polling: full-chapter requests per hour when text is unchanged,
- scene-label refresh: median milliseconds for 100 KB and 1 MB synthetic
  chapters.

Do not add timing thresholds to normal CI until a stable browser benchmark is
available.
