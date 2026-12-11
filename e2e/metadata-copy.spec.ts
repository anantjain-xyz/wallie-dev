import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";

const runId = "aabc2336-e8ee-47d9-a502-579ce2a7b529";
const branch = "wallie/build-ef32c4b9-637c-4c51-b194-479e95c01091-attempt-1";
const sandbox = "e2b/i56plbdccneiebc713ycb";
const resource = "https://wallie.example/api/mcp/factories/build-and-review";

async function capture(page: Page, name: string) {
  if (!process.env.WALLIE_EVIDENCE_DIR) return;
  if (name !== "run-copy-focus") await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    animations: "disabled",
    fullPage: true,
    path: join(process.env.WALLIE_EVIDENCE_DIR, `${name}.png`),
    style: ".run-history-group { content-visibility: visible !important; }",
  });
}

async function expectClipboard(page: Page, value: string) {
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
}

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(0);
}

async function expectAccessible(page: Page, selector: string) {
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async (context) => {
    const { axe } = window as unknown as { axe: typeof import("axe-core") };
    const results = await axe.run(context);
    return results.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => node.target),
    }));
  }, selector);
  expect(violations).toEqual([]);
}

async function openRunDetails(page: Page, scenario = "success") {
  const card = page.locator(`[data-failure-scenario="${scenario}"]`);
  await card.getByRole("button", { name: /Build run/ }).click();
  await card.getByText("Run details", { exact: true }).click();
  return card.locator("details").filter({ has: page.getByText("Run details", { exact: true }) });
}

test.use({ permissions: ["clipboard-read", "clipboard-write"] });
test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));

