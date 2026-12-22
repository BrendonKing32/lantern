// The prose lens (docs/design/prose-lens.md, step 1): marks in the chapter, and the bar to go through them.
import { expect, test, type Page } from "@playwright/test";
import { newChapter, openChapter, saveState, serverChapter } from "./lantern";

const TEXT = "She saw the river.\n\nHe felt the cold, and it seemed late.\n\n“I noticed,” she said.";

const bar = (page: Page) => page.getByRole("region", { name: "Filter words" });
const marks = (page: Page) => page.locator(".cm-lens-word");
const current = (page: Page) => page.locator(".cm-lens-current");
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");
const lens = (page: Page) => page.getByRole("combobox", { name: "Prose lens" });

async function chooseLens(page: Page, label: string, menu = "Tools") {
  await page.locator(".desk-more > summary", { hasText: menu }).click();
  await lens(page).selectOption({ label });
}

test("marks filter words and steps through them, without changing the chapter", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await expect(marks(page)).toHaveCount(0);
  await chooseLens(page, "Lens: Filter words");
  await expect(marks(page)).toHaveText(["saw", "felt", "seemed"]);
  await expect(bar(page)).toContainText("3 marked");

  await button(page, "Next").click();
  await expect(current(page)).toHaveText("saw");
  await expect(bar(page)).toContainText("1 of 3");
  await expect(button(page, "Next")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(current(page)).toHaveText("felt");
  await button(page, "Previous").click();
  await button(page, "Previous").click();
  await expect(current(page)).toHaveText("seemed");

  // The passage is selected, so a note goes on it.
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  const notes = page.getByRole("complementary", { name: /^Notes for / });
  await expect(notes.locator(".margin-note-form blockquote")).toHaveText("seemed");
  await notes.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Close notes" }).click();

  // Dialogue is skipped until the writer asks for it. Escape closes the menu, then the lens.
  await bar(page).getByText("Options").click();
  await bar(page).getByLabel("Skip dialogue").uncheck();
  await expect(marks(page)).toHaveText(["saw", "felt", "seemed", "noticed"]);
  await page.keyboard.press("Escape");
  await expect(bar(page).getByLabel("Skip dialogue")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  await expect(editor).toBeFocused();
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await expect(lens(page)).toHaveValue("off");
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: TEXT, version: 1 });
});

test("keeps up with writing, makes way for Focus mode and stays on through a reload", async ({ page, request }) => {
  const editor = await openChapter(page, await newChapter(request, TEXT));
  await chooseLens(page, "Lens: Filter words");
  await expect(bar(page)).toContainText("3 marked");

  // Clicking a mark goes to it and leaves the caret there.
  await marks(page).nth(1).click();
  await expect(bar(page)).toContainText("2 of 3");
  await expect(editor).toBeFocused();
  expect(await selectedText(page)).toBe("");

  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("They heard it. ");
  await expect(marks(page)).toHaveText(["heard", "saw", "felt", "seemed"]);
  await expect(bar(page)).toContainText("3 of 4");
  await expect(current(page)).toHaveText("felt");
  await expect(saveState(page)).toHaveText("Saved");

  await page.locator(".desk-bar").getByRole("button", { name: "Focus", exact: true }).click();
  await expect(marks(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await page.locator(".focus-bar").getByRole("button", { name: "Leave focus" }).click();
  await expect(marks(page)).toHaveCount(4);

  await page.reload();
  await expect(marks(page)).toHaveCount(4, { timeout: 15_000 });
  await expect(bar(page)).toContainText("4 marked");
});

test("gives the bar to a grammar problem and takes it back", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "She saw the parsel."));
  await chooseLens(page, "Lens: Filter words");
  await expect(bar(page)).toContainText("1 marked");
  await expect(page.locator(".cm-grammar-spelling")).toHaveText("parsel", { timeout: 60_000 });
  await page.locator(".cm-grammar-spelling").click();
  const grammar = page.getByRole("region", { name: "Grammar" });
  await expect(grammar).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await grammar.getByRole("button", { name: "Close" }).click();
  await expect(bar(page)).toContainText("1 marked");
});

test("says so when a chapter has none", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The lamp was lit."));
  await chooseLens(page, "Lens: Filter words");
  await expect(bar(page)).toContainText("None in this chapter.");
  await expect(button(page, "Next")).toBeDisabled();
});

test("finds echoes within the distance chosen, and remembers it", async ({ page, request }) => {
  const echoes = page.getByRole("region", { name: "Echoes" });
  const text = `The lamp was lit. ${"It was so. ".repeat(12)}The lamp went out.`;
  const chapter = await newChapter(request, text);
  await openChapter(page, chapter);
  await chooseLens(page, "Lens: Echoes");
  await expect(marks(page)).toHaveText(["lamp", "lamp"]);
  await expect(echoes).toContainText("2 marked");
  await echoes.getByRole("button", { name: "Next", exact: true }).click();
  await expect(echoes).toContainText("“lamp”, again in 39 words");
  await expect(current(page)).toHaveText("lamp");

  await echoes.getByText("Options").click();
  await expect(echoes.getByLabel("Distance")).toHaveValue("75");
  await echoes.getByLabel("Distance").selectOption({ label: "Near (30 words)" });
  await expect(marks(page)).toHaveCount(0);
  await expect(echoes).toContainText("None in this chapter.");

  await page.reload();
  await expect(echoes).toContainText("None in this chapter.", { timeout: 15_000 });
  await echoes.getByText("Options").click();
  await expect(echoes.getByLabel("Distance")).toHaveValue("30");
  await echoes.getByLabel("Distance").selectOption({ label: "Far (150 words)" });
  await expect(marks(page)).toHaveCount(2);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: text, version: 1 });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("works while reading and is put away while editing", async ({ page, request }) => {
    await openChapter(page, await newChapter(request, TEXT));
    await chooseLens(page, "Lens: Filter words", "More");
    await expect(bar(page)).toContainText("3 marked");
    await button(page, "Next").tap();
    await button(page, "Next").tap();
    await expect(current(page)).toHaveText("felt");
    await marks(page).first().tap();
    await expect(current(page)).toHaveText("saw");
    await bar(page).getByText("Options").tap();
    const menu = (await bar(page).locator(".review-bar-options-menu").boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);

    await page.locator(".desk-bar").getByRole("button", { name: "Edit", exact: true }).click();
    await expect(marks(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await page.locator(".desk-bar").getByRole("button", { name: "Done", exact: true }).click();
    await expect(marks(page)).toHaveCount(3);
  });
});
