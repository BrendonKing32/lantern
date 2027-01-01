import { expect, test, type Page } from "@playwright/test";
import { API, saveState, serverChapter, typeAtEnd, unique } from "./lantern";

// A new novel from an outline starter (docs/design/outline-starters.md), against the real Worker.

// Wide enough for every view to have its own button.
test.use({ viewport: { width: 1440, height: 900 } });

const form = (page: Page) => page.locator("form.new-book");
const novelId = (page: Page) => new URL(page.url()).hash.split("/")[2];

async function fillForm(page: Page, title: string, starter: string) {
  await page.goto("/");
  await form(page).getByRole("textbox").fill(title);
  await form(page).getByRole("radio", { name: starter }).check();
}

test("makes a novel from a starter, opens it on the Corkboard, and leaves its chapters to write in", async ({ page, request }) => {
  const title = `The Salt Road ${unique()}`;
  await fillForm(page, title, "Three acts");
  await expect(form(page).getByText("3 acts, 3 chapters and 10 scene cards.")).toBeVisible();
  await form(page).getByRole("button", { name: "Create novel" }).click();

  const board = page.getByRole("region", { name: "Corkboard" });
  await expect(board.locator(".card-title")).toHaveText(["Chapter 1", "Chapter 2", "Chapter 3"]);
  await expect(board.locator(".card-act")).toHaveText([/Beginning/, /Middle/, /End/]);

  const id = novelId(page);
  await page.getByRole("button", { name: "Scenes", exact: true }).click();
  // Each empty chapter also shows its one passage without a card, as in any novel.
  const cards = page.locator(".scene-card:not(.scene-placeholder)");
  await expect(cards).toHaveCount(10);
  await expect(cards.first()).toContainText("An ordinary day");
  await expect(cards.first()).toContainText("Who is this about, and what do they want before anything changes?");
  await expect(cards.last()).toContainText("Afterwards");

  await page.getByRole("button", { name: "Corkboard", exact: true }).click();
  await board.getByRole("button", { name: "Chapter 1", exact: true }).click();
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  await typeAtEnd(page, "The ferry was late.");
  const { chapters } = await (await request.get(`${API}/api/projects/${id}`)).json();
  await expect.poll(async () => (await serverChapter(request, chapters[0].id)).content).toBe("The ferry was late.");
  expect((await serverChapter(request, chapters[1].id)).content).toBe("");
});

test("opens a blank novel in Write, with one empty chapter", async ({ page, request }) => {
  const title = `Plain ${unique()}`;
  await page.goto("/");
  await expect(form(page).getByRole("radio", { name: "Blank" })).toBeChecked();
  await form(page).getByRole("textbox").fill(title);
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/projects"));
  await form(page).getByRole("button", { name: "Create novel" }).click();
  expect((await sent).postDataJSON()).toEqual({ title });
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  await expect(page.locator(".cm-content")).toBeVisible();
  const detail = await (await request.get(`${API}/api/projects/${novelId(page)}`)).json();
  expect(detail.chapters.map((c: { title: string }) => c.title)).toEqual(["Chapter 1"]);
  expect(detail.acts).toEqual([]);
});

test("keeps the form after a lost answer, and trying again finds the same novel", async ({ page, request }) => {
  const title = `A mystery ${unique()}`;
  const ids: string[] = [];
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    ids.push(route.request().postDataJSON().operationId);
    if (ids.length > 1) return route.fallback();
    // The first request makes the novel, but its answer never arrives.
    await route.fetch();
    await route.abort("connectionreset");
  });
  await fillForm(page, title, "A mystery");
  await form(page).getByRole("button", { name: "Create novel" }).click();
  await expect(form(page).getByRole("alert")).toHaveText("Can't reach Lantern. Check your connection and try again.");
  await expect(form(page).getByRole("textbox")).toHaveValue(title);
  await expect(form(page).getByRole("radio", { name: "A mystery" })).toBeChecked();

  await form(page).getByRole("button", { name: "Create novel" }).click();
  await expect(page.getByRole("region", { name: "Corkboard" })).toBeVisible();
  expect(ids).toEqual([ids[0], ids[0]]);
  const shelf: { title: string }[] = await (await request.get(`${API}/api/projects`)).json();
  expect(shelf.filter((p) => p.title === title)).toHaveLength(1);
});

test("sends a changed form as a new request", async ({ page }) => {
  const ids: string[] = [];
  await page.route("**/api/projects", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    ids.push(route.request().postDataJSON().operationId);
    return route.fulfill({ status: 500, json: { error: "The novel couldn't be made, so nothing was added. Try again." } });
  });
  const create = form(page).getByRole("button", { name: "Create novel" });
  const refused = form(page).getByRole("alert");
  await fillForm(page, "First title", "A journey");
  await create.click();
  await expect(refused).toHaveText("The novel couldn't be made, so nothing was added. Try again.");
  await form(page).getByRole("textbox").fill("Second title");
  await expect(refused).toHaveCount(0);
  await create.click();
  await expect(refused).toBeVisible();
  await form(page).getByRole("radio", { name: "Three acts" }).check();
  await create.click();
  await expect(refused).toBeVisible();
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
});

test("says an outline needs a connection when offline, and keeps the form", async ({ page, context }) => {
  await fillForm(page, "On the train", "A journey");
  await context.setOffline(true);
  await expect(form(page).getByRole("status")).toHaveText("Starting with an outline needs a connection. Reconnect to create this novel.");
  await expect(form(page).getByRole("button", { name: "Create novel" })).toBeDisabled();
  await expect(form(page).getByRole("textbox")).toHaveValue("On the train");
  await context.setOffline(false);
  await expect(form(page).getByRole("button", { name: "Create novel" })).toBeEnabled();
  await expect(form(page).getByRole("radio", { name: "A journey" })).toBeChecked();
});
