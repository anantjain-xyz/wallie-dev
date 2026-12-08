import { expect, test, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";

import type { TestInfo } from "@playwright/test";
import type { z } from "zod";

import type { reviewEvidenceDeliverySchema } from "../src/features/sessions/detail/review-evidence-contracts";
import { signIn } from "./helpers/auth";

// Mock HTTP responses are schema inputs; the client applies defaults when parsing them.
type ReviewEvidenceHoldPayload = NonNullable<
  z.input<typeof reviewEvidenceDeliverySchema>["reviewHold"]
>;

const sessionPath = "/w/acme-corp/sessions/18";
const planSessionPath = "/w/acme-corp/sessions/1";
const sha = "a".repeat(40);
const baseSha = "b".repeat(40);
const headMovedSha = "c".repeat(40);

const requirements = {
  version: 1,
  deliveryMode: "code",
  requiredChecks: ["CI"],
  minimumApprovals: 1,
  requireCodeOwnerReview: false,
  requireResolvedThreads: true,
  requiredEvidence: ["tests"],
  freshnessSeconds: 3600,
  requireArtifactApprovalForDelivery: true,
};

function readyDelivery() {
  return {
    requirements,
    policyRevisionId: "33333333-3333-4333-8333-333333333333",
    finalStage: true,
    approvalGated: true,
    observationStale: false,
    evaluation: {
      state: "ready",
      blockers: [],
      dimensions: {
        githubAccess: "passed",
        identity: "passed",
        checks: "passed",
        reviews: "passed",
        threads: "passed",
        evidence: "passed",
        mergeability: "passed",
      },
      summary: {
        githubAccess: "available",
        checks: "passed",
        reviews: "passed",
        evidence: "passed",
        threads: "passed",
      },
    },
    pr: {
      repositoryFullName: "anantjain-xyz/wallie-dev",
      repositoryUrl: "https://github.com/anantjain-xyz/wallie-dev",
      number: 592,
      url: "https://github.com/anantjain-xyz/wallie-dev/pull/592",
      state: "open",
      draft: false,
      headSha: sha,
      baseSha,
      observedAt: new Date().toISOString(),
    },
    checks: [{ context: "CI", appId: null, sources: ["policy"], status: "passed" }],
    review: {
      decision: "APPROVED",
      currentHeadApprovals: 1,
      minimumApprovals: 1,
      codeOwnersRequired: false,
      requireResolvedThreads: true,
      unresolvedThreads: 0,
      mergeStateStatus: "CLEAN",
      protection: "verified",
    },
    evidence: {
      runId: "55555555-5555-4555-8555-555555555555",
      commitSha: sha,
      validationTreeSha: baseSha,
      createdAt: new Date().toISOString(),
      required: [{ key: "tests", status: "passed" }],
      records: [
        {
          key: "tests",
          command: "pnpm test",
          provenance: "harness",
          status: "passed",
          exitCode: 0,
          startedAt: new Date(Date.now() - 60_000).toISOString(),
          completedAt: new Date().toISOString(),
          commitSha: sha,
          treeSha: baseSha,
          finalCommitSha: sha,
          finalTreeSha: baseSha,
          reportKeys: ["tests/report"],
          missingRequiredReports: [],
        },
      ],
      assets: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          key: "tests/report",
          kind: "report",
          required: true,
          sizeBytes: 128,
          downloadUrl:
            "/api/sessions/11111111-1111-4111-8111-111111111111/validation-evidence/assets/66666666-6666-4666-8666-666666666666",
        },
      ],
    },
    artifactBlockingCount: 0,
    refresh: {
      status: "current",
      lastErrorCode: null,
      updatedAt: new Date().toISOString(),
      canRefresh: true,
    },
    sourceObservationId: "44444444-4444-4444-8444-444444444444",
  };
}

