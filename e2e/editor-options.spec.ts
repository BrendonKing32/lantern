// Editor options that switch without recreating the editor (docs/design/split-chapter-editor.md,
// step 3): focus mode's typewriter scrolling and dimming, and grammar checking. Switching them
// must keep the chapter's text, the selection and the undo history.
import { expect, test, type Page } from "@playwright/test";
import { newChapter, openChapter, saveState, serverChapter } from "./lantern";

const focusBar = (page: Page) => page.locator(".focus-bar");

/** The text the browser has selected, once the editor has put its selection back on focus. */
const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

/** Where the line holding the caret sits on screen, from 0 (top) to 1 (bottom). */
const caretLineHeight = (page: Page) =>
  page.evaluate(() => {
    const range = window.getSelection()!.getRangeAt(0);
    const rect = range.getClientRects()[0] ?? range.startContainer.parentElement!.getBoundingClientRect();
    return (rect.top + rect.height / 2) / window.innerHeight;
  });

test("switches typewriter scrolling and dimming without losing the text, selection or undo", async ({ page, request }) => {
  const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the long walk home.`);
  const chapter = await newChapter(request, paragraphs.join("\n\n"));
  const editor = await openChapter(page, chapter);

  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Rain.");
  await expect(saveState(page)).toHaveText("Saved");

  // Focus mode with both options on (their default): every paragraph but this one is dimmed,
  // and the line being written sits in the middle of the screen.
  await page.locator(".desk-bar").getByRole("button", { name: "Focus", exact: true }).click();
  await expect(focusBar(page).getByRole("button", { name: "Dim" })).toHaveAttribute("aria-pressed", "true");
  await expect(focusBar(page).getByRole("button", { name: "Typewriter" })).toHaveAttribute("aria-pressed", "true");
  await editor.focus();
  await page.keyboard.type(" Wind.");
  await expect(editor.locator(".cm-line").last()).toHaveText("Paragraph 60 of the long walk home. Rain. Wind.");
  await expect(editor.locator(".cm-dimmed").first()).toBeVisible();
  await expect(editor.locator(".cm-line").last()).not.toHaveClass(/cm-dimmed/);
  await expect.poll(() => caretLineHeight(page)).toBeGreaterThan(0.3);
  expect(await caretLineHeight(page)).toBeLessThan(0.7);

  // Select "Wind.", then switch both options off and on again.
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowLeft");
  const dim = focusBar(page).getByRole("button", { name: "Dim" });
  const typewriter = focusBar(page).getByRole("button", { name: "Typewriter" });
  await dim.click();
  await expect(dim).toHaveAttribute("aria-pressed", "false");
  await expect(editor.locator(".cm-dimmed")).toHaveCount(0);
  await typewriter.click();
  await expect(typewriter).toHaveAttribute("aria-pressed", "false");
  await dim.click();
  await expect(dim).toHaveAttribute("aria-pressed", "true");
  await expect(editor.locator(".cm-dimmed").first()).toBeVisible();
  await typewriter.click();
  await expect(typewriter).toHaveAttribute("aria-pressed", "true");

  // The selection survived: typing replaces it. Undo takes back that, then the writing before.
  await editor.focus();
  await expect.poll(() => selectedText(page)).toBe("Wind.");
  await page.keyboard.type("Hail.");
  await expect(editor.locator(".cm-line").last()).toHaveText("Paragraph 60 of the long walk home. Rain. Hail.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line").last()).toHaveText("Paragraph 60 of the long walk home. Rain. Wind.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line").last()).toHaveText("Paragraph 60 of the long walk home. Rain.");

  await focusBar(page).getByRole("button", { name: "Leave focus" }).click();
  await expect(focusBar(page)).toHaveCount(0);
  await expect(editor.locator(".cm-dimmed")).toHaveCount(0);
  await expect(editor.locator(".cm-line").last()).toHaveText("Paragraph 60 of the long walk home. Rain.");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(`${paragraphs.join("\n\n")} Rain.`);
});

test("switches grammar checking without losing the text or selection", async ({ page, request }) => {
  const chapter = await newChapter(request, "The lamp was lit.\n\nShe walked to the river.");
  const editor = await openChapter(page, chapter);
  const grammar = page.getByRole("combobox", { name: "Grammar checking" });
  const tools = page.locator(".desk-more > summary", { hasText: "Tools" });

  // Grammar is on by default: Harper checks, so the browser's own spellcheck is off.
  await expect(editor).toHaveAttribute("spellcheck", "false");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Slowly.");
  await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft");

  await tools.click();
  await grammar.selectOption("off");
  await expect(editor).toHaveAttribute("spellcheck", "true");
  await tools.click();
  await grammar.selectOption({ label: "Grammar: UK English" });
  await expect(editor).toHaveAttribute("spellcheck", "false");
  await tools.click();
  await grammar.selectOption("off");
  await expect(editor).toHaveAttribute("spellcheck", "true");

  // The text and selection are as they were: typing replaces "Slowly", and undo takes it back.
  await expect(editor.locator(".cm-line").last()).toHaveText("She walked to the river. Slowly.");
  await editor.focus();
  await expect.poll(() => selectedText(page)).toBe("Slowly");
  await page.keyboard.type("Softly");
  await expect(editor.locator(".cm-line").last()).toHaveText("She walked to the river. Softly.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line").last()).toHaveText("She walked to the river. Slowly.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line").last()).toHaveText("She walked to the river.");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("The lamp was lit.\n\nShe walked to the river.");
});

test("marks a misspelling soon after a pause, but not the word being typed", async ({ page, request }) => {
  const chapter = await newChapter(request, "The lamp was lit.");
  const editor = await openChapter(page, chapter);
  const misspelled = editor.locator(".cm-grammar-spelling");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" She recieved a lettr");
  // The first check downloads Harper, so allow for that. The earlier word being marked shows the
  // check has run; the word at the caret may not be finished, so it isn't marked.
  await expect(misspelled).toHaveText(["recieved"], { timeout: 60_000 });

  // Moving past it, by typing or with the arrow keys, marks it.
  await page.keyboard.type(" ");
  await expect(misspelled).toHaveText(["recieved", "lettr"], { timeout: 3_000 });
  await page.keyboard.type("and a parsel");
  await page.waitForTimeout(1_000);
  await expect(misspelled).toHaveText(["recieved", "lettr"]);
  await page.keyboard.press("ArrowLeft");
  await expect(misspelled).toHaveText(["recieved", "lettr", "parsel"], { timeout: 3_000 });
});
