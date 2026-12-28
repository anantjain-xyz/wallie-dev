import { expect, test } from "@playwright/test";

import { signIn } from "./helpers/auth";
import { holdSupabaseSdk } from "./helpers/supabase-sdk-gate";

const workspacePath = "/w/acme-corp";

test("Pipeline filters work while the realtime SDK loads", async ({ browser, page: authPage }) => {
  await signIn(authPage, workspacePath);
  const context = await browser.newContext({
    baseURL: new URL(authPage.url()).origin,
    storageState: await authPage.context().storageState(),
  });
  const page = await context.newPage();
  const sdk = await holdSupabaseSdk(page);

  try {
    await page.goto(workspacePath, { waitUntil: "commit" });
    await expect(page.getByRole("region", { name: "Pipeline board" })).toBeVisible();
    await expect.poll(() => sdk.requested()).toBe(true);
    const cards = page.locator("[data-session-id]");
    const initialCount = await cards.count();
    expect(initialCount).toBeGreaterThan(0);
    const search = page.getByRole("searchbox", { name: "Search Board sessions" });
    await search.fill("no-matching-session-first-load-proof");
    await search.press("Enter");
    await expect(cards).toHaveCount(0);
    await search.fill("");
    await search.press("Enter");
    await expect(cards).toHaveCount(initialCount);
    sdk.release();

    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Settings", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Provider access", exact: true })).toBeVisible();
  } finally {
    sdk.release();
    await context.close();
  }
});
