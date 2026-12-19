// Moving between the novel's views keeps what each view was doing, and never touches the
// writing in progress (docs/design/split-novel-view.md, step 2).
import { expect, test, type Page } from "@playwright/test";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd } from "./lantern";

async function chooseView(page: Page, label: string) {
  // The Submissions button's name carries any overdue count after the label.
  const name = new RegExp(`^${label}( ,|$)`);
  const menu = page.locator(".view-menu");
  if (await menu.count()) {
    await menu.locator("summary").click();
    await menu.getByRole("group", { name: "View" }).getByRole("button", { name }).click();
    return;
  }
  await page.getByRole("group", { name: "View" }).getByRole("button", { name }).click();
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("keeps a scene move's Undo through Timeline and back, and Undo puts the text back", async ({ page, request }) => {
  const original = "The storm broke.\n\n***\n\nMorning came.";
  const chapter = await newChapter(request, original);
  const project = `${API}/api/projects/${chapter.projectId}`;
  for (const [index, title] of ["Storm", "Morning"].entries()) {
    const created = await request.post(`${project}/scenes`, { data: { chapterId: chapter.chapterId } });
    expect(created.ok()).toBe(true);
    const { id } = await created.json();
    expect((await request.patch(`${API}/api/scenes/${id}`, { data: { title, link: { passage_index: index } } })).ok()).toBe(true);
  }

  await openChapter(page, chapter);
  await chooseView(page, "Scenes");
  await page.getByRole("button", { name: "Move Storm down" }).click();
  const moved = page.getByRole("status").filter({ hasText: "Moved Storm." });
  await expect(moved).toBeVisible();
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("Morning came.\n\n***\n\nThe storm broke.");

  await chooseView(page, "Timeline");
  await expect(page.getByRole("region", { name: "Story timeline" })).toBeVisible();
  await chooseView(page, "Scenes");
  await expect(page.getByRole("region", { name: "Scene planning board" })).toBeVisible();
  await expect(moved).toBeVisible();

  await moved.getByRole("button", { name: "Undo" }).click();
  await expect(moved).toHaveCount(0);
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(original);
  // Each move kept the text it replaced in History.
  expect(await historyTexts(request, chapter.chapterId)).toContain(original);
});

test("goes back from the Story Guide to the place in the chapter the writer left", async ({ page, request }) => {
  const chapter = await newChapter(request, "Alpha beta gamma.");
  const editor = await openChapter(page, chapter);
  await editor.click();
  await page.keyboard.press("Control+End");
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowLeft");

  await chooseView(page, "Story Guide");
  await page.getByRole("button", { name: "← Back to Chapter 1" }).click();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor).toBeFocused();
  await page.keyboard.type("!");
  await expect(editor.locator(".cm-line")).toHaveText(["Alpha! beta gamma."]);
});

