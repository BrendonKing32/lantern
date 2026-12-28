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

test("tints sentences by length, and steps through runs only", async ({ page, request }) => {
  const rhythm = page.getByRole("region", { name: "Rhythm" });
  const run = "She crossed the road. He followed her in. They sat down there. Nobody came to them.";
  const text = `It rained.\n\n${run}\n\nThe road went on past the mill and the ford, over the hill, and down at last to the grey and empty sea.\n\nThe innkeeper brought them bread and a jug of beer.`;
  const chapter = await newChapter(request, text);
  await openChapter(page, chapter);
  await chooseLens(page, "Lens: Rhythm");
  await expect(rhythm).toContainText("1 run");
  await expect(page.locator(".cm-lens-short")).toHaveCount(5);
  await expect(page.locator(".cm-lens-medium")).toHaveCount(1);
  await expect(page.locator(".cm-lens-long")).toHaveCount(1);
  for (let i = 0; i < 2; i++) {
    await rhythm.getByRole("button", { name: "Next", exact: true }).click();
    await expect(rhythm).toContainText("1 of 1");
    await expect(rhythm).toContainText("4 sentences of 4 words");
    // One outline round the whole run, not one a sentence.
    await expect(current(page)).toHaveCount(1);
    await expect(current(page)).toHaveText(run);
  }

  // The text stays readable on the strongest tint, in every theme.
  await page.addStyleTag({ content: "* { transition: none !important; }" }); // or colours are read part-way
  const contrasts = await page.evaluate(() => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (...colors: string[]) => {
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const mark = document.querySelector(".cm-lens-long")!;
    const root = document.documentElement;
    return ["", "hearth", "pine", "tide", "shadow", "github-dark", "github-light", "clay", "halloween", "christmas", "parchment"].map((theme) => {
      root.dataset.theme = theme;
      const room = getComputedStyle(root).getPropertyValue("--night").trim();
      const behind = paint(room, getComputedStyle(mark).backgroundColor);
      const ink = paint(getComputedStyle(mark).color);
      const ratio = (Math.max(behind, ink) + 0.05) / (Math.min(behind, ink) + 0.05);
      return { theme, tinted: behind !== paint(room), ratio };
    });
  });
  for (const { theme, tinted, ratio } of contrasts) {
    expect(tinted, theme).toBe(true);
    expect(ratio, theme).toBeGreaterThanOrEqual(4.5);
  }
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: text, version: 1 });
});

test("says there are no runs, though sentences are tinted", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "It rained. She went out anyway."));
  await chooseLens(page, "Lens: Rhythm");
  await expect(page.getByRole("region", { name: "Rhythm" })).toContainText("No runs in this chapter.");
  await expect(page.locator(".cm-lens-short")).toHaveCount(2);
});

test("ignores a word in this novel, on every device, until it's marked again", async ({ page, context, browser, request }) => {
  const adverbs = page.getByRole("region", { name: "Adverbs" });
  const act = (name: string) => adverbs.getByRole("button", { name, exact: true });
  const text = "She spoke softly. He nodded slowly, and softly shut the only door.";
  const chapter = await newChapter(request, text);
  await openChapter(page, chapter);
  await chooseLens(page, "Lens: Adverbs");
  await expect(marks(page)).toHaveText(["softly", "slowly", "softly"]);
  await expect(act("Ignore")).toHaveCount(0); // nothing is current yet
  await act("Next").click();

  // Offline, it says so and changes nothing.
  await context.setOffline(true);
  await act("Ignore").click();
  await expect(adverbs.getByRole("alert")).toHaveText("Ignoring a word needs a connection. Go online and try again.");
  await expect(marks(page)).toHaveCount(3);
  await context.setOffline(false);

  await act("Ignore").click();
  await expect(marks(page)).toHaveText(["slowly"]);
  await expect(adverbs.getByRole("alert")).toHaveCount(0);
  await expect(adverbs).toContainText("1 marked");
  await expect(act("Next")).toBeFocused(); // the keyboard isn't left on a button that has gone
  await page.keyboard.press("Enter");
  await expect(current(page)).toHaveText("slowly");
  await act("Ignore").focus();
  await page.keyboard.press("Enter");
  await expect(adverbs).toContainText("None in this chapter.");
  await expect(act("Close")).toBeFocused();

  // Another device.
  const other = await (await browser.newContext()).newPage();
  await openChapter(other, chapter);
  await chooseLens(other, "Lens: Adverbs");
  await expect(other.getByRole("region", { name: "Adverbs" })).toContainText("None in this chapter.");
  await other.context().close();

  await page.reload();
  await expect(adverbs).toContainText("None in this chapter.", { timeout: 15_000 });
  await expect(marks(page)).toHaveCount(0);
  await adverbs.getByText("Options").click();
  await expect(adverbs.getByRole("listitem")).toHaveText([/slowly/, /softly/]);
  await act("Mark again: softly").click();
  await expect(marks(page)).toHaveText(["softly", "softly"]);
  await expect(adverbs.locator("summary")).toBeFocused();
  await expect(adverbs.getByRole("listitem")).toHaveText([/slowly/]);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: text, version: 1 });
});

