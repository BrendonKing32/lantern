import { expect, test, type Page } from "@playwright/test";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd, unique } from "./lantern";

/** Every save of `chapterId` the page sends, in order. */
function recordSaves(page: Page, chapterId: string) {
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === `/api/chapters/${chapterId}`) {
      saves.push((request.postDataJSON() as { content: string }).content);
    }
  });
  return saves;
}

test("restores a version from History over unsaved writing, saving it once", async ({ page, request }) => {
  const earlier = "Mara walked to the pier.";
  const later = "Mara walked to the harbour. The boats were gone.";
  const chapter = await newChapter(request, earlier);
  expect((await request.put(`${API}/api/chapters/${chapter.chapterId}`, { data: { content: later, baseVersion: 1 } })).ok()).toBe(true);
  const editor = await openChapter(page, chapter);

  // Writing that doesn't reach the server waits on this device, with a retry pending.
  await page.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
    route.request().method() === "PUT" ? route.abort() : route.fallback());
  await typeAtEnd(page, " Unsaved.");
  await expect(saveState(page)).toHaveText("Offline, kept on this device");
  await page.unrouteAll();
  const saves = recordSaves(page, chapter.chapterId);

  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "History" }).click();
  const history = page.getByRole("complementary", { name: /^History of / });
  await history.locator(".history-item").filter({ hasText: "5 words" }).first().click();
  page.once("dialog", (dialog) => void dialog.accept());
  await history.getByRole("button", { name: "Restore this version" }).click();

  await expect(editor.locator(".cm-line")).toHaveText([earlier]);
  await expect(saveState(page)).toHaveText("Saved");
  await expect(history).toHaveCount(0);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: earlier, version: 3 });
  // What the restore replaced on the server is kept in History.
  expect(await historyTexts(request, chapter.chapterId)).toContain(later);

  // The pending retry of the unsaved writing doesn't follow the restore.
  await page.waitForTimeout(6_000);
  expect(saves).toEqual([earlier]);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: earlier, version: 3 });

  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor.locator(".cm-line")).toHaveText([earlier]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("saves unsaved writing once when switching to another chapter", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const nextTitle = `The return ${unique()}`;
  const next = await request.post(`${API}/api/projects/${chapter.projectId}/chapters`, { data: { title: nextTitle } });
  expect(next.ok()).toBe(true);
  const { id: nextId } = await next.json();
  const editor = await openChapter(page, chapter);
  const saves = recordSaves(page, chapter.chapterId);
  let savedBeforeSwitch = -1;

  // Switch before the autosave is due: closing the chapter sends it.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" Switched away.");
  savedBeforeSwitch = saves.length;
  await page.locator(".chapter-open").filter({ hasText: nextTitle }).click();
  await expect(page.locator(".page-title")).toHaveText(nextTitle);
  await expect(saveState(page)).toHaveText("Saved");

  await expect.poll(async () => serverChapter(request, chapter.chapterId)).toMatchObject({
    content: "It was a dark night. Switched away.",
    version: 2,
  });
  // No second save follows, from a timer or a retry of the closed chapter.
  await page.waitForTimeout(6_000);
  expect(savedBeforeSwitch).toBe(0);
  expect(saves).toEqual(["It was a dark night. Switched away."]);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ version: 2 });
  expect(await serverChapter(request, nextId)).toMatchObject({ content: "", version: 0 });

  // Back in the first chapter, the writing is there with nothing to choose between.
  await page.locator(".chapter-open").first().click();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor.locator(".cm-line")).toHaveText(["It was a dark night. Switched away."]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(saves).toHaveLength(1);
});

test("saves a milestone with the writing whose save is still pending", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const editor = await openChapter(page, chapter);
  const saves = recordSaves(page, chapter.chapterId);

  // The first save is held on its way to the server.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/chapters/${chapter.chapterId}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.fallback();
  });
  const firstSave = page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith(`/api/chapters/${chapter.chapterId}`));
  await typeAtEnd(page, " First.");
  await firstSave;
  // More writing while that save is out: its own save waits for the first.
  await page.keyboard.type(" Second.");

  const name = `Draft ${unique()}`;
  await page.getByText("More", { exact: true }).click();
  await page.getByRole("button", { name: "Milestones" }).click();
  const dialog = page.getByRole("dialog", { name: "Milestones" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Save a milestone" }).click();
  await expect(dialog.getByRole("button", { name: "Save a milestone" })).toBeDisabled();
  release();

  await expect(dialog.getByText(name)).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(saveState(page)).toHaveText("Saved");
  const final = "It was a dark night. First. Second.";
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: final, version: 3 });
  expect(saves).toEqual(["It was a dark night. First.", final]);

  const milestones: { id: string; name: string }[] = await (await request.get(`${API}/api/projects/${chapter.projectId}/milestones`)).json();
  const milestone = milestones.find((m) => m.name === name);
  expect(milestone).toBeDefined();
  const kept = await (await request.get(`${API}/api/milestones/${milestone!.id}/chapters/${chapter.chapterId}`)).json();
  expect(kept).toMatchObject({ content: final, version: 3 });
  await expect(editor.locator(".cm-line")).toHaveText([final]);
});
