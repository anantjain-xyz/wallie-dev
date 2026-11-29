import { expect, test } from "@playwright/test";

test.describe("API docs without page JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("discovers the docs from the landing footer and skips to the content", async ({ page }) => {
    await page.goto("/");
    const footer = page.getByRole("contentinfo", { name: "Page footer" });
    await footer.getByRole("link", { name: "API docs", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/docs$/);

    const main = page.getByRole("main");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Wallie API docs");
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/docs#main-content$/);
    await expect(main).toBeFocused();
    await page.keyboard.press("Tab");
    const quickstart = main.getByRole("link", { name: "Quickstart", exact: true });
    await expect(quickstart).toBeFocused();
    await expect(quickstart).toHaveAttribute("href", "/docs/quickstart");
  });

  test("navigates the documented pages, anchors, and OpenAPI route", async ({ page, request }) => {
    await page.goto("/docs");
    const main = page.getByRole("main");
    const quickstart = main.getByRole("link", { name: "Quickstart", exact: true });
    await quickstart.press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart$/);
    await expect(main.getByRole("heading", { level: 1 })).toBeVisible();

    const nav = page.getByRole("navigation", { name: "API documentation" });
    await nav.getByRole("link", { name: "Overview", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/docs$/);
    await main.getByRole("link", { name: "Read sessions", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart#authentication$/);
    await expect(page.locator("#authentication")).toBeInViewport();
    await nav.getByRole("link", { name: "API reference", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/api$/);
    await expect(
      main.getByRole("heading", { level: 1, name: "API reference", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("API reference | Wallie");
    await page.goto("/docs/api#listFactorySessions");
    await expect(page.locator("#listFactorySessions")).toBeInViewport();

    const spec = nav.getByRole("link", { name: "OpenAPI JSON", exact: true });
    await expect(spec).toHaveAttribute("href", "/api/v1/openapi.json");
    const response = await request.get("/api/v1/openapi.json", { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(await response.json()).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Wallie Factory API" },
    });

    await nav.getByRole("link", { name: "Overview", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/docs$/);
  });
});

test("serves a canonical page and readable navigation at 390px in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });

  for (const path of ["/docs", "/docs/quickstart", "/docs/api"]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "API documentation" })).toBeVisible();
    const origin = process.env.NEXT_PUBLIC_APP_URL?.trim() || page.url();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      new URL(path, origin).href,
    );
    if (path !== "/docs") {
      const example = page.getByRole("main").locator("pre").first();
      await example.press("ArrowRight");
      await expect(example).toBeFocused();
      await expect(example).toHaveCSS("outline-style", "solid");
      await expect.poll(() => example.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    }
    expect(
      await page.evaluate(() =>
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      ),
    ).toBe(390);
  }
});
