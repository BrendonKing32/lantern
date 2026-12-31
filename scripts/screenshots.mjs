// Retakes the README's screenshots from a made-up novel (docs/development.md, "Screenshots").
// Needs the browser tests' Worker and UI running: both hold only throwaway local data.

import { chromium, devices } from "@playwright/test";

const API = process.env.LANTERN_E2E_API ?? "http://127.0.0.1:8788";
const UI = process.env.LANTERN_E2E_UI ?? "http://127.0.0.1:5174";
const OUT = new URL("../docs/images/", import.meta.url).pathname;
for (const url of [API, UI]) {
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error(`${url} isn't on this computer. This script adds a novel, so it only runs locally.`);
}

async function call(method, path, body) {
  const res = await fetch(`${API}/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const OPENING = `The lamp at Fell Light had not gone out in ninety-one years, and [[Isolde Marsh]] did not intend to be the keeper who let it.

She climbed the last turn of the stair with the oil can knocking against her knee. Below her the sea was doing what it always did in October, which was to throw itself at the rock and be surprised, every time, to find it still there.

“You’re late,” said the lamp room.

It was only [[Corin]], folded into the window seat with his boots on the brass. He had her father’s logbook open across his knees.

“You’re trespassing,” said Isolde. “Put that down.”

“There’s a page missing.” He turned the book to show her. “The ninth of March. Somebody cut it out with a very good knife.”

***

By morning the fog had come in so thick that the gulls were walking.

Isolde stood on the landing stage and counted the bell. Three strokes, a rest, three strokes. That was the [[Petrel]], and the *Petrel* had been at the bottom of the sound since before she was born.`;

const SENTENCES = ["The tide went out and took the morning with it.", "Nobody in Harrow Quay would say who had rung the bell.", "She folded the letter twice and put it where he would be sure to look.", "The rope was new, and that was the trouble with it.", "He had the patience of a man who had already been paid."];
/** Filler that gives a chapter a believable length. Only its word count shows. */
const filler = (words) => {
  let text = "";
  for (let i = 0, n = 0; n < words; i++) {
    const s = SENTENCES[(i * 3 + (i >> 2)) % SENTENCES.length];
    n += s.split(" ").length;
    text += s + (i % 4 === 3 ? "\n\n" : " ");
  }
  return text.trim();
};

/** One entry per chapter; `cards` are in reading order, one for each passage. */
const CHAPTERS = [
  { title: "The Ninety-First Year", status: "done", synopsis: "Isolde finds Corin in the lamp room and a page cut from her father’s logbook. A drowned ship rings its bell.", words: [1180], cards: [
    { title: "A page is missing", summary: "Corin has the logbook. The ninth of March is gone.", location: "Fell Light", story_time: "9 October 1887, evening", threads: ["The missing page", "Isolde and Corin"] },
    { title: "Three strokes, a rest", summary: "Isolde hears the Petrel’s bell in the fog.", location: "Fell Light", story_time: "10 October 1887, morning", threads: ["The Petrel’s bell"] }] },
  { title: "Harrow Quay", status: "done", synopsis: "In the village, nobody admits to hearing the bell. Aunt Bettany lies badly.", words: [1340, 980], cards: [
    { title: "Bettany pours the tea", summary: "She knows about the page and changes the subject.", location: "Harrow Quay", story_time: "10 October 1887, afternoon", threads: ["The missing page"] },
    { title: "The harbourmaster’s ledger", summary: "The Petrel was insured twice.", location: "Harrow Quay", story_time: "11 October 1887, morning", threads: ["The Petrel’s bell"] }] },
  { title: "What the Diver Saw", status: "revising", synopsis: "Corin goes down to the wreck and comes up with a bell that has no clapper.", words: [1720, 1110], cards: [
    { title: "Forty feet down", summary: "The wreck is where it should be. The bell isn’t hung.", location: "The sound", story_time: "14 October 1887, morning", pov: "Corin Vale", threads: ["The Petrel’s bell", "Isolde and Corin"] },
    { title: "A quarrel on the stair", summary: "He admits who is paying him.", location: "Fell Light", story_time: "14 October 1887, night", threads: ["Isolde and Corin"] }] },
  { title: "The Good Knife", status: "revising", synopsis: "Isolde finds the knife in her own kitchen, and the page in her father’s coat.", words: [2050], cards: [
    { title: "The lining of the coat", summary: "The ninth of March, in her father’s hand.", location: "Fell Light", story_time: "16 October 1887, evening", threads: ["The missing page*"] }] },
  { title: "A Light in the Wrong Place", status: "drafting", synopsis: "Someone sets a second lamp on the southern rocks. A ship turns toward it.", words: [890, 640], cards: [
    { title: "The second lamp", summary: "Isolde sees her own light where it cannot be.", location: "The southern rocks", story_time: "17 October 1887, night", threads: ["The Petrel’s bell"] },
    { title: "Corin rows out", summary: "He goes without being asked.", location: "The sound", story_time: "17 October 1887, night", pov: "Corin Vale", threads: ["Isolde and Corin"] }] },
  { title: "The Keeper’s Daughter", status: "drafting", synopsis: "She has to put out the lamp to save the ship.", words: [420], cards: [
    { title: "Ninety-one years", summary: "The dark, and then the bell.", location: "Fell Light", story_time: "18 October 1887, morning", threads: ["The Petrel’s bell*", "Isolde and Corin*"] }] },
];

const ENTRIES = [
  ["Isolde Marsh", "character", ["Isolde"], "Keeper of Fell Light since her father’s death. Counts things when she is frightened."],
  ["Corin Vale", "character", ["Corin"], "Salvage diver. Charming, and never quite says who hired him."],
  ["Edmund Marsh", "character", [], "The last keeper. Kept the logbook for thirty years."],
  ["Bettany Marsh", "character", ["Aunt Bettany"], "Runs the tea room at Harrow Quay."],
  ["Silas Crewe", "character", [], "Harbourmaster. Insured the Petrel twice."],
  ["Fell Light", "place", [], "The lighthouse, on its own rock at the mouth of the sound."],
  ["Harrow Quay", "place", [], "The village across the water."],
  ["The Petrel", "thing", ["Petrel"], "Lost with all hands on the ninth of March."],
  ["The logbook", "thing", [], "One page has been cut out."],
];
const RELATIONSHIPS = [
  ["Isolde Marsh", "Edmund Marsh", "daughter of", "father of"], ["Bettany Marsh", "Edmund Marsh", "sister of", "brother of"],
  ["Isolde Marsh", "Corin Vale", "doesn’t trust", "in love with"], ["Isolde Marsh", "Fell Light", "keeper of", ""],
  ["Edmund Marsh", "The logbook", "wrote", ""], ["Silas Crewe", "Corin Vale", "pays", "hired by"],
  ["Silas Crewe", "The Petrel", "owned", ""], ["Bettany Marsh", "Harrow Quay", "lives in", ""], ["Silas Crewe", "Harrow Quay", "harbourmaster of", ""],
];

async function makeNovel() {
  const { id } = await call("POST", "/projects", { title: "The Keeper of Fell Light" });
  const at = `/projects/${id}`;
  const threads = {};
  for (const name of ["The missing page", "The Petrel’s bell", "Isolde and Corin"]) threads[name] = (await call("POST", `${at}/threads`, { name })).id;
  const entries = {};
  for (const [name, kind, aliases, body] of ENTRIES) entries[name] = (await call("POST", `${at}/bible`, { name, kind, aliases, body })).id;
  for (const [from, to, label, backLabel] of RELATIONSHIPS) await call("POST", `${at}/relationships`, { from: entries[from], to: entries[to], label, backLabel });

  const chapters = [(await call("GET", at)).chapters[0].id];
  for (const [i, c] of CHAPTERS.entries()) {
    if (i) chapters.push((await call("POST", `${at}/chapters`, { title: c.title })).id);
    await call("PATCH", `/chapters/${chapters[i]}`, { title: c.title, synopsis: c.synopsis, revision_status: c.status });
    await call("PUT", `/chapters/${chapters[i]}`, { content: (i ? "" : `${OPENING}\n\n`) + c.words.map(filler).join("\n\n***\n\n"), baseVersion: 0 });
    for (const [passage, { threads: carried, ...card }] of c.cards.entries()) {
      const scene = await call("POST", `${at}/scenes`, { chapterId: chapters[i] });
      await call("PATCH", `/scenes/${scene.id}`, {
        pov: "Isolde Marsh", status: c.status === "drafting" ? "drafted" : c.status, ...card,
        // A star marks the scene that settles the thread.
        threads: carried.map((t) => ({ id: threads[t.replace("*", "")], resolves: t.endsWith("*") })),
        link: { passage_index: passage },
      });
    }
  }
  await call("POST", `${at}/acts`, { title: "The Bell", startChapterId: chapters[0] });
  await call("POST", `${at}/acts`, { title: "The Lamp", startChapterId: chapters[3] });
  await call("PUT", `${at}/target`, { target_words: 80000, target_date: null });
  return { id, first: chapters[0] };
}

// CHROMIUM_PATH: a browser to use when Playwright's own isn't installed.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const novel = await makeNovel();
try {
  const shoot = async (name, options, theme, steps) => {
    const context = await browser.newContext({ reducedMotion: "reduce", ...options });
    await context.addInitScript((id) => localStorage.setItem("lantern:theme", id), theme);
    const page = await context.newPage();
    await page.goto(`${UI}/#/p/${novel.id}/${novel.first}`);
    await page.locator(".save-state").first().filter({ hasText: "Saved" }).waitFor({ timeout: 30_000 });
    await steps(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600); // let the view settle
    await page.screenshot({ path: `${OUT}${name}.jpg`, type: "jpeg", quality: 88 });
    await context.close();
  };
  // Wide enough for the desk bar to stay on one row.
  const wide = { viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 };
  const short = { ...wide, viewport: { width: 1600, height: 740 } };
  const view = (page, name) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true }).click();

  await Promise.all([
    shoot("write", wide, "lantern", async () => {}),
    shoot("corkboard", short, "lantern", (page) => view(page, "Corkboard")),
    shoot("story-guide-map", wide, "lantern", async (page) => {
      await view(page, "Story Guide");
      await page.getByRole("group", { name: "Show the guide as" }).getByRole("button", { name: "Map", exact: true }).click();
      await page.getByRole("group", { name: "Map of everyone" }).waitFor();
    }),
    shoot("threads", short, "parchment", async (page) => {
      await view(page, "Scenes");
      await page.getByRole("button", { name: "By thread", exact: true }).click();
      await page.getByRole("region", { name: "Scenes by thread" }).waitFor();
    }),
    shoot("phone", devices["iPhone 14"], "lantern", async () => {}),
  ]);
} finally {
  await browser.close();
  await call("DELETE", `/projects/${novel.id}`);
}
