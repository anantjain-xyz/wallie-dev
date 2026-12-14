import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import type { DeliveryPolicy } from "../src/lib/delivery-policy/contracts";
import { defaultReviewReadyHoldSetting } from "../src/lib/delivery-policy/review-ready-hold";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const workspaceApi = `/api/workspaces/${workspaceId}`;
const holdPath = `${workspaceApi}/review-ready-hold`;
const updatedAt = "2026-11-06T00:00:00Z";

function buttonMetrics(button: Locator) {
  return button.evaluate((element) => {
    const css = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      padding: css.padding,
      radius: css.borderRadius,
      fontFamily: css.fontFamily,
      fontSize: css.fontSize,
      fontWeight: css.fontWeight,
      lineHeight: css.lineHeight,
    };
  });
}

async function expectPaint(button: Locator, variant: "primary" | "secondary", hover = false) {
  const tokens =
    variant === "primary"
      ? {
          // The primary action is ink on paper (`.ui-button-primary`).
          background: hover ? "var(--ink-hover)" : "var(--ink)",
          foreground: "var(--on-ink)",
          border: hover ? "var(--ink-hover)" : "var(--ink)",
        }
      : {
          background: hover ? "var(--control-hover)" : "var(--surface-sheet)",
          foreground: "var(--foreground)",
          border: hover ? "var(--border-strong)" : "var(--border)",
        };
  const paint = await button.evaluate((element, { background, foreground, border }) => {
    // Resolve theme tokens to the same computed color format Playwright reads.
    const probe = document.createElement("span");
    probe.style.backgroundColor = background;
    probe.style.color = foreground;
    probe.style.border = `1px solid ${border}`;
    element.append(probe);
    const css = getComputedStyle(probe);
    const result = [css.backgroundColor, css.color, css.borderTopColor];
    probe.remove();
    return result;
  }, tokens);
  await expect(button).toHaveCSS("background-color", paint[0]);
  await expect(button).toHaveCSS("color", paint[1]);
  await expect(button).toHaveCSS("border-top-color", paint[2]);
  await expect(button).toHaveCSS("border-top-width", "1px");
}

async function screenshot(page: Page, testInfo: TestInfo, state: string) {
  const name = `review-ready-hold-${state}.png`;
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const png = await page.screenshot({
    path: process.env.WALLIE_EVIDENCE_DIR
      ? join(process.env.WALLIE_EVIDENCE_DIR, name)
      : testInfo.outputPath(name),
    fullPage: true,
    animations: "disabled",
    scale: "css",
    style: "nextjs-portal { display: none !important; }",
  });
  expect(png.readUInt32BE(16)).toBe(page.viewportSize()?.width);
  expect(png.readUInt32BE(20)).toBeGreaterThan(page.viewportSize()!.height);
  expect(png.readUInt32BE(20)).toBeLessThanOrEqual(8000);
  expect(png.length).toBeLessThanOrEqual(2 * 1024 * 1024);
}

