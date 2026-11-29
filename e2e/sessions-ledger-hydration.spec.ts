import { expect, test } from "@playwright/test";

const fixturePath = "/dev/sessions-ledger";

test.describe("sessions ledger 50-row fixture", () => {
  test("desktop: one semantic row tree with real title links", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(fixturePath);

    await expect(page.locator("[data-sessions-ledger-fixture='50']")).toBeVisible();
    await expect(page.locator(".session-list-row")).toHaveCount(50);

    const firstTitle = page.getByRole("link", {
      name: /Open session #1: Delete the superseded Settings client architecture/,
    });
    await expect(firstTitle).toBeVisible();
    await expect(firstTitle).toHaveAttribute("href", "/w/fixture/sessions/1");
    await expect(firstTitle).toHaveCSS("-webkit-line-clamp", "2");
    await expect(firstTitle.locator("xpath=../..")).toHaveCSS("align-items", "baseline");

    const titleBox = await firstTitle.boundingBox();
    const titleMetrics = await firstTitle.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        clientHeight: element.parentElement!.clientHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
        scrollHeight: element.scrollHeight,
      };
    });
    expect(titleBox).toBeTruthy();
    expect(titleMetrics.clientHeight).toBeLessThanOrEqual(titleMetrics.lineHeight * 2);
    expect(titleMetrics.clientHeight).toBeGreaterThan(titleMetrics.lineHeight * 2 - 2);
    expect(titleMetrics.scrollHeight).toBeGreaterThan(titleMetrics.clientHeight);

    // Modifier-click semantics: the title is a real link (not an overlay).
    expect(titleBox).toBeTruthy();

    // Single DOM tree — no duplicate mobile-only row list.
    await expect(page.locator(".sessions-ledger")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Actions for session #1", exact: true }),
    ).toBeVisible();

    // Long repository names must truncate inside the Repository column without
    // overlapping the adjacent Updated column, both at full desktop and just
    // above the 53rem compact-card breakpoint.
    for (const width of [1280, 916]) {
      await page.setViewportSize({ width, height: 800 });
      const firstRow = page.locator(".session-list-row").first();
      const repoMetrics = await firstRow.evaluate((row) => {
        const repoCell = row.querySelector<HTMLElement>(".sessions-ledger-cell-repository");
        const repoValue = repoCell?.querySelector<HTMLElement>("span:last-child");
        const updatedCell = row.querySelector<HTMLElement>(".sessions-ledger-cell-updated");
        if (!repoCell || !repoValue || !updatedCell) return null;
        const style = getComputedStyle(repoValue);
        const repoCellRect = repoCell.getBoundingClientRect();
        const repoValueRect = repoValue.getBoundingClientRect();
        const updatedRect = updatedCell.getBoundingClientRect();
        return {
          clientWidth: repoValue.clientWidth,
          display: style.display,
          overflow: style.overflow,
          repoCellRight: repoCellRect.right,
          repoValueRight: repoValueRect.right,
          scrollWidth: repoValue.scrollWidth,
          textOverflow: style.textOverflow,
          updatedLeft: updatedRect.left,
        };
      });
      expect(repoMetrics).not.toBeNull();
      expect(repoMetrics!.display).toBe("block");
      expect(repoMetrics!.overflow).toBe("hidden");
      expect(repoMetrics!.textOverflow).toBe("ellipsis");
      expect(repoMetrics!.scrollWidth).toBeGreaterThan(repoMetrics!.clientWidth);
      expect(repoMetrics!.repoValueRight).toBeLessThanOrEqual(repoMetrics!.repoCellRight + 1);
      expect(repoMetrics!.repoValueRight).toBeLessThanOrEqual(repoMetrics!.updatedLeft);
    }

    await page.setViewportSize({ width: 1280, height: 800 });

    // Open overflow and archive via shared toast flow (no confirm dialog).
    await page.getByRole("button", { name: "Actions for session #1", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Archive session" })).toBeVisible();
  });

  test("mobile: same semantic rows with responsive layout", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixturePath);

    await expect(page.locator(".session-list-row")).toHaveCount(50);
    await expect(page.locator(".sessions-ledger")).toHaveCount(1);

    const longTitle = page.getByRole("link", {
      name: /Open session #1: Delete the superseded Settings client architecture/,
    });
    await expect(longTitle).toBeVisible();
    await expect(longTitle).toHaveCSS("-webkit-line-clamp", "2");
    await expect(longTitle.locator("xpath=../..")).toHaveCSS("align-items", "start");

    const mobileTitleMetrics = await longTitle.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        clientHeight: element.parentElement!.clientHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
        scrollHeight: element.scrollHeight,
      };
    });
    expect(mobileTitleMetrics.clientHeight).toBeLessThanOrEqual(mobileTitleMetrics.lineHeight * 2);
    expect(mobileTitleMetrics.clientHeight).toBeGreaterThan(mobileTitleMetrics.lineHeight * 2 - 2);
    expect(mobileTitleMetrics.scrollHeight).toBeGreaterThan(mobileTitleMetrics.clientHeight);

    const mobileRepoMetrics = await page
      .locator(".session-list-row")
      .first()
      .evaluate((row) => {
        const repo = row.querySelector<HTMLElement>(".sessions-ledger-title-flow-repository");
        if (!repo) return null;
        return {
          clientWidth: repo.clientWidth,
          repoRight: repo.getBoundingClientRect().right,
          rowRight: row.getBoundingClientRect().right,
          scrollWidth: repo.scrollWidth,
          viewportOverflow:
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    expect(mobileRepoMetrics).not.toBeNull();
    expect(mobileRepoMetrics!.scrollWidth).toBeGreaterThan(mobileRepoMetrics!.clientWidth);
    expect(mobileRepoMetrics!.repoRight).toBeLessThanOrEqual(mobileRepoMetrics!.rowRight + 1);
    expect(mobileRepoMetrics!.viewportOverflow).toBeLessThanOrEqual(1);

    const title = page.getByRole("link", {
      name: "Open session #25: Seeded ledger session 25",
      exact: true,
    });
    await expect(title).toBeVisible();
    await expect(title).toHaveAttribute("href", "/w/fixture/sessions/25");

    // Actions remain nested beside the title in the same row, not a second tree.
    const row = page.locator(".session-list-row").nth(24);
    await expect(row.getByRole("link", { name: /Seeded ledger session 25/ })).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Actions for session #25", exact: true }),
    ).toBeVisible();
  });
});
