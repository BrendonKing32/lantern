import { expect, test } from "@playwright/test";
import { API, unique } from "./lantern";

// Series on the shelf, against the real Worker.

test("groups novels into a series, orders them and removes the series", async ({ page, request }) => {
  const stamp = unique();
  const titles = [`First light ${stamp}`, `Second light ${stamp}`];
  const ids: string[] = [];
  for (const title of titles) {
    ids.push((await (await request.post(`${API}/api/projects`, { data: { title } })).json()).id);
  }
  const name = `Lamp cycle ${stamp}`;

  await page.goto("/");
  await page.getByRole("button", { name: "Start a series" }).click();
  await page.getByLabel("Series name").fill(name);
  await page.getByRole("button", { name: "Create series" }).click();

  const section = page.getByRole("region", { name });
  await expect(section).toContainText("No novels in this series yet.");
  for (const [i, title] of titles.entries()) {
    await section.getByLabel("Add a novel").selectOption(ids[i]);
    await expect(section.locator(".book-name", { hasText: title })).toBeVisible();
  }
  await expect(section.locator(".book-name")).toHaveText(titles);
  await expect(section.locator(".book-item").first()).toContainText("Book 1");

  await section.getByRole("button", { name: `Move ${titles[1]} earlier in ${name}` }).click();
  await expect(section.locator(".book-name")).toHaveText([titles[1], titles[0]]);
  const saved = (await (await request.get(`${API}/api/series`)).json()) as { title: string; project_ids: string[] }[];
  expect(saved.find((s) => s.title === name)?.project_ids).toEqual([ids[1], ids[0]]);

  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("Its 2 novels stay on the shelf");
    void dialog.accept();
  });
  await section.getByRole("button", { name: "Remove series" }).click();
  await expect(section).toHaveCount(0);
  for (const title of titles) await expect(page.locator(".book-name", { hasText: title })).toBeVisible();
});
