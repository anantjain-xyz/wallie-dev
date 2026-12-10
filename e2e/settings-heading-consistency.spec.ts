import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";

const INTEGRATIONS = [
  "GitHub",
  "Repositories",
  "Linear",
  "Sandbox connections",
  "Workspace secrets",
  "Factory connectors",
  "Default factory",
  "Pipeline",
  "Delivery policy",
  "Agent runtime",
  "Verify setup",
];

type SectionHeading = {
  borderBottom: string;
  directChild: boolean;
  fontSize: string;
  fontWeight: string;
  href: string;
  tag: string | null;
  text: string | null;
};

// Mirrors the outline rail in `settings-category-nav.tsx`. Sections the fixture doesn't render are skipped.
const OUTLINE: Record<"integrations" | "workspace" | "advanced" | "personal", string[]> = {
  integrations: [
    "github",
    "repository",
    "linear",
    "sandbox",
    "workspace-secrets",
    "connector-resources",
    "factory-configuration",
    "pipeline",
    "delivery-policy",
    "runtime",
    "verify",
  ],
  workspace: [
    "workspace",
    "factories",
    "members",
    "oauth-clients",
    "workspace-oauth-connections",
    "danger-zone",
  ],
  advanced: ["usage", "run-history", "maintenance"],
  personal: ["profile", "provider-access", "connected-clients"],
};

/** Reads the header of every outline section for the active category. */
async function outlineHeadings(page: Page, ids: string[]): Promise<SectionHeading[]> {
  return page.evaluate((anchors) => {
    const container = document.querySelector("#settings-sections > div");
    return anchors.flatMap((id) => {
      const section = document.getElementById(id);
      if (!section || !section.closest("#settings-sections")) return [];
      const header = section.querySelector<HTMLElement>(
        ":scope > header, :scope > details > header",
      );
      const heading = header?.querySelector<HTMLElement>("[data-settings-heading]") ?? null;
      const style = heading ? getComputedStyle(heading) : null;
      return [
        {
          borderBottom: header ? getComputedStyle(header).borderBottomWidth : "missing",
          directChild: section.parentElement === container,
          fontSize: style?.fontSize ?? "missing",
          fontWeight: style?.fontWeight ?? "missing",
          href: `#${id}`,
          tag: heading?.tagName.toLowerCase() ?? null,
          text: heading?.textContent?.trim() ?? null,
        },
      ];
    });
  }, ids);
}

async function headingOrderViolations(page: Page) {
  await page.addScriptTag({ content: axe.source });
  return page.evaluate(async () => {
    const browserAxe = (
      window as unknown as {
        axe: {
          run: (
            root: Element,
            options: { runOnly: string[] },
          ) => Promise<{ violations: Array<{ id: string; nodes: Array<{ html: string }> }> }>;
        };
      }
    ).axe;
    const root = document.querySelector("#settings-sections")!;
    const result = await browserAxe.run(root, { runOnly: ["heading-order"] });
    return result.violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
  });
}

