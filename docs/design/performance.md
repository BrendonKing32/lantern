# Performance implementation spec

> **Status: Shipped** — [PR #249](https://github.com/BrendonKing32/lantern/pull/249), [PR #251](https://github.com/BrendonKing32/lantern/pull/251), [PR #252](https://github.com/BrendonKing32/lantern/pull/252), [PR #254](https://github.com/BrendonKing32/lantern/pull/254), and [PR #255](https://github.com/BrendonKing32/lantern/pull/255) implement the five steps.
> This document is the implementation record, not pending roadmap work. The roadmap's **Split the
> novel view** item is a separate follow-on maintainability refactor; it was not part of this spec.

This document records the first round of Lantern performance improvements, implemented one step
at a time with each step in its own pull request.

During implementation, each pull request was limited to its named step and left `main` working and
shippable; the verification requirements are recorded in Section 9.

Repository conventions are in [`CLAUDE.md`](../../CLAUDE.md);
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md)
summarizes the same rules. Do not redesign the feature or relax any
consistency, offline, or chapter-text rules to gain speed.

Each step names the code it changes and what that code does today. If the code
no longer matches that description, say so in the pull request rather than
working around it.

---

## 1. Decisions (fixed; do not revisit)

1. **Correctness comes before caching.** A cache or response must never make
   an editor show text or scene labels from a version different from the
   chapter it is editing.
2. **Network errors and API errors remain separate.** Offline fallbacks only
   apply to inability to reach the server; an HTTP/API error or invalid
   response is surfaced normally, or, where a step says so, left for the next
   attempt without being mistaken for offline.
3. **Unsaved writing remains authoritative.** Performance changes must not
   replace the editor's unsaved text, skip its draft write, or weaken the
   version check on save.
4. **Scene listings stay consistent with chapter text.** A scene listing used
   to establish scene labels must describe the exact text, chapter version
   and chapter title used for that baseline.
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
| **Chapter metadata** | The chapter row fields: id, project id, title, synopsis, revision status, position, word count, version, updated time and act id. |
| **Paired read** | One R2 read of a chapter whose text, text version and reconciled row all describe the same object. |
| **Chapter baseline** | The exact normalized chapter text and its chapter version used to match scene cards to passages. |
| **Scene label snapshot** | The baseline text, baseline chapter version, chapter id, chapter title and scene cards held by the editor for scene-label decoration. |
| **Chapter version index** | IndexedDB data that yields chapter ids and versions for one novel without loading chapter text or full chapter records. |
| **Conditional poll** | A call that first checks chapter metadata; it downloads chapter text only when the returned version differs from the open editor. |

## 3. Where the cost is today

Opening a chapter in **Write**, or returning to it from **Scenes**:

- the editor loads the chapter (`loadChapter` in `src/sync.ts`): one full
  text download;
- `useLabelSnapshot` (`src/components/ProjectView.tsx`) calls
  `api.getChapter` twice and `api.scenes` once per attempt;
- `api.scenes` runs `sceneListing` (`worker/handlers/scenes.ts`), which, for
  every chapter in the novel, calls `reconcileChapter` (one R2 GET) and then
  GETs the same object again for its text, then splits every chapter into
  passages.

For a 30-chapter novel that is three full downloads of the open chapter and
about 60 R2 reads per chapter switch. Steps 1 and 2 remove most of it. While
a chapter is open, the editor also downloads its full text every 30 seconds
(Step 5), and project load reads every cached chapter record on the device
(Step 4).

---

## 4. Step 1: Paired R2 reads

This step makes every chapter read return text and metadata from the same R2
object, and removes the duplicate R2 GET. Step 2 depends on it.

### 4.1 The problem

`reconcileChapter` (`worker/db.ts`) always GETs the chapter's R2 object to
compare its `version` metadata with the D1 row. It reads the body only when
R2 is newer. Callers then GET the object a second time for the text
(`getChapter` in `worker/handlers/chapters.ts`, `sceneListing`, and others).

Besides costing an extra R2 operation, the second GET can see a newer object
than the one reconciled: a save that lands between the two reads makes
`getChapter` return version N's row with version N+1's text.

