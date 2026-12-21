// Grammar problems in the bar at the foot of the page (docs/design/grammar-bar.md), with the real checker.
import { expect, test, type Page } from "@playwright/test";
import { newChapter, openChapter, saveState, serverChapter } from "./lantern";

const TEXT = "She recieved a lettr.\n\nThe parsel was late.";

const bar = (page: Page) => page.getByRole("region", { name: "Grammar" });
const marked = (page: Page) => page.locator(".cm-grammar-spelling");
const current = (page: Page) => page.locator(".cm-current-problem");
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });

/** The first check downloads Harper, so allow for that. */
const checked = (page: Page, words = ["recieved", "lettr", "parsel"]) => expect(marked(page)).toHaveText(words, { timeout: 60_000 });

test("opens a problem on a click, not on hover, and closes when it's fixed by hand", async ({ page, request }) => {
  const editor = await openChapter(page, await newChapter(request, TEXT));
  await checked(page);

  await marked(page).first().hover();
  await page.waitForTimeout(800);
  await expect(page.locator(".cm-tooltip")).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);

  // Click just after the last letter: the caret lands there, and the problem outlasts another check.
  const box = (await marked(page).nth(1).boundingBox())!;
  await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
  await expect(bar(page)).toContainText("2 of 3");
  await expect(bar(page)).toContainText("“lettr”");
  await expect(current(page)).toHaveText("lettr");
  await expect(editor).toBeFocused();
  await page.waitForTimeout(800);
  await expect(bar(page)).toContainText("2 of 3");

  await page.keyboard.press("Backspace");
  await page.keyboard.type("er");
  await expect(bar(page)).toHaveCount(0);
  await expect(editor.locator(".cm-line").first()).toHaveText("She recieved a letter.");
});

test("fixes problems in a row, and undoes only the last", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await checked(page);

  await marked(page).first().click();
  await button(page, "received").click();
  await expect(current(page)).toHaveText("lettr");
  // Focus went on to the next problem's buttons, so the keyboard can carry on.
  await expect(bar(page).locator(".review-bar-actions .btn").first()).toBeFocused();
  await button(page, "letter").click();
  await expect(current(page)).toHaveText("parsel");
  await button(page, "parcel").click();
  await expect(bar(page)).toContainText("No problems left.");
  await expect(saveState(page)).toHaveText("Saved");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("She received a letter.\n\nThe parcel was late.");

  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line")).toHaveText(["She received a letter.", "", "The parsel was late."]);
});

test("ignores a problem, adds a word to the dictionary and moves on each time", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The parsel was late.\n\nShe recieved a parsel and a lettr."));
  await checked(page, ["parsel", "recieved", "parsel", "lettr"]);

  await marked(page).first().click();
  await button(page, "Add to dictionary").click();
  await expect(current(page)).toHaveText("recieved");
  await checked(page, ["recieved", "lettr"]);
  await expect(bar(page)).toContainText("1 of 2");
  await button(page, "Ignore").click();
  await expect(current(page)).toHaveText("lettr");
  await checked(page, ["lettr"]);
  await expect(bar(page)).toContainText("1 of 1");
});

test("steps with F8 and closes with Escape without leaving focus mode", async ({ page, request }) => {
  const editor = await openChapter(page, await newChapter(request, TEXT));
  await checked(page);
  await page.locator(".desk-bar").getByRole("button", { name: "Focus", exact: true }).click();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");

  await page.keyboard.press("F8");
  await expect(current(page)).toHaveText("recieved");
  await page.keyboard.press("Shift+F8");
  await expect(current(page)).toHaveText("parsel");
  await page.keyboard.press("F8");
  await expect(current(page)).toHaveText("recieved");
  await button(page, "Next").click();
  await expect(current(page)).toHaveText("lettr");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator(".focus-mode")).toHaveCount(1);
});

test("opens from Tools, and says when there is nothing to fix", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The lamp was lit."));
  const tools = page.locator(".desk-more > summary", { hasText: "Tools" });
  await tools.click();
  await page.getByRole("button", { name: "Grammar problems" }).click();
  await expect(bar(page)).toContainText("No problems in this chapter.", { timeout: 60_000 });

  // Turning grammar off closes the bar.
  await tools.click();
  await page.getByRole("combobox", { name: "Grammar checking" }).selectOption("off");
  await expect(bar(page)).toHaveCount(0);
  await tools.click();
  await expect(page.getByRole("button", { name: "Grammar problems" })).toBeDisabled();
});

test("sits above the read aloud player", async ({ page, request }) => {
  await page.addInitScript(() => {
    const voice = { voiceURI: "test-voice", name: "Test voice", lang: "en-GB", localService: true, default: true };
    const synth = { getVoices: () => [voice], addEventListener() {}, removeEventListener() {}, speak() {}, cancel() {}, pause() {}, resume() {} };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    // The browser's own utterance only takes a real voice.
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class { constructor(readonly text: string) {} }, configurable: true });
  });
  await openChapter(page, await newChapter(request, TEXT));
  await checked(page);
  await page.keyboard.press("Control+Alt+KeyP");
  const player = page.getByRole("region", { name: "Read aloud" });
  await expect(player).toContainText("Reading");
  await marked(page).first().click();
  const above = (await bar(page).boundingBox())!;
  const below = (await player.boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(below.y);
  await player.getByRole("button", { name: "Pause" }).click();
  await expect(player).toContainText("Paused");
  await button(page, "Next").click();
  await expect(current(page)).toHaveText("lettr");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("offers no fixes while reading, and fixes with a tap while editing", async ({ page, request }) => {
    const chapter = await newChapter(request, TEXT);
    await openChapter(page, chapter);
    await checked(page);
    await marked(page).first().tap();
    await expect(button(page, "Ignore")).toBeVisible();
    await expect(button(page, "received")).toHaveCount(0);
    await button(page, "Close").click();

    await page.locator(".desk-bar").getByRole("button", { name: "Edit", exact: true }).click();
    await marked(page).first().tap();
    await button(page, "received").tap();
    await expect(current(page)).toHaveText("lettr");
    const box = (await bar(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(TEXT.replace("recieved", "received"));
  });
});
