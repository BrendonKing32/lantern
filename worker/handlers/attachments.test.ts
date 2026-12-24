import { describe, expect, it } from "vitest";
import worker, { type Env } from "../index";
import { deleteAttachmentObjects, sweepAttachmentObjects } from "./attachments";
import { memoryR2, sqliteD1 } from "../testing/d1";

type StoredObject = {
  bytes: Uint8Array;
  contentType: string;
  uploaded: Date;
  etag: string;
};

function bucket() {
  const objects = new Map<string, StoredObject>();
  let version = 0;
  const result = {
    objects,
    async get(key: string) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        key,
        body: new Response(object.bytes).body,
        text: async () => new TextDecoder().decode(object.bytes),
        arrayBuffer: async () => object.bytes.slice().buffer,
        httpMetadata: { contentType: object.contentType },
        httpEtag: object.etag,
        uploaded: object.uploaded,
        size: object.bytes.byteLength,
      };
    },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return {
        objects: [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, object]) => ({
          key, uploaded: object.uploaded,
        })),
        truncated: false,
        cursor: undefined,
      };
    },
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      const data = value instanceof Uint8Array ? value.slice() : new Uint8Array(value as ArrayBuffer);
      version++;
      objects.set(key, {
        bytes: data,
        contentType: options?.httpMetadata?.contentType ?? "application/octet-stream",
        uploaded: new Date(),
        etag: `"attachment-${version}"`,
      });
      return { key };
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
  };
  return result as unknown as R2Bucket & typeof result;
}

function setup() {
  const DB = sqliteD1();
  const BUCKET = bucket();
  const ts = "2026-01-01T00:00:00.000Z";
  DB.raw.exec(`
    INSERT INTO projects (id, title, created_at, updated_at) VALUES
      ('p', 'Book', '${ts}', '${ts}'), ('other', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES
      ('c', 'p', 'Chapter', 0, '${ts}', '${ts}'), ('other-c', 'other', 'Chapter', 0, '${ts}', '${ts}');
    INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at) VALUES
      ('s', 'p', 'c', 'Scene', 0, '${ts}', '${ts}'), ('other-s', 'other', 'other-c', 'Scene', 0, '${ts}', '${ts}');
    INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES
      ('e', 'p', 'place', 'Place', '${ts}', '${ts}'),
      ('other-e', 'other', 'place', 'Other place', '${ts}', '${ts}');
  `);
  const env = {
    DB,
    BUCKET,
    ASSETS: { fetch: async () => new Response() },
    DEV_BYPASS: "true",
  } as unknown as Env;
  const request = (method: string, path: string, data?: BodyInit) =>
    worker.fetch(new Request(`https://lantern.test${path}`, {
      method,
      headers: data && !(data instanceof FormData) ? { "content-type": "application/json" } : undefined,
      body: data,
    }), env);
  return { DB, BUCKET, env, request };
}

function form(
  bytes: Uint8Array,
  name = "upload.bin",
  fields: Record<string, string> = { entry_id: "e" },
  thumb?: Uint8Array,
): FormData {
  const data = new FormData();
  data.append("file", new Blob([bytes]), name);
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  if (thumb) data.append("thumb", new Blob([thumb]), "thumb.jpg");
  return data;
}

const signatures = [
  ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0])],
  ["image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/gif", new TextEncoder().encode("GIF89a")],
  ["image/webp", new TextEncoder().encode("RIFF0000WEBP")],
  ["application/pdf", new TextEncoder().encode("%PDF-1.7")],
] as const;

