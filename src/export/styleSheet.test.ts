import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { BibleEntry, BibleKind, SeriesEntry } from "../../shared/types";
import { spellingPair, type SpellingChoice } from "../../shared/spellings";
import type { HiddenName } from "../../shared/styleSheet";
import { runHtml } from "../letters";
import { buildDocx } from "./docx";
import {
  bookCasing, firstMentions, previewSheet, sheetBook, sheetChapter, sheetClipboard, sheetEntries, sheetMarkdown, sheetSections, spellingLine, withTick,
  type Sheet, type SheetChapter,
} from "./styleSheet";

const own = (id: string, kind: BibleKind, name: string, aliases: string[] = [], body = ""): BibleEntry =>
  ({ id, project_id: "p", kind, name, aliases, body, born: "", created_at: "", updated_at: "" });
const shared = (id: string, kind: BibleKind, name: string, aliases: string[] = []): SeriesEntry =>
  ({ id, series_id: "s", kind, name, aliases, body: "", born: "", created_at: "", updated_at: "" });
const chapter = (title: string, text: string | null, word_count = 0): SheetChapter => sheetChapter({ title, word_count }, text);

const keep = (kept: string, other: string): SpellingChoice => ({ pair: spellingPair(kept, other), keep: kept });
const both = (a: string, b: string): SpellingChoice => ({ pair: spellingPair(a, b), keep: null });

interface Options {
  entries?: BibleEntry[];
  series?: SeriesEntry[];
  chapters?: SheetChapter[];
  dictionary?: string[];
  choices?: SpellingChoice[];
  hidden?: HiddenName[];
  rules?: string;
  dialect?: "american" | "british";
}

async function make({ entries = [], series = [], chapters = [], dictionary = [], choices = [], hidden = [], rules = "", dialect = "british" }: Options) {
  const all = sheetEntries(entries, series);
  const preview = previewSheet({ dialect, entries: all, chapters, found: await firstMentions(all, chapters), dictionary, choices, casing: bookCasing(chapters), hidden });
  const sheet = sheetSections({
    title: "The Lamplighter", dialect, rules, preview, date: new Date(2027, 0, 2), words: chapters.reduce((n, c) => n + c.words, 0),
  });
  return { preview, sheet };
}

const names = (preview: Awaited<ReturnType<typeof make>>["preview"], title: string) =>
  preview.names.find((s) => s.title === title)?.rows.map((r) => r.name);

/** Every part of every format, as text. */
function everyFormat(sheet: Sheet): string {
  const { text, html } = sheetClipboard(sheet, runHtml);
  const word = Object.values(unzipSync(buildDocx(sheetBook(sheet)))).map((bytes) => strFromU8(bytes));
  return [sheetMarkdown(sheet), text, html, ...word].join("\n");
}

