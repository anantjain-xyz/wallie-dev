import type { Page } from "@playwright/test";

/** Below `sm` the header's theme button moves into the account menu. */
export async function switchThemeOnPhone(page: Page, mode: "dark" | "light") {
  await page
    .locator("[data-shell-header]")
    .getByRole("button", { name: /^Account/ })
    .click();
  await page.getByRole("menuitem", { name: `Switch to ${mode} mode`, exact: true }).click();
}
