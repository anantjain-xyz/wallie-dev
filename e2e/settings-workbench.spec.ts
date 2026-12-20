import { expect, test } from "@playwright/test";

test.describe("Settings workbench", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", (route) => route.abort());
  });

  for (const width of [320, 390]) {
    test(`keeps the Settings outline in visual and keyboard order at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 840 });
      await page.goto("/dev/settings?category=personal");

      const rail = page.getByRole("navigation", { name: "Settings sections" });
      const jump = rail.getByRole("button", { name: "Jump to a section" });
      const outline = rail.locator("ul");
      await expect(rail).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
      // Settings holds only the viewer's own sections; the Workspace link leaves for the rest.
      await expect(page.getByRole("navigation", { name: "Settings categories" })).toHaveCount(0);
      await expect(
        page.locator("header").getByRole("link", { name: "Workspace", exact: true }),
      ).toHaveAttribute("href", "/w/northwind/workspace");
      await expect(outline).toBeHidden();
      await expect(jump).toHaveAttribute("aria-controls", (await outline.getAttribute("id"))!);
      await expect(jump).toHaveAttribute("aria-expanded", "false");
      await jump.focus();
      await page.keyboard.press("Enter");
      await expect(jump).toHaveAttribute("aria-expanded", "true");

      const sections = outline.getByRole("link");
      // The fixture has no Slack app, so its Slack account section and outline row are omitted.
      await expect(sections).toHaveText([
        "Profile",
        "Provider access",
        "My connected apps",
        "Leave workspace",
      ]);
      for (const section of await sections.all()) {
        await page.keyboard.press("Tab");
        await expect(section).toBeFocused();
        expect((await section.getAttribute("href"))?.startsWith("#")).toBe(true);
      }

      const ordered = await Promise.all(
        [jump, ...(await sections.all())].map((target) => target.boundingBox()),
      );
      expect(ordered.every((box) => box !== null && box.height >= 44)).toBe(true);
      const boxes = ordered.filter((box) => box !== null);
      expect(boxes.every((box, index) => index === 0 || box.y >= boxes[index - 1].y)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );

      const providerAccess = outline.getByRole("link", { name: "Provider access", exact: true });
      await providerAccess.press("Enter");
      await expect(page).toHaveURL(/#provider-access$/);
      await expect(
        page.getByRole("heading", { name: "Provider access", exact: true }),
      ).toBeFocused();
      await expect(jump).toHaveAttribute("aria-expanded", "false");

      await jump.press("Enter");
      await expect(providerAccess).toHaveAttribute("aria-current", "location");
      await providerAccess.press("Escape");
      await expect(jump).toBeFocused();
      await expect(jump).toHaveAttribute("aria-expanded", "false");
    });

    test(`keeps a Workspace page's sections in order at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 840 });
      await page.goto("/dev/settings?category=workspace");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("General");
      const headings = page.locator("#workspace-sections h2[data-settings-heading]");
      await expect(headings).toHaveText([
        "Workspace details",
        "Factories",
        "Members",
        "Danger zone",
      ]);
      const boxes = await Promise.all((await headings.all()).map((h) => h.boundingBox()));
      expect(boxes.every((box, index) => index === 0 || box!.y > boxes[index - 1]!.y)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      // Links to a section land on its heading, as the Settings outline did.
      await page.evaluate(() => {
        window.location.hash = "factories";
      });
      await expect(page.getByRole("heading", { name: "Factories", exact: true })).toBeFocused();
    });
  }

  test("shows a member only the usage they can open and keeps dark keyboard focus visible", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("wallie-theme", "dark"));
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.goto("/dev/settings?page=usage&role=member&state=missing-usage");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Usage & retention");
    // Bot spending loads after the page (a lazy section), so wait for its heading too.
    await expect(page.locator("#workspace-sections h2[data-settings-heading]")).toHaveText([
      "Usage",
      "Bot spending",
    ]);
    await expect(page.locator("#run-exports, #maintenance, #rate-limits")).toHaveCount(0);
    await expect(page.getByText("No reliable usage data", { exact: true }).first()).toBeVisible();
    const link = page.getByRole("link", { name: "Execution policy" });
    await expect(link).toHaveAttribute("href", "/w/northwind/workspace/integrations#runtime");
    await link.focus();
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS("outline-style", "solid");
    await expect(link).toHaveCSS("outline-width", "2px");
  });
});
