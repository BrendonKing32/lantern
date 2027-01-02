// What a reader types about a chapter on a review link goes to the author with that chapter.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter } from "./lantern";

const FIRST = "The boats went out before light.";

async function newLink(request: APIRequestContext) {
  const { projectId } = await newChapter(request, FIRST);
  const second = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title: "The ferry" } })).json();
  await request.put(`${API}/api/chapters/${second.id}`, { data: { content: "The ferry came in.", baseVersion: 0 } });
  const link = await (await request.post(`${API}/api/projects/${projectId}/shares`, { data: { label: "Beta" } })).json();
  const feedback = async () => (await (await request.get(`${API}/api/projects/${projectId}/feedback`)).json())
    .map((row: { chapter_title: string; body: string }) => [row.chapter_title, row.body]);
  return { link, feedback };
}
const chapters = (page: Page) => page.getByRole("combobox", { name: "Chapter", exact: true });
const open = async (page: Page, index: number, text: string) => {
  await chapters(page).selectOption({ index });
  await expect(page.locator(".public-manuscript pre")).toHaveText(text);
};
const whole = (page: Page) => page.locator(".public-feedback form").last();
const select = (page: Page) => page.locator(".public-manuscript pre").evaluate((pre) => {
  const range = document.createRange();
  range.setStart(pre.firstChild!, 4);
  range.setEnd(pre.firstChild!, 9);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
});

test("an unsent comment stays with its chapter", async ({ page, request }) => {
  const { link, feedback } = await newLink(request);
  await page.goto(`/share/${link.token}`);
  await expect(page.locator(".public-manuscript pre")).toHaveText(FIRST);
  const title = await chapters(page).locator("option").first().innerText();

  const comment = whole(page).getByLabel("Comment");
  await comment.fill("About the boats.");
  await select(page);
  await page.getByRole("button", { name: "Comment on selected text" }).click();
  const passage = page.locator(".public-passage-form").getByLabel("Comment");
  await passage.fill("Which boats?");
  await page.getByRole("button", { name: "I stopped here" }).click();
  await page.getByLabel("Why? (optional)").fill("Too many boats.");

  await open(page, 1, "The ferry came in.");
  await expect(comment).toHaveValue("");
  await select(page);
  await page.getByRole("button", { name: "Comment on selected text" }).click();
  await expect(passage).toHaveValue("");
  await page.getByRole("button", { name: "I stopped here" }).click();
  await expect(page.getByLabel("Why? (optional)")).toHaveValue("");
  await comment.fill("About the ferry.");
  await whole(page).getByRole("button", { name: "Send privately" }).click();
  await expect(whole(page)).toContainText("Sent privately");

  await open(page, 0, FIRST);
  await expect(whole(page)).not.toContainText("Sent privately");
  await expect(comment).toHaveValue("About the boats.");
  await select(page);
  await page.getByRole("button", { name: "Comment on selected text" }).click();
  await expect(passage).toHaveValue("Which boats?");
  await whole(page).getByRole("button", { name: "Send privately" }).click();
  await expect(comment).toHaveValue("");
  expect(await feedback()).toEqual([[title, "About the boats."], ["The ferry", "About the ferry."]]);
});

test("a comment still on its way when the reader moves on leaves the next chapter's alone", async ({ page, request }) => {
  const { link, feedback } = await newLink(request);
  await page.goto(`/share/${link.token}`);
  await expect(page.locator(".public-manuscript pre")).toHaveText(FIRST);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/comments", async (route) => { await held; await route.continue(); });
  const comment = whole(page).getByLabel("Comment");
  await comment.fill("About the boats.");
  await whole(page).getByRole("button", { name: "Send privately" }).click();
  await open(page, 1, "The ferry came in.");
  await comment.fill("About the ferry.");
  release();
  await expect(whole(page).getByRole("button", { name: "Send privately" })).toBeEnabled();
  await expect(comment).toHaveValue("About the ferry.");
  await open(page, 0, FIRST);
  await expect(comment).toHaveValue("");
  await expect(whole(page)).toContainText("Sent privately");
  expect((await feedback()).map(([, body]: string[]) => body)).toEqual(["About the boats."]);
});
