import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd } from "./lantern";

const EARLIER = "Mara walked to the pier.";
const TEXT = "Mara walked to the harbour. The boats were gone. The tide was out.";

/**
 * The browser's speech, replaced before the app loads: one local voice, and
 * utterances that are only recorded. `__speech.finish()` ends the one being spoken, and
 * `__speech.silent` makes the browser take speech without ever starting it.
 */
async function stubSpeech(page: Page) {
  await page.addInitScript(() => {
    class Utterance {
      voice: unknown = null;
      lang = "";
      rate = 1;
      pitch = 1;
      onstart: ((event: unknown) => void) | null = null;
      onend: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      constructor(readonly text: string) {}
    }
    const voice = { voiceURI: "test-voice", name: "Test voice", lang: "en-GB", localService: true, default: true };
    const spoken: string[] = [];
    let current: Utterance | null = null;
    const synth = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [voice],
      addEventListener: () => {},
      removeEventListener: () => {},
      speak: (u: Utterance) => {
        current = u;
        spoken.push(u.text);
        setTimeout(() => { if (current === u && !speech.silent) u.onstart?.({}); });
      },
      cancel: () => { current = null; },
      pause: () => {},
      resume: () => {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true, writable: true });
    const speech = {
      silent: false,
      spoken,
      finish: () => { const u = current; current = null; u?.onend?.({}); },
    };
    (window as unknown as { __speech: unknown }).__speech = speech;
  });
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken.slice());
const finishSentence = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { finish: () => void } }).__speech.finish());

test("reads aloud from the caret, pauses with the shortcut, notes the sentence and stops on restore", async ({ page, request }) => {
  const chapter = await newChapter(request, EARLIER);
  expect((await request.put(`${API}/api/chapters/${chapter.chapterId}`, { data: { content: TEXT, baseVersion: 1 } })).ok()).toBe(true);
  await stubSpeech(page);
  const editor = await openChapter(page, chapter);
  const player = page.getByRole("region", { name: "Read aloud" });
  const reading = page.locator(".cm-reading");

  // The caret at the start of the second sentence.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < "Mara walked to the harbour. ".length; i++) await page.keyboard.press("ArrowRight");
  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "Read aloud" }).click();

  await expect(player).toContainText("Reading");
  await expect(reading).toHaveText("The boats were gone.");
  expect(await spoken(page)).toEqual(["The boats were gone."]);

  // Ctrl+Alt+P pauses, then resumes the same sentence from its start.
  await page.keyboard.press("Control+Alt+KeyP");
  await expect(player).toContainText("Paused");
  await expect(player.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.keyboard.press("Control+Alt+KeyP");
  await expect(player).toContainText("Reading");
  expect(await spoken(page)).toEqual(["The boats were gone.", "The boats were gone."]);

  await finishSentence(page);
  await expect(reading).toHaveText("The tide was out.");

  // A note from the player goes on the sentence being read, and reading pauses there.
  await player.getByRole("button", { name: "Add note" }).click();
  await expect(player).toContainText("Paused");
  const notes = page.getByRole("complementary", { name: /^Notes for / });
  await expect(notes.locator(".margin-note-form blockquote")).toHaveText("The tide was out.");
  await notes.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Close notes" }).click();

  await page.keyboard.press("Control+Alt+KeyP");
  await expect(player).toContainText("Reading");

  // Restoring an earlier version from History makes a new editor, which ends the reading.
  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "History" }).click();
  const history = page.getByRole("complementary", { name: /^History of / });
  await history.locator(".history-item").filter({ hasText: "5 words" }).first().click();
  page.once("dialog", (dialog) => void dialog.accept());
  await history.getByRole("button", { name: "Restore this version" }).click();

  await expect(editor.locator(".cm-line")).toHaveText([EARLIER]);
  await expect(player).toHaveCount(0);
  await expect(reading).toHaveCount(0);
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(EARLIER);
});

/** A novel whose chapters are `texts`, after a first chapter holding "First one. First two." */
async function book(request: APIRequestContext, ...rest: [title: string, text: string][]) {
  const first = await newChapter(request, "First one. First two.");
  const ids = [first.chapterId];
  for (const [title, text] of rest) {
    const made = await request.post(`${API}/api/projects/${first.projectId}/chapters`, { data: { title } });
    expect(made.ok()).toBe(true);
    const { id } = await made.json();
    ids.push(id);
    if (text) expect((await request.put(`${API}/api/chapters/${id}`, { data: { content: text, baseVersion: 0 } })).ok()).toBe(true);
  }
  return { ...first, ids };
}