### 4.2 Shared read helper

Add a helper beside `reconcileChapter` in `worker/db.ts`, for example:

```ts
async function readChapter(env: Env, row: ChapterMeta): Promise<{
  row: ChapterMeta;          // reconciled row
  text: string;              // body of the object that was reconciled
  textVersion: number | null; // chapterTextVersion() of that same object
}>
```

It reconciles and returns the body of the object it reconciled against,
never a second GET. When R2 is newer and the body has already been read to
count words, it returns that text rather than reading again.

It must keep every behavior of `reconcileChapter`:

- repair D1 metadata without overriding an in-progress move,
- read the body for word counting only when R2 is newer than D1,
- update D1 only when R2 is newer,
- retry if D1 changes concurrently (each retry GETs the object again and the
  returned text comes from the final attempt),
- leave a moving chapter usable and return its current row when the move
  lock is active.

Missing R2 text is an empty chapter, as today.

`reconcileChapter` may become a thin wrapper over the helper for callers that
need only the row.

### 4.3 Consumers

Use the helper in:

- `getChapter`,
- `sceneListing`, for each chapter it reads,
- other handlers that call `reconcileChapter` and then GET the same object
  (`grep` for `reconcileChapter` in `worker/` and `worker/mcp/`).

Do not cache R2 objects across HTTP requests. The point is to reuse one read
within a request, not to keep manuscript text in D1 or in an unbounded
in-memory cache.

### 4.4 Tests

Add focused tests for:

- a normal read GETs R2 once within one request,
- a reconciled R2 version is returned with updated row metadata,
- the returned text belongs to the returned version when a save lands during
  the read,
- a concurrent D1 change is not lost,
- a move lock prevents an unsafe repair,
- missing R2 text still behaves as an empty chapter.

---

## 5. Step 2: Chapter-scoped scene-label data

This step removes the whole-novel scene scan made when opening or returning to
a chapter.

### 5.1 API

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

Add the type to `shared/types.ts`, the matching zod schema in
`src/schemas.ts`, and the matching API method in `src/api.ts`.

The response's `text`, `chapter.version` and `chapter.title` come from one
paired read (Step 1); `scenes` and `placeholders` are matched against that
text. It returns 404 for missing or deleted chapters. Authorization and route
placement follow the existing private chapter routes.

### 5.2 Worker behavior

The per-chapter part of `sceneListing` (scene sync when stale, matching
cards to passages, placeholders, and `merged_into` for recently unlinked
cards) is written inline in that function today. Move it into one function
that both `sceneListing` and the new endpoint call. Do not add a second
copy. Matching rules stay in `shared/scenes.ts` and `worker/sceneSync.ts`.

The endpoint:

- reads only the requested chapter, with the Step 1 helper;
- runs `afterChapterWrite` for that chapter when its `scenes_version` is
  behind and it is not move-locked, as `sceneListing` does;
- queries only that chapter's scene cards;
- never reads or splits other chapters.

**Cards following from another chapter.** `afterChapterWrite` can adopt a
card recently unlinked from another chapter when pasted text matches its
anchor. `sceneListing` re-syncs every chapter when any is stale so that such
a card is unlinked from its source first. The endpoint does not. If the
source chapter has not been synced yet, the card is not adopted on this
call; it is adopted on the next sync of either chapter (its next save, the
next **Scenes** listing, or the next label refresh). That difference is
accepted: it affects labels only briefly, and **Scenes** still uses the full
listing.

### 5.3 Client behavior

Update `useLabelSnapshot` to use the chapter-scoped endpoint.

On success, hold:

- the exact baseline text,
- the baseline chapter version,
- the chapter id and title,
- cards for that chapter.

The endpoint returns text and version together, so the two `api.getChapter`
calls around the listing are no longer needed for consistency. Drop them. A
retry happens only when the endpoint fails; a response is never compared
with a snapshot from a different chapter.

**Stop writing the novel-wide scene list.** Today the hook also calls
`setScenes(listing.scenes)`, which fills the `scenes` state that the
**Corkboard** and the Write view's scene peek read. A chapter-only list
there would make the **Corkboard** show one chapter's cards whenever its own
`api.scenes` load fails. So:

