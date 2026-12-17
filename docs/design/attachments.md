# Research attachments: implementation spec

> **Status: Shipped** — Phase 3, item 5; [PR #196](https://github.com/BrendonKing32/lantern/pull/196) and [PR #208](https://github.com/BrendonKing32/lantern/pull/208).
> This is the original build spec; its numbered steps and
> descriptions of the former behavior are historical. Use the current code and README for shipped
> behavior.

Phase 3, item 5 (see [`docs/roadmap.md`](../roadmap.md)). A writer's maps, photos and source
documents live in folders outside the book today, so the story guide says "Mara's house" while the
floor plan sits in a downloads folder. This item lets them live with the book:

1. **Attachments:** images and PDFs kept with a story guide entry or a scene card, stored in R2
   beside the manuscript and included in the nightly backup.
2. **In the Story Guide and the link peek:** attach, caption, reorder and remove files on an entry,
   and see its images in the peek while writing.
3. **On scene cards:** the same on a card, with its first image shown on the card in **Scenes**.

Attachments are private, like margin notes: never in exports, review links, search, word counts or
anything sent to Claude.

Execute it **one step at a time**, each step as its own pull request. Read the whole document, then
do **only the step your issue names**. Each step must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass. If something here turns out to be wrong against the
code, say so in the pull request instead of inventing a different design.

Conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md). The
story guide is `worker/handlers/bible.ts` and `src/components/BibleView.tsx`; scene cards are
`worker/handlers/scenes.ts` and `src/components/SceneBoard.tsx` (see
[`scenes-in-text.md`](scenes-in-text.md)); the link peek is `src/components/LinkPeek.tsx`; backups
are `worker/backups.ts`.

---

## 1. Decisions (fixed; do not revisit)

1. **An attachment belongs to exactly one story guide entry or one scene card.** No shared
   library, no folders, no attaching to chapters or the novel. The same map on two entries is two
   uploads.
2. **Images (JPEG, PNG, WebP, GIF) and PDFs only.** The Worker checks the file's first bytes, not
   its name or the browser's type. SVG is refused (it can carry script). HEIC is refused with a
   message saying how to fix it, because most browsers can't show it.
3. **Lantern keeps the file exactly as uploaded.** No re-encoding, resizing or stripping of the
   original. For images, the browser makes a small thumbnail at upload time and sends it with the
   file; the Worker stores both. PDFs have no thumbnail and are shown as a named tile.
4. **Files never change after upload.** An attachment's objects are written once under its own id.
   Only its caption and position change afterwards, and those live in D1. This lets responses be
   cached forever and keeps backups' version checks simple.