describe("what is in a style sheet", () => {
  it("has each section, with other names and where each first appears", async () => {
    const { sheet } = await make({
      entries: [own("m", "character", "Mara Hale", ["Mara", "the Keeper"]), own("h", "place", "The Harbour"), own("l", "thing", "Lantern")],
      chapters: [chapter("Dusk", "A lantern. The harbour slept."), chapter("Oil", "[[Mara Hale|She]] came.")],
      dictionary: ["glimmerfish"],
      choices: [keep("grey", "gray"), both("cafe", "café")],
      rules: "Thoughts in italics.",
    });
    expect(sheetMarkdown(sheet)).toBe(`# Style sheet for The Lamplighter

## General

- **Title:** The Lamplighter
- **Spelling:** UK English
- **Length:** 9 words
- **Date:** 2 January 2027

## People

- **Mara Hale**, also Mara, the Keeper. First in “Oil”

## Places

- **The Harbour**. First in “Dusk”

## Things

- **Lantern**. First in “Dusk”

## Spellings

- **cafe** or café
- **grey**, not gray

## Other words

- glimmerfish

## Rules

Thoughts in italics.
`);
  });

  it("leaves out empty sections, notes and entries the book never mentions, and counts those", async () => {
    const { preview, sheet } = await make({
      entries: [own("m", "character", "Mara"), own("t", "character", "Tom"), own("n", "note", "Mara's secret"), own("x", "note", "Theme")],
      chapters: [chapter("One", "Mara's secret is a theme.")],
    });
    expect(sheet.sections.map((s) => s.title)).toEqual(["General", "People"]);
    expect(names(preview, "People")).toEqual(["Mara"]);
    expect(preview.unmentioned).toBe(1);
  });

  it("drops a section once everything in it is unticked, and keeps it in the preview to tick again", async () => {
    const { preview, sheet } = await make({
      entries: [own("m", "character", "Mara")], chapters: [chapter("One", "Mara.")], hidden: ["m"],
    });
    expect(sheet.sections.map((s) => s.title)).toEqual(["General"]);
    expect(preview.names[0].rows[0]).toMatchObject({ name: "Mara", shown: false });
  });

  it("orders names by the book's language, ignoring articles in places and things only", async () => {
    const people = ["Zoë", "Éva", "Eve", "The Abbot", "adam"];
    const places = ["The Yard", "Ashby", "A Cove", "An Inn", "Theale"];
    const { preview } = await make({
      entries: [...people.map((n) => own(n, "character", n)), ...places.map((n) => own(n, "place", n))],
      chapters: [chapter("One", [...people, ...places].join(". "))],
      dictionary: ["zed", "Éclat", "apple"],
    });
    expect(names(preview, "People")).toEqual(["adam", "Éva", "Eve", "The Abbot", "Zoë"]);
    expect(names(preview, "Places")).toEqual(["Ashby", "A Cove", "An Inn", "Theale", "The Yard"]);
    expect(preview.words).toEqual(["apple", "Éclat", "zed"]);
  });

  it("takes in series entries the book mentions, without repeating a name the novel uses or counting the rest", async () => {
    const { preview } = await make({
      entries: [own("m", "character", "Mara", ["the Keeper"])],
      series: [shared("sm", "character", "mara"), shared("so", "character", "Old Tom", ["Tom", "The Keeper"]), shared("later", "character", "Ines")],
      chapters: [chapter("One", "Mara met Tom.")],
    });
    expect(names(preview, "People")).toEqual(["Mara", "Old Tom"]);
    expect(preview.names[0].rows[1].others.map((o) => o.name)).toEqual(["Tom"]);
    expect(preview.unmentioned).toBe(0);
  });

  it("lists dictionary words that aren't part of a name, possessives and hyphens included", async () => {
    const { preview } = await make({
      entries: [own("m", "character", "Mara O’Dell-Vane")],
      chapters: [chapter("One", "Mara O’Dell-Vane.")],
      dictionary: ["Mara", "Mara's", "O'Dell", "vane", "O'Dell-Vane", "glimmer", "glimmer"],
    });
    expect(preview.words).toEqual(["glimmer"]);
  });
});

describe("names left out", () => {
  const entries = [own("m", "character", "Mara Hale", ["Mara", "Nightjar"]), own("t", "character", "Tom")];
  const chapters = [chapter("The Fire", "Nightjar ran from Tom."), chapter("Home", "Mara slept.")];

  it("leaves out one other name everywhere, where it first appears and the dictionary included", async () => {
    const hidden = withTick([], false, "m", "Nightjar");
    expect(hidden).toEqual([{ id: "m", alias: "Nightjar" }]);
    const { preview, sheet } = await make({ entries, chapters, hidden, dictionary: ["Nightjar", "Nightjar's"] });
    expect(everyFormat(sheet)).not.toMatch(/nightjar/i);
    expect(sheetMarkdown(sheet)).toContain("- **Mara Hale**, also Mara. First in “Home”");
    expect(preview.names[0].rows[0].others).toEqual([{ name: "Mara", shown: true }, { name: "Nightjar", shown: false }]);
    expect(withTick(hidden, true, "m", "Nightjar")).toEqual([]);
  });

  it("leaves out an entry with all its names, and still lists the rest", async () => {
    const { sheet } = await make({ entries, chapters, hidden: withTick([], false, "m"), dictionary: ["Hale", "Nightjar", "zorb"] });
    const all = everyFormat(sheet);
    expect(all).not.toMatch(/Mara|Hale|Nightjar/i);
    expect(all).toContain("zorb");
    expect(all).toContain("Tom");
  });

  it("keeps an entry the book only calls by its hidden name, without saying where", async () => {
    const { preview, sheet } = await make({ entries, chapters: [chapters[0]], hidden: [{ id: "m", alias: "nightjar" }] });
    expect(names(preview, "People")).toEqual(["Mara Hale", "Tom"]);
    expect(sheetMarkdown(sheet)).toContain("- **Mara Hale**, also Mara\n");
  });
});

