import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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

test.describe("the shape of one of my novels", () => {
  const SHAPE = "The shape of one of my novels…";
  const picker = (page: Page) => form(page).getByLabel("Novel to copy the shape of");
  const leaveOut = (page: Page) => form(page).getByRole("checkbox", { name: "Leave out what happened there" });
  const create = (page: Page) => form(page).getByRole("button", { name: "Create novel" });

  /** A novel with an act, and two chapters: one with two scenes, the first with a card, and one empty. */
  async function oldNovel(request: APIRequestContext) {
    const title = `The Salt Road ${unique()}`;
    const { id } = await (await request.post(`${API}/api/projects`, { data: { title } })).json();
    const { chapters } = await (await request.get(`${API}/api/projects/${id}`)).json();
    const content = `${"The tide turned early. ".repeat(50)}\n\n***\n\nMara waited.`;
    expect((await request.put(`${API}/api/chapters/${chapters[0].id}`, { data: { content, baseVersion: 0 } })).ok()).toBe(true);
    expect((await request.post(`${API}/api/projects/${id}/chapters`, { data: { title: "Later" } })).ok()).toBe(true);
    expect((await request.post(`${API}/api/projects/${id}/acts`, { data: { title: "Out", startChapterId: chapters[0].id } })).ok()).toBe(true);
    const card = await (await request.post(`${API}/api/chapters/${chapters[0].id}/scenes`)).json();
    const linked = await request.patch(`${API}/api/scenes/${card.id}`, { data: { title: "The ferry", pov: "Mara", link: { passage_index: 0 } } });
    expect(linked.ok(), await linked.text()).toBe(true);
    return { id, title, chapterId: chapters[0].id, content };
  }

  async function summaries(request: APIRequestContext, id: string): Promise<string[]> {
    const { scenes } = await (await request.get(`${API}/api/projects/${id}/scenes`)).json();
    return scenes.map((s: { title: string; summary: string }) => `${s.title}: ${s.summary}`);
  }

  test("makes a novel with the same shape and none of the text", async ({ page, request }) => {
    const old = await oldNovel(request);
    await fillForm(page, `The Next One ${unique()}`, SHAPE);
    await expect(form(page).getByText("Choose a novel to copy the shape of.")).toBeVisible();
    await picker(page).selectOption({ label: old.title });
    await expect(form(page).getByText("2 chapters in the same acts, with a scene card for each scene.")).toBeVisible();
    await expect(leaveOut(page)).not.toBeChecked();
    await create(page).click();

    const board = page.getByRole("region", { name: "Corkboard" });
    await expect(board.locator(".card-title")).toHaveText(["Chapter 1", "Chapter 2"]);
    await expect(board.locator(".card-act").first()).toContainText("Out");
    const id = novelId(page);
    expect(await summaries(request, id)).toEqual([
      `Scene 1: In ${old.title}: The ferry, about 200 words, Mara's point of view.`,
      `Scene 2: In ${old.title}: fewer than 25 words.`,
    ]);
    const { chapters } = await (await request.get(`${API}/api/projects/${id}`)).json();
    for (const chapter of chapters) expect((await serverChapter(request, chapter.id)).content).toBe("");
    expect((await serverChapter(request, old.chapterId)).content).toBe(old.content);
  });

  test("leaves out what happened there, from an archived novel", async ({ page, request }) => {
    const old = await oldNovel(request);
    expect((await request.patch(`${API}/api/projects/${old.id}`, { data: { archived: true } })).ok()).toBe(true);
    await fillForm(page, `The Next One ${unique()}`, SHAPE);
    await picker(page).selectOption({ label: `${old.title} (archived)` });
    await leaveOut(page).check();
    await create(page).click();
    await expect(page.getByRole("region", { name: "Corkboard" })).toBeVisible();
    expect(await summaries(request, novelId(page))).toEqual(["Scene 1: About 200 words.", "Scene 2: Fewer than 25 words."]);
  });

  test("keeps the form when the novel can't be copied, and sends each change as a new request", async ({ page, request }) => {
    const [gone, other] = [await oldNovel(request), await oldNovel(request)];
    const sent: { operationId: string; starter: unknown }[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/api/projects")) sent.push(r.postDataJSON()); });
    await fillForm(page, "The Next One", SHAPE);
    await create(page).click();
    expect(sent).toEqual([]); // No novel chosen yet.
    await picker(page).selectOption({ label: gone.title });
    // Deleted in another tab since this shelf was opened.
    expect((await request.delete(`${API}/api/projects/${gone.id}`)).ok()).toBe(true);
    const refused = form(page).getByRole("alert");
    await create(page).click();
    await expect(refused).toHaveText("That novel has been deleted or can't be found. Choose another.");
    await expect(form(page).getByRole("textbox")).toHaveValue("The Next One");
    await expect(form(page).getByRole("radio", { name: SHAPE })).toBeChecked();
    await expect(picker(page)).toHaveValue(gone.id);

    await leaveOut(page).check();
    await expect(refused).toHaveCount(0);
    await create(page).click();
    await expect(refused).toBeVisible();
    await picker(page).selectOption({ label: other.title });
    await expect(refused).toHaveCount(0);
    await create(page).click();
    await expect(page.getByRole("region", { name: "Corkboard" })).toBeVisible();
    expect(sent.map((s) => s.starter)).toEqual([
      { kind: "novel", projectId: gone.id, lengthsOnly: false },
      { kind: "novel", projectId: gone.id, lengthsOnly: true },
      { kind: "novel", projectId: other.id, lengthsOnly: true },
    ]);
    expect(new Set(sent.map((s) => s.operationId)).size).toBe(3);
  });

  test("keeps the form when the novel is too long", async ({ page, request }) => {
    const old = await oldNovel(request);
    await page.route("**/api/projects", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 413, json: { error: "That novel is too long to copy the shape of." } })
      : route.fallback());
    await fillForm(page, "The Next One", SHAPE);
    await picker(page).selectOption({ label: old.title });
    await leaveOut(page).check();
    await create(page).click();
    await expect(form(page).getByRole("alert")).toHaveText("That novel is too long to copy the shape of.");
    await expect(picker(page)).toHaveValue(old.id);
    await expect(leaveOut(page)).toBeChecked();
    await expect(form(page).getByRole("textbox")).toHaveValue("The Next One");
  });

  test("needs a connection, and keeps the choice while offline", async ({ page, request, context }) => {
    const old = await oldNovel(request);
    await fillForm(page, "On the train", SHAPE);
    await picker(page).selectOption({ label: old.title });
    await context.setOffline(true);
    await expect(form(page).getByRole("status")).toHaveText("Starting with an outline needs a connection. Reconnect to create this novel.");
    await expect(create(page)).toBeDisabled();
    await context.setOffline(false);
    await expect(create(page)).toBeEnabled();
    await expect(picker(page)).toHaveValue(old.id);
  });

  test("isn't offered when there is no other novel", async ({ page }) => {
    await page.route("**/api/projects", (route) => route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.fallback());
    await page.goto("/");
    await expect(form(page).getByRole("radio", { name: "A mystery" })).toBeVisible();
    await expect(form(page).getByRole("radio", { name: SHAPE })).toHaveCount(0);
  });
});
