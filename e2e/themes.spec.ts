import { expect, test } from "@playwright/test";

const rootVar = (name: string) => `getComputedStyle(document.documentElement).getPropertyValue("${name}").trim()`;

test("designs a theme, previews it live, saves it and keeps it after a reload", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: { error: "offline" } }));
  await page.goto("/#/themes");
  await expect(page.getByRole("heading", { name: "Theme designer" })).toBeVisible();

  // A new theme starts from the theme in use (Lantern) with its real colours.
  await expect(page.getByLabel("Name")).toHaveValue("My Lantern");
  const background = page.getByRole("textbox", { name: "Background", exact: true });
  await expect(background).toHaveValue("#1b2230");

  // Editing shows on the whole page at once.
  await background.fill("#102030");
  expect(await page.evaluate(rootVar("--night"))).toBe("#102030");

  // Unreadable text is flagged.
  await page.getByRole("textbox", { name: "Manuscript text", exact: true }).fill("#18283a");
  await expect(page.getByText(/1 pair is hard to read/)).toBeVisible();
  await page.getByRole("textbox", { name: "Manuscript text", exact: true }).fill("#f4ecdc");
  await expect(page.getByText("Every pair is easy to read.")).toBeVisible();

  await page.getByLabel("Name").fill("Harbour");
  await page.getByRole("button", { name: "Save theme" }).click();
  await expect(page.getByText("Saved. Harbour is now your theme on this device.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Harbour" })).toBeVisible();

  // Back on the shelf after a reload, the theme is still in use and in the menu.
  await page.goto("/#/");
  await page.reload();
  expect(await page.evaluate(rootVar("--night"))).toBe("#102030");
  const picker = page.getByRole("combobox", { name: "Theme" });
  await expect(picker).toHaveValue(/^custom-/);
  await expect(picker.locator("option", { hasText: "Harbour" })).toHaveCount(1);

  // Picking a built-in theme clears the custom colours.
  await picker.selectOption("parchment");
  expect(await page.evaluate(rootVar("--night"))).toBe("#f4ecdc");

  // Design a theme… opens the designer.
  await picker.selectOption({ label: "Design a theme…" });
  await expect(page).toHaveURL(/#\/themes$/);
});

test("exports a theme code and imports it as a new theme", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: { error: "offline" } }));
  await page.goto("/#/themes");
  await page.getByRole("textbox", { name: "Lamp", exact: true }).fill("#ff8800");
  await page.getByRole("button", { name: "Export theme code" }).click();
  const code = await page.getByLabel(/Theme code for/).inputValue();
  expect(JSON.parse(code).colors.lamp).toBe("#ff8800");

  // Leaving the designer without saving puts the saved theme back.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("link", { name: "Back to shelf" }).click();
  // The saved theme comes back when the designer closes, after the route changes.
  await expect(page.getByRole("heading", { name: "Theme designer" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(rootVar("--lamp"))).toBe("#f2c46d");

  await page.goto("/#/themes");
  await page.getByRole("button", { name: "Import theme code" }).click();
  await page.getByLabel("Paste a theme code").fill("not a code");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("isn't a theme code");

  await page.getByLabel("Paste a theme code").fill(code);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(/Imported My Lantern/)).toBeVisible();
  expect(await page.evaluate(rootVar("--lamp"))).toBe("#ff8800");
});