5. **Limits:** 20 MB per file and 1 GB across all novels, counted from the stored originals
   (thumbnails don't count). The writer sees how much is used whenever they attach.
6. **Attachments go where their owner goes.** They are hidden while their owner is: with a novel
   in the trash, and with a scene card whose chapter is in the trash. They return when that is
   restored. Deleting a scene card or a story guide entry deletes its attachments, after the
   confirm says so. Removing one attachment deletes it after asking. There is no trash for
   attachments.
7. **Private, like margin notes.** Attachments are served only on private, Access-protected routes
   (`/api/attachments/*`), never under `/api/share/*`. They are not in exports, review links,
   search, word counts, analytics, the continuity check, the whole-book check or the MCP connector.
8. **Uploading, captioning, reordering and removing need a connection,** like other structural
   actions. Viewing works offline for whatever the browser has already cached.
9. **No new colours.** Thumbnails and tiles use the existing panel and border tokens, and must
   stay readable in every theme, light Parchment included.

## 2. Glossary

| Term | Meaning |
|---|---|
| **Attachment** | One image or PDF on one story guide entry or scene card, with a name and an optional caption. |
| **Owner** | The entry or card an attachment belongs to. |
| **Original** | The file exactly as the writer uploaded it. |
| **Thumbnail** | A small WebP or JPEG copy of an image, made by the browser at upload. |
| **First image** | The image attachment with the lowest position on an owner: the one shown on a card and first in the peek. |
| **Orphan object** | An attachment object in R2 with no row in D1, left by an upload or delete that didn't finish. |

## 3. Migrations

The shipped migration is `migrations/0027_attachments.sql`; that number is historical. Steps 2
and 3 need no migration. Each migration starts with a one-line comment saying why it exists. The
new table goes in `TABLES` in `worker/backups.ts`, with its `DELETE` placed before the tables it
references (`scenes`, `bible_entries`, `projects`).

---

## 4. Step 1: storing and serving attachments

This step is the Worker, the types and the client API only. No UI.

### 4.1 Data (`0027_attachments.sql`, section 3)

```sql
-- Keep the images and PDFs a writer attaches to story guide entries and scene cards.
CREATE TABLE attachments (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  entry_id      TEXT REFERENCES bible_entries(id),
  scene_id      TEXT REFERENCES scenes(id),
  name          TEXT NOT NULL,                -- the file's name as uploaded, cleaned
  caption       TEXT NOT NULL DEFAULT '',
  content_type  TEXT NOT NULL,                -- from the file's first bytes (4.3)
  bytes         INTEGER NOT NULL,             -- size of the original
  width         INTEGER,                      -- images only, as the browser measured them
  height        INTEGER,
  has_thumb     INTEGER NOT NULL DEFAULT 0,
  position      INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  CHECK ((entry_id IS NULL) <> (scene_id IS NULL))
);
CREATE INDEX idx_attachments_entry ON attachments(entry_id, position);
CREATE INDEX idx_attachments_scene ON attachments(scene_id, position);
CREATE INDEX idx_attachments_project ON attachments(project_id);
```

R2 keys, added to `worker/db.ts` beside `chapterKey`:

```ts
export const attachmentKey = (projectId: string, id: string) => `projects/${projectId}/attachments/${id}`;
export const attachmentThumbKey = (projectId: string, id: string) => `projects/${projectId}/attachments/${id}.thumb`;
```

Both live in `BUCKET`, so the nightly backup copies them with no change to `copyManuscripts`
(section 4.7).

### 4.2 Types (`shared/types.ts`, `src/schemas.ts`)

```ts
export type AttachmentKind = "image" | "pdf";
export interface Attachment {
  id: string;
  project_id: string;
  entry_id: string | null;
  scene_id: string | null;
  name: string;
  caption: string;
  kind: AttachmentKind;          // derived from content_type
  content_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  has_thumb: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}
export interface AttachmentUsage { used: number; limit: number; per_file: number }
```

### 4.3 Uploading: `POST /api/projects/:id/attachments`

A `multipart/form-data` body with:

| Field | Required | Meaning |
|---|---|---|
| `file` | yes | The original. |
| `thumb` | images | The thumbnail (5.2). Ignored for PDFs. |
| `entry_id` or `scene_id` | exactly one | The owner, which must belong to this novel and be visible (4.4). |
| `width`, `height` | images | Whole numbers from 1 to 50 000. |
| `caption` | no | Up to 200 characters, trimmed. |

The Worker:

1. Checks the owner is in this novel and visible (4.4): a deleted entry, a card in a deleted
   chapter, a deleted novel or an owner from another novel is 404. A card whose chapter is mid-move (`moving_until`) is fine: attachments don't
   touch chapter text.
2. Reads the first 16 bytes of `file` and sets `content_type` from them, refusing anything else with
   415:
   - `FF D8 FF` → `image/jpeg`; `89 50 4E 47 0D 0A 1A 0A` → `image/png`; `GIF87a`/`GIF89a` →
     `image/gif`; `RIFF????WEBP` → `image/webp`; `%PDF-` → `application/pdf`.
   - An `ftyp` box naming `heic`, `heix`, `mif1` or `msf1` gets: "Lantern can't show HEIC photos.
     Export it as JPEG (on iPhone: Settings › Camera › Formats › Most Compatible) and attach that."
   - Anything else, SVG included: "Lantern attaches images (JPEG, PNG, WebP, GIF) and PDFs."
3. Refuses a file over 20 MB with 413 ("That file is ‹size›. Attachments can be up to 20 MB."),
   and refuses with 413 when it would take the total over 1 GB ("Attachments are using ‹used› of
   1 GB. Remove some to make room."). The total is `SUM(bytes)` over every row, trashed novels
   included, since their files still take space.
4. For images, requires `thumb` to be JPEG or WebP (same byte check) and at most 300 KB; otherwise
   400. A missing thumbnail is allowed (`has_thumb = 0`) so an upload from a browser that can't
   decode the image still works; the UI then shows the original scaled down.
5. Cleans `name`: the file name's last path segment, control characters removed, trimmed, at most
   120 characters, falling back to "Attachment".
6. Writes the original, then the thumbnail, to R2 with `httpMetadata.contentType` and
   `customMetadata: { name }`, then inserts the row with `position` one past the owner's highest,
   and bumps `projects.updated_at`, in one batch. If the insert fails, it deletes both objects
   before returning the error. Objects left by a crash between the two are orphans (4.6).
7. Returns `201` with the `Attachment`.

The Worker reads the form with `req.formData()`. At 20 MB plus a thumbnail this fits in a Worker's
memory; don't raise the limit without moving to a streamed upload.

### 4.4 Reading

| Route | Returns |
|---|---|
| `GET /api/projects/:id/attachments` | Every attachment in the novel, ordered by owner then `position`. One list per novel keeps the Story Guide and **Scenes** to one request, cached like the story guide list. |
| `GET /api/attachments/usage` | `AttachmentUsage`. |
| `GET /api/attachments/:id` | The original. `?download=1` sets `Content-Disposition: attachment`. |
| `GET /api/attachments/:id/thumb` | The thumbnail; 404 when `has_thumb` is 0. |

**Visibility.** An attachment is visible only while its owner is, using the owner's own rule:

- An entry's attachment: the entry has `deleted_at IS NULL` and its novel isn't deleted.
- A card's attachment: the card passes `VISIBLE` in `worker/handlers/scenes.ts`, so a card in a
  deleted chapter hides its attachments, and they return when the chapter is restored. Export that
  condition (or a helper built on it) and reuse it rather than copying the SQL.

Every route in this section, and the list, apply this rule. An attachment that isn't visible is 404
on every route and isn't in the list. Its file still counts toward the 1 GB total (decision 5).

File responses set:

- `Content-Type` from the row, never from the request.
- `Content-Disposition: inline; filename*=UTF-8''‹encoded name›` (or `attachment` with
  `?download=1`).
- `X-Content-Type-Options: nosniff`.
- `Cache-Control: private, max-age=31536000, immutable` (decision 4). `private` keeps shared caches
  from holding a file that sits behind Access.
- For images: `Content-Security-Policy: default-src 'none'; sandbox`. PDFs get no
  `Content-Security-Policy`, because Chrome refuses to show a sandboxed PDF and its viewer runs
  under its own policy. The file is the writer's own, behind Access, checked as a PDF by its bytes.
- `ETag` from the R2 object, and `304` for a matching `If-None-Match`.

### 4.5 Changing and removing

- `PATCH /api/attachments/:id` takes `caption` (up to 200 characters). Bumps `updated_at`.
- `PUT /api/attachments/order` takes `{ entry_id | scene_id, ids }`: every attachment of that owner,
  in the new order. Anything else in `ids` (missing, extra or another owner's) is 409 "The
  attachments changed. Reload and try again." Positions become `0..n-1` in one batch.
- `DELETE /api/attachments/:id` deletes the row, then both objects. A failed object delete is
  logged and left for the sweep; the request still succeeds, because the row is gone.
- **Owners take their attachments with them.** `deleteScene` adds
  `DELETE FROM attachments WHERE scene_id = ?` to its batch *before* the scene's own `DELETE` (D1
  enforces foreign keys), and only when the scene's delete went through; then it deletes the
  objects as above. Put the attachments `DELETE` in the batch guarded by the same conditions as
  the scene's (wrap it as `WHERE scene_id = ? AND EXISTS (SELECT 1 FROM scenes WHERE id = ? AND
  ‹the same move-lock condition›)`), so a refused scene delete keeps its attachments.
  `deleteEntry` does the same for `entry_id` (entries are soft-deleted and nothing restores them,
  so their attachments go).
- `deleteProject`, `restoreProject`, `deleteChapter` and `restoreChapter` are unchanged:
  attachments are hidden and shown with their owner by the visibility rule (4.4), never deleted.

### 4.6 Orphans

Add `sweepAttachmentObjects(env)` to the scheduled run, after `cleanupIncompleteMilestones` and
before `createBackup`, so the backup that follows is clean. It lists `BUCKET` objects whose key
matches `projects/*/attachments/*`, and deletes any uploaded more than 24 hours ago whose
attachment id has no row. Its failure is logged and must not stop the backup, the same way the
milestone cleanup is chained.

### 4.7 Backups

- Add `"attachments"` to `TABLES` after `"scenes"`, and `DELETE FROM "attachments";` to the export
  before `DELETE FROM "scenes";`.
- Attachment objects are copied by the existing loop over `BUCKET`. Each attachment is up to two
  objects, and the backup copies every object every night: at the 1 GB limit that is about 30 GB
  held across 30 days of backups. Say this in the README's **Backups** section, and that the
  restore script restores attachments with the manuscript.
- Extend `manifest.json` with `attachment_count` (rows) so a restore can be checked. Keep
  `format: 1`: the field is additive.

### 4.8 Client API (`src/api.ts`)

`listAttachments(projectId)`, `attachmentUsage()`, `uploadAttachment(projectId, owner, file,
thumb?, size?, caption?)`, `updateAttachment(id, caption)`, `reorderAttachments(owner, ids)`,
`deleteAttachment(id)`, plus `attachmentUrl(id)` and `attachmentThumbUrl(id)` for `src`
attributes. Add `local.attachments(projectId)` and `local.setAttachments(projectId, list)` to
`src/local.ts` beside `bible`/`scenes`, so the list shows offline.

### 4.9 Tests

- Upload: each accepted type by its bytes with a misleading name and type; SVG, HEIC (its own
  message), plain text and an empty file refused; the per-file and total limits with trashed novels
  counted; thumbnail rules; owners from another novel, deleted entries and deleted novels refused;
  name cleaning; positions appended per owner.
- A failed insert leaves no objects behind.
- Serving: headers for an image and a PDF, `?download=1`, `304` on `If-None-Match`, 404 for a
  deleted entry or novel, and the thumbnail route when there is none.
- A card in a deleted chapter: its attachments are 404 on every route and missing from the list,
  and come back after the chapter is restored. The same for a novel in the trash.
- Caption limits; reorder with missing, extra and foreign ids refused.
- Deleting a scene card and an entry removes their rows and objects; a scene delete refused by the
  move lock keeps its attachments.
- The sweep deletes old orphans and leaves young ones and every object with a row.
- Backups: the table is exported and restorable, the objects are copied, the manifest counts them.
- **Privacy** (extend `worker/notesPrivacy.test.ts`): with an attachment named and captioned
  "Private map", the attachment never appears in `/api/share/*` responses, in a review link's
  chapters or project listing, in `findMatches` search results, in the chapter and whole-book check
  inputs, or in any MCP tool's output; and `GET /api/share/:token/…` has no route that reaches an
  attachment. The export code builds from chapters only: add a test in `src/export` that a novel
  with attachments exports the same bytes as one without, beside `src/export/notesPrivacy.test.ts`.

---

## 5. Step 2: attachments in the Story Guide and the link peek

### 5.1 The attachment strip (`src/components/AttachmentStrip.tsx`)

One component, used here and in step 3:

```ts
interface Props {
  owner: { entry_id: string } | { scene_id: string };
  attachments: Attachment[];      // this owner's, in position order
  offline: boolean;
  onChange: (next: Attachment[]) => void;
}
```

- A row of tiles in position order. An image tile shows its thumbnail (or the original scaled
  down when there is none), with `loading="lazy"` and `alt` set to the caption, else the name. A
  PDF tile shows a document glyph, the name and the size ("2.4 MB").
- **Attach** opens a file picker (`accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"`,
  several files allowed). Files can also be dropped on the strip. Each upload shows its progress
  in its tile; a refused file shows the Worker's message in the tile with **Dismiss**. Files upload
  one at a time, in the order chosen.
- Under the strip, quietly: "Attachments are private: they're not in exports, review links or
  search. 120 MB of 1 GB used."
- Selecting a tile opens the viewer (5.2). Each tile's menu has **Edit caption**, **Move left**,
  **Move right**, **Download** and **Remove…** ("Remove ‘harbour-map.jpg’? It can't be restored.").
  Reordering by drag is welcome if it's cheap with what `SceneBoard` already uses; the menu items
  are required either way, for the keyboard.
- Offline: **Attach** and the menu's changing items are disabled with "Connect to the internet to
  change attachments." Tiles still show what the browser has cached; anything else shows its name.

### 5.2 Making thumbnails (`src/attachmentThumb.ts`)

```ts
export async function makeThumbnail(file: File): Promise<{ thumb: Blob; width: number; height: number } | null>;
```

`createImageBitmap(file)` (which honours EXIF orientation), scaled so the long side is at most
480 px, drawn to a canvas and encoded with `toBlob("image/webp", 0.8)`. If the browser returns
something other than WebP, encode as `image/jpeg` at 0.82. Returns `null` when the browser can't
decode the file; the upload then goes ahead without a thumbnail. GIFs use their first frame.

### 5.3 The viewer (`src/components/AttachmentViewer.tsx`)

A modal dialog over the page:

- Images at full size, fitted to the window, with the caption and name below, **Previous** and
  **Next** (and the arrow keys) through the owner's attachments, **Download**, and **Close** (Esc).
  Focus returns to the tile on close.
- PDFs open in a new tab at `attachmentUrl(id)`, since the browser's own viewer does this better
  than an embed. The tile says so in its title: "Opens in a new tab".

### 5.4 The Story Guide (`BibleView.tsx`)

- The entry editor shows the strip under the notes, headed **Attachments**.
- The entry list shows a small count after an entry's name when it has any ("3 attachments" as
  the accessible label, a paperclip glyph visually).
- Deleting an entry with attachments says so in its confirm: "Delete ‘Mara’? Its 3 attachments
  will be deleted too."
- The project view loads `listAttachments` with the story guide and keeps it in step with
  `onChange`, caching it with `local.setAttachments`.

### 5.5 The link peek (`LinkPeek.tsx`)

- Under the entry's notes, the entry's **images** as thumbnails in position order, up to six, then
  "and 4 more" opening the entry in the Story Guide. Selecting one opens the viewer over the
  editor; closing it returns focus to the peek.
- PDFs are listed by name below the images, each opening in a new tab.
- No attaching from the peek: it stays a glance. **Edit in the story guide** is the way in.
- The peek receives the entry's attachments as a prop from the project view's list, so it makes no
  request of its own and works offline from the cache.

### 5.6 README

Under **Using it**, in the Story Guide section: how to attach, the limits, that files are kept
exactly as uploaded, that attachments are private, and that they're in the nightly backup.

### 5.7 Tests

- `makeThumbnail`: long side scaled to 480 px, small images not upscaled, the JPEG fallback, `null`
  on an undecodable file (mock `createImageBitmap` and the canvas).
- The strip: tiles for images and PDFs, upload progress and a refused file's message, caption,
  move left and right, remove after confirm, everything disabled offline.
- The viewer: next and previous, stopping at the first and last, Esc, focus return.
- The peek: images first and capped at six with "and N more", PDFs listed, nothing when there are
  none.
- The entry delete confirm names the attachment count.

---

## 6. Step 3: attachments on scene cards

### 6.1 The Scenes view (`SceneBoard.tsx`)

- The card editor shows the strip (5.1) under the card's fields, headed **Attachments**.
- A card with an image shows its **first image** as a small thumbnail at the card's top right,
  fixed size and cropped to fill (`object-fit: cover`), with `alt=""` since the card's title says
  what it is. Selecting the thumbnail opens the viewer on that card's attachments; selecting the
  card elsewhere still opens the card.
- A card with attachments but no image shows the paperclip and count instead.
- Deleting a card with attachments says so in its confirm, as in 5.4.
- The corkboard, the Timeline view and the chapter's scene list show the paperclip and count only,
  not thumbnails, so they stay compact.
- Phone width: the thumbnail and count show as on the desk; the strip in the card editor wraps.

### 6.2 Moving cards

Attachments belong to the card, not to its chapter or passage, so `moveScene`, reordering,
unassigning and arranging need no change. Add a test that moving an in-text card to another
chapter keeps its attachments.

### 6.3 README

Under **Using it**, in the Scenes section: attachments on cards, and the thumbnail on the card.

### 6.4 Tests

- The board shows the first image's thumbnail, the count for PDF-only cards and nothing for cards
  without attachments; the thumbnail opens the viewer on the card's attachments.
- The card delete confirm names the attachment count.
- The corkboard and Timeline show the count only.
- Moving a card keeps its attachments (Worker test, real SQL).

---

## 7. Build order

| Step | PR | Depends on |
|---|---|---|
| 1 | Storing and serving attachments | `main` |
| 2 | Attachments in the Story Guide and the link peek | 1 |
| 3 | Attachments on scene cards | 2 (the strip and viewer) |

Each PR body names its step and ends with `Fixes #<issue>`.
