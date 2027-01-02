// What surrounds the novel's views: chapters and acts, side panels, focus mode, the chapter drawer
// and restoring from a milestone (docs/design/split-novel-desk.md, step 1).
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { connectClient } from "./connector";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

/** Another chapter at the end of the novel, holding `text`. Returns its id. */
async function addChapter(request: APIRequestContext, projectId: string, title: string, text = ""): Promise<string> {
  const created = await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  if (text) await saveOnServer(request, id, text, 0);
  return id;
}

/** Save a chapter past the page, as another device would. */
async function saveOnServer(request: APIRequestContext, chapterId: string, content: string, baseVersion: number) {
  const saved = await request.put(`${API}/api/chapters/${chapterId}`, { data: { content, baseVersion } });
  expect(saved.ok()).toBe(true);
}

/** The book as the server has it: each chapter's title with its act's, in order, and the acts. */
async function serverOutline(request: APIRequestContext, projectId: string) {
  const detail: { acts: { id: string; title: string }[]; chapters: { title: string; act_id: string | null }[] } =
    await (await request.get(`${API}/api/projects/${projectId}`)).json();
  const actTitle = new Map(detail.acts.map((a) => [a.id, a.title]));
  return {
    acts: detail.acts.map((a) => a.title),
    chapters: detail.chapters.map((c) => [c.title, c.act_id && actTitle.get(c.act_id)]),
  };
}

const chapterTitles = (page: Page) => page.locator(".chapters .chapter-title");
const openedTitle = (page: Page) => page.locator(".chapter.is-selected .chapter-title");
/** The chapter list as the writer reads it, act headings and chapters together. */
const outlineRows = (page: Page) => page.locator(".chapters").locator(".act-name, .chapter-title");
const openFromList = (page: Page, title: string) =>
  page.locator(".chapter-open").filter({ has: page.locator(".chapter-title").getByText(title, { exact: true }) }).click();

/** Choose from the ⋯ menu beside a chapter or an act. */
async function chooseAction(page: Page, title: string, action: string) {
  const menu = page.locator(".chapter-actions").filter({ has: page.locator(`summary[aria-label="Actions for ${title}"]`) });
  await menu.locator("summary").click();
  await menu.getByRole("button", { name: action, exact: true }).click();
}

/** Do something that asks or tells in a browser dialog, answer it, and return what it said. */
async function answering(page: Page, answer: "accept" | "dismiss", act: () => Promise<unknown>): Promise<string> {
  const asked = page.waitForEvent("dialog").then(async (dialog) => {
    const message = dialog.message();
    await dialog[answer]();
    return message;
  });
  const [message] = await Promise.all([asked, act()]);
  return message;
}

async function chooseTool(page: Page, name: string) {
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name, exact: true }).click();
}

/** Choose from the View menu, which stands in for the view switch at this window size. */
async function chooseView(page: Page, name: string) {
  const menu = page.locator(".view-menu");
  await menu.locator("summary").click();
  await menu.getByRole("button", { name, exact: true }).click();
  await expect(menu.locator("summary")).toHaveText(`View: ${name}`);
}

test.describe("chapters", () => {
  test("adds and renames a chapter", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);

    await page.getByRole("button", { name: "Add chapter" }).click();
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "Chapter 2"]);
    await expect(openedTitle(page)).toHaveText("Chapter 2");
    await expect(page.locator(".page-title")).toHaveText("Chapter 2");
    await expect(saveState(page)).toHaveText("Saved");

    await chooseAction(page, "Chapter 2", "Rename");
    const title = page.getByRole("textbox", { name: "Chapter title" });
    await expect(title).toBeFocused();
    await title.fill("The pier");
    await title.press("Enter");
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The pier"]);
    await expect(page.locator(".page-title")).toHaveText("The pier");
    await expect.poll(async () => (await serverOutline(request, chapter.projectId)).chapters)
      .toEqual([["Chapter 1", null], ["The pier", null]]);

    // Escape keeps the title it had.
    await chooseAction(page, "The pier", "Rename");
    await title.fill("Something else");
    await title.press("Escape");
    await expect(title).toHaveCount(0);
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The pier"]);

    await page.reload();
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The pier"]);
  });

  test("deletes the open chapter once confirmed, opens the one before it, and restores it last", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const middle = await addChapter(request, chapter.projectId, "The pier", "Three words here.");
    await addChapter(request, chapter.projectId, "The return");
    await openChapter(page, { ...chapter, chapterId: middle });

    const question = "Delete “The pier”? It moves to Recently deleted under the chapter list, where you can restore it.";
    expect(await answering(page, "dismiss", () => chooseAction(page, "The pier", "Delete"))).toBe(question);
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The pier", "The return"]);
    await expect(openedTitle(page)).toHaveText("The pier");
    expect((await serverOutline(request, chapter.projectId)).chapters).toHaveLength(3);

    expect(await answering(page, "accept", () => chooseAction(page, "The pier", "Delete"))).toBe(question);
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The return"]);
    await expect(openedTitle(page)).toHaveText("Chapter 1");
    await expect(page.locator(".page-title")).toHaveText("Chapter 1");
    await expect(page).toHaveURL(new RegExp(`${chapter.chapterId}$`));

    // Still there to restore after a reload.
    await page.reload();
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The return"]);
    const trash = page.locator(".trash");
    await trash.getByText("Recently deleted (1)").click();
    await expect(trash.locator(".trash-item")).toContainText("3 words");
    await trash.getByRole("button", { name: "Restore The pier" }).click();
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "The return", "The pier"]);
    await expect(openedTitle(page)).toHaveText("The pier");
    await expect(page.locator(".cm-content .cm-line")).toHaveText(["Three words here."]);
    await expect(trash).toHaveCount(0);
    expect((await serverOutline(request, chapter.projectId)).chapters.map(([title]) => title))
      .toEqual(["Chapter 1", "The return", "The pier"]);
  });

  test("keeps the open chapter when another is deleted, and never deletes the only one", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const last = await addChapter(request, chapter.projectId, "The return");
    await openChapter(page, { ...chapter, chapterId: last });

    await answering(page, "accept", () => chooseAction(page, "Chapter 1", "Delete"));
    await expect(chapterTitles(page)).toHaveText(["The return"]);
    await expect(openedTitle(page)).toHaveText("The return");

    expect(await answering(page, "accept", () => chooseAction(page, "The return", "Delete")))
      .toBe("A novel needs at least one chapter.");
    await expect(chapterTitles(page)).toHaveText(["The return"]);
    expect((await serverOutline(request, chapter.projectId)).chapters).toEqual([["The return", null]]);
  });
});

