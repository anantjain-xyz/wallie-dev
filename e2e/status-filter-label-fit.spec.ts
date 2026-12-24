import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

const rejectedLabel = "Changes requested or stopped";

async function capture(page: Page, name: string) {
  if (!process.env.WALLIE_EVIDENCE_DIR) return;
  await page.screenshot({
    animations: "disabled",
    fullPage: true,
    path: join(process.env.WALLIE_EVIDENCE_DIR, `${name}.png`),
  });
}

/** The visible label span of an option or trigger, measured for clipping. */
async function labelFit(label: Locator) {
  return label.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
}

async function openStatusFilter(page: Page) {
  const status = page.getByRole("combobox", { name: "Filter by status", exact: true });
  await status.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  const option = listbox.getByRole("option", { name: rejectedLabel, exact: true });
  await expect(option).toBeVisible();
  return { listbox, option, status };
}

async function expectOptionsFit(page: Page, listbox: Locator) {
  const labels = listbox.locator('[role="option"] > span:not([aria-hidden="true"])');
  expect(await labels.count()).toBeGreaterThanOrEqual(6);
  for (const fit of await labels.evaluateAll((elements) =>
    elements.map((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      text: element.textContent,
    })),
  )) {
    expect(fit.scrollWidth, `${fit.text} is clipped`).toBeLessThanOrEqual(fit.clientWidth);
  }
  const box = (await listbox.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  return box;
}

test("Board status filter shows the full rejection option on desktop", async ({ page }) => {
  // Choosing a status loads the filtered board. Unstubbed, the server answers 401 and the page
  // leaves for /login, which can happen before the label is measured.
  await page.route("**/api/workspaces/proof-workspace/pipeline-dashboard?*", (route) =>
    route.fulfill({ json: { lanes: [] } }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/dev/pipeline-layout");
  const { listbox, option, status } = await openStatusFilter(page);
  await expectOptionsFit(page, listbox);
  await capture(page, "board-status-desktop");

  await option.click();
  await expect(status).toHaveText(rejectedLabel);
  const triggerLabel = status.locator("span.truncate");
  const fit = await labelFit(triggerLabel);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
});

test("Board status filter keeps the full-width phone sheet", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 664 },
  });
  const page = await context.newPage();
  try {
    await page.goto("/dev/pipeline-layout");
    const { listbox } = await openStatusFilter(page);
    const box = await expectOptionsFit(page, listbox);
    expect(Math.abs(box.width - 390)).toBeLessThanOrEqual(2);
    await capture(page, "board-status-phone");
  } finally {
    await context.close();
  }
});

test("Sessions list status filter shows the full rejection option on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/dev/sessions-ledger");
  const { listbox } = await openStatusFilter(page);
  await expectOptionsFit(page, listbox);
  await capture(page, "sessions-status-desktop");
});

for (const width of [640, 768, 1280]) {
  test(`Sessions list status trigger shows the full rejection label at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/dev/sessions-ledger?status=rejected");
    const status = page.getByRole("combobox", { name: "Filter by status", exact: true });
    await expect(status).toHaveText(rejectedLabel);
    const fit = await labelFit(status.locator("span.truncate"));
    expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
  });
}
