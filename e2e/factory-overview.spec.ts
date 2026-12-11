import { expect, test, type Page } from "@playwright/test";

import { signInViaMagicLink } from "./helpers/auth";
import { seedFactoryAnalytics } from "./helpers/factory-analytics";

async function expectReflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
}

async function confirmProjection(page: Page, label: string) {
  await page
    .getByRole("region", { name: "Data health", exact: true })
    .getByRole("button", { name: label })
    .click();
  // Wait for the server to record the action: a drain that runs while a resume
  // is still in flight sees the factory paused and leaves its rebuild queued.
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/projection-control"),
  );
  await page
    .getByRole("alertdialog", { name: label + "?" })
    .getByRole("button", { name: label })
    .click();
  expect((await saved).ok()).toBe(true);
}

test("Analytics keeps scoped reporting filters through navigation and recovery", async ({
  baseURL,
  page,
}) => {
  test.skip(process.env.WALLIE_FACTORY_OUTCOMES_E2E !== "1", "Requires local Supabase.");
  test.setTimeout(120_000);
  const fixture = await seedFactoryAnalytics(baseURL);
  const workspace = `/w/${fixture.slug}`;
  const scope = {
    factory: fixture.factoryId,
    from: fixture.from,
    to: fixture.to,
    compare: "previous",
    dimension: "model",
    environment: "production",
  };
  const search = new URLSearchParams(scope);
  const analyticsPath = `${workspace}/analytics`;
  const analytics = `${analyticsPath}?${search}`;
  const outcomes = page.getByRole("region", { name: "Outcomes", exact: true });
  const health = page.getByRole("region", { name: "Data health", exact: true });
  const filters = page.getByRole("group", { name: "Reporting filters" });
  const factory = page.getByRole("combobox", { name: "Factory", exact: true });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, `${workspace}/sessions?factory=${fixture.factoryId}`, {
      baseURL: fixture.app,
      email: fixture.viewerEmail,
    });
    const sidebar = page.getByRole("navigation", { name: "Workspace navigation" });
    await expect(sidebar.getByRole("link", { name: "Overview", exact: true })).toHaveCount(0);
    await sidebar.getByRole("link", { name: "Analytics", exact: true }).click();
    await expect(outcomes).toBeVisible();
    await expect(factory).toHaveAttribute("data-value", fixture.factoryId);

    const retired = await page.request.get(`${workspace}/overview?${search}`, { maxRedirects: 0 });
    expect(retired.status()).toBe(404);

    await page.goto(analytics);
    await expect(
      filters.getByRole("button", { name: /^Compare to previous \d+ days?$/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(filters.getByRole("combobox", { name: /^Deploy environment/ })).toHaveAttribute(
      "data-value",
      scope.environment,
    );
    await expect(
      page.getByRole("link", { name: /^Updated .+ UTC\. See Data health$/u }),
    ).toBeVisible();

    await page.goto(analytics + "#overview-analytics");
    await expect(page).toHaveURL(analytics + "#overview-analytics");
    await expect(page.getByRole("heading", { level: 2, name: "Outcomes" })).toBeInViewport();
    await expect(factory).toHaveAttribute("data-value", fixture.factoryId);
    const tiles = outcomes.getByRole("list", { name: "Outcomes, this period" });
    await tiles.getByRole("link", { name: /^Merged PRs/ }).press("Enter");
    await expect(page).toHaveURL(analytics + "#throughput");
    const throughput = page.getByRole("region", { name: "What produced the merges" });
    await expect(throughput.getByRole("link", { name: "Model", exact: true })).toHaveAttribute(
      "aria-current",
      "true",
    );

    await expect(health.getByText("Current", { exact: true })).toBeVisible();
    await expect(health.getByText("Recording since", { exact: true })).toBeVisible();
    await expect(health.getByRole("button", { name: "Pause data updates" })).toHaveCount(0);
    const control = `/api/workspaces/${fixture.workspaceId}/factories/${fixture.factoryId}/projection-control`;
    expect((await page.request.post(control, { data: { action: "pause" } })).status()).toBe(404);
    await expect(page.getByRole("region", { name: "Routing change under test" })).toHaveCount(0);

    await page
      .getByRole("region", { name: "Sessions started in this period" })
      .getByRole("link", { name: "Deployed to production", exact: true })
      .click();
    const evidence = page.getByRole("region", { name: "Evidence", exact: true });
    // Evidence names its sessions, not raw observation IDs (the export carries those).
    await expect(
      evidence.getByRole("link", {
        name: `Session #${fixture.deliveredSessionNumber}`,
        exact: true,
      }),
    ).toHaveAttribute("href", `/w/${fixture.slug}/sessions/${fixture.deliveredSessionNumber}`);
    await expect(evidence).toContainText("Environmentproduction");
    await page.locator('a[href$="#time-to-delivery"]', { hasText: "Analytics" }).press("Enter");
    await expect(page).toHaveURL(analytics + "#time-to-delivery");
    await page.reload();
    await expect(filters.getByRole("combobox", { name: /^Deploy environment/ })).toHaveAttribute(
      "data-value",
      scope.environment,
    );
    await expect(
      page.getByRole("link", { name: /^Updated .+ UTC\. See Data health$/u }),
    ).toBeVisible();

    for (const [request, selection] of [
      [new URLSearchParams({ ...scope, factory: fixture.siblingFactoryId }), "unavailable"],
      [new URLSearchParams({ ...scope, factory: "all" }), "pick"],
      [new URLSearchParams([...search, ["factory", fixture.siblingFactoryId]]), "unavailable"],
    ] as const) {
      await page.goto(`${analyticsPath}?${request}`);
      const heading = selection === "pick" ? "Choose a factory" : "Factory unavailable";
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      await expect(page).toHaveURL(`${analyticsPath}?${request}`);
      const recoveryFactory = page
        .getByRole("main")
        .getByRole("combobox", { name: "Factory", exact: true });
      await expect(recoveryFactory).toHaveAccessibleDescription("Choose a factory");
      await expect(recoveryFactory).toHaveAttribute("data-value", "pick");
      await expect(factory).toHaveCount(1);
      await expect(outcomes).toHaveCount(0);
      await expect(health).toHaveCount(0);
      await expect(
        page
          .locator("#main-content")
          .getByRole("link", { name: /^View (all|accessible) sessions$/ }),
      ).toHaveCount(0);
      await expect(page.getByText("Restricted delivery", { exact: true })).toHaveCount(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    const invalid = new URLSearchParams({ ...scope, to: fixture.from, environment: "Production" });
    await page.goto(`${analyticsPath}?${invalid}#overview-filters`);
    const alert = page.getByRole("region", { name: "Reporting filters" }).getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(
      "The end date must be after the start date and isn’t included.",
    );
    await expect(alert).toContainText("Choose a deployment environment from the list.");
    await expect(page.getByLabel("End date (UTC, not included)")).toHaveValue(fixture.from);
    await expect(factory).toHaveAttribute("data-value", fixture.factoryId);
    await expect(outcomes).toHaveCount(0);
    const reset = page.getByRole("link", { name: "Reset reporting filters" });
    await expect(reset).toHaveAttribute("href", `${analyticsPath}?factory=${fixture.factoryId}`);
    await reset.click();
    await expect(outcomes).toBeVisible();
    await expect(factory).toHaveAttribute("data-value", fixture.factoryId);
    await page.goto(analytics);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const menu = page.getByRole("button", { name: "Workspace navigation: Analytics" });
    await menu.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    // "Overview" links lead to the Analytics overview (or a factory's), never the
    // retired workspace Overview page.
    const overviewLinks = drawer.getByRole("link", { name: "Overview", exact: true });
    await expect(
      overviewLinks.and(drawer.locator(`[href^="${analyticsPath}?"]`)).first(),
    ).toBeVisible();
    await expect(overviewLinks.and(drawer.locator(`[href^="${workspace}/overview"]`))).toHaveCount(
      0,
    );
    await expect(drawer.getByRole("link", { name: "Analytics", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expectReflow(page);
    await page.setViewportSize({ width: 320, height: 760 });
    await expectReflow(page);
  } finally {
    await fixture.cleanup();
  }
});

test("Data health keeps projection actions scoped through stale, paused, and archived states", async ({
  baseURL,
  browser,
  page,
}) => {
  test.skip(process.env.WALLIE_FACTORY_OUTCOMES_E2E !== "1", "Requires local Supabase.");
  test.setTimeout(120_000);
  const fixture = await seedFactoryAnalytics(baseURL);
  const delegated = await browser.newContext({ baseURL: fixture.app });
  const analytics = `/w/${fixture.slug}/analytics?${new URLSearchParams({
    factory: fixture.factoryId,
    from: fixture.from,
    to: fixture.to,
    compare: "previous",
    dimension: "source",
    environment: "production",
  })}`;
  const health = page.getByRole("region", { name: "Data health", exact: true });
  const outcomes = page.getByRole("region", { name: "Outcomes", exact: true });
  const speed = page.getByRole("region", { name: "Where the time goes" });

  try {
    await signInViaMagicLink(page, analytics, { baseURL: fixture.app, email: fixture.ownerEmail });
    await fixture.observePendingRequest();
    await page.reload();
    await expect(
      page.getByRole("link", {
        name: /^Flow and delivery updating; showing data as of .+ UTC\. See Data health$/u,
      }),
    ).toBeVisible();
    await expect(outcomes.getByText("Stale").first()).toBeVisible();
    await expect(health.getByText("Updating", { exact: true })).toBeVisible();
    await expect(speed).toContainText("Updating: these times are from the last completed update.");
    const pause = health.getByRole("button", { name: "Pause data updates" });
    await expect(pause).toBeVisible();
    await pause.press("Enter");
    const dialog = page.getByRole("alertdialog", { name: "Pause data updates?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(pause).toBeFocused();
    await expect(health.getByText("Updating", { exact: true })).toBeVisible();

    await confirmProjection(page, "Pause data updates");
    await expect(health.getByText("Paused", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: /^Flow and delivery processing paused; showing data as of .+ UTC\. See Data health$/u,
      }),
    ).toBeVisible();
    await expect(speed).toContainText("Paused: these times are from the last completed update.");
    await confirmProjection(page, "Rebuild data");
    await expect(health).toContainText("The queued rebuild starts after processing resumes.");
    await expect(page.getByRole("region", { name: "What it costs" })).toContainText("$12.50");
    await confirmProjection(page, "Resume data updates");
    await expect(health.getByText("Paused", { exact: true })).toHaveCount(0);
    await fixture.drainProjections();
    await page.reload();
    await expect(health).toContainText(/Last rebuild\s*\d{1,2} \w{3}, \d{2}:\d{2} UTC/);
    await expect(
      page.getByRole("link", { name: /^Updated .+ UTC\. See Data health$/u }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Time from session start" })).toContainText("4h");

    await fixture.markProjectionFailed();
    await page.reload();
    await expect(health.getByText("Failed", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: /^Flow and delivery update failed; showing data as of .+ UTC\. See Data health$/u,
      }),
    ).toBeVisible();

    await fixture.grantViewerManager();
    const manager = await delegated.newPage();
    await signInViaMagicLink(manager, analytics, {
      baseURL: fixture.app,
      email: fixture.viewerEmail,
    });
    const managerHealth = manager.getByRole("region", { name: "Data health", exact: true });
    await expect(managerHealth.getByRole("button", { name: "Pause data updates" })).toBeVisible();
    await confirmProjection(manager, "Pause data updates");
    await expect(managerHealth.getByText("Paused", { exact: true })).toBeVisible();
    await confirmProjection(manager, "Resume data updates");
    await expect(managerHealth.getByText("Paused", { exact: true })).toHaveCount(0);

    await confirmProjection(manager, "Pause data updates");
    await expect(managerHealth.getByText("Paused", { exact: true })).toBeVisible();
    await fixture.archiveFactory();
    await page.reload();
    await expect(page).toHaveURL(analytics);
    await expect(page.getByRole("heading", { name: "Factory unavailable" })).toBeVisible();
    await expect(outcomes).toHaveCount(0);
    await expect(health).toHaveCount(0);
    const projection = `/api/workspaces/${fixture.workspaceId}/factories/${fixture.factoryId}/projection-control`;
    const requestedFactoryIds: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith("/rpc/get_factory_flow_projection_health"))
        requestedFactoryIds.push(request.postDataJSON().p_factory_id);
    });
    const workspace = `/w/${fixture.slug}`;
    await page.goto(`${workspace}/settings?category=workspace#factories`);
    const manage = page
      .getByRole("list", { name: "Factories" })
      .getByRole("button", { name: "Manage Product delivery", exact: true });
    await manage.click();
    const reporting = page.locator("summary").filter({ hasText: /^Reporting$/ });
    await expect(reporting).toBeVisible();
    expect(requestedFactoryIds).toEqual([]);
    await reporting.press("Enter");
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    expect(requestedFactoryIds).toEqual([fixture.factoryId]);
    for (const [label, action, paused] of [
      ["Rebuild data", "rebuild", true],
      ["Resume data updates", "resume", false],
      ["Pause data updates", "pause", true],
    ] as const) {
      await page.getByRole("button", { name: label, exact: true }).click();
      const prompt = page.getByRole("alertdialog", { name: `${label}?` });
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === projection);
      await prompt.getByRole("button", { name: label, exact: true }).click();
      const result = await response;
      expect(result.request().postDataJSON()).toEqual({ action });
      expect(result.ok()).toBe(true);
      await expect(result.json()).resolves.toMatchObject(
        action === "rebuild" ? { paused, rebuild: { state: "queued" } } : { paused },
      );
      if (action === "rebuild") {
        await expect(page.getByText(/Rebuild: Queued/)).toBeVisible();
        await expect(page.getByRole("button", { name: label, exact: true })).toHaveAttribute(
          "aria-disabled",
          "true",
        );
      }
    }
  } finally {
    await delegated.close();
    await fixture.cleanup();
  }
});
