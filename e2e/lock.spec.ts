import { expect, test } from "@playwright/test";

// The passcode covers every device, so this runs on its own after the other tests (see playwright.config.ts).
test("locks Lantern behind a passcode the Worker checks, across a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Lantern" })).toBeVisible();

  // With no passcode yet, Lock asks for one first.
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Lock settings" });
  await expect(settings.getByText("Set a passcode first.")).toBeVisible();
  await settings.getByLabel("Passcode", { exact: true }).fill("lamp oil");
  await settings.getByLabel("Passcode again").fill("lamp oil");
  await settings.getByRole("button", { name: "Save and lock" }).click();

  const lockScreen = page.getByRole("dialog", { name: "Lantern is locked" });
  await expect(lockScreen).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lockScreen).toBeVisible();
  // The shelf is unloaded, not just covered.
  await expect(page.getByRole("heading", { name: "Lantern", exact: true })).toHaveCount(0);

  // Getting past the cover doesn't help: the Worker refuses this browser's requests.
  await expect.poll(async () => (await page.request.get("/api/projects")).status()).toBe(403);
  expect(await (await page.request.get("/api/projects")).json()).toMatchObject({ code: "locked" });

  await page.reload();
  await expect(lockScreen).toBeVisible();
  await lockScreen.getByLabel("Passcode").fill("wrong");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen.getByRole("alert")).toHaveText("That passcode isn't right. Try again.");

  await lockScreen.getByLabel("Passcode").fill("lamp oil");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen).toBeHidden();
  expect((await page.request.get("/api/projects")).status()).toBe(200);

  // Once set, the shortcut locks straight away.
  await page.keyboard.press("Control+Alt+L");
  await expect(lockScreen).toBeVisible();
  await lockScreen.getByLabel("Passcode").fill("lamp oil");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen).toBeHidden();

  // Removing it needs the passcode, and leaves the rest of the tests unlocked.
  await page.getByRole("button", { name: "Lock settings" }).click();
  await settings.getByLabel("Current passcode").fill("lamp oil");
  await settings.getByRole("button", { name: "Remove passcode" }).click();
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(settings.getByText("Set a passcode first.")).toBeVisible();
});
