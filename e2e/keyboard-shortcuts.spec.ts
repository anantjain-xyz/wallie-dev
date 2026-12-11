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
    await page.keyboard.press("a");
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

  for (const [label, path, nextLabel] of [
    ["Sessions list", sessionsPath, "Next session"],
    ["Inbox", `${workspacePath}/inbox?factory=all`, "Next item"],
  ] as const) {
    test(`moves between ${label} rows with J and K`, async ({ page }) => {
      await page.goto(path);
      const targets = page.locator("[data-list-nav-row] [data-list-nav-target]");
      await expect(targets.nth(1)).toBeVisible();

      await page.getByRole("heading", { level: 1 }).first().click();
      await page.keyboard.press("j");
      await expect(targets.nth(0)).toBeFocused();
      await page.keyboard.press("j");
      await expect(targets.nth(1)).toBeFocused();
      await page.keyboard.press("k");
      await expect(targets.nth(0)).toBeFocused();

      await page.keyboard.press("Shift+Slash");
      const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(shortcutsDialog.getByText(nextLabel, { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(shortcutsDialog).toBeHidden();
      await expect(targets.nth(0)).toBeFocused();

      const href = await targets.nth(0).getAttribute("href");
      expect(href).toBeTruthy();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new URL(href!, page.url()).toString());
    });
  }

  test("keeps J and K as text while the sessions search is focused", async ({ page }) => {
    await page.keyboard.press("Slash");
    const search = page.getByRole("searchbox");
    await expect(search).toBeFocused();
    await page.keyboard.type("jk");
    await expect(search).toHaveValue("jk");
    await expect(search).toBeFocused();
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

test.describe("keyboard shortcuts scroll containers", () => {
  for (const [label, viewport] of [
    ["standard desktop", { height: 800, width: 1280 }],
    ["short viewport", { height: 560, width: 1280 }],
  ] as const) {
    test(`hides both scrollbars while the body scrolls on a ${label}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await signIn(page, sessionsPath);
      await expect(page.locator("#main-content")).toBeVisible();

      await page.keyboard.press("Shift+Slash");
      const dialog = page.locator("[data-wallie-shortcuts-dialog]");
      await expect(dialog).toBeVisible();

      const outer = await dialog.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          clientHeight: element.clientHeight,
          overflowY: style.overflowY,
          scrollHeight: element.scrollHeight,
        };
      });
      expect(outer.overflowY).toBe("hidden");
      expect(outer.scrollHeight).toBeLessThanOrEqual(outer.clientHeight + 1);

      const body = dialog.locator(".overflow-y-auto");
      await expect(body).toBeVisible();
      const metrics = await body.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          clientWidth: element.clientWidth,
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          scrollWidth: element.scrollWidth,
          scrollbarWidth: style.scrollbarWidth,
        };
      });
      expect(metrics.overflowX).toBe("hidden");
      expect(metrics.overflowY).toBe("auto");
      expect(metrics.scrollbarWidth).toBe("none");
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

      await body.evaluate((element) => {
        element.scrollTop = 0;
      });
      await body.hover();
      await page.mouse.wheel(0, 400);
      await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

      const close = dialog.getByRole("button", { name: "Close", exact: true });
      await expect(close).toBeVisible();
      await close.click();
      await expect(dialog).toBeHidden();
    });
  }
});

test.describe("keyboard shortcuts on mobile", () => {
  test.use({ viewport: { height: 844, width: 390 } });

  test("hides keycap badges and the Shortcuts entry in the mobile drawer", async ({ page }) => {
    await signIn(page, sessionsPath);
    await expect(page.locator("#main-content")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const newSession = page.getByRole("button", { name: "New session" });
    const keycap = newSession.locator("kbd").first();
    if ((await keycap.count()) > 0) {
      await expect(keycap).toBeHidden();
    }

    // The dialog is still reachable with a hardware keyboard at this width.
    await page.keyboard.press("Shift+Slash");
    const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcutsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toBeHidden();

    await page.getByRole("button", { name: /Workspace navigation/u }).click();
    await expect(page.getByRole("dialog", { name: "Workspace pages" })).toBeVisible();

    // Shortcuts need a hardware keyboard, so the compact drawer no longer offers the entry.
    await expect(page.getByRole("button", { name: "Shortcuts" })).toHaveCount(0);

    const apiDocs = page.getByRole("link", { name: "API docs (opens in a new tab)" });
    await expect(apiDocs).toBeVisible();
    await expect(apiDocs).toHaveAttribute("href", "/docs");
    await expect(apiDocs).toHaveAttribute("target", "_blank");
    const box = await apiDocs.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);

    await expectNoHorizontalOverflow(page);
  });
});
