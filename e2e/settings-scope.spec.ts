import { expect, test, type Page } from "@playwright/test";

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
    stallTimeoutMs: 900_000,
    maxRetries: 3,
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

/**
 * Settings forwards old links to the real Workspace and Factory pages, which the fixture
 * cannot render. Stand in for them so the forwarded URL can be read.
 */
async function stubWorkspaceRoutes(page: Page) {
  await page.route("**/w/northwind/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Forwarded</h1>" }),
  );
}

test("old Settings links leave Settings for their section's new home", async ({ page }) => {
  await stubWorkspaceRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [hash, expected] of [
    // The default factory's editors wait in Workspace → Integrations.
    ["#coding-agent", "/w/northwind/workspace/integrations#runtime"],
    ["#secrets", "/w/northwind/workspace/integrations#workspace-secrets"],
    ["#members", "/w/northwind/workspace/members#members"],
  ] as const) {
    await page.goto(`/dev/settings?category=personal${hash}`);
    await expect(page).toHaveURL((url) => `${url.pathname}${url.hash}` === expected);
  }
  // A personal section stays on Settings.
  await page.goto("/dev/settings?category=personal#profile");
  await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeFocused();
  await expect(page).toHaveURL((url) => url.pathname === "/dev/settings");
});

test("Workspace links keep their factory and GitHub scope and focus the destination", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `/dev/settings?page=integrations&factory=${selectedFactoryId}&github=failed&reason=not_org_admin#runtime`,
  );
  await expect(page.getByRole("heading", { name: "Agent runtime" })).toBeFocused();
  await expect(page.locator("#github").getByRole("alert")).toContainText(
    "Only an owner of this GitHub organization can connect its installation.",
  );
  // Workspace pages have no outline rail; a section link lands on its heading.
  await page.evaluate(() => {
    window.location.hash = "verify";
  });
  await expect(page.getByRole("heading", { name: "Verify setup" })).toBeFocused();
  await expect(page).toHaveURL(
    (url) => url.hash === "#verify" && url.searchParams.get("factory") === selectedFactoryId,
  );
  // Factory connectors moved to Factory → Connectors.
  await expect(page.locator("#connector-resources")).toHaveCount(0);
});

test("the Settings outline links only sections that render", async ({ page }) => {
  await page.goto("/dev/settings?category=personal");
  const outline = page.getByRole("navigation", { name: "Settings sections" }).getByRole("list");
  await expect(outline.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "#profile");
  // The fixture has no Slack app, so the page omits Slack account and the outline drops it.
  await expect(page.locator("#slack-account")).toHaveCount(0);
  await expect(outline.getByRole("link", { name: "Slack account" })).toHaveCount(0);
  // Settings never lists workspace sections.
  await expect(outline.getByRole("link")).toHaveText([
    "Profile",
    "Provider access",
    "My connected apps",
    "Leave workspace",
  ]);
});

test("an unavailable Integrations section recovers without a reload", async ({ page }) => {
  await page.goto("/dev/settings?page=integrations&state=error");
  await expect(
    page.getByRole("heading", { name: "Couldn’t load integration details." }),
  ).toBeVisible();
  await expect(page.locator("#github")).toHaveCount(1);
  await expect(page.locator("#runtime")).toHaveCount(0);

  await page.getByRole("link", { name: "Restore fixture setup data" }).click();
  await expect(page.getByRole("heading", { name: "Agent runtime", exact: true })).toBeVisible();
});

test("keeps Usage & retention scoped by role without Rate limits", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const role of ["owner", "member"]) {
      await page.goto(`/dev/settings?page=usage&role=${role}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Usage & retention");
      // Bot spending loads after the page (a lazy section), so wait for its heading too.
      const sections =
        role === "owner"
          ? ["Usage", "Bot spending", "Run exports", "Maintenance"]
          : ["Usage", "Bot spending"];
      await expect(page.locator("#workspace-sections h2[data-settings-heading]")).toHaveText(
        sections,
      );
      for (const name of sections) {
        // Phones show each section as a collapsed summary row; wider screens show its heading.
        await expect(
          width === 390
            ? page.locator("#workspace-sections summary").filter({ hasText: name })
            : page.getByRole("heading", { name, exact: true }),
        ).toBeVisible();
      }
      await expect(page.locator("#rate-limits, #run-history")).toHaveCount(0);
      if (role === "member") {
        await expect(page.locator("#run-exports, #maintenance")).toHaveCount(0);
      }
    }
  }
});

test("a factory query never retargets or drops the default factory edit", async ({ page }) => {
  await page.goto(`/dev/settings?page=integrations&factory=${selectedFactoryId}`);
  const factory = page.locator("#factory-configuration");
  await expect(page.locator("#connector-resources")).toHaveCount(0);
  await expect(factory).toContainText("Product factory is the workspace default.");
  await expect(factory.getByRole("button", { name: "Publish draft" })).toHaveCount(0);
  const review = factory.getByRole("link", { name: "Review and test saved draft" });
  await expect(review).toHaveAttribute(
    "href",
    `/w/northwind/definition?factory=${defaultFactoryId}&draft=${draftId}&reviewActivation=1#candidate-tests`,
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
    "/w/northwind/settings?provider=codex#provider-access",
  );
  await providerAccess.click();
  const dialog = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(model).toHaveValue("gpt-unsaved");
  await expect(review).toHaveCount(0);
  await model.fill(snapshot.agent.model);
  await expect(review).toHaveAttribute(
    "href",
    `/w/northwind/definition?factory=${defaultFactoryId}&draft=${draftId}&reviewActivation=1#candidate-tests`,
  );
});

