import { expect, test } from "@playwright/test";
import { signIn } from "./helpers/auth";

const sessionPath = "/w/acme-corp/sessions/1";

test.beforeEach(({ baseURL }) => {
  const loopback = ["localhost", "127.0.0.1", "0.0.0.0"];
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
  if (
    !baseURL ||
    ![baseURL, supabaseUrl].every((url) => loopback.includes(new URL(url).hostname))
  ) {
    throw new Error("Session review layout tests require local seed services.");
  }
});

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`keeps review decisions within reach at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await signIn(page, sessionPath);

    const tools = page.getByRole("group", { name: "Artifact tools" });
    const decision = page.getByRole("region", { name: "Stage decision" });
    const approve = decision.getByRole("button", { name: "Approve Plan" });
    const requestChanges = decision.getByRole("button", { name: "Request changes" });
    await expect(approve).toBeEnabled();
    await expect(approve).toHaveAccessibleDescription("Approval queues Build.");
    await expect(tools).toBeInViewport({ ratio: 1 });
    const toolRows = await tools
      .locator("button")
      .evaluateAll((buttons) => [
        ...new Set(
          buttons
            .filter((button) => button.getClientRects().length > 0)
            // Tabs sit inside a track, so they are shorter than the buttons beside them.
            .map((button) => {
              const { top, height } = button.getBoundingClientRect();
              return Math.round(top + height / 2);
            }),
        ),
      ]);
    expect(toolRows).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    if (width >= 1024) {
      const [approveBox, requestBox] = await Promise.all([
        approve.boundingBox(),
        requestChanges.boundingBox(),
      ]);
      expect(approveBox).not.toBeNull();
      expect(requestBox).not.toBeNull();
      // Both decisions share one padded row in the desktop rail.
      expect(approveBox!.y).toBeCloseTo(requestBox!.y, 0);
      expect(approveBox!.height).toBeCloseTo(requestBox!.height, 0);

      // The label keeps its full `.ui-button` px-3 gutter on both edges.
      const labelBox = await approve.locator("[data-action-label]").boundingBox();
      expect(labelBox).not.toBeNull();
      expect(labelBox!.x - approveBox!.x).toBeGreaterThanOrEqual(12);
      expect(
        approveBox!.x + approveBox!.width - (labelBox!.x + labelBox!.width),
      ).toBeGreaterThanOrEqual(12);

      const keycapBox = await approve.locator("kbd").boundingBox();
      expect(keycapBox).not.toBeNull();
      expect(
        approveBox!.x + approveBox!.width - (keycapBox!.x + keycapBox!.width),
      ).toBeGreaterThanOrEqual(12);
    }

    await tools.getByRole("tab", { name: "Rendered", exact: true }).click();
    const reader = page.getByRole("region", { name: "Artifact text" });
    const lastHeading = reader.getByRole("heading").last();
    await lastHeading.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await expect(lastHeading).toBeInViewport({ ratio: 1 });
    await expect(decision).toBeInViewport({ ratio: 1 });
    const [end, bar, artifact] = await Promise.all([
      lastHeading.boundingBox(),
      decision.boundingBox(),
      reader.boundingBox(),
    ]);
    if (width >= 1024) expect(artifact!.x + artifact!.width).toBeLessThanOrEqual(bar!.x);
    else expect(end!.y + end!.height).toBeLessThan(bar!.y);

    await requestChanges.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Request changes" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(
      "Queues another Plan attempt with your feedback.",
    );
    await expect(dialog.getByRole("heading")).toContainText(/Plan v\d+/);
    await expect(decision).toBeHidden();
    const note = dialog.getByRole("textbox", { name: "Feedback for Wallie" });
    await note.fill("Keep this note when reopening.");
    await page.keyboard.press("Escape");
    await expect(requestChanges).toBeFocused();
    await requestChanges.press("Enter");
    await expect(note).toHaveValue("Keep this note when reopening.");
  });
}

test("shows a rendered artifact table of contents in the desktop right rail", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, sessionPath);

  const renderedTab = page
    .getByRole("tablist", { name: "Artifact views" })
    .getByRole("tab", { name: "Rendered", exact: true });
  await renderedTab.click();

  const toc = page.locator('nav[aria-label="Table of contents"]');
  await expect(toc).toBeVisible();
  // The outline is filled in from the rendered artifact after hydration.
  const links = toc.getByRole("link");
  await expect(links.first()).toHaveAttribute("aria-current", "location");

  // The outline follows the rendered body only.
  await page.getByRole("tab", { name: "Markdown" }).click();
  await expect(toc).toBeHidden();
  await renderedTab.click();
  await expect(toc).toBeVisible();
});

test("hides the table of contents below the desktop breakpoint", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await signIn(page, sessionPath);

  await page
    .getByRole("tablist", { name: "Artifact views" })
    .getByRole("tab", { name: "Rendered", exact: true })
    .click();

  const toc = page.locator('nav[aria-label="Table of contents"]');
  await expect(toc).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("waits for the exact approval and keeps review available after a stale response", async ({
  page,
}) => {
  const sent = Promise.withResolvers<Record<string, unknown>>();
  const release = Promise.withResolvers<void>();
  await page.route("**/phase-action", async (route) => {
    sent.resolve(route.request().postDataJSON());
    await release.promise;
    await route.fulfill({
      status: 409,
      json: { code: "stale_version", error: "This review changed. Refresh before approving." },
    });
  });
  await signIn(page, sessionPath);
  const decision = page.getByRole("region", { name: "Stage decision" });
  const review = page.getByRole("heading", { name: /^Review Plan v\d+$/ });
  const version = Number((await review.innerText()).split(" v")[1]);
  const approve = decision.getByRole("button", { name: "Approve Plan" });
  await expect(approve).toBeEnabled();
  await approve.press("Enter");
  try {
    const pending = decision.getByRole("button", { name: "Approving…" });
    await expect(pending).toBeDisabled();
    await expect(decision.getByRole("button", { name: "Request changes" })).toBeDisabled();
    const [pendingBox, pendingLabelBox] = await Promise.all([
      pending.boundingBox(),
      pending.locator("[data-action-label]").boundingBox(),
    ]);
    expect(pendingBox).not.toBeNull();
    expect(pendingLabelBox).not.toBeNull();
    // Pending text reserves its width without spilling into the horizontal padding.
    expect(pendingLabelBox!.x - pendingBox!.x).toBeGreaterThanOrEqual(12);
    expect(
      pendingBox!.x + pendingBox!.width - (pendingLabelBox!.x + pendingLabelBox!.width),
    ).toBeGreaterThanOrEqual(12);
    expect(await sent.promise).toEqual({
      action: "approve",
      artifactId: expect.any(String),
      stageId: expect.any(String),
      version,
      expectedReviewRevision: expect.any(Number),
    });
    await expect(page.getByText("Plan approved", { exact: true })).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await expect(
    page.getByText("This review changed. Refresh the review before approving."),
  ).toBeVisible();
  await expect(review).toBeVisible();
  await expect(approve).toBeEnabled();
});

test("approves with A, advertises the binding, and respects suppression", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 720 });
  const sent = Promise.withResolvers<Record<string, unknown>>();
  const release = Promise.withResolvers<void>();
  let requestCount = 0;
  await page.route("**/phase-action", async (route) => {
    requestCount += 1;
    sent.resolve(route.request().postDataJSON());
    await release.promise;
    await route.fulfill({
      status: 409,
      json: { code: "stale_version", error: "This review changed. Refresh before approving." },
    });
  });
  await signIn(page, sessionPath);
  const decision = page.getByRole("region", { name: "Stage decision" });
  const review = page.getByRole("heading", { name: /^Review Plan v\d+$/ });
  const version = Number((await review.innerText()).split(" v")[1]);
  const approve = decision.getByRole("button", { name: "Approve Plan" });
  await expect(approve).toBeEnabled();
  await expect(approve).toHaveAttribute("aria-keyshortcuts", "a");
  await expect(approve.locator("kbd")).toHaveText("A");

  await page.getByRole("button", { name: "Shortcuts", exact: true }).click();
  const shortcutsDialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(shortcutsDialog).toBeVisible();
  await expect(shortcutsDialog.getByText("Approve Plan")).toBeVisible();
  await expect(shortcutsDialog.getByText("Request changes").first()).toBeVisible();
  await expect(shortcutsDialog.locator("kbd", { hasText: "A" })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(shortcutsDialog).toBeHidden();

  await page.keyboard.press("r");
  const feedback = page.getByRole("dialog", { name: "Request changes" });
  await expect(feedback).toBeVisible();
  const note = feedback.getByRole("textbox", { name: "Feedback for Wallie" });
  await note.click();
  await page.keyboard.press("a");
  await expect(note).toHaveValue("a");
  expect(requestCount).toBe(0);
  await page.keyboard.press("Escape");
  await expect(feedback).toBeHidden();

  await review.click();
  await page.keyboard.press("a");
  try {
    await expect(decision.getByRole("button", { name: "Approving…" })).toBeDisabled();
    await expect(decision.getByRole("button", { name: "Request changes" })).toBeDisabled();
    expect(await sent.promise).toEqual({
      action: "approve",
      artifactId: expect.any(String),
      stageId: expect.any(String),
      version,
      expectedReviewRevision: expect.any(Number),
    });
  } finally {
    release.resolve();
  }
  await expect(
    page.getByText("This review changed. Refresh the review before approving."),
  ).toBeVisible();
  await expect(approve).toBeEnabled();

  await page.keyboard.press("Shift+Slash");
  await expect(shortcutsDialog).toBeVisible();
  await shortcutsDialog.getByRole("checkbox", { name: /Single-key shortcuts/u }).uncheck();
  await shortcutsDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(shortcutsDialog).toBeHidden();
  await expect(approve).not.toHaveAttribute("aria-keyshortcuts");
  await expect(approve.locator("kbd")).toHaveCount(0);
  const [approveBox, requestBox] = await Promise.all([
    approve.boundingBox(),
    decision.getByRole("button", { name: "Request changes" }).boundingBox(),
  ]);
  expect(approveBox).not.toBeNull();
  expect(requestBox).not.toBeNull();
  expect(approveBox!.y).toBeCloseTo(requestBox!.y, 0);
  const labelBox = await approve.locator("[data-action-label]").boundingBox();
  expect(labelBox).not.toBeNull();
  expect(labelBox!.x - approveBox!.x).toBeGreaterThanOrEqual(12);
  const countBefore = requestCount;
  await review.click();
  await page.keyboard.press("a");
  await page.waitForTimeout(250);
  expect(requestCount).toBe(countBefore);
});