test("typing in one chapter doesn't render the other chapters' rows again", async ({ page, request }) => {
  // React reports each commit to this hook, where its developer tools listen. A row that rendered
  // has a new fiber with the PerformedWork flag (1); one its memo() skipped doesn't.
  await page.addInitScript(() => {
    interface Fiber { type: any; flags: number; child: Fiber | null; sibling: Fiber | null; memoizedProps: any }
    const renders: Record<string, number> = {};
    const seen = new Map<string, Fiber>();
    const visit = (first: Fiber | null) => {
      for (let fiber = first; fiber; fiber = fiber.sibling) {
        if (fiber.type?.name === "ChapterRow") {
          const { title } = fiber.memoizedProps.chapter;
          if (seen.get(title) !== fiber && fiber.flags & 1) renders[title] = (renders[title] ?? 0) + 1;
          seen.set(title, fiber);
        } else visit(fiber.child);
      }
    };
    Object.assign(window, {
      rowRenders: renders,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        renderers: new Map(), supportsFiber: true, inject: () => 1,
        onScheduleFiberRoot() {}, onCommitFiberUnmount() {},
        onCommitFiberRoot: (_id: number, root: { current: Fiber }) => visit(root.current),
      },
    });
  });
  const rowRenders = () => page.evaluate(() => ({ ...(window as any).rowRenders }) as Record<string, number>);

  const chapter = await newChapter(request, "It was a dark night.");
  await addChapter(request, chapter.projectId, "The pier", "Three words here.");
  await addChapter(request, chapter.projectId, "The return");
  await openChapter(page, chapter);
  const row = (title: string) => page.locator(".chapter").filter({ hasText: title });
  await expect(row("Chapter 1")).toContainText("5 words");
  await page.waitForLoadState("networkidle");
  const before = await rowRenders();
  expect(before["The pier"]).toBeGreaterThan(0);

  // Through the typing, and the save after it.
  await typeAtEnd(page, " The rain came down.");
  await expect(row("Chapter 1")).toContainText("9 words");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. The rain came down.");
  await expect(saveState(page)).toHaveText("Saved");
  const after = await rowRenders();
  expect(after["Chapter 1"]).toBeGreaterThan(before["Chapter 1"]);
  expect({ ...after, "Chapter 1": 0 }).toEqual({ ...before, "Chapter 1": 0 });

  // The rows that sat still act on the book as it is now, not as it was when they last rendered.
  await chooseAction(page, "The return", "Start an act here");
  const title = page.getByRole("textbox", { name: "Act title" });
  await expect(title).toHaveValue("Act 1");
  await title.press("Escape");
  await answering(page, "accept", () => chooseAction(page, "The pier", "Delete"));
  await expect(outlineRows(page)).toHaveText(["Chapter 1", "Act 1", "The return"]);
  await expect(row("Chapter 1")).toContainText("9 words");
});

