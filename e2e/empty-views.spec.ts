// Empty views offer a next step, and the planned-card menu (docs/design/ui-refinements.md, step 6).
import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

// Wide enough for the views to be buttons in the bar.
test.use({ viewport: { width: 1600, height: 900 } });

const choose = (page: Page, view: string) =>
  page.getByRole("group", { name: "View", exact: true }).getByRole("button", { name: view, exact: true }).click();

test("an empty Timeline opens Scenes", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The ford."));
  await choose(page, "Timeline");
  await page.getByRole("button", { name: "Open Scenes", exact: true }).click();
  await expect(page.getByRole("region", { name: "Scene planning board" })).toBeVisible();
});

test("an empty Revision pass says what will appear there", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The ford."));
  await choose(page, "Revision pass");
  await expect(page.getByText("Nothing is waiting for revision.")).toBeVisible();
  await expect(page.getByText(/^Your margin notes, comments and answers from review links/)).toBeVisible();
});

test("Submissions leads to Where to submit until someone is on it", async ({ page, request }) => {
  await openChapter(page, await newChapter(request, "The ford."));
  await choose(page, "Submissions");
  const view = page.getByRole("region", { name: "Submissions", exact: true });
  const record = view.getByRole("button", { name: "Record a submission", exact: true });
  const addSomeone = view.getByRole("button", { name: "Add someone to submit to", exact: true });
  await expect(addSomeone).toBeEnabled();
  await expect(record).toHaveCount(0);
  await addSomeone.click();
  await expect(view.getByRole("tab", { name: "Where to submit" })).toHaveAttribute("aria-selected", "true");

  await view.getByRole("button", { name: "Add", exact: true }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill("Quill Literary");
  await form.getByRole("button", { name: /^(Add|Save)$/ }).click();
  await expect(view.getByRole("button", { name: /Quill Literary/ }).first()).toBeVisible();
  await view.getByRole("tab", { name: "Submissions" }).click();
  await expect(record).toBeEnabled();
  await expect(addSomeone).toHaveCount(0);
});

test("the planned-card menu shows only with a card to choose, and links it", async ({ page, request }) => {
  const novel = await newChapter(request, "The ford.\n\n***\n\nThe crossing.");
  await openChapter(page, novel);
  await choose(page, "Scenes");
  const board = page.getByRole("region", { name: "Scene planning board" });
  const menus = board.getByLabel("This is…");
  await expect(board.getByText("No card", { exact: true })).toHaveCount(2);
  await expect(menus).toHaveCount(0);

  const added = await request.post(`${API}/api/projects/${novel.projectId}/scenes`, { data: { chapterId: novel.chapterId } });
  const scene = await added.json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "Mara crosses" } })).ok()).toBe(true);
  await page.reload();
  await expect(menus).toHaveCount(2);
  await menus.nth(1).selectOption({ label: "Mara crosses" });
  await expect(board.getByText("No card", { exact: true })).toHaveCount(1);
  await expect(menus).toHaveCount(0);
  const list = await (await request.get(`${API}/api/projects/${novel.projectId}/scenes`)).json();
  const scenes: { id: string; in_text: boolean; passage_index: number | null }[] = Array.isArray(list) ? list : list.scenes;
  expect(scenes.find((s) => s.id === scene.id)).toMatchObject({ in_text: true, passage_index: 1 });
});
