import type { Page } from "@playwright/test";

const themeLabels = { dark: "Theme: Dark", light: "Theme: Light" } as const;

/**
 * Below `sm` the header's theme button moves into the account menu. Its item
 * names the saved setting and cycles System → Dark → Light, so select it until
 * it names the requested one.
 */
export async function switchThemeOnPhone(page: Page, mode: "dark" | "light") {
  const account = page.locator("[data-shell-header]").getByRole("button", { name: /^Account/ });
  for (let step = 0; step < 3; step++) {
    await account.click();
    const item = page.getByRole("menuitem", { name: /^Theme: / });
    if ((await item.textContent())?.trim() === themeLabels[mode]) {
      await page.keyboard.press("Escape");
      return;
    }
    await item.click();
  }
  throw new Error(`The account menu never offered ${themeLabels[mode]}.`);
}