describe("spellings", () => {
  const lines = ({ preview }: Awaited<ReturnType<typeof make>>) => preview.spellings.map(spellingLine);

  it("lists them by the one that's kept, in the book's language", async () => {
    const made = await make({ choices: [keep("zoo", "zo"), keep("éclair", "eclair"), keep("good-bye", "goodbye"), both("living room", "living-room"), keep("fetch", "fetsh")] });
    expect(lines(made)).toEqual(["éclair, not eclair", "fetch, not fetsh", "good-bye, not goodbye", "living room or living-room", "zoo, not zo"]);
  });

  it("gives names their capitals, from the book or the Story Guide, and the spelling that's gone the same", async () => {
    const made = await make({
      entries: [own("s", "character", "Siobhan")],
      chapters: [chapter("One", "Then Katherine met [[Mary-Ann|Mary-Ann’s]] aunt. Siobhan. Grey was the sky, said Dorian Gray, and grey the sea. Theatre!")],
      choices: [keep("katherine", "katharine"), keep("mary-ann", "maryann"), keep("siobhan", "siobhen"), keep("grey", "gray"), keep("theatre", "theater")],
    });
    expect(lines(made)).toEqual(["grey, not gray", "Katherine, not Katharine", "Mary-Ann, not Maryann", "Siobhan, not Siobhen", "theatre, not theater"]);
  });

  it("leaves out a choice about a hidden name, in every format, but not an ordinary word that is in one", async () => {
    const entries = [own("m", "character", "Mara", ["Night-Jar", "the Grey Lady"]), own("k", "character", "Katherine Hale")];
    const chapters = [chapter("One", "Mara met the Nightjar and the Grey Lady under a grey sky, with Katherine Hale.")];
    const choices = [keep("nightjar", "night-jar"), keep("grey", "gray"), keep("katherine", "katharine")];
    expect(lines(await make({ entries, chapters, choices }))).toEqual(["grey, not gray", "Katherine, not Katharine", "Nightjar, not Night-Jar"]);
    const hidden = [{ id: "m", alias: "Night-Jar" }, { id: "m", alias: "the Grey Lady" }, "k"];
    const made = await make({ entries, chapters, choices, hidden });
    expect(lines(made)).toEqual(["grey, not gray"]);
    expect(everyFormat(made.sheet)).not.toMatch(/night-?jar|kath[ae]rine/i);
    // A name that is still in the sheet as part of another gives nothing away.
    expect(lines(await make({
      entries: [own("k", "character", "Katherine Hale", ["Katherine"])], chapters, choices: [choices[2]], hidden: [{ id: "k", alias: "Katherine" }],
    }))).toEqual(["Katherine, not Katharine"]);
  });
});

it("keeps names but not first appearances when a chapter can't be read", async () => {
  const { preview, sheet } = await make({
    entries: [own("m", "character", "Mara"), own("t", "character", "Tom")],
    series: [shared("s1", "character", "Ines"), shared("s2", "character", "Otto")],
    chapters: [chapter("One", "Mara and Ines."), chapter("Two", null, 1200)],
  });
  expect(names(preview, "People")).toEqual(["Ines", "Mara", "Tom"]);
  expect(preview.unmentioned).toBe(0);
  expect(sheetMarkdown(sheet)).not.toContain("First in");
  expect(sheetMarkdown(sheet)).toContain("1,203 words");
});