const playerOf = (page: Page) => page.getByRole("region", { name: "Read aloud" });

/** Read the open chapter from the top with **Carry on to the next chapter** on, up to its last sentence. */
async function readToLastSentence(page: Page) {
  await page.keyboard.press("Control+Alt+KeyP");
  const player = playerOf(page);
  await player.getByText("Voice", { exact: true }).first().click();
  await player.getByLabel("Carry on to the next chapter").check();
  await player.getByText("Voice", { exact: true }).first().click();
  await finishSentence(page);
  await expect(page.locator(".cm-reading")).toHaveText("First two.");
}

test("carries on into the next chapter, skipping blank ones, to the end of the book", async ({ page, request }) => {
  const novel = await book(request, ["Blank", ""], ["Only a break", "***"], ["The ferry", "Ferry one. Ferry two."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  const player = playerOf(page);
  const reading = page.locator(".cm-reading");
  await readToLastSentence(page);
  await expect(player).toContainText("Chapter 1 of 4");

  // Held back, so the words between chapters stay long enough to see.
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => { letThrough = resolve; });
  await page.route(`**/api/chapters/${novel.ids[3]}`, async (route) => { await held; await route.continue(); });
  await finishSentence(page);
  await expect(player).toContainText("Next: The ferry");
  await expect(page).toHaveURL(new RegExp(novel.ids[3]));
  letThrough();

  // The title first, then the text, with the page on the chapter being read.
  await expect(page.locator(".page-title")).toHaveText("The ferry");
  await expect(player).toContainText("Reading");
  await expect(player).toContainText("Chapter 4 of 4");
  expect((await spoken(page)).slice(-1)).toEqual(["The ferry"]);
  await finishSentence(page);
  await expect.poll(() => spoken(page)).toEqual(["First one.", "First two.", "The ferry", "Ferry one."]);

  // Back at the first sentence repeats it, and doesn't go to the chapter before.
  await player.getByRole("button", { name: "Back" }).click();
  await expect(reading).toHaveText("Ferry one.");
  await expect(page.locator(".page-title")).toHaveText("The ferry");

  // A note goes on the sentence being read, in this chapter.
  await finishSentence(page);
  await expect(reading).toHaveText("Ferry two.");
  await player.getByRole("button", { name: "Add note" }).click();
  await expect(player).toContainText("Paused");
  const notes = page.getByRole("complementary", { name: "Notes for The ferry" });
  await expect(notes.locator(".margin-note-form blockquote")).toHaveText("Ferry two.");
  await notes.getByLabel("Note", { exact: true }).fill("Say which ferry.");
  await notes.getByRole("button", { name: "Save note" }).click();
  await expect(notes.locator(".margin-note-form")).toHaveCount(0);
  const saved = await (await request.get(`${API}/api/chapters/${novel.ids[3]}/notes`)).json();
  expect(JSON.stringify(saved)).toContain("Say which ferry.");

  await player.getByRole("button", { name: "Resume" }).click();
  await finishSentence(page);
  await expect(player).toContainText("Finished the book.");
  await expect(player).toHaveCount(0, { timeout: 10_000 });
});

test("stops at the end of the chapter when carrying on is off, and when reading a selection", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  const editor = await openChapter(page, novel);
  const player = playerOf(page);
  await page.keyboard.press("Control+Alt+KeyP");
  await finishSentence(page);
  await finishSentence(page);
  await expect(player).toContainText("Finished");
  await expect(page.locator(".page-title")).not.toHaveText("The ferry");

  await readToLastSentence(page);
  await player.getByRole("button", { name: "Stop" }).click();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Control+Alt+KeyP");
  await expect(player).not.toContainText("Chapter 1 of 2");
  await finishSentence(page);
  await finishSentence(page);
  await expect(player).toContainText("Finished");
  await expect(player).not.toContainText("Next");
  await expect(page.locator(".page-title")).not.toHaveText("The ferry");
});

