import { expect, test } from "@playwright/test";

const explanations = [
  [
    "configuration",
    "The sandbox connection is missing, invalid, or needs a fresh capability check.",
  ],
  ["agent-exit", "The agent process exited unsuccessfully before completing the run."],
  ["timeout", "The run exceeded its time limit or stopped reporting activity."],
  ["budget", "The session's execution budget was exhausted"],
  ["publication", "Wallie could not preserve or publish the run's output for review."],
  ["legacy", "Failure cause wasn’t recorded"],
];

for (const width of [1440, 390]) {
  test(`persisted failure guidance survives collapsed and expanded activity at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const response = await page.goto("/dev/run-failures");
    expect(await response?.text()).not.toContain("fixture-secret-that-must-stay-private");
    expect(await response?.text()).not.toContain("fixture-api-key-that-must-stay-private");
    await expect(page.getByRole("heading", { name: "Run failure explanations" })).toBeVisible();
    for (const [id, cause] of explanations) {
      const card = page.locator(`[data-failure-scenario="${id}"]`);
      await expect(card).toContainText(cause);
      await expect(card.getByRole("button", { name: /Build run/ })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    }
    const success = page.locator('[data-failure-scenario="success"]');
    await expect(success).toContainText("Completed");
    await expect(success).not.toContainText("Failure cause wasn’t recorded");
    await expect(page.getByRole("list", { name: "Wallie notes" })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText('"version":1');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: testInfo.outputPath("failure-guidance-collapsed.png"),
      fullPage: true,
    });

    for (const button of await page.getByRole("button", { name: /Build run/ }).all()) {
      await button.click();
    }
    for (const [id, cause] of explanations) {
      const card = page.locator(`[data-failure-scenario="${id}"]`);
      await expect(card).toContainText(cause);
      await expect(card.getByRole("heading", { name: "Wallie notes" })).toBeVisible();
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: testInfo.outputPath("failure-guidance-activity-expanded.png"),
      fullPage: true,
    });

    for (const summary of await page.getByText("Run details", { exact: true }).all()) {
      await summary.click();
    }
    for (const [id, cause] of explanations) {
      const card = page.locator(`[data-failure-scenario="${id}"]`);
      await expect(card).toContainText(cause);
      await expect(card.getByText("Run ID", { exact: true })).toBeVisible();
    }
    await expect(
      success.getByText("Tests failed on the first attempt; I’m checking the assertions.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(success.getByRole("status").filter({ hasText: "Completed" })).toBeVisible();
    await expect(
      success.getByText(
        "Tests failed during development; the agent fixed them before completing the run.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(success).not.toContainText("Failure cause wasn’t recorded");
    await expect(page.locator("body")).not.toContainText("fixture-secret-that-must-stay-private");
    await expect(page.locator("body")).not.toContainText("fixture-api-key-that-must-stay-private");
    // An Authorization value is redacted up to the end of the header, which also covers the
    // api_key that follows it on the same line.
    await expect(
      page.locator('[data-failure-scenario="configuration"]').getByText(/Provider request failed/),
    ).toHaveText("Provider request failed (403). Authorization: Bearer [redacted]");
    await expect(page.locator("body")).not.toContainText('"version":1');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: testInfo.outputPath("failure-guidance-expanded.png"),
      fullPage: true,
    });
  });
}