for (const width of [1280, 375]) {
  for (const theme of ["light", "dark"] as const) {
    test(`compact run details at ${width}px in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/dev/run-failures");
      const details = await openRunDetails(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const lists = details.locator("dl.ui-metadata-list-compact");
      await expect(lists).toHaveCount(2);
      const height = await lists.evaluateAll((elements) =>
        elements.reduce((total, list) => total + list.getBoundingClientRect().height, 0),
      );
      expect(height).toBeLessThan(width === 375 ? 320 : 130);
      await expect(details.getByRole("button", { name: "Copy run ID", exact: true })).toHaveCount(
        0,
      );
      await expectNoOverflow(page);
      await capture(page, `run-${width}-${theme}`);

      const button = details.getByRole("button", { name: `Copy run ID: ${runId}` });
      if (width === 1280) {
        await button.hover();
        await expect(page.getByRole("tooltip")).toContainText(runId);
      }
      await details.getByText("Run details", { exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expect(page.getByRole("tooltip")).toContainText(runId);
      await expect(page.getByRole("tooltip")).toContainText("Click to copy");
      if (width === 1280 && theme === "dark") await capture(page, "run-copy-focus");
      const box = await details.boundingBox();
      expect(await button.boundingBox()).toMatchObject({ height: width === 375 ? 44 : 24 });
      await page.keyboard.press("Enter");
      await expect(details.getByRole("status").filter({ hasText: "Run ID copied." })).toHaveCount(
        1,
      );
      await expectClipboard(page, runId);
      await expect(button.locator("svg")).toHaveClass(/text-success/);
      expect(await details.boundingBox()).toEqual(box);
      if (width === 1280 && theme === "dark") await capture(page, "run-copied");
      await expect(button.locator("svg")).not.toHaveClass(/text-success/, { timeout: 3500 });

      for (const [name, value] of [
        [/^Copy branch:/, branch],
        [/^Copy sandbox:/, sandbox],
      ] as const) {
        const target = details.getByRole("button", { name });
        await target.focus();
        await expect(page.getByRole("tooltip")).toContainText(value);
        await page.keyboard.press("Space");
        await expectClipboard(page, value);
      }
      if (theme === "light") await expectAccessible(page, "#main-content");
    });
  }
}

test("copy failure leaves the unshortened value available for manual keyboard copy", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: () =>
          Promise.reject(new DOMException("Clipboard unavailable", "NotAllowedError")),
      },
    });
  });
  await page.goto("/dev/run-failures");
  const empty = await openRunDetails(page, "legacy");
  await expect(empty.getByRole("button", { name: /^Copy (branch|sandbox):/ })).toHaveCount(0);
  await capture(page, "run-details-empty");
  const details = await openRunDetails(page);
  await details.getByRole("button", { name: /^Copy branch:/ }).click();
  await expect(
    details.getByText("Couldn’t copy branch. Select and copy it manually below."),
  ).toBeVisible();
  const manual = details.getByRole("textbox", { name: "Branch for manual copy" });
  await page.keyboard.press("Tab");
  await expect(manual).toBeFocused();
  await expect(manual).toHaveValue(branch);
  expect(
    await manual.evaluate(
      (input: HTMLInputElement) => (input.selectionEnd ?? 0) - (input.selectionStart ?? 0),
    ),
  ).toBe(branch.length);
  await expectNoOverflow(page);
  await capture(page, "run-copy-error");
});

test("structured metadata compresses long identifiers and labels in both themes", async ({
  page,
}) => {
  await page.goto("/dev/ui-primitives");
  const section = page.getByRole("region", { name: "Metadata and copyable values" });
  for (const [width, theme] of [
    [1280, "Light"],
    [375, "Dark"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: theme, exact: true }).click();
    const table = section.locator("dl").first();
    await expect(table).toHaveCSS("display", "grid");
    await expect(table).not.toHaveClass(/ui-metadata-list-compact/);
    const button = table.getByRole("button", { name: `Copy principal ID: ${runId}` });
    await button.click();
    await expectClipboard(page, runId);
    await expectNoOverflow(page);
    await expectAccessible(page, "section[aria-labelledby='metadata-heading']");
    await capture(page, `metadata-table-${width}`);
  }
});

test("governance principal details copy the displayed ID in place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/dev/ui-primitives?view=governance");
  const sheet = page.getByRole("region", { name: "Principal details" });
  const button = sheet.getByRole("button", { name: `Copy principal ID: ${runId}` });
  await expect(button).toHaveText(runId);
  await button.click();
  await expect(sheet.getByText("Principal ID copied.")).toBeAttached();
  await expectClipboard(page, runId);
  await expectNoOverflow(page);
  await expectAccessible(page, "#main-content");
  await capture(page, "governance-principal");
});

for (const width of [1280, 375]) {
  test(`run inspector metadata fits the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 375 ? "dark" : "light" });
    await page.goto("/dev/run-failures?view=inspector");
    const profile = page.locator("#execution-profile");
    await expect(profile.locator("dl.ui-metadata-list")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Routing decision" })).toBeVisible();
    const context = page.locator("#frozen-inputs");
    await context.getByText("Required inputs and conversation", { exact: true }).click();
    await expect(
      context.getByRole("button", { name: /^Copy stage-prompt SHA-256:/ }),
    ).toBeVisible();
    const revision = page.getByRole("button", { name: /^Copy revision ID:/ });
    await revision.click();
    await expect(page.getByText("Revision ID copied.")).toBeAttached();
    await expectClipboard(page, "00000000-0000-4000-8000-000000000004");
    await expectNoOverflow(page);
    await capture(page, `run-inspector-${width}`);
  });
}

test("OAuth technical details copy the displayed resource without submitting consent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto("/dev/copy-states?state=oauth-technical");
  const button = page.getByRole("button", { name: `Copy resource URL: ${resource}` });
  await expect(button).toHaveText(resource);
  await expect(button).toHaveAttribute("data-state", "closed");
  await button.press("Enter");
  await expect(page.getByText("Resource URL copied.")).toBeAttached();
  await expectClipboard(page, resource);
  await expect(page).toHaveURL(/state=oauth-technical$/);
  await expectNoOverflow(page);
  await expectAccessible(page, "#main-content");
  await capture(page, "oauth-technical");
});
