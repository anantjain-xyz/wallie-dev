import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

const path = "/dev/empty-states";
const toggleName = /^Switch to (dark mode|light mode|system theme)$/;

test.use({ colorScheme: "light" });

/** Review screenshots are written only when the validation runner provides an evidence directory. */
async function capture(page: Page, name: string) {
  const dir = process.env.WALLIE_EVIDENCE_DIR;
  if (!dir) return;
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, name), animations: "disabled", fullPage: true });
}

async function expectTheme(page: Page, preference: string, theme: string) {
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme-preference", preference);
  await expect(root).toHaveAttribute("data-theme", theme);
}

function storedTheme(page: Page) {
  return page.evaluate(() => window.localStorage.getItem("wallie-theme"));
}

test("theme toggle cycles System, Dark and Light and System follows the OS", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(path);
  const toggle = page.getByRole("button", { name: toggleName });

  await expectTheme(page, "system", "light");
  await expect(toggle).toHaveAccessibleName("Switch to dark mode");
  expect(await storedTheme(page)).toBeNull();
  await capture(page, "theme-system.png");

  await toggle.click();
  await expectTheme(page, "dark", "dark");
  await expect(toggle).toHaveAccessibleName("Switch to light mode");
  expect(await storedTheme(page)).toBe("dark");
  await capture(page, "theme-dark.png");

  await toggle.click();
  await expectTheme(page, "light", "light");
  await expect(toggle).toHaveAccessibleName("Switch to system theme");
  expect(await storedTheme(page)).toBe("light");
  await capture(page, "theme-light.png");

  // Light is pinned: an OS switch must not repaint the page.
  await page.emulateMedia({ colorScheme: "dark" });
  await expectTheme(page, "light", "light");
  await page.emulateMedia({ colorScheme: "light" });

  await toggle.click();
  await expectTheme(page, "system", "light");
  await expect(toggle).toHaveAccessibleName("Switch to dark mode");
  expect(await storedTheme(page)).toBe("system");

  // System follows the OS live, without a reload.
  await page.emulateMedia({ colorScheme: "dark" });
  await expectTheme(page, "system", "dark");
  await capture(page, "theme-system-os-dark.png");

  await page.reload();
  await expectTheme(page, "system", "dark");
  await expect(toggle).toHaveAccessibleName("Switch to dark mode");
});