function blockedDelivery() {
  const ready = readyDelivery();
  return {
    ...ready,
    evaluation: {
      ...ready.evaluation,
      state: "blocked",
      blockers: [
        { code: "github_required_check_failed", requirement: "CI" },
        { code: "github_review_threads_unresolved" },
        { code: "evidence_missing", requirement: "tests" },
        { code: "artifact_blocking_feedback_open" },
      ],
      summary: null,
    },
    evidence: {
      ...ready.evidence,
      required: [{ key: "tests", status: "missing" }],
      records: [],
      assets: [],
    },
    artifactBlockingCount: 1,
    refresh: { ...ready.refresh, status: "error", lastErrorCode: "github_refresh_failed" },
  };
}

function largeDiff() {
  return {
    repositoryFullName: "anantjain-xyz/wallie-dev",
    prNumber: 592,
    url: "https://github.com/anantjain-xyz/wallie-dev/pull/592",
    headSha: headMovedSha,
    baseSha,
    state: "open",
    draft: false,
    files: [
      {
        filename: "src/features/sessions/detail/session-review-evidence.tsx",
        previousFilename: null,
        status: "modified",
        additions: 2,
        deletions: 1,
        changes: 3,
        patch: `@@ -1,3 +1,4 @@\n-removed line\n+${"long diff line ".repeat(24)}\n+another line\n context`,
        patchTruncated: true,
        patchUnavailable: false,
        blobUrl:
          "https://github.com/anantjain-xyz/wallie-dev/blob/head/src/features/sessions/detail/session-review-evidence.tsx",
      },
      {
        filename: "public/preview.png",
        previousFilename: null,
        status: "modified",
        additions: 0,
        deletions: 0,
        changes: 0,
        patch: null,
        patchTruncated: false,
        patchUnavailable: true,
        blobUrl: null,
      },
    ],
    additions: 2,
    deletions: 1,
    hasMore: true,
    truncated: true,
    limits: { maxFiles: 100, maxPatchLines: 400, maxPatchCharacters: 24000 },
  };
}

async function mockReadiness(
  page: Page,
  delivery: (ReturnType<typeof readyDelivery> | ReturnType<typeof blockedDelivery>) & {
    reviewHold?: ReviewEvidenceHoldPayload;
  },
  approvalState = delivery.evaluation.state,
) {
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) =>
    route.fulfill({ json: { delivery } }),
  );
  await page.route(/\/api\/sessions\/[^/]+\/approval-review\?include=blockingTarget$/, (route) =>
    route.fulfill({
      json: {
        reviewRevision: 7,
        blockingCount: delivery.artifactBlockingCount,
        delivery: {
          required: true,
          state: approvalState === "ready" ? "ready" : approvalState,
          blockers: delivery.evaluation.blockers,
        },
      },
    }),
  );
}

async function capture(page: Page, name: string) {
  if (process.env.WALLIE_EVIDENCE_DIR) {
    await page.screenshot({
      path: join(process.env.WALLIE_EVIDENCE_DIR, `${name}.png`),
      fullPage: true,
      animations: "disabled",
    });
  }
}

