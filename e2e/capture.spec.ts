import { expect, test } from "@playwright/test";
import { API, newChapter, serverChapter } from "./lantern";

// Quick capture from the shelf, on a phone-sized screen, against the real Worker.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function novelTitle(request: import("@playwright/test").APIRequestContext, projectId: string) {
  return (await (await request.get(`${API}/api/projects/${projectId}`)).json()).project.title as string;
}

test("captures a Story Guide note and opens it there, without touching the chapter", async ({ page, request }) => {
  const chapter = await newChapter(request, "The first line.");
  const title = await novelTitle(request, chapter.projectId);
  const before = await serverChapter(request, chapter.chapterId);

  await page.goto("/");
  await page.getByRole("button", { name: "Quick capture" }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog.getByRole("button", { name: "Save note" })).toBeVisible();
  await dialog.getByLabel("Novel", { exact: true }).selectOption({ label: title });
  await dialog.getByLabel("Title", { exact: true }).fill("Lighthouse keeper");
  await dialog.getByLabel("Text (optional)").fill("Knows the tides.\n\n[[Mara]] owes him.");
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved.");

  await dialog.getByRole("button", { name: "Open in Story Guide" }).click();
  await expect(page.locator('.bible-item[aria-current="true"]')).toContainText("Lighthouse keeper");
  await expect(page.locator(".bible-detail")).toContainText("Knows the tides.");
  const entries = await (await request.get(`${API}/api/projects/${chapter.projectId}/bible`)).json();
  expect(entries).toEqual([expect.objectContaining({ kind: "note", name: "Lighthouse keeper", body: "Knows the tides.\n\n[[Mara]] owes him." })]);
  expect(await serverChapter(request, chapter.chapterId)).toEqual(before);
});

test("captures a scene card, then another, and opens the card in Scenes", async ({ page, request }) => {
  const chapter = await newChapter(request);
  const title = await novelTitle(request, chapter.projectId);

  await page.goto("/");
  await page.getByRole("button", { name: "Quick capture" }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await dialog.getByLabel("Novel", { exact: true }).selectOption({ label: title });
  await dialog.getByLabel(/Scene card/).check();
  await dialog.getByLabel("Title", { exact: true }).fill("Storm at the pier");
  await dialog.getByLabel("Summary (optional)").fill("Mara finds the key.");
  await dialog.getByRole("button", { name: "Save scene card" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved.");

  await dialog.getByRole("button", { name: "Capture another" }).click();
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Novel", { exact: true })).toHaveValue(chapter.projectId);
  await dialog.getByLabel("Title", { exact: true }).fill("Morning after");
  await dialog.getByRole("button", { name: "Save scene card" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved.");
  await dialog.getByRole("button", { name: "Open in Scenes" }).click();

  const unassigned = page.getByRole("region", { name: "Scenes not in a chapter" });
  await expect(unassigned.locator(".scene-card.scene-selected")).toContainText("Morning after");
  await expect(unassigned).toContainText("Storm at the pier");
  const { scenes } = await (await request.get(`${API}/api/projects/${chapter.projectId}/scenes`)).json();
  expect(scenes.map((s: { title: string }) => s.title).sort()).toEqual(["Morning after", "Storm at the pier"]);
});

test("after a lost answer, Try again sends the same capture and makes one note", async ({ page, request }) => {
  const chapter = await newChapter(request);
  const title = await novelTitle(request, chapter.projectId);
  let calls = 0;
  // The first request reaches the Worker and saves, but its answer never arrives.
  await page.route("**/api/projects/*/captures", async (route) => {
    calls++;
    if (calls === 1) {
      await route.fetch();
      await route.abort("connectionreset");
    } else {
      await route.fallback();
    }
  });
  const sent: string[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/captures")) sent.push(r.postData() ?? ""); });

  await page.goto("/");
  await page.getByRole("button", { name: "Quick capture" }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await dialog.getByLabel("Novel", { exact: true }).selectOption({ label: title });
  await dialog.getByLabel("Title", { exact: true }).fill("Second thoughts");
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect(dialog.getByRole("alert")).toContainText("couldn't confirm this was saved");
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveAttribute("readonly", "");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved.");

  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  const entries = await (await request.get(`${API}/api/projects/${chapter.projectId}/bible`)).json();
  expect(entries.filter((e: { name: string }) => e.name === "Second thoughts")).toHaveLength(1);
});

test("keeps the text and says a connection is needed when offline", async ({ page, context, request }) => {
  const chapter = await newChapter(request);
  const title = await novelTitle(request, chapter.projectId);
  await page.goto("/");
  await page.getByRole("button", { name: "Quick capture" }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await dialog.getByLabel("Novel", { exact: true }).selectOption({ label: title });
  await dialog.getByLabel("Title", { exact: true }).fill("An idea on the bus");
  await context.setOffline(true);
  await expect(dialog.getByText("Quick capture needs a connection. Reconnect to save.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save note" })).toBeDisabled();
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("An idea on the bus");
  await context.setOffline(false);
  await expect(dialog.getByRole("button", { name: "Save note" })).toBeEnabled();
});
