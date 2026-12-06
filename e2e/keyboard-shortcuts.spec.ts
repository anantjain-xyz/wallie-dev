import { expect, test, type Page } from "@playwright/test";

import { signIn } from "./helpers/auth";

const workspacePath = "/w/acme-corp";
const sessionsPath = `${workspacePath}/sessions`;

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("keyboard shortcuts", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, sessionsPath);
    await expect(page.locator("#main-content")).toBeVisible();
  });

  test("exposes and toggles the shortcut directory from the keyboard", async ({ page }) => {
    const newSession = page.getByRole("button", { name: "New session" });
    await expect(newSession).toHaveAttribute("aria-keyshortcuts", "c");

    await page.keyboard.press("Shift+Slash");
    const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcutsDialog).toBeVisible();
    await expect(page.getByRole("heading", { name: "Actions" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Navigation" })).toBeVisible();
    await expect(page.getByText("Start session / Queue rerun")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toBeHidden();

    await page.keyboard.press("Shift+Slash");
    await expect(shortcutsDialog).toBeVisible();
    await page.keyboard.press("Shift+Slash");
    await expect(shortcutsDialog).toBeHidden();
  });

  test("opens the new session dialog with C and stops when a field is focused", async ({
    page,
  }) => {
    const newSession = page.getByRole("button", { name: "New session" });
    await expect(newSession.locator("kbd").first()).toBeVisible();

    await page.keyboard.press("c");
    const createDialog = page.getByRole("dialog", { name: "New session" });
    await expect(createDialog).toBeVisible();
    await expect(createDialog.getByRole("button", { name: /Start session/u })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(createDialog).toBeHidden();

    await page.keyboard.press("Shift+Slash");
    const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcutsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toBeHidden();

    const search = page.getByRole("searchbox");
    await search.focus();
    await search.fill("c");
    await page.keyboard.type("g?");
    await expect(search).toHaveValue("cg?");
    await expect(page.getByRole("dialog", { name: "New session" })).toHaveCount(0);
  });

  test("navigates with G chords and steps across page tabs", async ({ page }) => {
    await page.keyboard.press("g");
    await expect(page.locator("[data-shortcut-chord-indicator]")).toBeVisible();
    await page.keyboard.press("n");
    await expect(page).toHaveURL(/\/w\/acme-corp\/analytics/u);
    await expect(page.locator("[data-shortcut-chord-indicator]")).toHaveCount(0);

    await page.keyboard.press("]");
    await expect(page).toHaveURL(/\/w\/acme-corp\/failure-groups/u);
    await page.keyboard.press("[");
    await expect(page).toHaveURL(/\/w\/acme-corp\/analytics/u);

    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expect(page).toHaveURL(/\/w\/acme-corp\/sessions/u);

    await page.keyboard.press("Slash");
    const search = page.getByRole("searchbox");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
  });

  test("opens shortcuts from the sidebar utility button", async ({ page }) => {
    await page.getByRole("button", { name: "Shortcuts" }).click();
    const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcutsDialog).toBeVisible();

    const toggle = shortcutsDialog.getByRole("checkbox", { name: /Single-key shortcuts/u });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await shortcutsDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(shortcutsDialog).toBeHidden();

    await page.keyboard.press("c");
    await expect(page.getByRole("dialog", { name: "New session" })).toHaveCount(0);

    await page.getByRole("button", { name: "Shortcuts" }).click();
    await expect(shortcutsDialog).toBeVisible();
    await toggle.check();
    await page.keyboard.press("Escape");
    await page.keyboard.press("c");
    await expect(page.getByRole("dialog", { name: "New session" })).toBeVisible();
  });
});

test.describe("keyboard shortcuts on mobile", () => {
  test.use({ viewport: { height: 844, width: 390 } });

  test("hides keycap badges and keeps the shortcut directory reachable", async ({ page }) => {
    await signIn(page, sessionsPath);
    await expect(page.locator("#main-content")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const newSession = page.getByRole("button", { name: "New session" });
    const keycap = newSession.locator("kbd").first();
    if ((await keycap.count()) > 0) {
      await expect(keycap).toBeHidden();
    }

    await page.getByRole("button", { name: /Workspace navigation/u }).click();
    const shortcutsButton = page.getByRole("button", { name: "Shortcuts" });
    await expect(shortcutsButton).toBeVisible();
    const box = await shortcutsButton.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);

    await shortcutsButton.click();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
