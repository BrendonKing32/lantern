// The novel Search lands on the match that was opened, not the word's first occurrence
// (docs/design/consistency-fixes.md, step 1), and on the right copy of a repeated line
// (docs/design/repeated-passages.md, step 1), against the real Worker.
import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter } from "./lantern";

const sentences = [
  "The lamp on the hall table had gone out long before anyone looked.",
  "She carried a second lamp up the stairs, counting every step.",
  "At dawn the brass lamp in the attic window was the only light left.",
];
const text = sentences.join(" ");

const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

async function search(page: Page, term: string) {
  await page.locator(".desk-actions").getByRole("button", { name: "Search", exact: true }).click();
  const panel = page.getByRole("region", { name: "Search and replace across the whole book" });
  await panel.getByLabel("Find a word or phrase").fill(term);
  await panel.getByRole("button", { name: "Search", exact: true }).click();
  return panel;
}

test("opening the third of three matches selects the third one", async ({ page, request }) => {
  const chapter = await newChapter(request, text);
  await openChapter(page, chapter);

  const panel = await search(page, "lamp");
  await expect(panel.locator(".search-status").first()).toHaveText("3 matches.");
  await panel.getByRole("button", { name: /Match 3$/ }).click();

  await expect.poll(() => selection(page)).toContain("brass lamp in the attic");
  expect(await selection(page)).not.toContain("hall table");
});

test("lands on the right match when an unsaved offline edit moved it", async ({ page, context, request }) => {
  const chapter = await newChapter(request, text);
  const editor = await openChapter(page, chapter);

  await context.setOffline(true);
  try {
    await editor.click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("A new lamp glowed. ");
    await expect(saveState(page)).toHaveText("Offline, kept on this device");

    const panel = await search(page, "lamp");
    await expect(panel.locator(".search-status").first()).toHaveText("4 matches.");
    // The original third match is now the fourth.
    await panel.getByRole("button", { name: /Match 4$/ }).click();

    await expect.poll(() => selection(page)).toContain("brass lamp in the attic");
    expect(await selection(page)).not.toContain("glowed");
    expect((await serverChapter(request, chapter.chapterId)).content).toBe(text);
  } finally {
    await context.setOffline(false);
  }

  // Back online in Write, the edit made offline is saved once, with no version choice.
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: `A new lamp glowed. ${text}`, version: 2 });
});

test("falls back to a loose match when the chapter was saved elsewhere after searching", async ({ page, request }) => {
  const first = await newChapter(request, "Nothing to find here.");
  const created = await request.post(`${API}/api/projects/${first.projectId}/chapters`, { data: { title: "The attic" } });
  expect(created.ok()).toBe(true);
  const { id: secondId } = await created.json();
  expect((await request.put(`${API}/api/chapters/${secondId}`, { data: { content: text, baseVersion: 0 } })).ok()).toBe(true);
  await openChapter(page, first);

  const panel = await search(page, "lamp");
  await expect(panel.locator(".search-status").first()).toHaveText("3 matches.");

  // Another device changes only the spacing inside the third match's stretch.
  const moved = text.replace("brass lamp in the attic", "brass  lamp in   the attic");
  expect((await request.put(`${API}/api/chapters/${secondId}`, { data: { content: moved, baseVersion: 1 } })).ok()).toBe(true);

  await panel.getByRole("button", { name: /Match 3$/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${first.projectId}/${secondId}$`));
  await expect(page.locator(".cm-content")).toContainText("lamp in   the attic");
  await expect.poll(() => selection(page)).toContain("lamp in   the attic");
  expect(await selection(page)).toContain("brass  lamp");
});

// docs/design/repeated-passages.md, step 1: a line that repeats in the chapter. The selected text
// can't tell identical copies apart and typing over it would change the chapter, so these tests
// read the next line of writing after the editor line that holds the selection.
const refrain = ['"No."', "She turned away from the window.", '"No."', "He followed her into the hall.", '"No."', "The door shut behind them both."];
const refrainText = refrain.join("\n\n");

const lineAfterSelection = (page: Page) =>
  page.evaluate(() => {
    const node = window.getSelection()?.anchorNode;
    const line = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
    if (!line) return null;
    let next = line.nextElementSibling;
    while (next && !next.textContent?.trim()) next = next.nextElementSibling;
    return { selected: window.getSelection()?.toString() ?? "", line: line.textContent ?? "", next: next?.textContent ?? null };
  });

test("opening the third of three identical lines selects the third", async ({ page, request }) => {
  const chapter = await newChapter(request, refrainText);
  await openChapter(page, chapter);

  const panel = await search(page, "No.");
  await expect(panel.locator(".search-status").first()).toHaveText("3 matches.");
  await panel.getByRole("button", { name: /Match 3$/ }).click();

  await expect.poll(() => lineAfterSelection(page)).toEqual({
    selected: '"No."', line: '"No."', next: "The door shut behind them both.",
  });
});

test("selects the right copy of a repeated line after an unsaved offline edit added one", async ({ page, context, request }) => {
  const chapter = await newChapter(request, refrainText);
  const editor = await openChapter(page, chapter);

  await context.setOffline(true);
  try {
    await editor.click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type('"No."');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(saveState(page)).toHaveText("Offline, kept on this device");

    const panel = await search(page, "No.");
    await expect(panel.locator(".search-status").first()).toHaveText("4 matches.");
    // The original third line is now the fourth match.
    await panel.getByRole("button", { name: /Match 4$/ }).click();

    await expect.poll(() => lineAfterSelection(page)).toEqual({
      selected: '"No."', line: '"No."', next: "The door shut behind them both.",
    });
  } finally {
    await context.setOffline(false);
  }
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(`"No."\n\n${refrainText}`);
});

for (const [where, viewport] of [["a phone", { width: 390, height: 844 }], ["a desktop", { width: 1280, height: 800 }]] as const) {
  test(`a match deep in a long chapter ends up on screen, on ${where}`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    // Paragraphs of very different lengths, so the editor's guess at the height above is well out.
    const long = Array.from({ length: 400 }, (_, i) =>
      i === 300 ? "Here at last was the brass key." : i % 9 === 0 ? `Then ${i}. ${"The rain went on and on over the harbour. ".repeat(24)}` : `“No,” she said, ${i}.`).join("\n\n");
    const first = await newChapter(request, "Nothing to find here.");
    const { id } = await (await request.post(`${API}/api/projects/${first.projectId}/chapters`, { data: { title: "The long one" } })).json();
    expect((await request.put(`${API}/api/chapters/${id}`, { data: { content: long, baseVersion: 0 } })).ok()).toBe(true);
    const line = page.locator(".cm-line", { hasText: "Here at last was the brass key." });

    // Straight from the address, as Search series opens one.
    await page.goto(`/#/p/${first.projectId}/${id}?find=${encodeURIComponent("the brass key")}`);
    await expect(line).toBeInViewport({ timeout: 15_000 });
    // It stays there once the text above has its real height.
    await page.waitForTimeout(1000);
    await expect(line).toBeInViewport();
    const box = (await line.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - viewport.height / 2)).toBeLessThan(viewport.height / 4);
  });
}