test.describe("Settings heading consistency", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", (route) => route.abort());
    // A workspace without a published factory definition shows every policy form.
    await page.route("**/factory-definition/settings", (route) =>
      route.fulfill({ json: { snapshot: null } }),
    );
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  for (const category of ["integrations", "workspace", "advanced", "personal"] as const) {
    test(`renders every ${category} outline section with the same h2 header`, async ({ page }) => {
      await page.goto(`/dev/settings?category=${category}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("#settings-sections [aria-busy='true']")).toHaveCount(0);

      const headings = await outlineHeadings(page, OUTLINE[category]);
      expect(headings.length).toBeGreaterThan(1);
      if (category === "integrations") {
        expect(headings.map(({ text }) => text)).toEqual(INTEGRATIONS);
        await expect(page.getByRole("heading", { name: "Workspace connections" })).toHaveCount(0);
      }
      for (const heading of headings) {
        expect(heading, heading.href).toMatchObject({
          borderBottom: "0px",
          directChild: true,
          fontSize: "18px",
          fontWeight: "700",
          tag: "h2",
        });
      }
      expect(await headingOrderViolations(page)).toEqual([]);
    });
  }

  test("contains Pipeline, Delivery policy and the automations link in their sections", async ({
    page,
  }) => {
    await page.goto("/dev/settings?category=integrations");
    const pipeline = page.locator("#pipeline");
    await expect(pipeline.locator("header p")).toContainText("Edit, test and publish");
    await expect(pipeline.getByRole("link", { name: "Open Default pipeline" })).toBeVisible();

    const delivery = page.locator("#delivery-policy");
    for (const name of ["Delivery requirements", "Wait for checks before review"]) {
      const box = delivery.locator("section.ui-sheet", {
        has: page.getByRole("heading", { level: 3, name }),
      });
      await expect(box).toBeVisible();
      await expect(box).toHaveCSS("border-top-width", "1px");
      await expect(box).toHaveCSS("margin-top", "0px");
    }
    await expect(
      page.locator("#runtime section.ui-sheet", {
        has: page.getByRole("heading", { level: 3, name: "Execution policy" }),
      }),
    ).toBeVisible();

    await expect(
      page.locator("#connector-resources").getByRole("link", { name: /Manage automations for/ }),
    ).toBeVisible();

    const rail = page.getByRole("navigation", { name: "Settings categories" });
    for (const [name, id] of [
      ["Pipeline", "pipeline"],
      ["Delivery policy", "delivery-policy"],
    ] as const) {
      await rail.getByRole("link", { name, exact: true }).click();
      await expect(page.locator(`#${id} h2[data-settings-heading]`)).toBeFocused();
    }
  });

  for (const [category, title] of [
    ["integrations", "No repositories available"],
    ["workspace", "No pending invitations"],
    ["advanced", "No runs have started yet"],
  ] as const) {
    test(`uses the centered empty state on ${category}`, async ({ page }) => {
      await page.goto(`/dev/settings?category=${category}&state=empty`);
      const titleNode = page.getByText(title, { exact: true });
      await expect(titleNode).toBeVisible();
      const box = titleNode.locator("xpath=..");
      await expect(box).toHaveCSS("text-align", "center");
      await expect(box.locator("svg").first()).toBeVisible();
    });
  }

  test("keeps the phone summary rows working", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 840 });
    await page.goto("/dev/settings?category=integrations");
    const summary = page.locator("#delivery-policy summary");
    const details = page.locator("#delivery-policy details");
    const requirements = page
      .locator("#delivery-policy")
      .getByRole("heading", { name: "Delivery requirements" });
    // Wait for the factory settings to load so the section has finished hydrating.
    await expect(requirements).toBeAttached();
    await page.waitForLoadState("networkidle");
    await expect(summary).toBeVisible();
    await expect(details).not.toHaveAttribute("open");
    await expect(async () => {
      if ((await details.getAttribute("open")) === null) await summary.click();
      await expect(details).toHaveAttribute("open", "", { timeout: 1_000 });
    }).toPass();
    await expect(requirements).toBeVisible();
    await summary.click();
    await expect(details).not.toHaveAttribute("open");
  });
});

// Review screenshots for the PR. Runs only when Wallie provides an evidence directory.
test.describe("Settings visual proof", () => {
  const evidenceDir = process.env.WALLIE_EVIDENCE_DIR;
  test.skip(!evidenceDir, "WALLIE_EVIDENCE_DIR is not set");

  for (const shot of [
    { file: "integrations-desktop.png", path: "/dev/settings?category=integrations", width: 1280 },
    {
      file: "integrations-empty.png",
      path: "/dev/settings?category=integrations&state=empty",
      width: 1280,
    },
    {
      file: "workspace-empty.png",
      path: "/dev/settings?category=workspace&state=empty",
      width: 1280,
    },
    {
      file: "advanced-empty.png",
      path: "/dev/settings?category=advanced&state=empty",
      width: 1280,
    },
    { file: "integrations-mobile.png", path: "/dev/settings?category=integrations", width: 390 },
  ]) {
    test(`captures ${shot.file}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/**", (route) => route.abort());
      await page.route("**/factory-definition/settings", (route) =>
        route.fulfill({ json: { snapshot: null } }),
      );
      await page.setViewportSize({ width: shot.width, height: 900 });
      await page.goto(shot.path);
      await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
      await expect(page.locator("#settings-sections [aria-busy='true']")).toHaveCount(0);
      // Hide the Next.js dev tools badge so it doesn't cover the content.
      await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
      await page.waitForTimeout(500);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.screenshot({
        animations: "disabled",
        clip: { x: 0, y: 0, width: shot.width, height: Math.min(height, 8000) },
        fullPage: true,
        path: `${evidenceDir}/${shot.file}`,
      });
    });
  }
});
