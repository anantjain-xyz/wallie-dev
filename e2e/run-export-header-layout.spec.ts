import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

const settingsPath = "/dev/settings?category=advanced#run-exports";
const retention = { transcriptDays: null, evidenceDays: 90, contextDays: 120 };

/** Document-relative box, so scrolling between measurements doesn't count as movement. */
async function box(locator: Locator) {
  return locator.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      x: rect.x + window.scrollX,
      y: rect.y + window.scrollY,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const file = `${name}.png`;
  const path = process.env.WALLIE_EVIDENCE_DIR
    ? join(process.env.WALLIE_EVIDENCE_DIR, file)
    : info.outputPath(file);
  const png = await page.screenshot({
    animations: "disabled",
    fullPage: true,
    path,
    scale: "css",
    style: "nextjs-portal, .ui-skip-link { display: none !important; }",
  });
  expect(png.readUInt32BE(20)).toBeLessThanOrEqual(8000);
  expect(png.length).toBeLessThanOrEqual(2 * 1024 * 1024);
}

for (const width of [1440, 1024, 768, 390]) {
  test(`${width}px Request export stays put when the expiry disclosure toggles`, async ({
    page,
    baseURL,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL!).origin) return route.abort();
      if (url.pathname.endsWith("/run-retention")) return route.fulfill({ json: { retention } });
      if (url.pathname.endsWith("/run-exports")) return route.fulfill({ json: { exports: [] } });
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: {} });
      return route.continue();
    });

    await page.goto(settingsPath, { waitUntil: "networkidle" });
    const section = page.locator("#run-exports");
    const sectionSummary = section.locator("summary.settings-disclosure-summary");
    if (await sectionSummary.isVisible()) {
      const details = section.locator("details[data-settings-disclosure]");
      if (!(await details.evaluate((node) => (node as HTMLDetailsElement).open))) {
        await sectionSummary.click();
      }
    }

    const button = section.getByRole("button", { name: "Request export" });
    await expect(button).toBeEnabled();
    await expect(section.getByText("No exports yet.")).toBeVisible();
    const text = section.getByRole("heading", { name: "Exports", level: 3 }).locator("xpath=..");
    const toggle = section.getByText("Download access and expiry", { exact: true });
    const note = section.getByText(/Links expire within 7 days/u);
    await button.scrollIntoViewIfNeeded();

    const closed = await box(button);
    const closedText = await box(text);
    await screenshot(page, info, `run-export-${width}-closed`);

    await toggle.click();
    await expect(note).toBeVisible();
    const opened = await box(button);
    const openedText = await box(text);
    await screenshot(page, info, `run-export-${width}-open`);

    // The opened note wraps at a readable measure instead of spanning the panel.
    const noteWidth = await note.evaluate((node) => node.getBoundingClientRect().width);
    const fontSize = await note.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(noteWidth).toBeLessThanOrEqual(fontSize * 60 + 1);

    await toggle.click();
    await expect(note).toBeHidden();
    const reclosed = await box(button);

    console.log(
      `${width}px button closed=${JSON.stringify(closed)} open=${JSON.stringify(opened)}`,
    );
    // The button never changes row, side, or size.
    for (const next of [opened, reclosed]) {
      expect(Math.abs(next.x - closed.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(next.width - closed.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(next.height - closed.height)).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(reclosed.y - closed.y)).toBeLessThanOrEqual(1);

    const stacked = closed.y >= closedText.y + closedText.height;
    if (width >= 640) {
      // Beside the text: opening the note must not move the button at all.
      expect(stacked).toBe(false);
      expect(Math.abs(opened.y - closed.y)).toBeLessThanOrEqual(1);
    } else {
      // Phones stack the button under the text in both states, at the same gap below it.
      expect(stacked).toBe(true);
      expect(opened.y).toBeGreaterThanOrEqual(openedText.y + openedText.height);
      const closedGap = closed.y - (closedText.y + closedText.height);
      const openedGap = opened.y - (openedText.y + openedText.height);
      expect(Math.abs(openedGap - closedGap)).toBeLessThanOrEqual(1);
    }

    if (width >= 768) {
      // Wide layouts keep the button in the header's top-right corner.
      const header = await box(section.getByRole("heading", { name: "Exports", level: 3 }));
      expect(closed.y).toBeLessThanOrEqual(header.y + header.height);
      const row = await box(button.locator("xpath=.."));
      expect(Math.abs(row.x + row.width - (closed.x + closed.width))).toBeLessThanOrEqual(1);
    }
  });
}