- the hook no longer calls `setScenes`;
- the Write view's scene peek (`scenePeek` in `ProjectView.tsx`) looks the
  card up in the label snapshot's cards, which are the only cards a label can
  open;
- the **Corkboard**, **Scenes** and **Timeline** keep loading the full
  listing themselves, as they do today.

Refresh triggers stay the same: chapter switch, return from **Scenes**, a
save that replaced text (`chapterSaved(id, true)`, from a restore or scene
move), and the passage-count change check. A routine save does not call the
endpoint, and one replacement calls it once.

### 5.4 Tests

Add or update focused tests proving:

- switching chapters requests only the new chapter's scene labels and never
  `api.scenes`,
- returning from **Scenes** refreshes the chapter snapshot once,
- routine saves do not call the endpoint,
- replacements and cross-chapter moves do refresh,
- failed loads keep the previous snapshot and retry later,
- the hook no longer changes the novel-wide `scenes` state, and the scene
  peek opens a card from the snapshot,
- the endpoint reads only the requested chapter from R2,
- the endpoint's `text`, `version` and cards agree with `sceneListing` for
  the same chapter (outside the cross-chapter case above),
- the response shape is validated by the existing zod client path.

Keep the existing `src/components/ProjectView.test.tsx` coverage, updating
its expectations from `api.scenes` to the new endpoint.

---

## 6. Step 3: Cache baseline scene parsing

This step makes repeated label refreshes cheaper.

### 6.1 What runs today

`computeSceneLabels` (`src/sceneLabels.ts`) splits both the baseline and the
edited text on every refresh (300 ms after an edit). The host in
`ChapterEditor.tsx` builds a new snapshot object, with a freshly filtered
card array, on every `snapshot()` call, and passes the editor's *current*
chapter title rather than the title the baseline was read with.

### 6.2 Snapshot identity

Extend `SceneLabelSnapshot` with `chapterId` and `baselineVersion`, and have
the host pass the title held in the label snapshot (Step 2), not the live
title. A rename then refreshes the snapshot like any other change instead of
splitting an old baseline with a new title.

### 6.3 Baseline cache

Cache the baseline's split passages and the matched eligible cards. Compare
entries by value, not object identity, since the host builds a new object on
every call. The key is:

- chapter id,
- baseline version,
- chapter title,
- the eligible cards' ids, positions and passage indexes.

Baseline text is not part of the key: within one chapter id, the baseline
version identifies it. The cache holds only passages and matched cards, never
its own copy of the text, and holds one entry per editor. The edited text is
still split on every refresh; that is the real document and cannot be cached.

### 6.4 Not in this step

Do not write a count-only replacement for `splitScenes`. It would re-implement
top-level Markdown rules (block quotes, fences, lists) outside the `marked`
lexer, and the passage-count check in `useLabelSnapshot` already re-splits
only when the text has changed, at most once a second. Revisit only if a
measurement shows that check matters.

### 6.5 Tests

- the baseline is split once for repeated refreshes of the same snapshot,
- a new baseline version, title or chapter invalidates it,
- a change to card positions or passage indexes recomputes the match,
- the cache holds one entry and is replaced on chapter change,
- labels are unchanged from the uncached path over the existing scene tests.

No timing assertion may be the only test. Correctness and invalidation must
be deterministic.

---

## 7. Step 4: Read chapter versions without loading chapter text

This step stops project prefetch from loading every cached chapter on the
device into memory.

### 7.1 What runs today

`prefetchChapters` (`src/sync.ts`) calls `chapters.versions()`
(`src/local.ts`), which `getAll()`s the `chapters` store: the full text of
every cached chapter of **every novel** on the device, to build an id →
version map for one novel.

### 7.2 IndexedDB index

Add an index on the `chapters` store over `["project_id", "version"]`, and
read one novel's versions with `openKeyCursor` over the key range for that
project. A key cursor yields each record's index key (project id and
version) and primary key (chapter id) without loading the record.

