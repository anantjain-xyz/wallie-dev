import { expect, test } from "@playwright/test";

import type { FactorySettingsSnapshot } from "../src/lib/factory-definitions/settings-contracts";

const defaultFactoryId = "22222222-2222-4222-8222-222222222222";
const selectedFactoryId = "33333333-3333-4333-8333-333333333333";
const draftId = "55555555-5555-4555-8555-555555555555";
const pipelineId = "66666666-6666-4666-8666-666666666666";
const snapshot = {
  activationNumber: 1,
  draft: { id: draftId, digest: "a".repeat(64) },
  published: { id: "77777777-7777-4777-8777-777777777777", digest: "b".repeat(64) },
  publishedStages: [],
  repositoryId: "88888888-8888-4888-8888-888888888888",
  pipeline: {
    id: pipelineId,
    isDefault: true,
    name: "Product pipeline",
    operatingRulesMd: "",
    stages: [],
    archivedStages: [],
  },
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
    maxTurns: 5,
  },
  sandboxProvider: "vercel",
  executionPolicy: null,
  deliveryPolicy: null,
} satisfies FactorySettingsSnapshot;

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") return route.abort();
    if (path.endsWith("/factory-definition/settings")) return route.fulfill({ json: { snapshot } });
    if (path.endsWith("/connectors"))
      return route.fulfill({ json: { installations: [], resources: [], canConfigure: true } });
    return route.fulfill({ status: 404, json: {} });
  });
});

test("legacy URLs keep their scope and mobile jump links focus the destination", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `/dev/settings?category=workspace&factory=${selectedFactoryId}&github=failed#coding-agent`,
  );

  await expect(page).toHaveURL(
    (url) =>
      url.hash === "#runtime" &&
      url.searchParams.get("category") === "integrations" &&
      url.searchParams.get("factory") === selectedFactoryId &&
      url.searchParams.get("github") === "failed",
  );
  await expect(page.getByRole("heading", { name: "Agent runtime" })).toBeFocused();
  await expect(page.locator("#github").getByRole("alert")).toContainText(
    "Couldn’t finish connecting GitHub. Try installing the app again.",
  );

  const rail = page.getByRole("navigation", { name: "Settings categories" });
  const parent = rail.getByRole("link", { name: "Integrations", exact: true });
  const category = parent.locator("..");
  const jump = category.getByRole("button", { name: "Jump to a section" });
  const link = category.getByRole("link", { name: "Factory connectors" });
  await expect(parent).toHaveAttribute("aria-current", "page");
  await expect(link).toBeHidden();
  await rail.getByRole("button", { name: "Settings category: Integrations" }).click();
  await parent.focus();
  await page.keyboard.press("Tab");
  await expect(jump).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(jump).toHaveAttribute("aria-expanded", "true");
  await link.press("Enter");
  await expect(page.getByRole("heading", { name: "Factory connectors" })).toBeFocused();
  await expect(page).toHaveURL(
    (url) =>
      url.hash === "#connector-resources" && url.searchParams.get("factory") === selectedFactoryId,
  );
  await expect(jump).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Factory", exact: true })).toBeFocused();
});

test("an unavailable section is not linked from the outline", async ({ page }) => {
  await page.goto("/dev/settings?state=error");
  await expect(
    page.getByRole("heading", { name: "Couldn’t load integration details." }),
  ).toBeVisible();
  const outline = page
    .getByRole("navigation", { name: "Settings categories" })
    .getByRole("link", { name: "Integrations", exact: true })
    .locator("..")
    .getByRole("list");
  await expect(outline.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "#github");
  await expect(outline.getByRole("link", { name: "Agent runtime" })).toHaveCount(0);

  await page.getByRole("link", { name: "Restore fixture setup data" }).click();
  await expect(outline.getByRole("link", { name: "Agent runtime" })).toHaveAttribute(
    "href",
    "#runtime",
  );
});