test("marks how speech is tagged, and ignores a verb until it's marked again", async ({ page, request }) => {
  const dialogue = page.getByRole("region", { name: "Dialogue" });
  const act = (name: string) => dialogue.getByRole("button", { name, exact: true });
  const run = ["“Where?”", "“Here.”", "“Now?”", "“Soon.”", "“How?”", "“Wait.”"];
  const text = `“Come in,” she murmured.\n\n“No,” said Tom.\n\n${run.join("\n\n")}\n\n“Go,” he said.`;
  const chapter = await newChapter(request, text);
  const editor = await openChapter(page, chapter);
  await chooseLens(page, "Lens: Dialogue");
  await expect(marks(page)).toHaveText(["murmured"]);
  await expect(page.locator(".cm-lens-quiet")).toHaveText(["said", "said"]);
  await expect(dialogue).toContainText("1 other tag, 1 run, 2 said or asked");
  await expect(dialogue.getByText("Options")).toHaveCount(0); // nothing to put in it yet

  // Clicking a tint chooses nothing. Next and Previous pass over it.
  await page.locator(".cm-lens-quiet").first().click();
  await expect(current(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Home");
  await act("Next").click();
  await expect(dialogue).toContainText("1 of 2");
  await expect(dialogue).toContainText("“murmured”");
  await expect(current(page)).toHaveText("murmured");
  await act("Next").click();
  await expect(dialogue).toContainText("2 of 2");
  await expect(dialogue).toContainText("6 lines of speech with no speaker named");
  await expect(current(page)).toHaveText(run);
  await expect(act("Ignore")).toHaveCount(0);
  await act("Next").click();
  await expect(current(page)).toHaveText("murmured");

  await act("Ignore").click();
  await expect(marks(page)).toHaveCount(0);
  await expect(dialogue).toContainText("1 run, 2 said or asked");
  await page.reload();
  await expect(dialogue).toContainText("1 run, 2 said or asked", { timeout: 15_000 });
  await expect(marks(page)).toHaveCount(0);
  await dialogue.getByText("Options").click();
  await act("Mark again: murmured").click();
  await expect(marks(page)).toHaveText(["murmured"]);
  await expect(dialogue.getByText("Options")).toHaveCount(0);
  await expect(act("Next")).toBeFocused(); // Options went with its last word
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: text, version: 1 });

  // The count keeps up with said, though it isn't a stop.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" “Now,” he said.");
  await expect(dialogue).toContainText("1 other tag, 1 run, 3 said or asked");
});

test("says there are no other tags or runs, though said is tinted", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "“No,” she said."));
  await chooseLens(page, "Lens: Dialogue");
  await expect(page.getByRole("region", { name: "Dialogue" })).toContainText("No other tags or long runs in this chapter.");
  await expect(page.locator(".cm-lens-quiet")).toHaveText("said");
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
