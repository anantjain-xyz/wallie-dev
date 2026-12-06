import { expect, test } from "@playwright/test";

test.describe("Settings workbench", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", (route) => route.abort());
  });

  for (const width of [320, 390]) {
    test(`keeps the active outline in visual and keyboard order at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 840 });
      await page.goto("/dev/settings?category=workspace");

      const rail = page.getByRole("navigation", { name: "Settings categories" });
      const picker = rail.getByRole("button", { name: "Settings category: Workspace" });
      const workspace = rail.getByRole("link", { name: "Workspace", exact: true });
      const usage = rail.getByRole("link", { name: "Usage & retention", exact: true });
      const personal = rail.getByRole("link", { name: "Personal", exact: true });
      const active = workspace.locator("..");
      const jump = active.getByRole("button", { name: "Jump to a section" });
      const outline = active.locator("ul");
      await expect(rail).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Workspace");
      await expect(workspace).toBeHidden();
      await expect(picker).toHaveAttribute("aria-expanded", "false");
      await picker.click();
      await expect(picker).toHaveAttribute("aria-expanded", "true");
      await expect(workspace).toHaveAttribute("aria-current", "page");
      await expect(jump).toHaveAttribute("aria-controls", (await outline.getAttribute("id"))!);
      await expect(jump).toHaveAttribute("aria-expanded", "false");
      await workspace.focus();
      await page.keyboard.press("Tab");
      await expect(jump).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(jump).toHaveAttribute("aria-expanded", "true");

      const sections = outline.getByRole("link");
      await expect(sections).toHaveText(["General", "Factories", "Members", "Danger zone"]);
      for (const section of await sections.all()) {
        await page.keyboard.press("Tab");
        await expect(section).toBeFocused();
        const href = await section.getAttribute("href");
        expect(href?.startsWith("#")).toBe(true);
        await expect(page.locator(`#settings-sections ${href}`)).toBeVisible();
      }
      await page.keyboard.press("Tab");
      await expect(usage).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(personal).toBeFocused();

      const ordered = await Promise.all(
        [workspace, jump, ...(await sections.all()), usage, personal].map((target) =>
          target.boundingBox(),
        ),
      );
      expect(ordered.every((box) => box !== null && box.height >= 44)).toBe(true);
      const boxes = ordered.filter((box) => box !== null);
      expect(boxes.every((box, index) => index === 0 || box.y >= boxes[index - 1].y)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );

      const factories = outline.getByRole("link", { name: "Factories", exact: true });
      await factories.press("Enter");
      await expect(page).toHaveURL(/#factories$/);
      await expect(page.getByRole("heading", { name: "Factories", exact: true })).toBeFocused();
      await expect(jump).toHaveAttribute("aria-expanded", "false");
      await expect(picker).toHaveAttribute("aria-expanded", "false");

      await picker.click();
      await jump.press("Enter");
      await expect(factories).toHaveAttribute("aria-current", "location");
      await factories.press("Escape");
      await expect(jump).toBeFocused();
      await expect(jump).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Escape");
      await expect(picker).toHaveAttribute("aria-expanded", "false");
      await expect(picker).toBeFocused();
    });
  }

  test("shows a member only mounted usage links and keeps dark keyboard focus visible", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("wallie-theme", "dark"));
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.goto("/dev/settings?category=advanced&role=member&state=missing-usage");
    const rail = page.getByRole("navigation", { name: "Settings categories" });
    const usage = rail.getByRole("link", { name: "Usage & retention", exact: true });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Usage & retention");
    await expect(usage).toHaveAttribute("aria-current", "page");
    await expect(usage.locator("..").locator("ul").getByRole("link")).toHaveText(["Usage"]);
    await expect(page.locator("#run-history, #maintenance, #rate-limits")).toHaveCount(0);
    const link = rail.getByRole("link", { name: "Usage", exact: true });
    await usage.focus();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS("outline-width", "2px");
    await expect(link).toHaveCSS("outline-style", "solid");
    await expect(page.getByText("No reliable usage data", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Execution policy" })).toHaveAttribute(
      "href",
      "/w/northwind/settings?category=integrations#runtime",
    );
  });
});