test("keeps the Usage & retention outline scoped by role without Rate limits", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const role of ["owner", "member"]) {
      await page.goto(`/dev/settings?category=advanced&role=${role}`);
      const navigation = page.getByRole("navigation", { name: "Settings categories" });
      const category = navigation.getByRole("link", { name: "Usage & retention", exact: true });
      await expect(category).toHaveAttribute("aria-current", "page");
      const outline = category.locator("..");
      if (width === 390) {
        await navigation
          .getByRole("button", { name: "Settings category: Usage & retention" })
          .click();
        await outline.getByRole("button", { name: "Jump to a section" }).click();
      }

      const sections =
        role === "owner" ? ["Usage", "Retention and exports", "Maintenance"] : ["Usage"];
      await expect(outline.getByRole("list").getByRole("link")).toHaveText(sections);
      for (const name of sections) {
        // Phones show each section as a collapsed summary row; wider screens show its heading.
        await expect(
          width === 390
            ? page.locator("#settings-sections summary").filter({ hasText: name })
            : page.getByRole("heading", { name, exact: true }),
        ).toBeVisible();
      }
      await expect(page.locator("#rate-limits")).toHaveCount(0);
      if (role === "member") {
        await expect(page.locator("#run-history, #maintenance")).toHaveCount(0);
      }
    }
  }
});

test("both the canonical secrets destination and legacy alias focus Workspace secrets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const target of ["#workspace-secrets", "?category=workspace#secrets"]) {
    await page.goto(`/dev/settings${target}`);
    await expect(page).toHaveURL((url) => url.hash === "#workspace-secrets");
    await expect(
      page.getByRole("heading", { name: "Workspace secrets", exact: true }),
    ).toBeFocused();
  }
});

