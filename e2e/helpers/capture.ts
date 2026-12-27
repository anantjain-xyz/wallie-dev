import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";

async function takeScreenshot(
  page: Page,
  info: TestInfo,
  name: string,
  screenshot: (path: string) => Promise<unknown>,
) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await screenshot(path);
  await info.attach(name, { contentType: "image/png", path });
}

const still = { animations: "disabled", caret: "hide" } as const;

async function blur(page: Page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

/** The full page from the top, without focus. */
export async function capture(page: Page, info: TestInfo, name: string) {
  await blur(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await captureAsShown(page, info, name);
}

/** The full page with its focus, open menus and scroll position. */
export async function captureAsShown(page: Page, info: TestInfo, name: string) {
  await takeScreenshot(page, info, name, (path) =>
    page.screenshot({ ...still, fullPage: true, path }),
  );
}

/** The viewport with its focus, open menus and scroll position. */
export async function captureViewport(page: Page, info: TestInfo, name: string) {
  await takeScreenshot(page, info, name, (path) => page.screenshot({ ...still, path }));
}

/** One section, without focus and without the global navigation that can overlay it. */
export async function captureSection(page: Page, section: Locator, info: TestInfo, name: string) {
  await blur(page);
  await takeScreenshot(page, info, name, (path) =>
    section.screenshot({
      ...still,
      path,
      style: '[data-shell-header], a[href="#main-content"] { visibility: hidden !important; }',
    }),
  );
}