test("every way off a Workspace page preserves unsaved runtime edits", async ({ page }) => {
  await stubWorkspaceRoutes(page);
  await page.goto("/dev/settings?page=integrations&state=provider-blocked");
  const runtime = page.locator("#runtime");
  const attempts = runtime.getByRole("spinbutton", { name: /Maximum repair attempts/u });
  await expect(attempts).toBeEditable();
  const initial = await attempts.inputValue();
  await attempts.fill(initial === "7" ? "8" : "7");
  const expected = await attempts.inputValue();
  const dialog = page.getByRole("alertdialog", { name: "Leave without saving?" });

  // A section link on the same page is not a way off it.
  await page.evaluate(() => {
    window.location.hash = "verify";
  });
  await expect(page.getByRole("heading", { name: "Verify setup" })).toBeFocused();
  await expect(dialog).toHaveCount(0);

  for (const [region, name] of [
    [runtime, "Manage my provider access"],
    [page.locator("#verify"), "Settings → Provider access"],
  ] as const) {
    await region.getByRole("link", { name, exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/dev/settings");
    await expect(attempts).toHaveValue(expected);
  }

  // Reload or close asks the browser to confirm.
  const unload = page.waitForEvent("dialog");
  void page.evaluate(() => window.location.reload());
  const prompt = await unload;
  expect(prompt.type()).toBe("beforeunload");
  await prompt.dismiss();
  await expect(attempts).toHaveValue(expected);

  // Discarding leaves for the link's page.
  await runtime.getByRole("link", { name: "Manage my provider access" }).click();
  await dialog.getByRole("button", { name: "Discard and leave" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/w/northwind/settings");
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
  await page.goto(`/dev/connectors?factory=${selectedFactoryId}`);

  const delivery = page.getByRole("region", { name: "Delivery history" });
  await expect(delivery.getByText("Provider access is unavailable.")).toBeVisible();
  await expect(delivery.getByText("Attempts 1")).toBeHidden();
  await delivery.locator("summary").press("Enter");
  await expect(delivery.getByText("Attempts 1")).toBeVisible();
});

test("the 320px fixture separates workspace and personal actions", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  for (const role of ["owner", "admin", "member"] as const) {
    await page.goto(`/dev/settings?page=members&role=${role}#members`);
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
    await expect(page.locator("#profile, #connected-clients")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );

    // The owner deletes the workspace here; everyone else leaves it from Settings.
    await page.goto(`/dev/settings?page=general&role=${role}#danger-zone`);
    const dangerZone = page.locator("#danger-zone");
    if (role === "owner") {
      await expect(
        dangerZone.getByRole("button", { name: "Delete workspace", exact: true }),
      ).toBeVisible();
    } else {
      await expect(dangerZone.getByRole("button")).toHaveCount(0);
      await expect(
        dangerZone.getByRole("link", { name: "Settings → Leave workspace" }),
      ).toHaveAttribute("href", /\/settings#leave-workspace$/);
    }
    await expect(page.locator("#profile")).toHaveCount(0);

    await page.goto(`/dev/settings?category=personal&role=${role}#profile`);
    await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit profile" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Provider access", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "My connected apps" })).toBeVisible();
    const leave = page.locator("#leave-workspace");
    await expect(leave.getByRole("heading", { name: "Leave workspace" })).toBeVisible();
    await expect(leave.getByRole("button", { name: "Leave workspace", exact: true })).toHaveCount(
      role === "owner" ? 0 : 1,
    );
    await expect(page.locator("#members, #danger-zone, #workspace-sections")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
  }
});