test("changing connector selection never retargets or drops the default factory edit", async ({
  page,
}) => {
  await page.goto(`/dev/settings?factory=${selectedFactoryId}#connector-resources`);
  const connectors = page.locator("#connector-resources");
  const factory = page.locator("#factory-configuration");
  const picker = connectors.getByRole("combobox", { name: "Factory", exact: true });
  await expect(picker).toHaveText("Support factory");
  await expect(factory).toContainText("Product factory is the workspace default.");
  await expect(factory.getByRole("button", { name: "Publish draft" })).toHaveCount(0);
  const review = factory.getByRole("link", { name: "Review and test saved draft" });
  await expect(review).toHaveAttribute(
    "href",
    `/w/northwind/settings/factory-definition?factory=${defaultFactoryId}&draft=${draftId}&reviewActivation=1#candidate-tests`,
  );

  const model = page.locator("#runtime").getByRole("textbox", { name: "Model" });
  await model.fill("gpt-unsaved");
  await expect(factory).toContainText("Save or discard your unsaved edits before opening Factory.");
  await expect(page.locator("#provider-access")).toHaveCount(0);
  const providerAccess = page
    .locator("#runtime")
    .getByRole("link", { name: "Manage my provider access" });
  await expect(providerAccess).toHaveAttribute(
    "href",
    "/w/northwind/settings?category=personal&provider=codex#provider-access",
  );
  await providerAccess.click();
  await expect(
    page.getByText("Save or discard your unsaved changes before opening Personal."),
  ).toBeVisible();

  await picker.click();
  await page.getByRole("option", { name: "Product factory", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("factory") === defaultFactoryId);
  await expect(picker).toHaveText("Product factory");
  await expect(model).toHaveValue("gpt-unsaved");
  await expect(review).toHaveCount(0);
  await model.fill(snapshot.agent.model);
  await expect(review).toHaveAttribute(
    "href",
    `/w/northwind/settings/factory-definition?factory=${defaultFactoryId}&draft=${draftId}&reviewActivation=1#candidate-tests`,
  );
});

test("every Personal entry preserves another runtime section's unsaved edits", async ({ page }) => {
  await page.goto("/dev/settings?category=integrations&state=provider-blocked");
  const runtime = page.locator("#runtime");
  const attempts = runtime.getByRole("spinbutton", { name: /Maximum repair attempts/u });
  await expect(attempts).toBeEditable();
  const initial = await attempts.inputValue();
  await attempts.fill(initial === "7" ? "8" : "7");
  const expected = await attempts.inputValue();
  await page.evaluate(() => {
    window.location.hash = "profile";
  });
  await expect(
    page
      .getByRole("navigation", { name: "Settings categories" })
      .getByText("Save or discard your unsaved changes before opening Personal."),
  ).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/dev/settings" && !url.hash);
  await expect(attempts).toHaveValue(expected);
  for (const [region, name] of [
    [runtime, "Manage my provider access"],
    [page.locator("#verify"), "Manage my provider access"],
    [page.getByRole("navigation", { name: "Settings categories" }), "Personal"],
  ] as const) {
    await region.getByRole("link", { name, exact: true }).click();
    await expect(
      region.getByText("Save or discard your unsaved changes before opening Personal."),
    ).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/dev/settings");
    await expect(attempts).toHaveValue(expected);
  }
  await attempts.fill(initial);
  await expect(
    page.getByText("Save or discard your unsaved changes before opening Personal."),
  ).toHaveCount(0);
});

test("delivery blockers stay visible when technical details are closed", async ({ page }) => {
  const resourceId = "99999999-9999-4999-8999-999999999999";
  await page.route(`**/factories/${selectedFactoryId}/connectors`, (route) =>
    route.fulfill({
      json: {
        canConfigure: false,
        installations: [],
        resources: [
          {
            id: resourceId,
            installationId: defaultFactoryId,
            provider: "github",
            kind: "repository",
            externalId: "1001",
            label: "northwind/web",
            mappingRevision: 1,
            enabled: true,
            connectionStatus: "credential_unavailable",
            githubRequests: [],
          },
        ],
      },
    }),
  );
  await page.route(
    (url) =>
      url.pathname.endsWith(`/connectors/${resourceId}/deliveries`) &&
      url.searchParams.get("lane") === "all",
    (route) =>
      route.fulfill({
        json: {
          deliveries: [
            {
              id: pipelineId,
              kind: "outbound",
              status: "blocked",
              reason: "credential_unavailable",
              recordedAt: "2026-05-16T18:00:00.000Z",
              nextAttemptAt: null,
              deadlineAt: null,
              attempts: 1,
              observationAttempts: 0,
              uncertain: false,
              canRetry: false,
              sessionId: null,
              sessionNumber: null,
              operation: "reply",
              sourceReference: null,
            },
          ],
          nextCursor: null,
          linearDiscovery: null,
        },
      }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dev/settings?factory=${selectedFactoryId}#connector-resources`);

  const delivery = page.getByRole("region", { name: "Delivery history" });
  await expect(delivery.getByText("Provider access is unavailable.")).toBeVisible();
  await expect(delivery.getByText("Attempts 1")).toBeHidden();
  await delivery.locator("summary").press("Enter");
  await expect(delivery.getByText("Attempts 1")).toBeVisible();
});

test("the 320px settings fixture separates workspace and personal actions", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  for (const role of ["owner", "admin", "member"] as const) {
    await page.goto(`/dev/settings?category=workspace&role=${role}#members`);
    const team = page.locator("#members");
    await expect(team.getByRole("heading", { name: "Members", exact: true })).toBeFocused();
    const invite = team.getByRole("button", { name: "Invite member" });
    if (role === "member") await expect(invite).toHaveCount(0);
    else {
      await expect(invite).toBeVisible();
      await expect(team).toContainText("jordan@example.test");
      await invite.press("Enter");
      await expect(page.getByRole("dialog", { name: "Invite member" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(invite).toBeFocused();
    }
    await expect(team.getByRole("button", { name: "Edit profile" })).toHaveCount(0);
    await expect(page.locator("#profile")).toHaveCount(0);
    await expect(page.locator("#connected-clients")).toHaveCount(0);
    await expect(
      page.locator("#danger-zone").getByRole("button", {
        name: role === "owner" ? "Delete workspace" : "Leave workspace",
        exact: true,
      }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );

    await page.goto(`/dev/settings?category=workspace&role=${role}#profile`);
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("category") === "personal" && url.hash === "#profile",
    );
    await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit profile" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Provider access", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "App connections" })).toBeVisible();
    await expect(page.locator("#members")).toHaveCount(0);
    await expect(page.locator("#danger-zone")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
  }
});