Because it is an index on the existing store, it can't drift from the cached
text: `chapters.write`, `invalidate` and `restore` keep their floor and
version checks, and the index follows every write and delete. Do not add a
separate version map.

Adding the index needs `DB_VERSION` 2. Today `onupgradeneeded` creates every
store unconditionally, which would throw on an existing database. Rewrite it
to branch on `event.oldVersion`:

- below 1: create `drafts`, `chapters` and `cache`, as now;
- below 2: create the index on `chapters` (using the upgrade transaction's
  store).

The upgrade must keep existing drafts, chapters and cache entries, and the
open-failure and blocked paths must still resolve to `null` as today.

### 7.3 Prefetch behavior

Replace `chapters.versions()` with a per-novel `chapters.versions(projectId)`
over the index. Keep everything else:

- at most four concurrent chapter downloads,
- only missing or stale versions,
- background work,
- network-error fallback unchanged,
- the epoch guard: a fetch started before `forgetChapter` cannot restore
  text.

### 7.4 Tests

- `versions(projectId)` returns only that novel's chapters and reads no
  chapter text,
- an invalidated chapter has no version until it is fetched again,
- a stale in-flight prefetch still cannot restore text,
- upgrading a version 1 database with drafts, chapters and cache entries
  keeps all of them and adds the index,
- existing `sync.test.ts` cases continue to pass.

---

## 8. Step 5: Conditional editor refreshes

This step stops the open editor downloading its full chapter text every 30
seconds when nothing has changed.

### 8.1 What runs today

The poll in `ChapterEditor.tsx` runs on the interval, on `focus` and on
`visibilitychange`, through one handler. It skips hidden documents, runs only
when the editor is quiet (not dirty, no save in flight, not blocked), calls
`api.getChapter`, and stops when `server.version <= version.current` without
touching editor state or calling `rememberSaved`. All errors are swallowed and
the next tick tries again. `refreshDraft` (the Claude draft check) runs on the
same ticks. Keep all of that; this step only replaces the request.

### 8.2 API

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

Add the type, zod schema and API client method.

The version must reflect an R2 write whose D1 metadata is stale, as
`reconcileChapter` does, but the endpoint must not download chapter text when
it is not needed. Check the object's metadata with `BUCKET.head` and fall
back to the Step 1 helper (which reads the body to count words) only when R2
is newer than D1. Return 404 for a missing or deleted chapter.

### 8.3 Editor behavior

Replace the poll's `api.getChapter(id)` with `api.chapterVersion(id)`. Call
`api.getChapter(id)` only when:

- the returned version is greater than `version.current`, and
- the editor is still quiet after the version check.

What happens after the download is unchanged: remote text goes in with
`minimalChange` if the editor still equals `text.current`, otherwise the
editor remounts with the server text; remote updates are never counted as the
author's words; unsaved writing still meets the conflict path on its next
save.

Errors from either request: as today, nothing on screen changes and the next
tick tries again, with one exception: a 401 sets **Signed out, reload to sign
in**, as the save path does. A 404 (chapter deleted elsewhere) changes
nothing here, as today. No error is treated as offline.

### 8.4 Tests

- an unchanged version makes no full text request,
- a changed version makes exactly one full text request,
- a busy editor makes no full text request and applies no remote text,
- an R2 write with stale D1 metadata is reflected in the version, without a
  body read when D1 is already current,
- a 500 or 404 changes nothing and is retried next tick; a 401 shows
  **Signed out**.

---

## 9. Verification

After each step:

- `npm test`
- `npm run typecheck`
- `npx vite build`

CI also runs the Playwright tests in `e2e/`. Run `npm run test:e2e` locally
when a step changes visible editor behavior or chapter switching (Steps 2
and 5).

Optional local measurements may compare before and after:

- chapter switch: number of API requests and R2 reads,
- project prefetch: number of full IndexedDB chapter records read,
- open chapter polling: full-chapter requests per hour when text is unchanged,
- label refresh: median milliseconds for 100 KB and 1 MB synthetic chapters.

Do not add timing thresholds to normal CI until a stable browser benchmark is
available.