it("never lets any other field of an entry into any format", async () => {
  const secret = "XPRIVATEX";
  // Every field but those the sheet uses, **Born** included, and some a later change might add, filled with a marker.
  const fill = (entry: object) => ({
    ...Object.fromEntries(Object.keys(entry).map((key) => [key, `${secret} ${key}`])),
    notes: secret, relationships: [secret], pictures: [{ caption: secret }], attachments: [secret], anything_new: secret,
  });
  const mine = { ...fill(own("", "character", "")), id: "m", kind: "character", name: "Mara", aliases: ["Keeper"] } as unknown as BibleEntry;
  const theirs = { ...fill(shared("", "place", "")), id: "h", kind: "place", name: "Harbour", aliases: ["Port"] } as unknown as SeriesEntry;
  const note = { ...fill(own("", "note", "")), id: "n", kind: "note", name: secret, aliases: [secret] } as unknown as BibleEntry;
  const { preview, sheet } = await make({
    entries: [mine, note], series: [theirs], chapters: [chapter("One", "Mara, the Keeper, at the Harbour Port.")], rules: "My rule.",
  });
  const all = everyFormat(sheet);
  expect(mine.born).toContain(secret);
  for (const text of ["Mara", "Keeper", "Harbour", "Port", "My rule."]) expect(all).toContain(text);
  expect(all).not.toContain(secret);
  expect(JSON.stringify(preview)).not.toContain(secret);
  expect(JSON.stringify(sheetEntries([mine, note], [theirs]))).not.toContain(secret);
});

describe("formats", () => {
  it("keeps each rule on its own line, with its italics, in every format", async () => {
    const { sheet } = await make({ rules: "No comma before *too*.\n- one\n- two\n# Dialogue\n***\n[note]: kept\n[[Mara|Her]] hat" });
    const rules = sheetMarkdown(sheet).split("## Rules\n\n")[1];
    expect(rules).toBe("No comma before *too*.\n\n- one\n- two\n\n### Dialogue\n\n***\n\n[note]: kept\n\nHer hat\n");
    const xml = strFromU8(unzipSync(buildDocx(sheetBook(sheet)))["word/document.xml"]);
    expect(xml).toContain('<w:rPr><w:i/></w:rPr><w:t xml:space="preserve">too</w:t>');
    expect(xml).toContain("[note]: kept");
    const { text, html } = sheetClipboard(sheet, runHtml);
    expect(text).toContain("Rules\nNo comma before too.\n• one\n• two\nDialogue\n***\n[note]: kept\nHer hat");
    expect(html).toContain("<p>No comma before <em>too</em>.</p>");
  });

  it("uses Word's own headings, and no manuscript title page", async () => {
    const { sheet } = await make({ entries: [own("m", "character", "Mara & <Tom>")], chapters: [chapter("One", "Mara & <Tom>")], dialect: "american" });
    const zip = unzipSync(buildDocx(sheetBook(sheet)));
    const xml = strFromU8(zip["word/document.xml"]);
    expect(xml).toContain('<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">People</w:t>');
    expect(xml).toContain("Mara &amp; &lt;Tom&gt;");
    expect(xml).not.toContain("END");
    const styles = strFromU8(zip["word/styles.xml"]);
    expect(styles).toContain('<w:name w:val="heading 1"/>');
    expect(styles).toContain('w:lang w:val="en-US"');
  });

  it("escapes markdown in names", async () => {
    const { sheet } = await make({ entries: [own("m", "thing", "R*2_D")], chapters: [chapter("One", "R*2_D")] });
    expect(sheetMarkdown(sheet)).toContain("- **R\\*2\\_D**. First in");
  });
});

it("reads a long book with a full Story Guide quickly", async () => {
  const entries = Array.from({ length: 300 }, (_, i) => own(`e${i}`, "character", `Person${i} Vale${i}`, [`Nick${i}`, `Absent${i}`]));
  const text = Array.from({ length: 5000 }, (_, i) => `word Person${i % 290} Vale${i % 290}`).join(" ");
  const chapters = Array.from({ length: 30 }, (_, i) => chapter(`C${i}`, text));
  const start = performance.now();
  await make({ entries, chapters });
  expect(performance.now() - start).toBeLessThan(20_000);
}, 30_000);
