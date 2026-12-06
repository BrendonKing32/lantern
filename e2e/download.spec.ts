import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { API, newChapter } from "./lantern";

test("downloads everything on the shelf as a zip that import reads back", async ({ page, request }) => {
  const { projectId } = await newChapter(request, "The lamps were out along the harbour.");
  await request.patch(`${API}/api/projects/${projectId}`, { data: { title: `Download ${projectId}` } });
  await newChapter(request, "A second novel, so the zip holds more than one.");

  await page.goto("/");
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download everything" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^Lantern \d{4}-\d{2}-\d{2}\.zip$/);
  const bytes = await readFile(await download.path());

  // The zip came through the real Worker's stream whole, with this novel's chapter as written.
  const zip = unzipSync(new Uint8Array(bytes));
  const folder = `Download ${projectId}`;
  expect(strFromU8(zip[`${folder}/chapters/01 Chapter 1.md`] ?? new Uint8Array())).toBe("The lamps were out along the harbour.\n");
  expect(JSON.parse(strFromU8(zip[`${folder}/lantern.json`])).project.id).toBe(projectId);

  await page.getByRole("button", { name: "Import a manuscript" }).click();
  const dialog = page.getByRole("dialog", { name: "Import a manuscript" });
  await dialog.locator('input[type="file"]').setInputFiles({ name: download.suggestedFilename(), mimeType: "application/zip", buffer: bytes });
  // The zip holds every novel; pick which one to import.
  const novel = dialog.getByRole("combobox", { name: "Novel", exact: true });
  await expect(novel.locator("option", { hasText: folder })).toHaveCount(1);
  const other = (await novel.locator("option").allTextContents()).find((title) => title !== folder) ?? "";
  await novel.selectOption({ label: other });
  await expect(dialog.getByLabel("Novel title")).toHaveValue(other);
  await novel.selectOption({ label: folder });
  await expect(dialog.getByLabel("Novel title")).toHaveValue(folder);
  await expect(dialog.getByText("The lamps were out along the harbour.")).toBeVisible();
});