test("replaces across the book from Search and keeps the open chapter in step", async ({ page, request }) => {
  const chapter = await newChapter(request, "The cat sat.");
  const editor = await openChapter(page, chapter);
  await typeAtEnd(page, " The cat ran.");
  await expect(saveState(page)).toHaveText("Saved");
  const before = await serverChapter(request, chapter.chapterId);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByLabel("Find a word or phrase").fill("cat");
  await page.getByLabel("Replace with").fill("dog");
  await page.getByRole("button", { name: "Preview replacement" }).click();
  await expect(page.getByText("Replace 2 matches across 1 chapter?")).toBeVisible();
  await page.getByRole("button", { name: "Replace all" }).click();
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("The dog sat. The dog ran.");

  await chooseView(page, "Write");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor.locator(".cm-line")).toHaveText(["The dog sat. The dog ran."]);
  // One save for the replacement, none after it, and no version choice.
  expect((await serverChapter(request, chapter.chapterId)).version).toBe(before.version + 1);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("updates the Submissions overdue count after a change in Submissions", async ({ page, request }) => {
  const chapter = await newChapter(request, "Done at last.");
  const project = `${API}/api/projects/${chapter.projectId}`;
  const recipient = await request.post(`${project}/recipients`, { data: { name: "Quill Literary" } });
  expect(recipient.ok()).toBe(true);
  const { id: recipientId } = await recipient.json();
  expect((await request.post(`${project}/submissions`, {
    data: { recipient_id: recipientId, sent_on: day(-60), reply_due: day(-3) },
  })).ok()).toBe(true);

  await openChapter(page, chapter);
  await expect(page.locator(".view-menu summary")).toContainText("1 reply overdue");
  await chooseView(page, "Submissions");
  await page.getByRole("button", { name: "Change date" }).click();
  await page.getByLabel("Reply due").fill(day(14));
  await page.getByLabel("Reply due").press("Enter");
  await expect(page.locator(".view-menu summary")).not.toContainText("overdue");
  await chooseView(page, "Write");
  await expect(page.locator(".view-menu summary")).not.toContainText("overdue");
});

test("keeps unsaved writing through view changes offline and saves it once on reconnecting", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const editor = await openChapter(page, chapter);

  await context.setOffline(true);
  await typeAtEnd(page, " Written on the train.");
  await expect(saveState(page)).toHaveText("Offline, kept on this device");
  for (const view of ["Scenes", "Story Guide", "Corkboard"]) await chooseView(page, view);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: "It was a dark night.", version: 1 });

  // Reconnecting away from Write sends the draft kept on this device.
  await context.setOffline(false);
  await expect.poll(async () => serverChapter(request, chapter.chapterId), { timeout: 15_000 }).toMatchObject({
    content: "It was a dark night. Written on the train.",
    version: 2,
  });
  await chooseView(page, "Write");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor.locator(".cm-line")).toHaveText(["It was a dark night. Written on the train."]);

  // Writing on and a trip through the views online starts no second save.
  await typeAtEnd(page, " Home.");
  for (const view of ["Scenes", "Timeline", "Write"]) await chooseView(page, view);
  await expect(saveState(page)).toHaveText("Saved");
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({
    content: "It was a dark night. Written on the train. Home.",
    version: 3,
  });
});

for (const away of ["Scenes", "Search"]) {
  test(`saves writing kept offline once on reconnecting in Write after a trip to ${away}`, async ({ page, context, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const editor = await openChapter(page, chapter);

    await context.setOffline(true);
    await typeAtEnd(page, " Written on the train.");
    await expect(saveState(page)).toHaveText("Offline, kept on this device");
    if (away === "Search") await page.getByRole("button", { name: "Search", exact: true }).click();
    else await chooseView(page, away);
    await chooseView(page, "Write");
    await expect(editor.locator(".cm-line")).toHaveText(["It was a dark night. Written on the train."]);

    // Reconnecting with the chapter open in Write: the editor sends the draft itself.
    await context.setOffline(false);
    await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await serverChapter(request, chapter.chapterId)).toMatchObject({
      content: "It was a dark night. Written on the train.",
      version: 2,
    });
    await expect(editor.locator(".cm-line")).toHaveText(["It was a dark night. Written on the train."]);
  });
}

test("keeps the version choice through a trip to another view", async ({ browser, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const desk = await (await browser.newContext()).newPage();
  const laptop = await (await browser.newContext()).newPage();
  await openChapter(desk, chapter);
  await openChapter(laptop, chapter);

  await typeAtEnd(desk, " From the desk.");
  await expect(saveState(desk)).toHaveText("Saved");
  await typeAtEnd(laptop, " From the laptop.");
  await expect(saveState(laptop)).toHaveText("Choose a version");

  await chooseView(laptop, "Story Guide");
  await chooseView(laptop, "Write");
  await expect(laptop.locator(".cm-content")).toContainText("From the laptop.");
  await expect(saveState(laptop)).toHaveText("Choose a version");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the desk.");

  await laptop.getByRole("button", { name: "Keep what's on this screen" }).click();
  await expect(saveState(laptop)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the laptop.");
  expect(await historyTexts(request, chapter.chapterId)).toContain("It was a dark night. From the desk.");
});