test("groups the book into acts, then renames, moves and removes them", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await addChapter(request, chapter.projectId, "Chapter 2");
  await addChapter(request, chapter.projectId, "Chapter 3");
  await openChapter(page, chapter);
  const title = page.getByRole("textbox", { name: "Act title" });
  const outline = () => serverOutline(request, chapter.projectId);

  // The first act takes the whole book and is ready to be named.
  await page.getByRole("button", { name: "Add act" }).click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Act 1");
  await expect(page.getByRole("listitem", { name: "Act 1: 3 chapters" })).toBeVisible();
  await title.fill("Storm");
  await title.press("Enter");
  await expect(outlineRows(page)).toHaveText(["Storm", "Chapter 1", "Chapter 2", "Chapter 3"]);

  // A later one starts empty at the end, and Escape keeps the name it came with.
  await page.getByRole("button", { name: "Add act" }).click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Act 2");
  await title.press("Escape");
  await expect(outlineRows(page)).toHaveText(["Storm", "Chapter 1", "Chapter 2", "Chapter 3", "Act 2"]);
  await expect(page.getByRole("listitem", { name: "Act 2: 0 chapters" })).toContainText("Drag chapters here");

  // One started at a chapter takes the rest of that chapter's act.
  await chooseAction(page, "Chapter 3", "Start an act here");
  await expect(title).toHaveValue("Act 3");
  await title.fill("Landfall");
  await title.press("Enter");
  await expect(outlineRows(page)).toHaveText(["Storm", "Chapter 1", "Chapter 2", "Landfall", "Chapter 3", "Act 2"]);

  await chooseAction(page, "Act 2", "Rename");
  await title.fill("Calm");
  await title.press("Enter");
  await expect.poll(outline).toEqual({
    acts: ["Storm", "Landfall", "Calm"],
    chapters: [["Chapter 1", "Storm"], ["Chapter 2", "Storm"], ["Chapter 3", "Landfall"]],
  });

  // An act moves with its chapters.
  await chooseAction(page, "Landfall", "Move act up");
  await expect(outlineRows(page)).toHaveText(["Landfall", "Chapter 3", "Storm", "Chapter 1", "Chapter 2", "Calm"]);
  await expect.poll(outline).toEqual({
    acts: ["Landfall", "Storm", "Calm"],
    chapters: [["Chapter 3", "Landfall"], ["Chapter 1", "Storm"], ["Chapter 2", "Storm"]],
  });
  await chooseAction(page, "Storm", "Move act down");
  await expect(outlineRows(page)).toHaveText(["Landfall", "Chapter 3", "Calm", "Storm", "Chapter 1", "Chapter 2"]);
  await expect.poll(async () => (await outline()).acts).toEqual(["Landfall", "Calm", "Storm"]);

  // Removing one leaves its chapters where they are, in the act before it.
  const question = "Remove the act “Storm”? Its chapters stay where they are in the book.";
  expect(await answering(page, "dismiss", () => chooseAction(page, "Storm", "Remove act"))).toBe(question);
  await expect(outlineRows(page)).toHaveText(["Landfall", "Chapter 3", "Calm", "Storm", "Chapter 1", "Chapter 2"]);
  expect(await answering(page, "accept", () => chooseAction(page, "Storm", "Remove act"))).toBe(question);
  await expect(outlineRows(page)).toHaveText(["Landfall", "Chapter 3", "Calm", "Chapter 1", "Chapter 2"]);
  // With no act before it, they belong to none.
  await answering(page, "accept", () => chooseAction(page, "Landfall", "Remove act"));
  const rows = ["Chapter 3", "Calm", "Chapter 1", "Chapter 2"];
  await expect(outlineRows(page)).toHaveText(rows);

  await page.reload();
  await expect(outlineRows(page)).toHaveText(rows);
  expect(await outline()).toEqual({
    acts: ["Calm"],
    chapters: [["Chapter 3", null], ["Chapter 1", "Calm"], ["Chapter 2", "Calm"]],
  });
});

test("drags a chapter into another act", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await addChapter(request, chapter.projectId, "Chapter 2");
  const last = await addChapter(request, chapter.projectId, "Chapter 3");
  for (const startChapterId of [chapter.chapterId, last]) {
    expect((await request.post(`${API}/api/projects/${chapter.projectId}/acts`, { data: { startChapterId } })).ok()).toBe(true);
  }
  await openChapter(page, chapter);
  await expect(outlineRows(page)).toHaveText(["Act 1", "Chapter 1", "Chapter 2", "Act 2", "Chapter 3"]);
  await typeAtEnd(page, " The rain came down.");
  await expect(saveState(page)).toHaveText("Saved");

  const from = (await page.getByRole("button", { name: "Reorder Chapter 1" }).boundingBox())!;
  const to = (await page.locator(".chapter").filter({ hasText: "Chapter 3" }).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  const chapters = [["Chapter 2", "Act 1"], ["Chapter 3", "Act 2"], ["Chapter 1", "Act 2"]];
  await expect(outlineRows(page)).toHaveText(["Act 1", "Chapter 2", "Act 2", "Chapter 3", "Chapter 1"]);
  await expect.poll(async () => (await serverOutline(request, chapter.projectId)).chapters).toEqual(chapters);
});

test.describe("a rename the server refuses", () => {
  /** Refuse every PATCH to `path`, holding each until `release`, so the title shown meanwhile can be checked. */
  async function refuseRename(page: Page, path: string) {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await held;
      await route.fulfill({ status: 500, json: { error: "The rename didn't reach the shelf." } });
    });
    return release;
  }

  test("says so and puts the chapter's title back", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);
    const release = await refuseRename(page, `/api/chapters/${chapter.chapterId}`);

    await chooseAction(page, "Chapter 1", "Rename");
    const title = page.getByRole("textbox", { name: "Chapter title" });
    await title.fill("The pier");
    await title.press("Enter");
    await expect(chapterTitles(page)).toHaveText(["The pier"]);
    expect(await answering(page, "accept", async () => release())).toBe("The rename didn't reach the shelf.");
    await expect(chapterTitles(page)).toHaveText(["Chapter 1"]);
    await expect(page.locator(".page-title")).toHaveText("Chapter 1");
    expect((await serverOutline(request, chapter.projectId)).chapters).toEqual([["Chapter 1", null]]);
  });

  test("says so and puts the novel's title back", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);
    const heading = page.locator(".book-title");
    const before = await heading.innerText();
    const release = await refuseRename(page, `/api/projects/${chapter.projectId}`);

    const rename = async (to: string) => {
      await page.getByRole("button", { name: "Rename novel" }).click();
      const title = page.getByRole("textbox", { name: "Novel title" });
      await expect(title).toBeFocused();
      await title.fill(to);
      await title.press("Enter");
    };
    await rename("The harbour");
    await expect(heading).toHaveText("The harbour");
    expect(await answering(page, "accept", async () => release())).toBe("The rename didn't reach the shelf.");
    await expect(heading).toHaveText(before);

    // Once the server takes it, the new title stays.
    await page.unrouteAll();
    await rename("The harbour");
    await expect(heading).toHaveText("The harbour");
    await expect.poll(async () => (await (await request.get(`${API}/api/projects/${chapter.projectId}`)).json()).project.title)
      .toBe("The harbour");
  });
});

