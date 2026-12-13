import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";

const INTEGRATIONS = [
  "GitHub",
  "Repositories",
  "Linear",
  "Sandbox connections",
  "Run concurrency",
  "Workspace secrets",
  "Verify setup",
  "Default factory",
  "Delivery policy",
  "Agent runtime",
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

type FixturePage = "integrations" | "general" | "members" | "factories" | "usage" | "personal";

// The sections of each Workspace area page (`workspace-area-page.tsx`) and the Settings outline
// (`SETTINGS_SECTIONS` in `settings-nav.tsx`). Sections the fixture doesn't render are skipped.
const SECTIONS: Record<FixturePage, string[]> = {
  integrations: [
    "github",
    "repository",
    "linear",
    "sandbox",
    "run-concurrency",
    "workspace-secrets",
    "verify",
    "factory-configuration",
    "delivery-policy",
    "runtime",
  ],
  general: ["workspace", "danger-zone"],
  members: ["members"],
  factories: ["factories"],
  usage: ["usage", "run-exports", "maintenance"],
  personal: ["profile", "provider-access", "slack-account", "connected-clients", "leave-workspace"],
};

/** Where each fixture page renders its sections: the Workspace page body or the Settings column. */
function sectionsRoot(fixture: FixturePage) {
  return fixture === "personal" ? "#settings-sections" : "#workspace-sections";
}

function fixturePath(fixture: FixturePage, query = "") {
  return `/dev/settings?${fixture === "personal" ? "category=personal" : `page=${fixture}`}${query}`;
}

/** Reads the header of every section the page lists. */
async function sectionHeadings(page: Page, root: string, ids: string[]): Promise<SectionHeading[]> {
  return page.evaluate(
    ({ anchors, root }) => {
      const container = document.querySelector(`${root} > div`);
      return anchors.flatMap((id) => {
        const section = document.getElementById(id);
        if (!section || !section.closest(root)) return [];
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
    },
    { anchors: ids, root },
  );
}

async function headingOrderViolations(page: Page, root: string) {
  await page.addScriptTag({ content: axe.source });
  return page.evaluate(async (rootSelector) => {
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
    const root = document.querySelector(rootSelector)!;
    const result = await browserAxe.run(root, { runOnly: ["heading-order"] });
    return result.violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
  }, root);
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

  for (const fixture of Object.keys(SECTIONS) as FixturePage[]) {
    test(`renders every ${fixture} section with the same h2 header`, async ({ page }) => {
      const root = sectionsRoot(fixture);
      await page.goto(fixturePath(fixture));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator(`${root} [aria-busy='true']`)).toHaveCount(0);

      const headings = await sectionHeadings(page, root, SECTIONS[fixture]);
      expect(headings.length).toBeGreaterThan(0);
      if (fixture === "integrations") {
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
      expect(await headingOrderViolations(page, root)).toEqual([]);
    });
  }

  test("keeps Delivery policy and Execution policy in their sections and lands links on them", async ({
    page,
  }) => {
    await page.goto(fixturePath("integrations"));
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

    // The pipeline is edited in Runtime & Releases, and factory connectors (with the
    // automations link) on Factory → Connectors.
    await expect(page.locator("#pipeline, #connector-resources")).toHaveCount(0);

    // Workspace pages have no outline rail: links to a section land on its heading.
    for (const id of ["delivery-policy", "runtime"]) {
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, id);
      await expect(page.locator(`#${id} h2[data-settings-heading]`)).toBeFocused();
    }
  });

  // Each empty state is looked up inside the section that owns it: the same words can label
  // other controls, such as the disabled Repository picker in Verify setup.
  for (const [fixture, section, title] of [
    ["integrations", "repository", "No repositories available"],
    ["members", "members", "No pending invitations"],
    ["usage", "usage", "No runs have started yet"],
  ] as const) {
    test(`uses the centered empty state on ${fixture}`, async ({ page }) => {
      await page.goto(fixturePath(fixture, "&state=empty"));
      const titleNode = page
        .locator(`${sectionsRoot(fixture)} section#${section}`)
        .getByText(title, { exact: true });
      await expect(titleNode).toBeVisible();
      const box = titleNode.locator("xpath=..");
      await expect(box).toHaveCSS("text-align", "center");
      await expect(box.locator("svg").first()).toBeVisible();
    });
  }

  test("keeps the phone summary rows working", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 840 });
    await page.goto(fixturePath("integrations"));
    const summary = page.locator("#delivery-policy summary");
    const details = page.locator("#delivery-policy details");
    const requirements = page.locator("#delivery-policy h3", { hasText: "Delivery requirements" });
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
    { file: "integrations-desktop.png", path: fixturePath("integrations"), width: 1280 },
    {
      file: "integrations-empty.png",
      path: fixturePath("integrations", "&state=empty"),
      width: 1280,
    },
    { file: "members-empty.png", path: fixturePath("members", "&state=empty"), width: 1280 },
    { file: "usage-empty.png", path: fixturePath("usage", "&state=empty"), width: 1280 },
    { file: "settings-desktop.png", path: fixturePath("personal"), width: 1280 },
    { file: "integrations-mobile.png", path: fixturePath("integrations"), width: 390 },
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
      await expect(page.locator("main [aria-busy='true']")).toHaveCount(0);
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