test("Stop, or opening another chapter, ends reading on", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."], ["The storm", "Storm one."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  const player = playerOf(page);
  await readToLastSentence(page);

  // Stop while the next chapter is opening.
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => { letThrough = resolve; });
  await page.route(`**/api/chapters/${novel.ids[1]}`, async (route) => { await held; await route.continue(); });
  await finishSentence(page);
  await expect(page.locator(".page-title")).toHaveText("The ferry");
  await expect(player).toContainText("Next: The ferry");
  await player.getByRole("button", { name: "Stop" }).click();
  await expect(player).toHaveCount(0);
  letThrough();
  await expect(page.locator(".cm-content")).toContainText("Ferry one.");
  await expect(player).toHaveCount(0);
  expect(await spoken(page)).toEqual(["First one.", "First two."]);

  // Another chapter chosen while reading: it opens, and nothing reads there.
  await page.keyboard.press("Control+Alt+KeyP");
  await expect(player).toContainText("Chapter 2 of 3");
  await page.evaluate(([p, c]) => { window.location.hash = `#/p/${p}/${c}`; }, [novel.projectId, novel.ids[2]]);
  await expect(page.locator(".cm-content")).toContainText("Storm one.");
  await expect(player).toHaveCount(0);
  expect(await spoken(page)).toEqual(["First one.", "First two.", "Ferry one."]);
});

test("waits at the end while the writer is typing, then goes on when asked and saves the writing", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  const player = playerOf(page);
  await readToLastSentence(page);
  await typeAtEnd(page, " Typed.");
  await finishSentence(page);

  const next = player.getByRole("button", { name: "Next chapter" });
  await expect(next).toBeVisible();
  await expect(player).toContainText("Next: The ferry");
  await expect(page.locator(".page-title")).not.toHaveText("The ferry");
  await typeAtEnd(page, " Last words.");
  await next.click();
  await expect(page.locator(".page-title")).toHaveText("The ferry");
  await expect.poll(async () => (await spoken(page)).slice(-1)).toEqual(["The ferry"]);
  // The keyboard stays in the player.
  await expect(player).toBeFocused();
  await page.keyboard.press("Space");
  await expect(player).toContainText("Paused");
  await expect.poll(async () => (await serverChapter(request, novel.ids[0])).content).toBe("First one. First two. Typed. Last words.");
});

test("waits behind an open dialog", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  await readToLastSentence(page);
  await page.evaluate(() => window.dispatchEvent(new Event("lantern:markdown-reference")));
  await expect(page.locator("dialog[open]")).toBeVisible();
  await finishSentence(page);
  await expect(playerOf(page).getByText("Next chapter", { exact: true })).toBeAttached();
  await expect(page.locator(".page-title")).not.toHaveText("The ferry");
});

test("waits while a note is being written, so it isn't lost", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  const player = playerOf(page);
  await readToLastSentence(page);
  await player.getByRole("button", { name: "Add note" }).click();
  await expect(page.locator(".margin-note-form")).toBeVisible();
  await player.getByRole("button", { name: "Resume" }).click();
  await finishSentence(page);
  await expect(player.getByRole("button", { name: "Next chapter" })).toBeVisible();
  await expect(page.locator(".margin-note-form")).toBeVisible();
});

test("says so when the next chapter can't be opened", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  await page.route(`**/api/chapters/${novel.ids[1]}`, (route) => route.fulfill({ status: 500, json: { error: "No." } }));
  await openChapter(page, novel);
  await readToLastSentence(page);
  await finishSentence(page);
  await expect(playerOf(page)).toContainText("The next chapter couldn't be opened, so reading stopped.");
  expect(await spoken(page)).toEqual(["First one.", "First two."]);
});

test("goes on offline with a chapter already on the device", async ({ page, request, context }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  const kept = page.waitForResponse((r) => r.url().endsWith(`/api/chapters/${novel.ids[1]}`));
  await openChapter(page, novel);
  await (await kept).finished();
  await readToLastSentence(page);
  await context.setOffline(true);
  await finishSentence(page);
  await expect(page.locator(".page-title")).toHaveText("The ferry");
  await expect(saveState(page)).toContainText("Offline");
  await expect.poll(async () => (await spoken(page)).slice(-1)).toEqual(["The ferry"]);
});

test("waits for Resume when the browser doesn't speak", async ({ page, request }) => {
  const novel = await book(request, ["The ferry", "Ferry one."]);
  await stubSpeech(page);
  await openChapter(page, novel);
  const player = playerOf(page);
  await readToLastSentence(page);
  await page.evaluate(() => { (window as unknown as { __speech: { silent: boolean } }).__speech.silent = true; });
  await finishSentence(page);
  await expect(player).toContainText("Press Resume to go on.");
  await expect(page.locator(".cm-reading")).toHaveText("Ferry one.");
  await page.evaluate(() => { (window as unknown as { __speech: { silent: boolean } }).__speech.silent = false; });
  await player.getByRole("button", { name: "Resume" }).click();
  await expect(player).toContainText("Reading");
});
