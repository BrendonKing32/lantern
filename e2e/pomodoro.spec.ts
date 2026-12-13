import { expect, test } from "@playwright/test";
import { newChapter, openChapter } from "./lantern";

test("runs a focus session, keeps it through reload and waits before starting a break", async ({ page, request }) => {
  const chapter = await newChapter(request, "Quiet night.");
  await openChapter(page, chapter);
  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "Pomodoro timer" }).click();
  let timer = page.getByRole("region", { name: "Pomodoro timer" });
  await timer.getByText("Durations").click();
  await timer.getByRole("combobox", { name: "Focus", exact: true }).selectOption("1");
  await expect(timer).toContainText("Focus · 1:00");
  await timer.getByRole("button", { name: "Start" }).click();
  await timer.getByRole("button", { name: "Pause" }).click();
  await expect(timer.getByRole("button", { name: "Resume" })).toBeVisible();
  await timer.getByRole("button", { name: "Resume" }).click();
  await timer.getByRole("button", { name: "Close" }).click();
  // While it runs, the time waits out of sight until the corner is hovered.
  const badge = page.getByRole("button", { name: /^Focus [01]:/ });
  await expect(badge).toHaveCSS("opacity", "0");
  await badge.hover();
  await expect(badge).toHaveCSS("opacity", "1");
  await page.mouse.move(10, 10);
  await expect(badge).toHaveCSS("opacity", "0");
  // Ctrl+Alt+O opens and closes it from the editor.
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Alt+O");
  await expect(timer).toBeVisible();
  await page.keyboard.press("Control+Alt+O");
  await expect(timer).toBeHidden();
  await page.evaluate(() => {
    const key = "lantern:pomodoro:timer";
    const timer = JSON.parse(sessionStorage.getItem(key)!);
    timer.deadline = Date.now() - 1;
    sessionStorage.setItem(key, JSON.stringify(timer));
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Focus finished" })).toBeVisible();
  // A finished interval stays in view, hovered or not.
  await expect(page.getByRole("button", { name: "Focus finished" })).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "Focus finished" }).click();
  timer = page.getByRole("region", { name: "Pomodoro timer" });
  await expect(timer).toContainText("Focus finished.");
  await timer.getByRole("button", { name: "Next interval" }).click();
  await expect(timer).toContainText("Short break · 5:00");
  await expect(timer.getByRole("button", { name: "Start" })).toBeVisible();
  await timer.getByRole("button", { name: "Reset" }).click();
  await expect(timer).toContainText("Focus · 1:00");
  await page.keyboard.press("Escape");
  await expect(timer).toBeHidden();
});
