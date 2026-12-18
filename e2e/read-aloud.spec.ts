import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter, serverChapter } from "./lantern";

const EARLIER = "Mara walked to the pier.";
const TEXT = "Mara walked to the harbour. The boats were gone. The tide was out.";

/**
 * The browser's speech, replaced before the app loads: one local voice, and
 * utterances that are only recorded. `__speech.finish()` ends the one being spoken.
 */
async function stubSpeech(page: Page) {
  await page.addInitScript(() => {
    class Utterance {
      voice: unknown = null;
      lang = "";
      rate = 1;
      pitch = 1;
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
      speak: (u: Utterance) => { current = u; spoken.push(u.text); },
      cancel: () => { current = null; },
      pause: () => {},
      resume: () => {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true, writable: true });
    (window as unknown as { __speech: unknown }).__speech = {
      spoken,
      finish: () => { const u = current; current = null; u?.onend?.({}); },
    };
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