describe("attachment storage", () => {
  it("recognizes supported formats from bytes and appends positions per owner", async () => {
    const { request } = setup();
    for (const [position, [contentType, bytes]] of signatures.entries()) {
      const fields: Record<string, string> = contentType.startsWith("image/")
        ? { entry_id: "e", width: "120", height: "80" }
        : { entry_id: "e" };
      const response = await request("POST", "/api/projects/p/attachments", form(bytes, "wrong-name.txt", fields));
      expect(response.status).toBe(201);
      const attachment = await response.json() as { content_type: string; kind: string; position: number; name: string };
      expect(attachment).toMatchObject({
        content_type: contentType,
        kind: contentType === "application/pdf" ? "pdf" : "image",
        position,
        name: "wrong-name.txt",
      });
    }
  });

  it("rejects unsupported, empty and HEIC files and enforces owner and thumbnail rules", async () => {
    const { request } = setup();
    const unsupported = [
      [new TextEncoder().encode("<svg></svg>"), "Lantern attaches images"],
      [new TextEncoder().encode("plain text"), "Lantern attaches images"],
      [new Uint8Array(), "Lantern attaches images"],
      [new TextEncoder().encode("0000ftypheic0000"), "Lantern can't show HEIC photos"],
    ] as const;
    for (const [bytes, message] of unsupported) {
      const response = await request("POST", "/api/projects/p/attachments", form(bytes));
      expect(response.status).toBe(415);
      expect(await response.text()).toContain(message);
    }
    const foreign = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "x.jpg", {
      entry_id: "other-e", width: "1", height: "1",
    }));
    expect(foreign.status).toBe(404);
    const deleted = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "x.jpg", {
      entry_id: "deleted", width: "1", height: "1",
    }));
    expect(deleted.status).toBe(404);

    const badThumb = form(signatures[0][1], "x.jpg", { entry_id: "e", width: "1", height: "1" }, new TextEncoder().encode("bad"));
    const thumbnail = await request("POST", "/api/projects/p/attachments", badThumb);
    expect(thumbnail.status).toBe(400);

    const largeThumb = new Uint8Array(300 * 1024 + 1);
    largeThumb.set(new TextEncoder().encode("RIFF0000WEBP"));
    const tooLargeThumb = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "x.jpg", {
      entry_id: "e", width: "1", height: "1",
    }, largeThumb));
    expect(tooLargeThumb.status).toBe(400);

    const missingThumb = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "x.jpg", {
      entry_id: "e", width: "1", height: "1",
    }));
    expect(missingThumb.status).toBe(201);
    expect((await missingThumb.json() as { has_thumb: boolean }).has_thumb).toBe(false);
  });

  it("cleans file names, limits file sizes, and hides deleted owners", async () => {
    const { DB, request } = setup();
    const named = await request("POST", "/api/projects/p/attachments", form(signatures[0][1],
      "C:\\folder\\Private\u0000 map.jpg", { entry_id: "e", width: "1", height: "1" }));
    expect(named.status).toBe(201);
    const attachment = await named.json() as { id: string; name: string };
    expect(attachment.name).toBe("Private map.jpg");

    const overLimit = new Uint8Array(20 * 1024 * 1024 + 1);
    overLimit.set(signatures[0][1]);
    const tooLarge = await request("POST", "/api/projects/p/attachments",
      form(overLimit, "large.jpg", { entry_id: "e", width: "1", height: "1" }));
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.text()).toContain("Attachments can be up to 20 MB");

    DB.raw.prepare("UPDATE bible_entries SET deleted_at = '2026' WHERE id = 'e'").run();
    expect((await request("GET", `/api/attachments/${attachment.id}`)).status).toBe(404);
    expect((await request("GET", "/api/projects/p/attachments")).status).toBe(200);
    DB.raw.prepare("UPDATE projects SET deleted_at = '2026' WHERE id = 'p'").run();
    expect((await request("GET", `/api/attachments/${attachment.id}`)).status).toBe(404);
    expect((await request("GET", "/api/projects/p/attachments")).status).toBe(404);
  });

  it("serves private originals and thumbnails, supports captions, reordering and deletion", async () => {
    const { request, BUCKET, env } = setup();
    const first = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "Map.jpg", {
      entry_id: "e", width: "640", height: "480", caption: "  Map  ",
    }, new TextEncoder().encode("RIFF0000WEBP")));
    const firstAttachment = await first.json() as { id: string; caption: string; has_thumb: boolean };
    expect(firstAttachment).toMatchObject({ caption: "Map", has_thumb: true });

    const second = await request("POST", "/api/projects/p/attachments", form(signatures[4][1], "Source.pdf"));
    const secondAttachment = await second.json() as { id: string };
    const listing = await request("GET", "/api/projects/p/attachments");
    expect(await listing.json()).toHaveLength(2);
    expect(await (await request("GET", "/api/attachments/usage")).json()).toMatchObject({
      used: signatures[0][1].byteLength + signatures[4][1].byteLength,
    });

    const image = await request("GET", `/api/attachments/${firstAttachment.id}`);
    expect(image.headers.get("content-type")).toBe("image/jpeg");
    expect(image.headers.get("content-disposition")).toContain("inline;");
    expect(image.headers.get("cache-control")).toBe("private, max-age=2592000, immutable");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(image.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    const etag = image.headers.get("etag")!;
    const conditional = await worker.fetch(new Request(
      `https://lantern.test/api/attachments/${firstAttachment.id}`,
      { headers: { "If-None-Match": etag } },
    ), env);
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(etag);

    const pdf = await request("GET", `/api/attachments/${secondAttachment.id}?download=1`);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain("attachment;");
    expect(pdf.headers.get("content-security-policy")).toBeNull();
    const thumb = await request("GET", `/api/attachments/${firstAttachment.id}/thumb`);
    expect(thumb.headers.get("content-type")).toBe("image/webp");
    expect(thumb.headers.get("cache-control")).toBe("private, max-age=2592000, immutable");
    expect((await request("GET", `/api/attachments/${secondAttachment.id}/thumb`)).status).toBe(404);

    const caption = await request("PATCH", `/api/attachments/${firstAttachment.id}`, JSON.stringify({ caption: "  New caption " }));
    expect((await caption.json() as { caption: string }).caption).toBe("New caption");
    const reordered = await request("PUT", "/api/attachments/order", JSON.stringify({
      entry_id: "e", ids: [secondAttachment.id, firstAttachment.id],
    }));
    expect(reordered.status).toBe(200);
    const missing = await request("PUT", "/api/attachments/order", JSON.stringify({
      entry_id: "e", ids: [firstAttachment.id],
    }));
    expect(missing.status).toBe(409);
    const foreign = await request("PUT", "/api/attachments/order", JSON.stringify({
      entry_id: "e", ids: [firstAttachment.id, "foreign"],
    }));
    expect(foreign.status).toBe(409);
    const longCaption = await request("PATCH", `/api/attachments/${firstAttachment.id}`,
      JSON.stringify({ caption: "x".repeat(201) }));
    expect(longCaption.status).toBe(400);
    const reorderedList = await request("GET", "/api/projects/p/attachments");
    expect(await reorderedList.json()).toMatchObject([
      { id: secondAttachment.id, position: 0 },
      { id: firstAttachment.id, position: 1 },
    ]);

    expect((await request("DELETE", `/api/attachments/${firstAttachment.id}`)).status).toBe(200);
    expect(BUCKET.objects.has(`projects/p/attachments/${firstAttachment.id}`)).toBe(false);
    expect(BUCKET.objects.has(`projects/p/attachments/${firstAttachment.id}.thumb`)).toBe(false);
  });

  it("counts trashed novels toward the total limit and cleans failed writes", async () => {
    const { DB, request, BUCKET } = setup();
    DB.raw.prepare(`INSERT INTO attachments
      (id, project_id, entry_id, name, content_type, bytes, position, created_at, updated_at)
      VALUES ('old', 'other', 'other-e', 'Old', 'application/pdf', ?, 0, '2026', '2026')`)
      .run(1024 * 1024 * 1024 - 1);
    DB.raw.prepare("UPDATE projects SET deleted_at = '2026' WHERE id = 'other'").run();
    const full = await request("POST", "/api/projects/p/attachments", form(signatures[4][1]));
    expect(full.status).toBe(413);
    expect(await full.text()).toContain("Attachments are using");

    DB.raw.prepare("DELETE FROM attachments WHERE id = 'old'").run();
    DB.raw.exec(`CREATE TRIGGER reject_attachment BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'no insert'); END`);
    const failed = await request("POST", "/api/projects/p/attachments", form(signatures[4][1]));
    expect(failed.status).toBe(500);
    expect(BUCKET.objects.size).toBe(0);
  });

  it("deletes entry and scene attachments only when their owners are deleted", async () => {
    const { DB, request, BUCKET } = setup();
    for (const [id, entryId, sceneId] of [["from-entry", "e", null], ["from-scene", null, "s"]] as const) {
      DB.raw.prepare(`INSERT INTO attachments
        (id, project_id, entry_id, scene_id, name, content_type, bytes, position, created_at, updated_at)
        VALUES (?, 'p', ?, ?, ?, 'application/pdf', 4, 0, '2026', '2026')`).run(id, entryId, sceneId, id);
      await BUCKET.put(`projects/p/attachments/${id}`, new Uint8Array([1]));
    }

    expect((await request("DELETE", "/api/bible/e")).status).toBe(200);
    expect(DB.raw.prepare("SELECT id FROM attachments WHERE id = 'from-entry'").get()).toBeUndefined();
    expect(BUCKET.objects.has("projects/p/attachments/from-entry")).toBe(false);
    DB.raw.prepare("UPDATE chapters SET moving_until = ? WHERE id = 'c'").run(new Date(Date.now() + 60_000).toISOString());
    expect((await request("DELETE", "/api/scenes/s")).status).toBe(423);
    expect(DB.raw.prepare("SELECT id FROM attachments WHERE id = 'from-scene'").get()).toEqual({ id: "from-scene" });
    expect(BUCKET.objects.has("projects/p/attachments/from-scene")).toBe(true);

    DB.raw.prepare("UPDATE chapters SET moving_until = NULL WHERE id = 'c'").run();
    expect((await request("DELETE", "/api/scenes/s")).status).toBe(200);
    expect(DB.raw.prepare("SELECT id FROM attachments WHERE id = 'from-scene'").get()).toBeUndefined();
    expect(BUCKET.objects.has("projects/p/attachments/from-scene")).toBe(false);

    DB.raw.prepare(`INSERT INTO scenes (id, project_id, chapter_id, title, position, created_at, updated_at)
      VALUES ('empty-scene', 'p', 'c', 'Empty', 1, '2026', '2026')`).run();
    expect((await request("DELETE", "/api/scenes/empty-scene")).status).toBe(200);
  });

  it("hides scene attachments when their chapter is in Recently deleted", async () => {
    const { DB, request } = setup();
    DB.raw.prepare(`INSERT INTO attachments
      (id, project_id, scene_id, name, content_type, bytes, position, created_at, updated_at)
      VALUES ('chapter-attachment', 'p', 's', 'Map', 'image/jpeg', 42, 0, '2026', '2026')`).run();
    DB.raw.prepare("UPDATE chapters SET deleted_at = '2026' WHERE id = 'c'").run();

    expect((await request("GET", "/api/projects/p/attachments")).status).toBe(200);
    expect(await (await request("GET", "/api/projects/p/attachments")).json()).toEqual([]);
    expect((await request("GET", "/api/attachments/chapter-attachment")).status).toBe(404);
    const upload = await request("POST", "/api/projects/p/attachments", form(signatures[0][1], "x.jpg", {
      scene_id: "s", width: "1", height: "1",
    }));
    expect(upload.status).toBe(404);
  });

  it("sweeps only attachment objects older than a day without a database row", async () => {
    const { DB, env, BUCKET } = setup();
    const now = Date.now();
    await BUCKET.put("projects/p/attachments/old", new Uint8Array([1]));
    await BUCKET.put("projects/p/attachments/old.thumb", new Uint8Array([1]));
    await BUCKET.put("projects/p/attachments/young", new Uint8Array([1]));
    await BUCKET.put("projects/p/attachments/present", new Uint8Array([1]));
    await BUCKET.put("projects/p/chapters/old.md", new Uint8Array([1]));
    for (const key of ["projects/p/attachments/old", "projects/p/attachments/old.thumb", "projects/p/attachments/present"]) {
      BUCKET.objects.get(key)!.uploaded = new Date(now - 25 * 60 * 60 * 1000);
    }
    DB.raw.prepare(`INSERT INTO attachments
      (id, project_id, entry_id, name, content_type, bytes, position, created_at, updated_at)
      VALUES ('present', 'p', 'e', 'Present', 'application/pdf', 1, 0, '2026', '2026')`).run();

    await sweepAttachmentObjects(env, now);
    expect(BUCKET.objects.has("projects/p/attachments/old")).toBe(false);
    expect(BUCKET.objects.has("projects/p/attachments/old.thumb")).toBe(false);
    expect(BUCKET.objects.has("projects/p/attachments/young")).toBe(true);
    expect(BUCKET.objects.has("projects/p/attachments/present")).toBe(true);
    expect(BUCKET.objects.has("projects/p/chapters/old.md")).toBe(true);
  });
});