test.describe("side panels", () => {
  const PANELS = ["History", "Notes", "Check", "link", "scene"] as const;
  type Panel = (typeof PANELS)[number];

  const panel = (page: Page, which: Panel): Locator => page.getByRole("complementary", {
    name: { History: /^History of /, Notes: /^Notes for /, Check: "Continuity check", link: "Story Guide: Mara", scene: "Scene: The storm" }[which],
  });

  async function openPanel(page: Page, which: Panel) {
    if (which === "link") await page.locator(".cm-wikilink").click();
    else if (which === "scene") await page.locator(".cm-scene-label").getByText("The storm").click();
    else await chooseTool(page, which);
  }

  /** `which` is the only panel open; none is when it's null. */
  async function expectOnly(page: Page, which: Panel | null) {
    if (which) await expect(panel(page, which)).toBeVisible();
    await expect(page.locator("aside.history")).toHaveCount(which ? 1 : 0);
  }

  /** A novel with two chapters, the first with a link and a labelled scene, opened at the first. */
  async function openNovel(page: Page, request: APIRequestContext): Promise<Chapter> {
    const chapter = await newChapter(request, "[[Mara]] ran.\n\n***\n\nMorning came.");
    const project = `${API}/api/projects/${chapter.projectId}`;
    expect((await request.post(`${project}/bible`, { data: { name: "Mara", kind: "character" } })).ok()).toBe(true);
    const card = await (await request.post(`${project}/scenes`, { data: { chapterId: chapter.chapterId } })).json();
    expect((await request.patch(`${API}/api/scenes/${card.id}`, { data: { title: "The storm", link: { passage_index: 0 } } })).ok()).toBe(true);
    await addChapter(request, chapter.projectId, "The return", "Mara returned.");
    await openChapter(page, chapter);
    await expect(page.locator(".cm-scene-label").getByText("The storm")).toBeVisible();
    // Marked as missing until the Story Guide has loaded.
    await expect(page.locator(".cm-wikilink:not(.cm-wikilink-missing)")).toHaveCount(1);
    return chapter;
  }

  test("opening one closes whichever was open", async ({ page, request }) => {
    test.slow();
    await openNovel(page, request);
    await openPanel(page, PANELS[0]);
    await expectOnly(page, PANELS[0]);
    // Stepping round the five by 1, 2, 3 and 4 opens each panel over each of the others once.
    let at = 0;
    for (const step of [1, 2, 3, 4]) {
      for (let i = 0; i < PANELS.length; i++) {
        const from = PANELS[at];
        at = (at + step) % PANELS.length;
        await test.step(`${PANELS[at]} replaces ${from}`, async () => {
          await openPanel(page, PANELS[at]);
          await expectOnly(page, PANELS[at]);
        });
      }
    }
  });

  test("changing chapter closes History, Notes and a scene's card, and keeps Check and a link's card", async ({ page, request }) => {
    await openNovel(page, request);
    for (const [which, stays] of [["History", false], ["Notes", false], ["scene", false], ["Check", true], ["link", true]] as const) {
      await test.step(`${which} ${stays ? "stays" : "closes"}`, async () => {
        await openPanel(page, which);
        await expectOnly(page, which);
        await openFromList(page, "The return");
        await expect(page.locator(".page-title")).toHaveText("The return");
        await expect(saveState(page)).toHaveText("Saved");
        await expectOnly(page, stays ? which : null);
        // Nor does it come back with the chapter it was opened in.
        await openFromList(page, "Chapter 1");
        await expect(page.locator(".page-title")).toHaveText("Chapter 1");
        await expect(page.locator(".cm-scene-label").getByText("The storm")).toBeVisible();
        await expectOnly(page, stays ? which : null);
      });
    }
  });

  test("a long list of AI changes scrolls in one place", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const call = await connectClient();
    for (let i = 1; i <= 12; i++) {
      await call("create_story_entry", { novel_id: chapter.projectId, kind: "character", name: `Sailor ${i}` });
    }
    await openChapter(page, chapter);
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await page.locator(".desk-more-menu").getByRole("button", { name: /^AI changes/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Open entry" })).toHaveCount(12);

    // The list scrolls inside the dialog; the dialog itself must fit, or it shows a second scrollbar.
    const overflow = (el: HTMLElement) => el.scrollHeight - el.clientHeight;
    expect(await dialog.locator(".share-dialog-body").evaluate(overflow)).toBeGreaterThan(0);
    expect(await dialog.evaluate(overflow)).toBe(0);
    await dialog.getByRole("button", { name: "Open entry" }).last().scrollIntoViewIfNeeded();
    await expect(dialog.getByRole("button", { name: "Open entry" }).last()).toBeInViewport({ ratio: 1 });
  });

  test("History opened from AI changes stays open, for the chapter showing or another", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const other = await addChapter(request, chapter.projectId, "The return", "Mara returned.");
    const call = await connectClient();
    await call("append_to_chapter", { chapter_id: other, base_version: 1, text: "She was late." });
    await openChapter(page, chapter);
    const historyFromChanges = async () => {
      await page.locator(".desk-more > summary", { hasText: "More" }).click();
      await page.locator(".desk-more-menu").getByRole("button", { name: /^AI changes/ }).click();
      await page.getByRole("dialog").getByRole("button", { name: "History", exact: true }).click();
    };

    await historyFromChanges();
    await expect(page.locator(".page-title")).toHaveText("The return");
    await expect(saveState(page)).toHaveText("Saved");
    await expectOnly(page, "History");
    await page.keyboard.press("Escape");
    await expectOnly(page, null);

    await historyFromChanges();
    await expectOnly(page, "History");
    // It still closes with its chapter, and doesn't come back.
    await openFromList(page, "Chapter 1");
    await expect(page.locator(".page-title")).toHaveText("Chapter 1");
    await expectOnly(page, null);
    await openFromList(page, "The return");
    await expect(page.locator(".page-title")).toHaveText("The return");
    await expectOnly(page, null);
  });

  test("AI changes puts repeated edits to an entry on one line", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const call = await connectClient();
    const add = async (name: string) =>
      (await call("create_story_entry", { novel_id: chapter.projectId, kind: "character", name }) as { id: string }).id;
    const [elyra, virexus] = [await add("Elyra"), await add("Virexus")];
    await call("update_story_entry", { entry_id: elyra, notes: "A seer." });
    await call("update_story_entry", { entry_id: virexus, notes: "A dragon." });
    await call("update_story_entry", { entry_id: elyra, add_to_notes: "She fears the sea." });

    await openChapter(page, chapter);
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await page.locator(".desk-more-menu").getByRole("button", { name: /^AI changes/ }).click();
    const row = page.locator(".claude-change", { hasText: "Changed the story guide entry “Elyra”" });
    await expect(row).toHaveCount(1);
    await expect(row.getByText("Added to the notes")).toBeHidden();
    await row.getByText(/^2 times, /).click();
    await expect(row.getByRole("listitem")).toHaveText([/Added to the notes$/, /Notes$/]);
    await row.getByRole("button", { name: "Open entry" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("changing view closes them all", async ({ page, request }) => {
    await openNovel(page, request);
    for (const which of PANELS) {
      await test.step(which, async () => {
        await openPanel(page, which);
        await expectOnly(page, which);
        await chooseView(page, "Corkboard");
        await expectOnly(page, null);
        // Still closed on coming back, not only hidden.
        await chooseView(page, "Write");
        await expect(saveState(page)).toHaveText("Saved");
        await expect(page.locator(".cm-scene-label").getByText("The storm")).toBeVisible();
        await expectOnly(page, null);
      });
    }
  });

  test("the AI changes heading and close button stay in view while the list scrolls", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const call = await connectClient();
    for (let i = 1; i <= 12; i++) {
      await call("create_story_entry", { novel_id: chapter.projectId, kind: "character", name: `Sailor ${i}` });
    }
    await openChapter(page, chapter);
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await page.locator(".desk-more-menu").getByRole("button", { name: /^AI changes/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Open entry" }).last().scrollIntoViewIfNeeded();
    await expect(dialog.getByText("What AI clients changed")).not.toBeInViewport();
    await expect(dialog.getByRole("heading", { name: "AI changes" })).toBeInViewport({ ratio: 1 });

    // The heading sits at the very top, so no line shows above it.
    const head = (await dialog.locator(".share-head").boundingBox())!;
    expect(head.y).toBeCloseTo((await dialog.locator(".share-dialog-body").boundingBox())!.y, 0);

    // Tabbing back up the list never leaves the focused button behind the heading.
    await dialog.getByRole("button", { name: "Open entry" }).last().focus();
    for (let i = 0; i < 11; i++) {
      await page.keyboard.press("Shift+Tab");
      expect((await page.locator(":focus").boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height);
    }

    await dialog.locator(".share-dialog-body").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await dialog.getByRole("button", { name: "Close AI changes" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("focus mode", () => {
  const focusBar = (page: Page) => page.locator(".focus-bar");

  test("Ctrl+Alt+F enters and leaves, putting an open panel away", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);
    await chooseTool(page, "History");
    await expect(page.getByRole("complementary", { name: /^History of / })).toBeVisible();

    await page.keyboard.press("Control+Alt+KeyF");
    await expect(page.locator(".workspace")).toHaveClass(/focus-mode/);
    await expect(focusBar(page)).toBeAttached();
    await expect(page.locator(".sidebar")).toBeHidden();
    await expect(page.locator(".desk-bar")).toBeHidden();
    await expect(page.locator("aside.history")).toHaveCount(0);

    await page.keyboard.press("Control+Alt+KeyF");
    await expect(page.locator(".workspace")).not.toHaveClass(/focus-mode/);
    await expect(focusBar(page)).toHaveCount(0);
    await expect(page.locator(".sidebar")).toBeVisible();
    await expect(page.locator(".desk-bar")).toBeVisible();
    await expect(page.locator("aside.history")).toHaveCount(0);
  });

  test("Escape closes an open link card first, then leaves", async ({ page, request }) => {
    const chapter = await newChapter(request, "[[Mara]] ran.");
    expect((await request.post(`${API}/api/projects/${chapter.projectId}/bible`, { data: { name: "Mara", kind: "character" } })).ok()).toBe(true);
    await openChapter(page, chapter);
    await page.keyboard.press("Control+Alt+KeyF");
    await expect(page.locator(".workspace")).toHaveClass(/focus-mode/);
    await page.locator(".cm-wikilink:not(.cm-wikilink-missing)").click();
    const card = page.getByRole("complementary", { name: "Story Guide: Mara" });
    await expect(card).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(page.locator(".workspace")).toHaveClass(/focus-mode/);
    await page.keyboard.press("Escape");
    await expect(page.locator(".workspace")).not.toHaveClass(/focus-mode/);
  });

  test("shows a save problem in the foot bar", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);
    await page.keyboard.press("Control+Alt+KeyF");
    await typeAtEnd(page, " Saved.");
    const status = focusBar(page).locator(".save-state");
    await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. Saved.");
    await expect(status).toHaveText("Saved");
    // With nothing wrong, the bar is out of the way while writing.
    await expect(focusBar(page)).toHaveCSS("opacity", "0");

    await page.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
      route.request().method() === "PUT" ? route.abort() : route.fallback());
    await page.keyboard.type(" Not saved.");
    await expect(status).toHaveText("Offline, kept on this device");
    await expect(focusBar(page)).toHaveCSS("opacity", "1");
    expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. Saved.");
  });
});

test("Tools are in groups, show their shortcuts and fit a laptop window", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await page.setViewportSize({ width: 1100, height: 700 });
  await openChapter(page, chapter);
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  const menu = page.locator(".tools-menu");
  await expect(menu.getByRole("button", { name: "Go to…", exact: true })).toBeVisible();
  for (const [name, items] of [
    ["Panels", ["History", "Notes", "Cuts", "Reference"]],
    ["This chapter", ["Add note", "Set aside", "Split chapter here", "Read aloud"]],
    ["Checking", ["Check", "Grammar problems"]],
    ["Writing", ["Scene labels", "Note for next time", "Pomodoro timer", "Markdown shortcuts"]],
  ] as const) {
    const group = menu.getByRole("group", { name, exact: true });
    await expect(group.getByRole("button")).toHaveCount(items.length);
    // The shortcut is beside the name, not part of it.
    for (const item of items) await expect(group.getByRole("button", { name: item, exact: true })).toBeVisible();
  }
  // Go to… stands above the groups, and nothing else is outside them.
  await expect(menu.getByRole("button")).toHaveCount(15);
  const checking = menu.getByRole("group", { name: "Checking" });
  await expect(checking.getByRole("combobox", { name: "Grammar checking" })).toBeVisible();
  await expect(checking.getByRole("combobox", { name: "Prose lens" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Add note" })).toContainText(/Ctrl\+Alt\+M|⌘⌥M/);

  const size = await menu.evaluate((el) => ({ content: el.scrollHeight, shown: el.clientHeight, bottom: el.getBoundingClientRect().bottom }));
  expect(size.content).toBeLessThanOrEqual(size.shown);
  expect(size.bottom).toBeLessThanOrEqual(700);

  // A short window scrolls the menu rather than cutting it off.
  await page.setViewportSize({ width: 1100, height: 420 });
  await menu.getByRole("button", { name: "Markdown shortcuts" }).click();
  await expect(page.getByRole("dialog", { name: "Markdown shortcuts" })).toBeVisible();
});

test("the chapter list hides on a wide screen, stays hidden after a reload, and comes back", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await openChapter(page, chapter);
  const sidebar = page.locator(".sidebar");
  const hide = page.getByRole("button", { name: "Hide chapters" });
  const show = page.getByRole("button", { name: "Chapters", exact: true });
  await expect(show).toBeHidden();
  const deskWidth = async () => (await page.locator(".desk").boundingBox())!.width;
  const before = await deskWidth();

  await hide.click();
  await expect(sidebar).toBeHidden();
  await expect(show).toBeFocused();
  expect(await deskWidth()).toBeGreaterThan(before);

  await page.reload();
  await expect(show).toBeVisible();
  await expect(sidebar).toBeHidden();

  // In a narrow window the list is a drawer, hidden or not.
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 768 });
  await show.click();
  const drawer = page.getByRole("dialog", { name: "Novel" });
  await expect(drawer).toBeVisible();
  await expect(hide).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize(wide);
  await expect(sidebar).toBeHidden();
  await show.click();
  await expect(sidebar).toBeVisible();
  await expect(hide).toBeFocused();
  await expect(show).toBeHidden();
});

test("Ctrl+Alt+S hides and shows the chapter list without interrupting the writing", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await openChapter(page, chapter);
  const sidebar = page.locator(".sidebar");
  await typeAtEnd(page, " One");
  await page.keyboard.press("Control+Alt+KeyS");
  await expect(sidebar).toBeHidden();
  await page.keyboard.type(" two");
  await page.keyboard.press("Control+Alt+KeyS");
  await expect(sidebar).toBeVisible();
  await page.keyboard.type(" three.");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. One two three.");

  // In a narrow window it opens and closes the drawer.
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 1024, height: 768 });
  const drawer = page.getByRole("dialog", { name: "Novel" });
  await page.keyboard.press("Control+Alt+KeyS");
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Control+Alt+KeyS");
  await expect(drawer).toHaveCount(0);
  await page.setViewportSize(wide);

  // Focus mode has no list to show, so the shortcut leaves things as they were.
  // Last, because Focus mode goes full screen and a window can't be resized until it has left.
  await page.keyboard.press("Control+Alt+KeyF");
  await page.keyboard.press("Control+Alt+KeyS");
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(sidebar).toBeVisible();
});

test.describe("the chapter drawer at 1,024 pixels wide", () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  async function openDrawer(page: Page): Promise<Locator> {
    await page.locator(".drawer-toggle").click();
    const drawer = page.getByRole("dialog", { name: "Novel" });
    await expect(drawer.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    return drawer;
  }

  /** From Close, check the drawer's ends lead to each other, then Tab once round it without leaving. */
  async function tabRound(page: Page, drawer: Locator, last: Locator) {
    const first = drawer.getByRole("button", { name: "Lantern" });
    await page.keyboard.press("Shift+Tab");
    await expect(first).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
    let steps = 0;
    do {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    } while (!(await first.evaluate((element) => element === document.activeElement)) && ++steps < 40);
    expect(steps).toBeGreaterThan(5);
    await expect(first).toBeFocused();
  }

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test.describe(reducedMotion === "reduce" ? "with reduced motion" : "with motion", () => {
      test.use({ reducedMotion });

      test("takes focus, keeps Tab inside, and gives focus back on Escape", async ({ page, request }) => {
        const chapter = await newChapter(request, "It was a dark night.");
        await addChapter(request, chapter.projectId, "The return");
        await openChapter(page, chapter);
        const toggle = page.locator(".drawer-toggle");
        const drawer = await openDrawer(page);
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(page.locator(".desk")).toHaveAttribute("inert");
        await tabRound(page, drawer, drawer.getByRole("button", { name: "Add act" }));

        await page.keyboard.press("Escape");
        await expect(drawer).toHaveCount(0);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(page.locator(".desk")).not.toHaveAttribute("inert");
        await expect(toggle).toBeFocused();
      });
    });
  }

  test("Escape closes only the drawer, or a menu in it, and leaves the card open behind it", async ({ page, request }) => {
    const chapter = await newChapter(request, "[[Mara]] ran.\n\n***\n\nMorning came.");
    const project = `${API}/api/projects/${chapter.projectId}`;
    expect((await request.post(`${project}/bible`, { data: { name: "Mara", kind: "character" } })).ok()).toBe(true);
    const card = await (await request.post(`${project}/scenes`, { data: { chapterId: chapter.chapterId } })).json();
    expect((await request.patch(`${API}/api/scenes/${card.id}`, { data: { title: "The storm", link: { passage_index: 0 } } })).ok()).toBe(true);
    await openChapter(page, chapter);
    await expect(page.locator(".cm-wikilink:not(.cm-wikilink-missing)")).toHaveCount(1);
    for (const [opener, name] of [
      [page.locator(".cm-scene-label").getByText("The storm"), "Scene: The storm"],
      [page.locator(".cm-wikilink"), "Story Guide: Mara"],
    ] as const) {
      await test.step(name, async () => {
        await opener.click();
        // The desk is inert behind the drawer, so the card has no role while it's open.
        const behind = page.locator("aside.history");
        await expect(page.getByRole("complementary", { name })).toBeVisible();
        const drawer = await openDrawer(page);
        const menu = drawer.locator(".chapter-actions").first();
        await menu.locator("summary").click();
        await page.keyboard.press("Escape");
        await expect(menu).not.toHaveAttribute("open");
        await expect(drawer).toBeVisible();
        await expect(behind).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(drawer).toHaveCount(0);
        await expect(page.getByRole("complementary", { name })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(behind).toHaveCount(0);
      });
    }
  });

  test("keeps Tab inside with Recently deleted closed or open", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const gone = await addChapter(request, chapter.projectId, "The return");
    expect((await request.delete(`${API}/api/chapters/${gone}`)).ok()).toBe(true);
    await openChapter(page, chapter);
    const drawer = await openDrawer(page);
    const trash = drawer.locator(".trash > summary");
    await expect(trash).toHaveText("Recently deleted (1)");
    await tabRound(page, drawer, trash);

    await trash.click();
    await drawer.getByRole("button", { name: "Close", exact: true }).focus();
    await tabRound(page, drawer, drawer.getByRole("button", { name: "Restore The return" }));
  });
});

test.describe("restoring from a milestone", () => {
  const THEN = "Mara walked to the pier.";
  const NOW = "Mara ran to the harbour. The boats were gone.";
  const CHANGED = "This chapter changed while you were comparing. Close and compare again.";
  const comparison = (page: Page) => page.getByRole("dialog", { name: "Compare First draft with now" });

  /** A novel with a milestone of two chapters, both holding THEN. The second is “The return”. */
  async function novelWithMilestone(request: APIRequestContext) {
    const chapter = await newChapter(request, THEN);
    const otherId = await addChapter(request, chapter.projectId, "The return", THEN);
    expect((await request.post(`${API}/api/projects/${chapter.projectId}/milestones`, { data: { name: "First draft" } })).ok()).toBe(true);
    return { ...chapter, otherId };
  }

  /** Open the comparison from More, with one chapter's changes showing. */
  async function compare(page: Page, title: string) {
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await page.getByRole("button", { name: "Milestones" }).click();
    await page.getByRole("dialog", { name: "Milestones" }).getByRole("button", { name: "Compare with now" }).click();
    const row = comparison(page).locator(".milestone-comparison-list > li").filter({ has: page.locator("strong", { hasText: title }) });
    await row.getByRole("button", { name: "Open" }).click();
    return row;
  }

  const restore = (page: Page, row: Locator) =>
    answering(page, "accept", () => row.getByRole("button", { name: "Restore this chapter as it was" }).click());

  test("puts the open chapter back and keeps what it replaced", async ({ page, request }) => {
    const novel = await novelWithMilestone(request);
    await saveOnServer(request, novel.chapterId, NOW, 1);
    const editor = await openChapter(page, novel);
    const row = await compare(page, "Chapter 1");

    expect(await restore(page, row)).toBe("Restore this chapter as it was? What's in the chapter now is kept in History.");
    await expect(comparison(page)).toHaveCount(0);
    await expect(editor.locator(".cm-line")).toHaveText([THEN]);
    await expect(saveState(page)).toHaveText("Saved");
    expect(await serverChapter(request, novel.chapterId)).toMatchObject({ content: THEN, version: 3 });
    expect(await historyTexts(request, novel.chapterId)).toContain(NOW);
  });

  test("puts back a chapter that isn't open and keeps what it replaced", async ({ page, request }) => {
    const novel = await novelWithMilestone(request);
    await saveOnServer(request, novel.otherId, NOW, 1);
    const editor = await openChapter(page, novel);
    await restore(page, await compare(page, "The return"));

    await expect(comparison(page)).toHaveCount(0);
    expect(await serverChapter(request, novel.otherId)).toMatchObject({ content: THEN, version: 3 });
    expect(await historyTexts(request, novel.otherId)).toContain(NOW);
    // The open chapter is left alone, and the restored one opens with its old text.
    await expect(openedTitle(page)).toHaveText("Chapter 1");
    expect((await serverChapter(request, novel.chapterId)).version).toBe(1);
    await openFromList(page, "The return");
    await expect(page.locator(".page-title")).toHaveText("The return");
    await expect(editor.locator(".cm-line")).toHaveText([THEN]);
  });

  test("adds back a chapter deleted since, as a new one at the end", async ({ page, request }) => {
    const novel = await novelWithMilestone(request);
    await addChapter(request, novel.projectId, "Epilogue");
    expect((await request.delete(`${API}/api/chapters/${novel.otherId}`)).ok()).toBe(true);
    const editor = await openChapter(page, novel);
    const row = await compare(page, "The return");
    await expect(row).toContainText("Removed");

    expect(await answering(page, "accept", () => row.getByRole("button", { name: "Add it back as a new chapter" }).click()))
      .toBe("Add “The return” back as a new chapter?");
    await expect(comparison(page)).toHaveCount(0);
    await expect(chapterTitles(page)).toHaveText(["Chapter 1", "Epilogue", "The return"]);
    await openFromList(page, "The return");
    await expect(page.locator(".page-title")).toHaveText("The return");
    await expect(editor.locator(".cm-line")).toHaveText([THEN]);
    // The deleted chapter itself stays in Recently deleted.
    await expect(page.locator(".trash")).toContainText("Recently deleted (1)");
    const { chapters } = await (await request.get(`${API}/api/projects/${novel.projectId}`)).json();
    expect(chapters).toHaveLength(3);
    expect(chapters[2].id).not.toBe(novel.otherId);
    expect((await serverChapter(request, chapters[2].id)).content).toBe(THEN);
  });

  test("refuses when a chapter that isn't open changed on the server while comparing", async ({ page, request }) => {
    const novel = await novelWithMilestone(request);
    await saveOnServer(request, novel.otherId, NOW, 1);
    await openChapter(page, novel);
    const row = await compare(page, "The return");
    const elsewhere = `${NOW} From the desk.`;
    await saveOnServer(request, novel.otherId, elsewhere, 2);

    await restore(page, row);
    await expect(comparison(page).getByRole("alert")).toHaveText(CHANGED);
    expect(await serverChapter(request, novel.otherId)).toMatchObject({ content: elsewhere, version: 3 });
  });

  test("refuses when the open chapter changed on the server while comparing", async ({ page, request }) => {
    const novel = await novelWithMilestone(request);
    await saveOnServer(request, novel.chapterId, NOW, 1);
    await openChapter(page, novel);
    const row = await compare(page, "Chapter 1");
    const elsewhere = `${NOW} From the desk.`;
    await saveOnServer(request, novel.chapterId, elsewhere, 2);

    await restore(page, row);
    // The open chapter meets the newer version as it saves, so the writer is asked which to keep.
    await expect(comparison(page).getByRole("alert")).toHaveText("Open this chapter and resolve its save before trying again.");
    await comparison(page).getByRole("button", { name: "← Back to novel" }).click();
    await expect(saveState(page)).toHaveText("Choose a version");
    expect(await serverChapter(request, novel.chapterId)).toMatchObject({ content: elsewhere, version: 3 });
  });
});