for (const profile of ["desktop-dark", "desktop-light", "mobile-390"] as const) {
  test(`review-ready hold buttons on ${profile}`, async ({ page, baseURL }, testInfo) => {
    const mobile = profile === "mobile-390";
    const theme = profile === "desktop-light" ? "light" : "dark";
    const width = mobile ? 390 : 1280;
    await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript((mode) => localStorage.setItem("wallie-theme", mode), theme);

    let settleMinutes = 30;
    let delay: Promise<void> | undefined;
    let saveDelay: Promise<void> | undefined;
    let loadFails = false;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== baseURL) return route.abort();
      if (url.pathname === holdPath && request.method() === "PUT" && saveDelay) {
        const { pipelineId } = request.postDataJSON();
        await saveDelay;
        return route.fulfill({
          json: {
            setting: {
              ...defaultReviewReadyHoldSetting(pipelineId),
              holdUntilReviewReady: true,
              settleTimeoutSeconds: settleMinutes * 60,
              revision: 1,
              updatedAt,
            },
          },
        });
      }
      if (request.method() !== "GET") return route.abort();
      if (url.pathname === holdPath) {
        const pipelineId = url.searchParams.get("pipelineId");
        if (!pipelineId) return route.abort();
        if (delay) await delay;
        if (loadFails) return route.fulfill({ status: 503, json: { error: "Unavailable" } });
        return route.fulfill({
          json: {
            setting: {
              ...defaultReviewReadyHoldSetting(pipelineId),
              holdUntilReviewReady: !mobile,
              settleTimeoutSeconds: settleMinutes * 60,
            },
          },
        });
      }
      if (url.pathname === `${workspaceApi}/factory-definition/settings`) {
        return route.fulfill({ json: { snapshot: null } });
      }
      if (url.pathname === `${workspaceApi}/delivery-policy`) {
        const pipelineId = url.searchParams.get("pipelineId");
        if (!pipelineId) return route.abort();
        const policy: DeliveryPolicy = {
          id: "00000000-0000-4000-8000-000000000003",
          workspaceId,
          pipelineId,
          revision: 3,
          createdAt: updatedAt,
          requirements: {
            version: 1,
            deliveryMode: "code",
            requiredChecks: ["test", "lint"],
            minimumApprovals: 1,
            requireCodeOwnerReview: true,
            requireResolvedThreads: true,
            requiredEvidence: ["browser-proof"],
            freshnessSeconds: 3600,
            requireArtifactApprovalForDelivery: false,
          },
        };
        return route.fulfill({ json: { policy } });
      }
      if (url.pathname.startsWith("/api/")) return route.abort();
      return route.continue();
    });

    const settingsPath = "/dev/settings?page=integrations";
    await page.goto(settingsPath);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const delivery = page.locator("#delivery-policy");
    if (mobile) await delivery.locator("summary").click();

    const policyReload = delivery.getByRole("button", { name: "Reload saved policy" });
    const hold = page.getByRole("region", { name: "Wait for checks before review" });
    const save = hold.getByRole("button", { name: "Save review-ready setting" });
    const reload = hold.getByRole("button", { name: "Reload saved setting" });
    const retry = hold.getByRole("button", { name: "Retry loading setting" });
    const minutes = hold.getByRole("spinbutton", { name: /Longest wait/ });
    const loading = hold.getByRole("status").filter({ hasText: "Loading review-ready setting" });
    await expect(hold.getByRole("checkbox", { name: /Hold review until/ })).toBeChecked({
      checked: !mobile,
    });
    await expect(delivery.getByText("Revision 3", { exact: true })).toBeVisible();
    await page.goto(`${settingsPath}#runtime`);
    await expect(page.locator("#runtime")).toBeInViewport();
    await expect(minutes).toHaveValue("30");
    await expect(save).toBeEnabled();
    await expect(reload).toBeEnabled();
    const metrics = await buttonMetrics(save);
    // Corners follow the square surface contract (--content-radius). The primary action is
    // ink at weight 600; secondary buttons share its geometry at weight 500.
    expect(metrics).toMatchObject({
      radius: await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--content-radius").trim(),
      ),
      padding: "8px 12px",
      fontSize: "13px",
      fontWeight: "600",
      fontFamily: await page.locator("body").evaluate((body) => getComputedStyle(body).fontFamily),
    });
    const secondary = { ...metrics, fontWeight: "500" };
    expect(await buttonMetrics(reload)).toEqual(secondary);
    expect(await buttonMetrics(policyReload)).toEqual(secondary);
    if (mobile) {
      expect(metrics.height).toBeGreaterThanOrEqual(44);
    } else {
      const [saveBox, reloadBox] = await Promise.all([save.boundingBox(), reload.boundingBox()]);
      expect(reloadBox!.y).toBeCloseTo(saveBox!.y);
      expect(reloadBox!.x).toBeGreaterThan(saveBox!.x + saveBox!.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.mouse.move(0, 0);
    await expectPaint(save, "primary");
    await expectPaint(reload, "secondary");
    await expectPaint(policyReload, "secondary");
    await screenshot(page, testInfo, profile);

    if (mobile) return;
    await save.hover();
    await expectPaint(save, "primary", true);
    await reload.hover();
    await expectPaint(reload, "secondary", true);
    await policyReload.hover();
    await expectPaint(policyReload, "secondary", true);

    if (profile !== "desktop-dark") return;
    const release = Promise.withResolvers<void>();
    delay = release.promise;
    settleMinutes = 45;
    try {
      await Promise.all([
        page.waitForRequest((request) => new URL(request.url()).pathname === holdPath),
        reload.click(),
      ]);
      await expect(loading).toHaveAttribute("aria-busy", "true");
      await expect(save).toHaveCount(0);
      await expect(reload).toHaveCount(0);
      await screenshot(page, testInfo, "reload-loading");
    } finally {
      delay = undefined;
      release.resolve();
    }
    await expect(minutes).toHaveValue("45");
    await expect(loading).toHaveCount(0);

    loadFails = true;
    await reload.click();
    await expect(hold.getByRole("alert")).toContainText("Try again");
    await expect(save).toHaveCount(0);
    await expect(reload).toHaveCount(0);
    await expect(retry).toBeEnabled();
    expect(await buttonMetrics(retry)).toEqual(secondary);
    await page.mouse.move(0, 0);
    await expectPaint(retry, "secondary");
    await screenshot(page, testInfo, "load-failure");
    await retry.hover();
    await expectPaint(retry, "secondary", true);

    loadFails = false;
    settleMinutes = 60;
    await retry.click();
    await expect(minutes).toHaveValue("60");
    await expect(hold.getByRole("alert")).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(save).toBeEnabled();
    await expect(reload).toBeEnabled();
    await page.mouse.move(0, 0);
    await screenshot(page, testInfo, "retry-recovered");

    const finishSave = Promise.withResolvers<void>();
    saveDelay = finishSave.promise;
    try {
      const [put] = await Promise.all([
        page.waitForRequest(
          (request) => new URL(request.url()).pathname === holdPath && request.method() === "PUT",
        ),
        save.click(),
      ]);
      expect(put.postDataJSON()).toMatchObject({
        expectedRevision: 0,
        holdUntilReviewReady: true,
        settleTimeoutSeconds: 3600,
      });
      const saving = hold.getByRole("button", { name: "Saving…" });
      for (const button of [saving, reload]) {
        await expect(button).toBeDisabled();
        await expect(button).toHaveCSS("opacity", "0.6");
      }
      await page.mouse.move(0, 0);
      await screenshot(page, testInfo, "save-pending");
    } finally {
      saveDelay = undefined;
      finishSave.resolve();
    }
    await expect(hold.getByRole("status")).toContainText("Review-ready setting saved");
    await expect(reload).toBeEnabled();
  });
}