for (const { width, height } of [
  { width: 1024, height: 720 },
  { width: 1440, height: 900 },
]) {
  test(`keeps delivery evidence beside the sticky rail at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockReadiness(page, { ...readyDelivery(), finalStage: false, approvalGated: false });
    const releaseDiff = Promise.withResolvers<void>();
    await page.route(/\/api\/sessions\/[^/]+\/review-evidence\/diff$/, async (route) => {
      await releaseDiff.promise;
      await route.fulfill({ json: { diff: largeDiff() } });
    });
    await signIn(page, planSessionPath);
    await page.getByRole("tab", { name: "Rendered", exact: true }).click();

    const evidence = page.locator("#review-evidence");
    const workbench = evidence.locator("xpath=../..");
    const reader = page.getByRole("region", { name: "Artifact text" });
    const toc = page.getByRole("navigation", { name: "Table of contents" });
    const decision = page.getByRole("region", { name: "Stage decision" });
    await expect(toc.getByRole("link").nth(1)).toBeVisible();
    await expect(
      evidence.getByText("Readiness is advisory until final-stage approval."),
    ).toBeVisible();
    const expectNoOverflow = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    };
    const expectBesideRail = async () => {
      const [delivery, artifact, outline, bar] = await Promise.all(
        [evidence, reader, toc, decision].map((element) => element.boundingBox()),
      );
      expect(delivery!.x).toBeCloseTo(artifact!.x, 0);
      expect(delivery!.x + delivery!.width).toBeLessThanOrEqual(Math.min(outline!.x, bar!.x));
      await expectNoOverflow();
    };
    const gridColumns = (locator: Locator) =>
      locator.evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length);
    const metadata = evidence.locator("dl").first();
    const checksAndReviews = evidence.getByRole("region", { name: "Checks" }).locator("xpath=..");
    const expectResponsiveMetadata = async () => {
      const sectionWidth = await evidence.evaluate((node) => node.clientWidth);
      await expect(metadata).toHaveCSS("display", "flex");
      await expect(metadata).toHaveCSS("flex-wrap", "wrap");
      expect(await metadata.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(
        await metadata.evaluate((node) => node.clientWidth),
      );
      await expect(
        metadata.getByRole("button", { name: `Copy head SHA: ${sha.slice(0, 7)}` }),
      ).toBeVisible();
      expect(await gridColumns(checksAndReviews)).toBe(sectionWidth >= 576 ? 2 : 1);
    };
    const expectFullWidth = async () => {
      await expect(workbench).not.toHaveCSS("display", "grid");
      await expect(toc).toBeHidden();
      const [delivery, sheet] = await Promise.all([
        evidence.boundingBox(),
        workbench.boundingBox(),
      ]);
      // The sheet border and existing section padding stay in place.
      expect(delivery!.width).toBeCloseTo(sheet!.width - 42, 0);
      await expectResponsiveMetadata();
      await expectNoOverflow();
    };

    await expectBesideRail();
    await expectResponsiveMetadata();
    await evidence.locator("h2").evaluate((heading) => heading.scrollIntoView({ block: "start" }));
    await expect(toc).toBeInViewport();
    await expectBesideRail();
    const [deliveryBox, tocBox] = await Promise.all([evidence.boundingBox(), toc.boundingBox()]);
    expect(deliveryBox!.y).toBeLessThan(tocBox!.y + tocBox!.height);
    await capture(page, `desktop-${width}`);

    await evidence.getByRole("button", { name: "Show code changes" }).click();
    try {
      await expect(evidence.getByText("Loading code changes from GitHub…")).toBeVisible();
      if (width === 1440) await capture(page, "loading");
    } finally {
      releaseDiff.resolve();
    }
    const diff = evidence.locator('pre[aria-label^="Unified diff for"]');
    await expect(diff).toBeVisible();
    expect(await diff.evaluate((node) => node.scrollWidth)).toBeGreaterThan(
      await diff.evaluate((node) => node.clientWidth),
    );
    await expectBesideRail();
    if (width === 1440) await capture(page, "desktop-diff");

    await decision.getByRole("button", { name: "Request changes" }).click();
    await expect(page.getByRole("dialog", { name: "Request changes" })).toBeVisible();
    await expectFullWidth();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Comments", exact: true }).click();
    await expect(page.getByRole("button", { name: "Close comments" })).toBeVisible();
    await expectFullWidth();
  });
}

test("ready state renders identity, checks, evidence, and an enabled approval", async ({
  page,
}, testInfo) => {
  await mockReadiness(page, readyDelivery());
  await signIn(page, sessionPath);
  await expect(page.getByRole("heading", { name: "Delivery readiness" })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /wallie-dev#592/ })).toBeVisible();
  await expect(page.getByText(/Current-head approvals:/)).toContainText("1 of 1 required");
  await expect(page.getByRole("link", { name: /tests\/report/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve Land" })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("op509-ready-desktop.png"), fullPage: true });
});

test("blocking comments and GitHub verification have separate recovery actions", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockReadiness(page, blockedDelivery());
  let verificationRequests = 0;
  await page.route("**/pr-verification/refresh", (route) => {
    verificationRequests += 1;
    return route.fulfill({ status: 202, json: { queued: true } });
  });
  await signIn(page, sessionPath);

  const summary = page.getByRole("region", { name: "Review Land v1" });
  await summary.getByRole("link", { name: "Jump to decision" }).press("Enter");
  const decision = page.getByRole("region", { name: "Stage decision" });
  await expect(decision).toBeFocused();
  await expect(decision.getByText("Resolve 1 blocking request before approving.")).toBeVisible();
  await expect(decision.getByRole("button", { name: "Approve Land" })).toBeDisabled();
  await expect(decision.getByRole("button", { name: "Request changes" })).toBeEnabled();
  await expect(decision.getByRole("link", { name: "View GitHub evidence" })).toHaveAttribute(
    "href",
    "#review-evidence",
  );
  await expect(decision.getByText(/GitHub delivery readiness: Blocked/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("390-blocking-and-github.png") });

  const commentsRead = page.waitForRequest((request) =>
    request.url().includes("/approval-review?include=blockingTarget"),
  );
  await decision.getByRole("button", { name: "Find blocking request" }).click();
  await commentsRead;
  expect(verificationRequests).toBe(0);

  const evidence = page.getByRole("region", { name: "Delivery readiness" });
  await evidence.getByRole("button", { name: "Refresh verification", exact: true }).click();
  expect(verificationRequests).toBe(1);
});

test("historical blocked view lists sources and bounded large/binary diffs", async ({
  page,
}, testInfo) => {
  await mockReadiness(page, blockedDelivery());
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence\/diff$/, (route) =>
    route.fulfill({ json: { diff: largeDiff() } }),
  );
  await signIn(page, sessionPath);
  const evidence = page.locator("#review-evidence");
  await expect(evidence.getByText(/Required check “CI” failed/)).toBeVisible();
  await expect(evidence.getByRole("link", { name: /Open GitHub checks/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve Land" })).toBeDisabled();
  await expect(page.getByRole("navigation", { name: "Table of contents" })).toBeVisible();
  const [artifactBottom, railHeight, artifactHeight, evidenceTop] = await evidence.evaluate(
    (section) => {
      const [artifact, rail] = section.parentElement!.parentElement!.children;
      const artifactBox = artifact.getBoundingClientRect();
      return [
        artifactBox.bottom,
        rail.getBoundingClientRect().height,
        artifactBox.height,
        section.getBoundingClientRect().top,
      ];
    },
  );
  expect(railHeight).toBeGreaterThan(artifactHeight);
  expect(evidenceTop).toBeCloseTo(artifactBottom, 0);
  await page.getByRole("button", { name: /^Plan:/ }).click();
  await expect(page.getByRole("note")).toContainText(
    "Readiness and changes reflect the current PR, not this historical artifact.",
  );
  await page.getByRole("button", { name: "Show code changes" }).click();
  const changes = page.getByRole("region", { name: "Code changes" });
  await expect(changes.getByText(/Changes for the current pull request/)).toBeVisible();
  await expect(page.getByText(/Only the first 100 changed files/)).toBeVisible();
  await expect(page.getByText("GitHub didn’t provide a text diff for this file.")).toBeVisible();
  await expect(page.getByText(/This file's diff is truncated/)).toBeVisible();
  await expect(page.getByText("Refresh verification to find the blocking request.")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("op509-blocked-desktop.png"),
    fullPage: true,
  });

  await page.getByRole("tab", { name: "Markdown" }).click();
  await expect(page.getByRole("region", { name: "Stage decision" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Table of contents" })).toHaveCount(0);
  await expect(evidence.locator("xpath=../..")).not.toHaveCSS("display", "grid");
});

test("readiness API failure is recoverable and refresh pending is visible", async ({ page }) => {
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) =>
    route.fulfill({ status: 503, json: { error: "unavailable" } }),
  );
  await signIn(page, sessionPath);
  const error = page
    .getByRole("region", { name: "Delivery readiness" })
    .getByRole("alert")
    .filter({ hasText: "Couldn’t load delivery evidence." });
  await expect(error).toBeVisible();
  await page.unroute(/\/api\/sessions\/[^/]+\/review-evidence$/);
  await mockReadiness(page, readyDelivery());
  await error.getByRole("button", { name: "Reload evidence" }).click();
  await expect(page.getByRole("heading", { name: "Delivery readiness" })).toBeVisible();

  await page.route(/\/api\/sessions\/[^/]+\/pr-verification\/refresh$/, (route) =>
    route.fulfill({ status: 202, json: { queued: true } }),
  );
  await page.unroute(/\/api\/sessions\/[^/]+\/review-evidence$/);
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) =>
    route.fulfill({
      json: {
        delivery: {
          ...readyDelivery(),
          refresh: { ...readyDelivery().refresh, status: "pending" },
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Refresh verification" }).click();
  await expect(page.getByText(/Verification queued/)).toBeVisible();

  if (process.env.WALLIE_EVIDENCE_DIR) {
    await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } }),
    );
    await page.reload();
    await expect(error).toBeVisible();
    await capture(page, "error");
  }
});

test("an analysis-only session does not show a delivery readiness section", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) =>
    route.fulfill({ json: { delivery: null } }),
  );
  const evidenceLoaded = page.waitForResponse(/\/api\/sessions\/[^/]+\/review-evidence$/);
  await signIn(page, planSessionPath);
  await evidenceLoaded;
  await page.getByRole("tab", { name: "Rendered", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Table of contents" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Delivery readiness" })).toHaveCount(0);
  await capture(page, "empty");
});

test("gated approval follows refreshed verification from blocked to ready and back", async ({
  page,
}) => {
  let state: "ready" | "blocked" = "blocked";
  let next = state as "ready" | "blocked";
  let pending = false;
  let observed = 0;
  let gate = Promise.resolve();
  let release = () => {};
  const refreshTo = (target: typeof state) => {
    next = target;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  await page.route(/\/api\/sessions\/[^/]+\/pr-verification\/refresh$/, (route) => {
    pending = true;
    return route.fulfill({ status: 202, json: { queued: true } });
  });
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence$/, (route) => {
    const delivery = state === "ready" ? readyDelivery() : blockedDelivery();
    const json = {
      delivery: {
        ...delivery,
        artifactBlockingCount: 0,
        refresh: { ...delivery.refresh, status: pending ? "pending" : "current" },
        sourceObservationId: `44444444-4444-4444-8444-44444444444${observed}`,
      },
    };
    if (pending) {
      pending = false;
      state = next;
      observed += 1;
    }
    return route.fulfill({ json });
  });
  await page.route(
    /\/api\/sessions\/[^/]+\/approval-review\?include=blockingTarget$/,
    async (route) => {
      const current = state;
      await gate;
      await route.fulfill({
        json: {
          reviewRevision: 7,
          blockingCount: 0,
          delivery: { required: true, state: current, blockers: [] },
        },
      });
    },
  );
  await signIn(page, sessionPath);
  const approve = page.getByRole("button", { name: "Approve Land" });
  await expect(page.getByText("GitHub delivery readiness: Blocked.")).toBeVisible();
  await expect(approve).toBeDisabled();

  for (const target of ["ready", "blocked"] as const) {
    refreshTo(target);
    await page.getByRole("button", { name: "Refresh verification" }).click();
    await expect(
      page.getByText(target === "ready" ? "Ready" : "Blocked", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Checking review comments…")).toBeAttached();
    await expect(approve).toBeDisabled();
    release();
    if (target === "ready") {
      await expect(approve).toBeEnabled();
      await expect(page.getByText("GitHub delivery readiness: Ready.")).toHaveCount(0);
    } else {
      await expect(approve).toBeDisabled();
      await expect(page.getByText("GitHub delivery readiness: Blocked.")).toBeVisible();
    }
  }
});

test("390px layout keeps the readiness panel and diff controls usable", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockReadiness(page, readyDelivery());
  await page.route(/\/api\/sessions\/[^/]+\/review-evidence\/diff$/, (route) =>
    route.fulfill({ json: { diff: largeDiff() } }),
  );
  await signIn(page, sessionPath);
  await expect(page.getByRole("heading", { name: "Delivery readiness" })).toBeVisible();
  await page.getByRole("button", { name: "Show code changes" }).click();
  await expect(page.getByText(/Only the first 100 changed files/)).toBeVisible();
  const decision = page.getByRole("region", { name: "Stage decision" });
  await expect(decision).toHaveCSS("position", "fixed");
  await expect(decision).toBeInViewport({ ratio: 1 });
  const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(documentWidth).toBeLessThanOrEqual(390);
  await capture(page, "mobile");
  await page.screenshot({ path: testInfo.outputPath("op509-ready-mobile.png"), fullPage: true });
});

async function captureBanner(page: Page, testInfo: TestInfo, name: string) {
  const file = `${name}.png`;
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({
    path: process.env.WALLIE_EVIDENCE_DIR
      ? join(process.env.WALLIE_EVIDENCE_DIR, file)
      : testInfo.outputPath(file),
    fullPage: true,
  });
}

async function assertBannerLayout(banner: Locator, { stacked }: { stacked: boolean }) {
  await expect(banner).toBeVisible();
  // Wait for the real controls before measuring the rendered layout.
  await expect(banner.getByRole("link", { name: /Open PR #592/ })).toBeVisible();
  const layout = await banner.evaluate(async (element) => {
    await document.fonts.ready;
    const bounds = element.getBoundingClientRect();
    const items = [
      ...element.querySelectorAll('h2, [role="status"], p, a[target="_blank"], button'),
    ];
    const rects = items.map((item) => item.getBoundingClientRect());
    const actionTop = element.querySelector('a[target="_blank"]')!.getBoundingClientRect().top;
    const locationBottom = element.querySelector("p")!.getBoundingClientRect().bottom;
    return {
      fits: items.every((item, index) => {
        const rect = rects[index];
        return (
          rect.left >= bounds.left &&
          rect.right <= bounds.right &&
          item.scrollWidth <= item.clientWidth
        );
      }),
      overlaps: rects.some((a, i) =>
        rects
          .slice(i + 1)
          .some(
            (b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
          ),
      ),
      stacked: actionTop >= locationBottom,
      pageFits: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  expect(layout).toEqual({ fits: true, overlaps: false, stacked, pageFits: true });
  await expect(banner.locator('a[href="#review-evidence"]')).toHaveCount(0);
}

test.describe("isolated PR banner", () => {
  const preview = "/dev/pull-request-banner";

  test.beforeEach(async ({ page }) => {
    // The preview uses the real detail client, but makes no writes to a workspace.
    await page.route("**/api/sessions/pull-request-banner-preview/**", (route) =>
      route.fulfill({ status: 503, json: {} }),
    );
  });

  for (const [width, height] of [
    [375, 812],
    [390, 844],
    [1280, 800],
  ] as const) {
    test(`keeps PR metadata legible and delivery controls usable at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height });
      const blocked = width === 375;
      await mockReadiness(page, blocked ? blockedDelivery() : readyDelivery());
      await page.route(/\/review-evidence\/diff$/, (route) =>
        route.fulfill({ json: { diff: largeDiff() } }),
      );
      await page.goto(preview);
      const banner = page.getByRole("region", { name: "Pull request", exact: true });
      await expect(
        banner.getByRole("heading", {
          name: blocked ? "Pull request" : "Pull request ready",
          exact: true,
        }),
      ).toBeVisible();
      await expect(banner.getByRole("status")).toHaveText(blocked ? "Blocked" : "Ready");
      await expect(banner.getByText("anantjain-xyz/wallie-dev #592")).toBeVisible();
      await assertBannerLayout(banner, { stacked: width < 640 });
      const evidence = page.getByRole("region", { name: "Delivery readiness" });
      await expect(evidence).toHaveAttribute("id", "review-evidence");
      if (blocked) {
        await page.getByRole("link", { name: "View GitHub evidence" }).click();
        await expect(page).toHaveURL(/#review-evidence$/);
        await expect(evidence).toBeInViewport();
      }
      await evidence.getByRole("button", { name: "Show code changes" }).click();
      await expect(evidence.getByText(/Only the first 100 changed files/)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await captureBanner(page, testInfo, width === 1280 ? "desktop" : `mobile-${width}`);
    });
  }

  test("wraps multiple PR actions during a review hold and repair", async ({ page }, testInfo) => {
    const reviewHold = {
      status: "held",
      startedAt: "2026-11-08T12:00:00Z",
      deadlineAt: "2026-11-08T12:30:00Z",
      observedAt: null,
      releasedAt: null,
      outcome: null,
      blockers: [],
    } satisfies ReviewEvidenceHoldPayload;
    await mockReadiness(page, { ...readyDelivery(), reviewHold });
    await page.goto(`${preview}?state=in-flight`);
    const banner = page.getByRole("region", { name: "Pull request", exact: true });
    await expect(banner.getByRole("heading", { name: "Waiting on CI checks" })).toBeVisible();
    await expect(banner.getByRole("link")).toHaveCount(3);
    await expect(banner.getByRole("button", { name: "Open for review now" })).toBeVisible();
    for (const width of [375, 390, 640]) {
      await page.setViewportSize({ width, height: 844 });
      await assertBannerLayout(banner, { stacked: true });
      if (width === 390) await captureBanner(page, testInfo, "mobile-hold");
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await mockReadiness(page, {
      ...blockedDelivery(),
      reviewHold: {
        ...reviewHold,
        status: "released",
        releasedAt: "2026-11-08T12:05:00Z",
        outcome: "repair_started",
        blockers: [
          { code: "github_automated_review_thread_unaddressed", class: "repairable" },
          { code: "github_required_check_failed", class: "repairable" },
        ],
      },
    });
    await page.reload();
    await expect(
      banner.getByRole("heading", { name: "Fixing failing CI and reviewer comments" }),
    ).toBeVisible();
    await assertBannerLayout(banner, { stacked: true });
    await captureBanner(page, testInfo, "mobile-repair");
  });

  test("keeps the PR accessible while evidence loads or fails, and omits unlinked PRs", async ({
    page,
  }, testInfo) => {
    let finishLoading = () => {};
    const gate = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    await page.route(/\/review-evidence$/, async (route) => {
      await gate;
      await route.fulfill({ status: 503, json: {} });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await page.goto(preview);
      const banner = page.getByRole("region", { name: "Pull request", exact: true });
      await assertBannerLayout(banner, { stacked: true });
      await expect(page.getByRole("region", { name: "Delivery readiness" })).toHaveCount(0);
      await captureBanner(page, testInfo, "mobile-loading");
    } finally {
      finishLoading();
    }
    await expect(
      page.getByRole("alert").filter({ hasText: "Couldn’t load delivery evidence." }),
    ).toBeVisible();
    await captureBanner(page, testInfo, "mobile-error");
    await page.unroute(/\/review-evidence$/);
    await page.route(/\/review-evidence$/, (route) => route.fulfill({ json: { delivery: null } }));
    await page.goto(`${preview}?state=unlinked`);
    await expect(
      page.getByRole("heading", { name: "Workspace branding and logo upload" }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Pull request", exact: true })).toHaveCount(0);
    await captureBanner(page, testInfo, "mobile-unlinked");
  });
});
