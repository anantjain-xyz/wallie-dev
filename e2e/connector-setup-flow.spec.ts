import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

const factoryId = "22222222-2222-4222-8222-222222222222";
const installationId = "66666666-6666-4666-8666-666666666601";
const resourceId = "66666666-6666-4666-8666-666666666602";
const projectId = "66666666-6666-4666-8666-666666666603";
const tenant = { id: "optimism-org", label: "Optimism" };

async function capture(page: Page, name: string) {
  if (!process.env.WALLIE_EVIDENCE_DIR) return;
  // Fixed skip link and dev-only chrome would otherwise land mid-page in full-page captures.
  await page.screenshot({
    style: "nextjs-portal, .ui-skip-link { display: none !important; }",
    animations: "disabled",
    fullPage: true,
    path: join(process.env.WALLIE_EVIDENCE_DIR, `${name}.png`),
  });
}

async function mockConnectors(page: Page) {
  const inventory = {
    canConfigure: true,
    installations: [] as object[],
    resources: [] as object[],
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (!path.includes(`/factories/${factoryId}/connectors`)) {
      return route.fulfill({ status: 404, json: {} });
    }
    if (path.endsWith("/connectors/catalog")) {
      return route.fulfill({
        json: {
          provider: "linear",
          kind: url.searchParams.get("kind"),
          tenant,
          resources: [
            { id: "66666666-6666-4666-8666-666666666604", label: "Platform" },
            { id: projectId, label: "Checkout redesign" },
          ],
          nextCursor: null,
        },
      });
    }
    if (path.endsWith("/connectors/setup")) {
      const command = request.postDataJSON() as { action: string; resource?: { id: string } };
      if (command.action === "connect") {
        inventory.installations = [
          {
            id: installationId,
            provider: "linear",
            status: "connected",
            generation: 1,
            externalTenantId: tenant.id,
            externalInstallationId: tenant.id,
          },
        ];
        return route.fulfill({ json: { installationId, generation: 1 } });
      }
      if (command.action === "map") {
        inventory.resources = [
          {
            id: resourceId,
            installationId,
            provider: "linear",
            kind: url.searchParams.get("kind") ?? "team",
            externalId: command.resource?.id,
            label: "Platform",
            mappingRevision: 1,
            enabled: true,
            connectionStatus: "connected",
            githubRequests: [],
          },
        ];
        return route.fulfill({ json: { resourceId, mappingRevision: 1 } });
      }
      return route.fulfill({ status: 400, json: {} });
    }
    if (path.endsWith("/deliveries")) {
      return route.fulfill({ json: { deliveries: [], nextCursor: null, linearDiscovery: null } });
    }
    if (path.endsWith("/connectors")) return route.fulfill({ json: inventory });
    return route.fulfill({ status: 404, json: {} });
  });
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
]) {
  test(`Linear connector setup explains each step (${viewport.name})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockConnectors(page);
    await page.goto(`/dev/settings?category=integrations&state=loaded&factory=${factoryId}`);

    const section = page.locator("#connector-resources");
    const provider = section.getByRole("combobox", { name: "Provider", exact: true });
    await expect(provider).toBeEnabled();
    await provider.click();
    await page.getByRole("option", { name: "Linear", exact: true }).click();
    await expect(
      section.getByText(
        "Map a Linear team or project to start sessions in Product factory from its issues and post updates back.",
      ),
    ).toBeVisible();
    await expect(section.getByText(/Save a key in/)).toBeVisible();
    await expect(section.getByText(/which issue statuses start sessions/)).toBeVisible();
    await expect(section.getByRole("combobox", { name: "Resource type" })).toHaveCount(0);
    const check = section.getByRole("button", { name: "Check Linear access" });
    await expect(check).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    const suffix = viewport.name === "desktop" ? "" : "-mobile";
    await capture(page, `linear-not-connected${suffix}`);

    await check.click();
    const pill = section.getByText("Access confirmed for Optimism");
    await expect(pill).toBeVisible();
    await expect(
      section.getByText(
        "Connecting adds Optimism to this workspace. Every factory can then map its teams and projects.",
      ),
    ).toBeVisible();
    const connect = section.getByRole("button", { name: "Connect Linear" });
    const pillBox = await pill.boundingBox();
    const connectBox = await connect.boundingBox();
    expect(pillBox && connectBox && connectBox.y - (pillBox.y + pillBox.height)).toBeGreaterThan(4);
    await capture(page, `linear-access-confirmed${suffix}`);
    if (process.env.WALLIE_EVIDENCE_DIR && viewport.name === "desktop") {
      await section.screenshot({
        animations: "disabled",
        path: join(process.env.WALLIE_EVIDENCE_DIR, "linear-access-confirmed-section.png"),
        style: "nextjs-portal { display: none !important; }",
      });
    }

    await connect.click();
    await expect(section.getByText("Connector connected.")).toBeVisible();
    await expect(section.getByRole("combobox", { name: "Resource type" })).toBeVisible();
    await expect(
      section.getByText("Choose a team or project to map to Product factory."),
    ).toBeVisible();
    const choice = section.getByRole("combobox", { name: "Resource to map" });
    await expect(choice).toBeVisible();
    await choice.click();
    await page.getByRole("option", { name: "Platform", exact: true }).click();
    await capture(page, `linear-connected-choices${suffix}`);

    await section.getByRole("button", { name: "Map to factory" }).click();
    await expect(section.getByRole("combobox", { name: "Mapped Linear resource" })).toHaveText(
      "Platform",
    );
    await expect(section.getByText("Linear routing and outcomes")).toBeVisible();
    await capture(page, `linear-mapped${suffix}`);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
