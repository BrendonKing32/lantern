import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import { readImportFile } from "../../src/import/read";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-12-01T00:00:00.000Z";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255]);

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    INSERT INTO projects (id, title, created_at, updated_at) VALUES
      ('p', 'The Lamplighter', '${ts}', '${ts}'),
      ('q', 'The Lamplighter', '2026-12-02T00:00:00.000Z', '${ts}'),
      ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';
    UPDATE projects SET archived_at = '${ts}' WHERE id = 'q';
    INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('a1', 'p', 'Act One: Dusk', 0, '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, act_id, title, synopsis, position, version, created_at, updated_at, deleted_at) VALUES
      ('c1', 'p', 'a1', 'The Harbour?', 'Mara arrives.', 0, 3, '${ts}', '${ts}', NULL),
      ('c2', 'p', 'a1', 'Oil', '', 1, 1, '${ts}', '${ts}', NULL),
      ('cx', 'p', NULL, 'Cut', '', 2, 1, '${ts}', '${ts}', '${ts}'),
      ('q1', 'q', NULL, 'Only', '', 0, 1, '${ts}', '${ts}', NULL),
      ('g1', 'gone', NULL, 'Lost', '', 0, 1, '${ts}', '${ts}', NULL);
    INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES
      ('e1', 'p', 'character', 'Mara Vell', '["Mara"]', 'Keeps the lamps.', '${ts}', '${ts}'),
      ('e2', 'p', 'place', 'The Harbour', '[]', 'Cold.', '${ts}', '${ts}');
    INSERT INTO scenes (id, project_id, chapter_id, title, summary, pov, location, position, created_at, updated_at) VALUES
      ('s1', 'p', 'c1', 'Arrival', 'She steps off the boat.', 'Mara', 'The Harbour', 0, '${ts}', '${ts}'),
      ('s2', 'p', NULL, 'Someday', '', '', '', 1, '${ts}', '${ts}'),
      ('sx', 'p', 'cx', 'In a cut chapter', '', '', '', 2, '${ts}', '${ts}');
    INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, reader_name, created_at, updated_at) VALUES
      ('n1', 'p', 'c1', 'dark night', '', '', 'Too plain?', 'writer', '', '${ts}', '${ts}');
    INSERT INTO attachments (id, project_id, entry_id, name, content_type, bytes, position, created_at, updated_at) VALUES
      ('at1', 'p', 'e2', 'harbour map.png', 'image/png', 9, 0, '${ts}', '${ts}');
    INSERT INTO letters (id, project_id, kind, name, position, created_at, updated_at) VALUES
      ('l1', 'p', 'query', 'Query letter', 0, '${ts}', '${ts}');
    INSERT INTO recipients (id, project_id, kind, name, position, created_at, updated_at) VALUES
      ('r1', 'p', 'agent', 'A. Agent', 0, '${ts}', '${ts}');
    INSERT INTO submissions (id, project_id, recipient_id, sent_on, created_at, updated_at) VALUES
      ('sub1', 'p', 'r1', '2026-11-01', '${ts}', '${ts}');
    INSERT INTO submission_replies (id, submission_id, kind, on_day, note, created_at) VALUES
      ('rep1', 'sub1', 'request', '2026-11-20', 'Asked for the full', '${ts}');
  `);
  bucket.objects.set("projects/p/chapters/c1.md", "It was a dark night.\n\n***\n\nThe lamps were out.");
  bucket.objects.set("projects/p/chapters/c2.md", "Oil, and more oil.\n");
  bucket.objects.set("projects/p/chapters/cx.md", "Cut words.");
  bucket.objects.set("projects/q/chapters/q1.md", "Another book.");
  bucket.objects.set("projects/gone/chapters/g1.md", "Trashed words.");
  (bucket.objects as Map<string, unknown>).set("projects/p/attachments/at1", PNG);
  bucket.objects.set("projects/p/letters/l1.md", "Dear Agent,");
});

const download = () => worker.fetch(new Request("https://lantern.test/api/download"), env);

async function files(res: Response) {
  return unzipSync(new Uint8Array(await res.arrayBuffer()));
}

describe("Download everything", () => {
  it("zips every novel on the shelf, readable and as data", async () => {
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="Lantern \d{4}-\d{2}-\d{2}\.zip"$/);
    const zip = await files(res);
    const text = (path: string) => strFromU8(zip[path]);

    expect(Object.keys(zip).sort()).toEqual([
      "README.txt",
      "The Lamplighter 2/The Lamplighter 2.md",
      "The Lamplighter 2/chapters/01 Only.md",
      "The Lamplighter 2/lantern.json",
      "The Lamplighter 2/margin-notes.md",
      "The Lamplighter 2/scenes.md",
      "The Lamplighter/The Lamplighter.md",
      "The Lamplighter/attachments/harbour map.png",
      "The Lamplighter/chapters/01 Act One Dusk/01 The Harbour.md",
      "The Lamplighter/chapters/01 Act One Dusk/02 Oil.md",
      "The Lamplighter/lantern.json",
      "The Lamplighter/letters/01 Query letter.md",
      "The Lamplighter/margin-notes.md",
      "The Lamplighter/scenes.md",
      "The Lamplighter/story-guide/characters/Mara Vell.md",
      "The Lamplighter/story-guide/places/The Harbour.md",
    ]);
    // Chapter text is copied as written.
    expect(text("The Lamplighter/chapters/01 Act One Dusk/01 The Harbour.md")).toBe("It was a dark night.\n\n***\n\nThe lamps were out.\n");
    expect(zip["The Lamplighter/attachments/harbour map.png"]).toEqual(PNG);
    expect(text("The Lamplighter/story-guide/characters/Mara Vell.md")).toBe("# Mara Vell\n\nAlso called: Mara\n\nKeeps the lamps.\n");
    expect(text("The Lamplighter/scenes.md")).toContain("## The Harbour?\n\n### Arrival\n\n- Point of view: Mara\n- Location: The Harbour\n- Status: planned\n\nShe steps off the boat.");
    expect(text("The Lamplighter/scenes.md")).toContain("## Not in a chapter\n\n### Someday");
    expect(text("The Lamplighter/scenes.md")).not.toContain("In a cut chapter");
    expect(text("The Lamplighter/margin-notes.md")).toContain("> dark night\n\n**You**: Too plain?");
    expect(text("The Lamplighter/letters/01 Query letter.md")).toBe("Dear Agent,\n");
    expect(text("README.txt")).toContain("Import a manuscript");

    const data = JSON.parse(text("The Lamplighter/lantern.json"));
    expect(data).toMatchObject({ format: "lantern-novel", format_version: 1, project: { id: "p", title: "The Lamplighter" } });
    expect(data.chapters.map((c: { id: string; file: string; synopsis: string }) => [c.id, c.file, c.synopsis])).toEqual([
      ["c1", "chapters/01 Act One Dusk/01 The Harbour.md", "Mara arrives."],
      ["c2", "chapters/01 Act One Dusk/02 Oil.md", ""],
    ]);
    expect(data.story_guide[0]).toMatchObject({ name: "Mara Vell", aliases: ["Mara"], file: "story-guide/characters/Mara Vell.md" });
    expect(data.scenes.map((s: { id: string }) => s.id)).toEqual(["s1", "s2"]);
    expect(data.attachments[0]).toMatchObject({ entry_id: "e2", name: "harbour map.png", file: "attachments/harbour map.png" });
    expect(data.letters[0]).toMatchObject({ name: "Query letter", file: "letters/01 Query letter.md" });
    expect(data.submissions[0]).toMatchObject({ recipient_id: "r1", replies: [{ kind: "request", note: "Asked for the full" }] });
    expect(JSON.parse(text("The Lamplighter 2/lantern.json")).project.archived_at).toBe(ts);
    expect(Object.values(zip).some((bytes) => strFromU8(bytes).includes("Trashed words") || strFromU8(bytes).includes("Cut words"))).toBe(false);
  });

  it("imports back: each novel's chapters, acts and exact titles", async () => {
    const parsed = readImportFile("Lantern 2026-12-06.zip", new Uint8Array(await (await download()).arrayBuffer()));
    expect(parsed.kind).toBe("split");
    if (parsed.kind !== "split") return;
    expect(parsed.novels?.map((n) => n.title)).toEqual(["The Lamplighter", "The Lamplighter"]);
    expect(parsed.title).toBe("The Lamplighter");
    expect(parsed.acts).toEqual([{
      title: "Act One: Dusk",
      chapters: [
        { title: "The Harbour?", content: "It was a dark night.\n\n***\n\nThe lamps were out." },
        { title: "Oil", content: "Oil, and more oil." },
      ],
    }]);
    expect(parsed.novels?.[1].acts).toEqual([{ title: "", chapters: [{ title: "Only", content: "Another book." }] }]);
  });

  it("gives an empty shelf a zip with just the README", async () => {
    db.raw.exec("UPDATE projects SET deleted_at = '2026' WHERE deleted_at IS NULL");
    expect(Object.keys(await files(await download()))).toEqual(["README.txt"]);
  });

  it("flags empty chapters, and says which ones had text that's now missing", async () => {
    // Oil had words, but its text is gone; Only was never written in.
    db.raw.exec("UPDATE chapters SET word_count = 4 WHERE id = 'c2'");
    bucket.objects.delete("projects/p/chapters/c2.md");
    bucket.objects.set("projects/q/chapters/q1.md", "  \n");
    const zip = await files(await download());
    const text = (path: string) => strFromU8(zip[path]);

    // The chapter files stay as they are: empty.
    expect(text("The Lamplighter/chapters/01 Act One Dusk/02 Oil.md")).toBe("\n");
    expect(text("Empty chapters.txt")).toBe([
      "Lantern: empty chapters in the download of " + text("README.txt").match(/\d{4}-\d{2}-\d{2}/)![0],
      "",
      "Text missing. Lantern last counted words in these chapters, but no text was found for them, so",
      "their files are empty. Open each one in Lantern: if it's empty there too, restore it from",
      "History or from the nightly backup.",
      "",
      "- The Lamplighter/chapters/01 Act One Dusk/02 Oil.md (last counted 4 words)",
      "",
      "No text yet. These chapters have nothing written in them.",
      "",
      "- The Lamplighter 2/chapters/01 Only.md",
      "",
    ].join("\n"));
    const flags = (novel: string) => JSON.parse(text(`${novel}/lantern.json`)).chapters
      .map((c: { id: string; empty: boolean; text_missing: boolean }) => [c.id, c.empty, c.text_missing]);
    expect(flags("The Lamplighter")).toEqual([["c1", false, false], ["c2", true, true]]);
    expect(flags("The Lamplighter 2")).toEqual([["q1", true, false]]);
  });

  it("adds no empty-chapters list when every chapter has text", async () => {
    expect(Object.keys(await files(await download()))).not.toContain("Empty chapters.txt");
  });

  it("leaves out a missing attachment rather than failing the download", async () => {
    bucket.objects.delete("projects/p/attachments/at1");
    const zip = await files(await download());
    expect(JSON.parse(strFromU8(zip["The Lamplighter/lantern.json"])).attachments[0].file).toBeNull();
  });
});
