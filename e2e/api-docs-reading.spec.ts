import { expect, test } from "@playwright/test";

test.describe("public docs reading without page JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("keeps the manager prerequisite first and links to the existing read and recovery sections", async ({
    page,
  }) => {
    await page.goto("/docs");
    const mast = page.getByRole("navigation", { name: "API documentation", exact: true });
    const current = mast.locator('[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("Overview");

    await page
      .getByRole("main")
      .getByRole("link", { name: "Quickstart", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart$/);
    await expect(current).toHaveText("Quickstart");
    const steps = page.getByRole("navigation", { name: "Quickstart steps" });
    expect(
      await steps
        .getByRole("link")
        .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ).toEqual([
      "#authentication",
      "#environment",
      "#list-sessions",
      "#get-session",
      "#troubleshooting",
    ]);

    await steps.getByRole("link", { name: "Machine token" }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart#authentication$/);
    const token = page.getByRole("region", { name: "Create a read-only machine token" });
    await expect(token.getByRole("heading")).toBeFocused();
    await expect(token.getByText(/Ask a factory manager to complete these steps/)).toBeVisible();
    await expect(token.getByText("Read sessions", { exact: true })).toHaveCount(2);

    await steps.getByRole("link", { name: "List sessions" }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart#list-sessions$/);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("group", { name: "List sessions curl command" })).toBeFocused();

    await steps.getByRole("link", { name: "Access denied" }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/quickstart#troubleshooting$/);
    const recovery = page.getByRole("region", { name: "If access is denied" });
    await expect(recovery.getByRole("heading")).toBeFocused();
    await expect(recovery.getByText("401 Unauthorized:", { exact: true })).toBeVisible();
    await expect(recovery.getByText("403 Forbidden:", { exact: true })).toBeVisible();
  });

  test("jumps by exact GET and POST operations and keeps the request keyboard-accessible", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1080, height: 820 });
    await page.goto("/docs/api");
    const index = page.getByRole("navigation", { name: "API reference contents" });
    await expect(index.getByRole("link", { name: /^GET: / })).toHaveCount(6);
    await expect(index.getByRole("link", { name: /^POST: / })).toHaveCount(4);
    await expect(index.getByRole("link")).toHaveCount(15);

    await index.getByRole("link", { name: "GET: Get an artifact version" }).press("Enter");
    await expect(page).toHaveURL(/\/docs\/api#getFactoryArtifact$/);
    const artifact = page.getByRole("region", { name: "Get an artifact version" });
    await expect(artifact.getByRole("heading")).toBeInViewport();
    await expect(artifact.getByText("sessions:read", { exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    const request = artifact.getByRole("group", { name: "Get an artifact version: curl request" });
    await expect(request).toBeFocused();
    await expect(request).toBeInViewport();
    await expect(request).toHaveCSS("outline-style", "solid");

    await page.goto("/docs/api#answerFactorySessionClarification");
    const write = page.getByRole("region", { name: "Answer a clarification" });
    await expect(write.getByRole("heading")).toBeInViewport();
    await expect(write.getByText("sessions:clarify", { exact: true })).toBeVisible();
    await expect(
      write.getByText("/sessions/{sessionId}/clarifications/{clarificationId}/answers", {
        exact: true,
      }),
    ).toBeVisible();
  });
});

test("keeps the docs within 320px in dark forced colors and leaves a short reference index in flow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.emulateMedia({
    colorScheme: "dark",
    forcedColors: "active",
    reducedMotion: "reduce",
  });

  for (const path of ["/docs", "/docs/quickstart", "/docs/api"]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const current = page
      .getByRole("navigation", { name: "API documentation", exact: true })
      .locator('[aria-current="page"]');
    await expect(current).toHaveAttribute("href", path);
    // Forced colors drop the current page's pill fill, so an outline marks it.
    await expect(current).toHaveCSS("outline-style", "solid");
    await expect(current).toHaveCSS("outline-width", "2px");
    expect(
      await page.evaluate(() =>
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      ),
    ).toBe(320);
  }

  const example = page.getByRole("main").locator("pre").first();
  await example.press("ArrowRight");
  await expect(example).toBeFocused();
  await expect(example).toHaveCSS("outline-style", "solid");
  await expect.poll(() => example.evaluate((block) => block.scrollLeft)).toBeGreaterThan(0);

  await page.goto("/docs/quickstart");
  await page.goto("/docs/api#answerFactorySessionClarification");
  await expect(page.locator("#answerFactorySessionClarification")).toBeInViewport();
  expect(
    await page
      .getByRole("main")
      .getByRole("table")
      .evaluateAll((tables) => tables.every((table) => table.scrollWidth <= table.clientWidth + 1)),
  ).toBe(true);

  await page.setViewportSize({ width: 1080, height: 600 });
  await page.goto("/docs/quickstart");
  await page.goto("/docs/api#answerFactorySessionClarification");
  await expect(page.getByRole("navigation", { name: "API reference contents" })).toHaveCSS(
    "position",
    "static",
  );
  await expect(page.locator("#answerFactorySessionClarification")).toBeInViewport();
});
