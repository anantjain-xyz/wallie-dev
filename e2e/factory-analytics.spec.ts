import { randomUUID } from "node:crypto";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { signInViaMagicLink } from "./helpers/auth";
import { seedFactoryAnalytics } from "./helpers/factory-analytics";

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ animations: "disabled", caret: "hide", fullPage: true, path });
  await info.attach(name, { contentType: "image/png", path });
}

function waitForAnalytics(page: Page) {
  return expect(
    page.getByRole("heading", { level: 1, name: "Analytics", exact: true }),
  ).toBeVisible();
}

test("Analytics reconciles authorized comparison periods and opens exact source evidence", async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_OUTCOMES_E2E !== "1",
    "Requires a dedicated local Supabase stack.",
  );
  test.setTimeout(120_000);
  const fixture = await seedFactoryAnalytics(baseURL);
  const owner = await browser.newContext({ baseURL: fixture.app });
  const workspacePath = `/w/${fixture.slug}`;
  const analyticsPath = `${workspacePath}/analytics`;
  const analyticsFilter = new URLSearchParams({
    factory: fixture.factoryId,
    from: fixture.from,
    to: fixture.to,
    compare: "previous",
    dimension: "source",
    environment: "production",
  });
  const comparison = `${analyticsPath}?${analyticsFilter}`;
  const evidence = page.getByRole("region", { name: "Evidence", exact: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, `${workspacePath}/sessions?factory=${fixture.factoryId}`, {
      baseURL: fixture.app,
      email: fixture.viewerEmail,
    });
    await page
      .getByRole("navigation", { name: "Workspace navigation", exact: true })
      .getByRole("link", { name: "Analytics", exact: true })
      .click();
    await waitForAnalytics(page);

    await page.getByRole("combobox", { name: "Factory", exact: true }).click();
    await page
      .getByRole("listbox", { name: "Factory", exact: true })
      .locator(`[role="option"][data-value="${fixture.factoryId}"]`)
      .click();
    await expect(page).toHaveURL(new RegExp(`[?&]factory=${fixture.factoryId}(?:&|$)`));
    // One filter row: presets, a custom range, a comparison toggle, and the deploy
    // environment only once it can narrow the report.
    const filters = page.getByRole("group", { name: "Reporting filters", exact: true });
    await filters.getByRole("button", { name: "Custom", exact: true }).click();
    const lastDay = new Date(Date.parse(fixture.to) - 86_400_000).toISOString().slice(0, 10);
    await filters.getByLabel("First day", { exact: true }).fill(fixture.from);
    await filters.getByLabel("Last day", { exact: true }).fill(lastDay);
    await filters.getByRole("button", { name: "Apply dates", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]to=${fixture.to}(?:&|#|$)`));
    // Comparison is off until asked for.
    expect(new URL(page.url()).searchParams.has("compare")).toBe(false);
    const compareToggle = filters.getByRole("button", { name: /^Compare to previous \d+ days?$/ });
    await expect(compareToggle).toHaveAttribute("aria-pressed", "false");
    await compareToggle.click();
    await expect(page).toHaveURL(/[?&]compare=previous(?:&|#|$)/);
    await expect(compareToggle).toHaveAttribute("aria-pressed", "true");
    // The fixture records one environment, which can't narrow anything.
    await expect(filters.getByRole("combobox", { name: /^Deploy environment/ })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("from")).toBe(fixture.from);

    const invalidEnvironment = new URLSearchParams(analyticsFilter);
    invalidEnvironment.set("environment", "Production");
    await page.goto(`${analyticsPath}?${invalidEnvironment}`);
    await expect(
      page.getByRole("region", { name: "Reporting filters" }).getByRole("alert"),
    ).toContainText("Choose a deployment environment");
    await expect(page.getByRole("textbox", { name: "First day (UTC)", exact: true })).toHaveValue(
      fixture.from,
    );
    await expect(page.getByRole("combobox", { name: "Factory", exact: true })).toHaveAttribute(
      "data-value",
      fixture.factoryId,
    );

    const staleEnvironment = new URLSearchParams(analyticsFilter);
    staleEnvironment.set("environment", "not-observed");
    await page.goto(`${analyticsPath}?${staleEnvironment}`);
    await expect(
      filters.getByText("Saved environment (not listed)", { exact: true }),
    ).toBeVisible();
    await filters.getByRole("link", { name: "Clear environment", exact: true }).click();
    await expect(page).not.toHaveURL(/[?&]environment=/);
    expect(new URL(page.url()).searchParams.get("to")).toBe(fixture.to);

    await page.goto(comparison);
    await expect(
      filters.getByRole("button", { name: /^Compare to previous \d+ days?$/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(filters.getByRole("combobox", { name: /^Deploy environment/ })).toHaveAttribute(
      "data-value",
      "production",
    );
    for (const section of [
      "Outcomes",
      "What produced the merges",
      "Where the time goes",
      "What it costs",
      "Is the work holding up",
      "Data health",
    ]) {
      await expect(
        page.getByRole("heading", { level: 2, name: section, exact: true }),
      ).toBeVisible();
    }
    const outcomes = page.getByRole("list", { name: "Outcomes, this period" });
    await expect(outcomes.getByRole("link")).toHaveCount(5);
    const cost = page.getByRole("region", { name: "What it costs" });
    await expect(cost).toContainText("$12.50");
    await expect(cost).toContainText(/Partial/);
    const times = page.getByRole("region", { name: "Time from session start" });
    await expect(times.getByText("3h", { exact: true }).first()).toBeVisible();
    await expect(times.getByText("4h", { exact: true }).first()).toBeVisible();
    const reverts = page.getByRole("img", { name: /^This period: merged PRs by revert outcome/ });
    await expect(reverts).toBeVisible();
    await expect(page.getByRole("list", { name: "This period: revert outcomes" })).toContainText(
      /Window still open\s*1/,
    );
    await expect(page.getByText("Restricted outcome canary", { exact: true })).toHaveCount(0);
    await capture(page, info, "01-analytics-light");

    const activePhase = page
      .getByRole("table", { name: /^Recorded time by phase/ })
      .getByRole("link", { name: "Agent working", exact: true });
    expect(await activePhase.getAttribute("href")).toContain("facet=active");
    await activePhase.click();
    await expect(page).toHaveURL(/[?&]metric=flow(?:&|#|$)/);
    await expect(page).toHaveURL(/[?&]facet=active(?:&|#|$)/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Recorded time by phase", exact: true }),
    ).toBeVisible();
    await expect(
      evidence.getByRole("link", { name: `Session #${fixture.deliveredSessionNumber}` }).first(),
    ).toHaveAttribute("href", `${workspacePath}/sessions/${fixture.deliveredSessionNumber}`);
    await expect(evidence.getByRole("link", { name: "Session #72", exact: true })).toHaveCount(0);

    await page.locator('a[href$="#work-flow"]', { hasText: "Analytics" }).click();
    await expect(page).toHaveURL(/#work-flow$/);
    await page
      .getByRole("region", { name: "Sessions started in this period" })
      .getByRole("link", { name: "Deployed to production", exact: true })
      .click();
    await expect(page).toHaveURL(/[?&]metric=deployment(?:&|#|$)/);
    await expect(page).toHaveURL(/[?&]facet=measured(?:&|#|$)/);
    // Evidence names its sessions and delivery, not raw observation IDs (the
    // export carries those).
    await expect(evidence).toContainText("Environmentproduction");
    await expect(
      evidence.getByRole("link", { name: `Session #${fixture.deliveredSessionNumber}` }),
    ).toHaveAttribute("href", `${workspacePath}/sessions/${fixture.deliveredSessionNumber}`);
    await expect(page.getByRole("list", { name: "Spread" })).toBeVisible();
    await capture(page, info, "02-analytics-deployment-evidence");

    await page.goto(`${comparison}&metric=delivery-cost`);
    await expect(
      evidence.locator(`a[href="${workspacePath}/runs/${fixture.producingRunId}?attempt=1"]`),
    ).toBeVisible();
    await expect(
      evidence.locator(`a[href="${workspacePath}/runs/${fixture.failedRunId}?attempt=1"]`),
    ).toBeVisible();

    const throughputPath = `${comparison}&metric=throughput`;
    await page.goto(throughputPath);
    const privateRoles = "Credential and budget details are restricted to factory managers.";
    await expect(evidence.getByText(privateRoles, { exact: true })).toBeVisible();

    await fixture.observePendingRequest();
    await page.goto(comparison);
    await expect(
      page.getByRole("link", {
        name: /^Flow and delivery updating; showing data as of .+ UTC\. See Data health$/u,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Outcomes, this period" }).getByText("Stale").first(),
    ).toBeVisible();
    await capture(page, info, "05-analytics-updating");
    await fixture.drainProjections();
    await page.reload();
    await expect(
      page.getByRole("link", { name: /^Updated .+ UTC\. See Data health$/u }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: /^Flow and delivery updating; showing data as of .+ UTC\. See Data health$/u,
      }),
    ).toHaveCount(0);

    const restrictedFilter = new URLSearchParams(analyticsFilter);
    restrictedFilter.set("factory", fixture.siblingFactoryId);
    await page.goto(`${analyticsPath}?${restrictedFilter}&metric=deployment&facet=measured`);
    await expect(
      page.getByRole("heading", { name: "Factory unavailable", exact: true }),
    ).toBeVisible();
    await expect(evidence).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: `Session #${fixture.deliveredSessionNumber}`, exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Restricted outcome canary", { exact: true })).toHaveCount(0);

    const ownerPage = await owner.newPage();
    await signInViaMagicLink(ownerPage, throughputPath, {
      baseURL: fixture.app,
      email: fixture.ownerEmail,
    });
    await expect(
      ownerPage.getByRole("heading", { level: 1, name: "Merged PRs", exact: true }),
    ).toBeVisible();
    await expect(ownerPage.getByRole("table", { name: "Merged PRs" })).toBeVisible();
    await expect(ownerPage.getByText(privateRoles, { exact: true })).toHaveCount(0);
    const correctionPath = `/api/workspaces/${fixture.workspaceId}/factories/${fixture.factoryId}/outcome-reverts`;
    const change = {
      action: "relationship",
      status: "candidate",
      originalMergeId: fixture.mergeId,
      revertPrNumber: 315,
      requestId: randomUUID(),
      expectedRevision: 0,
    };
    const forbidden = await page.request.post(correctionPath, { data: change });
    expect(forbidden.status()).toBe(403);
    const allowed = await ownerPage.request.post(correctionPath, { data: change });
    expect(allowed.status()).toBe(200);
    expect(await allowed.json()).toMatchObject({
      originalMergeId: fixture.mergeId,
      status: "candidate",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(comparison);
    await waitForAnalytics(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await capture(page, info, "03-analytics-mobile-dark");
    const menu = page.getByRole("button", { name: "Workspace navigation: Analytics" });
    await menu.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    await expect(drawer.getByRole("link", { name: "Analytics", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    // Deep-analysis sections start collapsed to a summary row on phones.
    await page.locator("details:has(> #speed) > summary").click();
    await page
      .getByRole("table", { name: /^Recorded time by phase/ })
      .getByRole("link", { name: "Agent working", exact: true })
      .press("Enter");
    await expect(
      evidence.getByRole("link", { name: `Session #${fixture.deliveredSessionNumber}` }).first(),
    ).toBeVisible();
    await capture(page, info, "04-analytics-mobile-evidence");
    await page.locator('a[href$="#work-flow"]', { hasText: "Analytics" }).press("Enter");
    await expect(page).toHaveURL(/#work-flow$/);
    await expect(evidence).toHaveCount(0);
  } finally {
    await owner.close();
    await fixture.cleanup();
  }
});
