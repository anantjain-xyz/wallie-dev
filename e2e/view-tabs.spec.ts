import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

// Runs against the database-free /dev/ui-primitives fixture, which renders the
// same ViewTab primitive the Inbox item-type tabs use.
const path = "/dev/ui-primitives";

// Measurements are written as a review report when an evidence directory is set.
const report: Record<string, unknown> = {};

test.afterAll(() => {
  const dir = process.env.WALLIE_EVIDENCE_DIR;
  if (dir) writeFileSync(join(dir, "view-tabs.json"), `${JSON.stringify(report, null, 2)}\n`);
});

async function capture(target: Page | Locator, name: string) {
  const dir = process.env.WALLIE_EVIDENCE_DIR;
  if (!dir) return;
  const options = { animations: "disabled", path: join(dir, name) } as const;
  if ("goto" in target) {
    await target.mouse.move(0, 0);
    await target.evaluate(() => document.fonts.ready);
    await target.screenshot({ ...options, fullPage: true });
  } else {
    await target.screenshot(options);
  }
}

async function openTabs(page: Page, theme: "Light" | "Dark") {
  await page.goto(path);
  await page.getByRole("button", { name: theme, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
  return page.getByRole("navigation", { name: "Item type" });
}

async function measure(nav: Locator) {
  return nav.getByRole("link").evaluateAll((links) =>
    links.map((link) => {
      const pill = link.querySelector(".ui-view-tab-pill")!;
      const box = link.getBoundingClientRect();
      return {
        current: link.getAttribute("aria-current"),
        linkHeight: box.height,
        linkWidth: box.width,
        pillHeight: pill.getBoundingClientRect().height,
        radius: getComputedStyle(pill).borderTopLeftRadius,
      };
    }),
  );
}

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  for (const theme of ["Dark", "Light"] as const) {
    test(`selected view tab is a 32px pill in a 44px target (${theme.toLowerCase()})`, async ({
      page,
    }) => {
      const nav = await openTabs(page, theme);
      const all = nav.getByRole("link", { name: "All items 4" });
      await expect(all).toHaveAttribute("aria-current", "page");

      const tabs = await measure(nav);
      report[`phone-390-${theme.toLowerCase()}`] = tabs;
      for (const tab of tabs) {
        expect(tab.linkHeight).toBeGreaterThanOrEqual(44);
        expect(tab.linkWidth).toBeGreaterThanOrEqual(44);
        expect(Math.abs(tab.pillHeight - 32)).toBeLessThanOrEqual(1);
        expect(parseFloat(tab.radius)).toBeGreaterThan(16);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        391,
      );

      // Selection moves to the tapped tab; the focus ring is drawn on its pill.
      const reviews = nav.getByRole("link", { name: "Reviews 3" });
      await reviews.click();
      await expect(reviews).toHaveAttribute("aria-current", "page");
      await expect(all).not.toHaveAttribute("aria-current");
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await reviews.click();
      await all.focus();
      await page.keyboard.press("Tab");
      await expect(reviews).toBeFocused();
      const ring = await reviews
        .locator(".ui-view-tab-pill")
        .evaluate((pill) => getComputedStyle(pill).outlineStyle);
      expect(ring).toBe("solid");

      const name = `mobile-${theme.toLowerCase()}`;
      const section = page.locator('[data-showcase="view-tabs"]');
      await page.keyboard.press("Shift+Tab");
      await all.click();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await capture(section, `${name}-tabs.png`);
      await capture(page, `${name}.png`);
    });
  }
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("view tabs are 32px pills in a segmented track", async ({ page }) => {
    const nav = await openTabs(page, "Light");
    const tabs = await measure(nav);
    report["desktop-1440"] = tabs;
    for (const tab of tabs) {
      expect(tab.linkHeight).toBe(32);
      expect(tab.pillHeight).toBe(32);
      expect(parseFloat(tab.radius)).toBeGreaterThan(16);
    }
    await capture(page, "desktop.png");
  });
});

test.describe("touch tablet", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true });

  test("coarse pointers keep a 44px view-tab target", async ({ page }) => {
    const nav = await openTabs(page, "Light");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const tabs = await measure(nav);
    report["touch-1024"] = tabs;
    for (const tab of tabs) {
      expect(tab.linkHeight).toBeGreaterThanOrEqual(44);
      expect(tab.pillHeight).toBe(32);
    }
  });
});