describe("deleteAttachmentObjects", () => {
  function stored(count: number) {
    const BUCKET = memoryR2();
    const attachments = Array.from({ length: count }, (_, index) => ({ id: `a${index}`, project_id: "p" }));
    for (const { id } of attachments) {
      BUCKET.objects.set(`projects/p/attachments/${id}`, "original");
      BUCKET.objects.set(`projects/p/attachments/${id}.thumb`, "thumb");
    }
    BUCKET.objects.set("projects/p/attachments/kept", "original");
    return { BUCKET, env: { BUCKET } as unknown as Env, attachments };
  }

  it("deletes every original and thumbnail in one call when they fit", async () => {
    const { BUCKET, env, attachments } = stored(3);
    await deleteAttachmentObjects(env, attachments);
    expect(BUCKET.deleteCalls).toHaveLength(1);
    expect(BUCKET.deleteCalls[0]).toHaveLength(6);
    expect([...BUCKET.objects.keys()]).toEqual(["projects/p/attachments/kept"]);
  });

  it("deletes more than 1000 keys in chunks of at most 1000", async () => {
    const { BUCKET, env, attachments } = stored(1201);
    await deleteAttachmentObjects(env, attachments);
    expect(BUCKET.deleteCalls.map((keys) => keys.length)).toEqual([1000, 1000, 402]);
    expect([...BUCKET.objects.keys()]).toEqual(["projects/p/attachments/kept"]);
  });

  it("makes no call when there is nothing to delete", async () => {
    const { BUCKET, env } = stored(0);
    await deleteAttachmentObjects(env, []);
    expect(BUCKET.deleteCalls).toEqual([]);
  });

  it("logs a failed chunk and still deletes the others", async () => {
    const { BUCKET, env, attachments } = stored(600);
    BUCKET.failDeletes = /\/a0$/;
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    try {
      await expect(deleteAttachmentObjects(env, attachments)).resolves.toBeUndefined();
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(1);
    expect(BUCKET.objects.has("projects/p/attachments/a0")).toBe(true);
    expect(BUCKET.objects.has("projects/p/attachments/a499.thumb")).toBe(true);
    expect(BUCKET.objects.has("projects/p/attachments/a500")).toBe(false);
    expect(BUCKET.objects.has("projects/p/attachments/a599.thumb")).toBe(false);
  });
});
