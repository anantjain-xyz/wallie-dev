import { readFile } from "node:fs/promises";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { z } from "zod/v4";

import { formatDuration, formatUsd } from "@/components/insights/format";

import { signInViaMagicLink } from "./helpers/auth";
import { seedFactoryOutcomeRelease } from "./helpers/factory-outcome-release";
import { assertFactoryOutcomeExportReconciles } from "./helpers/reconcile-factory-outcome-export";

const windowSchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});
const records = z.array(z.record(z.string(), z.unknown()));
const period = z.object({
  key: z.enum(["primary", "comparison"]),
  window: windowSchema,
  rolesVisibility: z.enum(["full", "redacted"]),
  summaries: z.record(z.string(), z.unknown()),
  evidence: z.object({
    flow: records,
    merge: records,
    deployment: records,
    deliveryCost: records,
    operatingCost: records,
    costMerges: records,
    throughput: records,
    revert: records,
  }),
});
const snapshot = z.object({
  id: z.uuid(),
  schemaVersion: z.literal(1),
  workspaceId: z.uuid(),
  factoryId: z.uuid(),
  filters: windowSchema.extend({
    dimension: z.literal("source"),
    deploymentEnvironment: z.literal("production"),
    comparePrevious: z.literal(true),
  }),
  periods: z.tuple([period, period]),
});

async function screenshot(page: Page, info: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ animations: "disabled", caret: "hide", fullPage: true, path });
  await info.attach(name, { contentType: "image/png", path });
}

function tile(page: Page, label: string) {
  return page
    .getByRole("list", { name: "Outcomes, this period" })
    .getByRole("link", { name: new RegExp(`^${label}`) });
}

async function openEvidenceDetails(evidence: Locator) {
  for (const summary of await evidence.locator("summary", { hasText: /^Details$/ }).all())
    await summary.click();
}

async function openExports(page: Page) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const exports = page.getByRole("region", { name: "Export analytics" });
  await expect(exports).toBeVisible();
  return exports;
}

async function download(page: Page, format: "CSV" | "JSON") {
  const link = page.getByRole("link", { name: `Download ${format}`, exact: true });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  if (!href) throw new Error("Missing snapshot download URL.");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    link.click({ timeout: 10_000 }),
  ]);
  expect(file.suggestedFilename()).toMatch(
    new RegExp(`^wallie-analytics-[a-f0-9-]+\\.${format.toLowerCase()}$`),
  );
  return { href, bytes: await readFile(await file.path()) };
}

function parseCsv(bytes: Buffer) {
  const [header = "", ...lines] = bytes.toString("utf8").trimEnd().split("\r\n");
  const keys = header.split(",");
  return lines.map((line) => {
    const cells = [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/gu)];
    expect(cells).toHaveLength(keys.length);
    return Object.fromEntries(
      keys.map((key, index) => [key, cells[index]?.[1]?.replaceAll('""', '"')]),
    );
  });
}

function csvRecord(value: string | undefined): unknown {
  if (!value) throw new Error("Missing CSV record.");
  return JSON.parse(value);
}

test.use({ actionTimeout: 15_000 });

test("factory outcome release reconciles the signed-in Analytics report and private snapshots", async ({
  baseURL,
  browser,
  page,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_OUTCOMES_E2E !== "1",
    "Requires a disposable local Supabase stack.",
  );
  test.setTimeout(120_000);
  const fixture = await seedFactoryOutcomeRelease(baseURL);
  const managerContext = await browser.newContext({ baseURL: fixture.app });
  const workspace = `/w/${fixture.slug}`;
  const scope = {
    factory: fixture.factoryId,
    from: fixture.from,
    to: fixture.to,
    compare: "previous",
    dimension: "source",
    environment: "production",
  };
  const search = new URLSearchParams(scope);
  const analytics = `${workspace}/analytics?${search}`;
  const evidence = page.getByRole("region", { name: "Evidence", exact: true });
  const deliveryCost = formatUsd(fixture.expected.costPerObservedMergeUsd, { precision: "cents" });
  const mergeLead = formatDuration(fixture.expected.mergeMedianSeconds);
  const deliveryLead = formatDuration(fixture.expected.deploymentMedianSeconds);
  const requestCount = fixture.expected.mergeMeasured + fixture.expected.mergeUnknown;

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, `${workspace}/sessions?factory=${fixture.factoryId}`, {
      baseURL: fixture.app,
      email: fixture.viewerEmail,
    });
    await page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Insights", exact: true })
      .click();
    await expect(page.getByRole("combobox", { name: "Factory", exact: true })).toHaveAttribute(
      "data-value",
      fixture.factoryId,
    );
    await page.goto(analytics);
    await expect(page).toHaveURL(analytics);
    await expect(
      page.getByRole("region", { name: "Data health", exact: true }).getByText("Current", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(tile(page, "Median time to merge")).toContainText(mergeLead);
    await expect(tile(page, "Median time to deploy")).toContainText(deliveryLead);
    await expect(tile(page, "Cost per merged PR")).toContainText(deliveryCost);
    await expect(tile(page, "Cost per merged PR")).toContainText("Partial");
    await expect(tile(page, "Merged PRs")).toContainText(
      String(fixture.expected.observedMergeCount),
    );
    await expect(tile(page, "Merged PRs")).toContainText("Not compared:");
    await expect(
      page.getByRole("heading", { name: "Analytics", exact: true, level: 1 }),
    ).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(scope);

    const phases = page.getByRole("table", { name: /^Recorded time by phase/ });
    for (const [key, label] of [
      ["queued", "Queued"],
      ["active", "Agent working"],
      ["blocked", "Waiting on clarification"],
      ["review", "Waiting on review"],
      ["delivery", "Approved, waiting to merge"],
      ["unknown", "Not classified"],
    ] as const) {
      await expect(phases.getByRole("row", { name: new RegExp(`^${label}`) })).toContainText(
        formatDuration(fixture.expected.phaseSeconds[key]),
      );
    }
    await expect(page.getByRole("region", { name: "What it costs" })).toContainText(
      formatUsd(fixture.expected.knownCostUsd, { precision: "cents" }),
    );
    const throughput = page.getByRole("region", { name: "What produced the merges" });
    const bucket = (label: string) =>
      throughput
        .getByRole("row", { name: new RegExp(`^${label}`) })
        .getByRole("cell")
        .first();
    await expect(bucket("Browser")).toContainText(String(fixture.expected.browserAttributedMerges));
    await expect(bucket("Source not recorded")).toContainText(
      String(fixture.expected.unknownSourceMerges),
    );
    await expect(page.getByRole("list", { name: "This period: revert outcomes" })).toContainText(
      new RegExp(`Window still open\\s*${fixture.expected.immatureRevertCount}`),
    );
    await screenshot(page, info, "02-outcome-analytics-light");

    await phases.getByRole("link", { name: "Queued", exact: true }).press("Enter");
    await page.getByRole("link", { name: /^Previous \d+ days$/ }).press("Enter");
    await expect(page).toHaveURL(/[?&]period=compare(?:&|#|$)/);
    await expect(evidence.getByRole("link", { name: "Session #72", exact: true })).toBeVisible();
    await expect(evidence.getByRole("link", { name: "Session #71", exact: true })).toHaveCount(0);
    await page.goto(`${analytics}&metric=flow&facet=active`);
    const intervals = evidence.getByText("Lifecycle observations", { exact: true });
    await expect(intervals).toHaveCount(3);
    await openEvidenceDetails(evidence);
    for (const interval of await intervals.all()) await interval.click({ timeout: 10_000 });
    for (const runId of [fixture.failedRunId, fixture.estimatedRunId, fixture.producingRunId]) {
      await expect(
        evidence.locator(`a[href="${workspace}/runs/${runId}?attempt=1"]`).first(),
      ).toBeVisible();
    }

    await page.goto(`${analytics}&metric=merge&facet=measured`);
    const spread = page.getByRole("list", { name: "Spread" });
    await expect(spread).toContainText(formatDuration(7200));
    await expect(spread).toContainText(mergeLead);
    await expect(spread).toContainText(formatDuration(21060));
    await expect(spread).toContainText(formatDuration(21600));

    await page.goto(analytics);
    await page
      .getByRole("region", { name: "Sessions started in this period" })
      .getByRole("link", { name: "Deployed to production", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(/[?&]metric=deployment(?:&|#|$)/);
    await expect(page).toHaveURL(/[?&]facet=measured(?:&|#|$)/);
    await expect(evidence).toContainText(fixture.requestObservationId);
    await expect(evidence).toContainText(fixture.mergeObservationId);
    await expect(evidence).toContainText(fixture.deploymentObservationId);
    const delivered = evidence.getByRole("link", {
      name: `Session #${fixture.deliveredSessionNumber}`,
      exact: true,
    });
    await expect(delivered).toHaveAttribute(
      "href",
      `${workspace}/sessions/${fixture.deliveredSessionNumber}`,
    );
    await expect(
      evidence.getByRole("link", { name: `Session #${fixture.unknownSessionNumber}`, exact: true }),
    ).toHaveCount(0);
    await screenshot(page, info, "03-outcome-deployment-evidence");
    await delivered.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/sessions/${fixture.deliveredSessionNumber}$`));
    await expect(
      page.getByText("Ship invoice reconciliation", { exact: true }).first(),
    ).toBeVisible();

    await page.goto(`${analytics}&metric=merge&facet=unknown`);
    await expect(
      evidence.getByRole("link", { name: `Session #${fixture.unknownSessionNumber}`, exact: true }),
    ).toBeVisible();
    await expect(
      evidence.getByRole("link", {
        name: `Session #${fixture.deliveredSessionNumber}`,
        exact: true,
      }),
    ).toHaveCount(0);

    await page.goto(`${analytics}&metric=delivery-cost&facet=unavailable`);
    await expect(evidence.getByRole("link", { name: /^Open run · attempt / })).toHaveAttribute(
      "href",
      `${workspace}/runs/${fixture.failedRunId}?attempt=1`,
    );
    await expect(
      evidence.locator(`a[href^="${workspace}/runs/${fixture.producingRunId}"]`),
    ).toHaveCount(0);

    await page.goto(analytics);
    await throughput.getByRole("link", { name: "Browser", exact: true }).press("Enter");
    await expect(
      evidence.getByText("Credential and budget details are restricted to factory managers.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(evidence.getByRole("link", { name: /^Open run · attempt / })).toHaveAttribute(
      "href",
      `${workspace}/runs/${fixture.producingRunId}?attempt=1`,
    );
    await expect(evidence).toContainText(fixture.mergeObservationId);
    await expect(evidence).toContainText(fixture.browserRequestReceiptId);
    await page.goto(analytics);
    await throughput.getByRole("link", { name: "Source not recorded", exact: true }).press("Enter");
    await expect(
      evidence.locator(`a[href^="${workspace}/runs/${fixture.producingRunId}"]`),
    ).toHaveCount(0);
    await expect(evidence.getByRole("link", { name: "Session #81", exact: true })).toBeVisible();

    await page.goto(analytics);
    await throughput.getByRole("link", { name: "Model", exact: true }).click();
    await expect(page).toHaveURL(/[?&]dimension=model(?:&|#|$)/);
    await expect(bucket("gpt-5.5")).toContainText("1");
    await expect(bucket("No linked run")).toContainText("3");
    await throughput.getByRole("link", { name: "gpt-5.5", exact: true }).press("Enter");
    await expect(evidence.getByRole("link", { name: /^Open run · attempt / })).toHaveAttribute(
      "href",
      `${workspace}/runs/${fixture.producingRunId}?attempt=1`,
    );
    await expect(evidence).toContainText(fixture.mergeObservationId);
    await page.goto(
      `${workspace}/analytics?${new URLSearchParams({ ...scope, dimension: "model" })}`,
    );
    await throughput.getByRole("link", { name: "Person", exact: true }).click();
    await expect(page).toHaveURL(/[?&]dimension=person(?:&|#|$)/);
    await expect(bucket("Morgan Example · Owner")).toContainText("4");

    await page.goto(`${analytics}&metric=revert&facet=ambiguous`);
    await expect(evidence).toContainText(fixture.ambiguousRevertMergeId);
    await expect(evidence).not.toContainText(fixture.verifiedRevertMergeId);
    await screenshot(page, info, "04-outcome-ambiguous-revert");
    await page.goto(`${analytics}&metric=revert&facet=verified`);
    await expect(evidence).toContainText(fixture.verifiedRevertMergeId);
    await expect(evidence).not.toContainText(fixture.ambiguousRevertMergeId);
    await expect(evidence).toContainText(fixture.revertCoverageId);
    await openEvidenceDetails(evidence);
    await evidence
      .getByText("Revert relationship observations", { exact: true })
      .click({ timeout: 10_000 });
    const relationshipId = evidence.getByText(fixture.verifiedRelationshipId, { exact: true });
    await expect(relationshipId).toBeHidden();
    await evidence
      .locator("details")
      .filter({ has: page.getByText(fixture.verifiedRelationshipId, { exact: true }) })
      .last()
      .locator(":scope > summary")
      .click();
    await expect(relationshipId).toBeVisible();

    await page.goto(analytics);
    const exports = await openExports(page);
    await exports.getByRole("button", { name: "Create snapshot", exact: true }).click();
    const json = await download(page, "JSON");
    const csv = await download(page, "CSV");
    const firstDocument: unknown = JSON.parse(json.bytes.toString("utf8"));
    const first = snapshot.parse(firstDocument);
    assertFactoryOutcomeExportReconciles(firstDocument);
    expect(first).toMatchObject({ workspaceId: fixture.workspaceId, factoryId: fixture.factoryId });
    expect(Date.parse(first.filters.from)).toBe(Date.parse(fixture.from));
    expect(Date.parse(first.filters.to)).toBe(Date.parse(fixture.to));
    const [primary, previous] = first.periods;
    expect(primary.key).toBe("primary");
    expect(previous.key).toBe("comparison");
    expect(Date.parse(previous.window.from)).toBe(Date.parse(fixture.comparisonFrom));
    expect(Date.parse(primary.window.from)).toBe(Date.parse(first.filters.from));
    expect(Date.parse(primary.window.to)).toBe(Date.parse(first.filters.to));
    expect(Date.parse(previous.window.to)).toBe(Date.parse(primary.window.from));
    expect(primary.rolesVisibility).toBe("redacted");
    const inconsistent = structuredClone(first);
    const throughput = z
      .looseObject({ observedMergeCount: z.number() })
      .parse(primary.summaries.throughput);
    inconsistent.periods[0].summaries.throughput = {
      ...throughput,
      observedMergeCount: throughput.observedMergeCount + 1,
    };
    expect(() => assertFactoryOutcomeExportReconciles(inconsistent)).toThrow(/canonical merges/);
    expect(primary.summaries).toMatchObject({
      flow: {
        metricRevisions: { workflow_flow: 1, request_to_merge: 1, request_to_deployment: 1 },
        merge: {
          total: requestCount,
          measured: fixture.expected.mergeMeasured,
          unknown: fixture.expected.mergeUnknown,
          distribution: {
            minSeconds: 7200,
            p50Seconds: fixture.expected.mergeMedianSeconds,
            p95Seconds: 21060,
            maxSeconds: 21600,
          },
        },
        deployment: {
          total: requestCount,
          measured: fixture.expected.deploymentMeasured,
          unknown: requestCount - fixture.expected.deploymentMeasured,
          distribution: { p50Seconds: fixture.expected.deploymentMedianSeconds },
        },
      },
      cost: {
        mergeCohort: { observedMergeCount: fixture.expected.observedMergeCount },
        costs: {
          delivery: {
            metricRevision: 1,
            knownCostUsd: fixture.expected.knownCostUsd,
            knownCostPerObservedMergeUsd: fixture.expected.costPerObservedMergeUsd,
            unavailableAttempts: fixture.expected.unavailableAttempts,
            ratioState: "partial",
          },
        },
      },
      throughput: { metricRevision: 1, observedMergeCount: fixture.expected.observedMergeCount },
      revert: {
        metricRevision: 1,
        coveredMatureCount: fixture.expected.matureCoveredCount,
        revertedCoveredCount: fixture.expected.revertedCoveredCount,
        ambiguousCount: fixture.expected.ambiguousRevertCount,
        immatureCount: fixture.expected.immatureRevertCount,
        revertRate: fixture.expected.revertRate,
      },
    });
    expect(previous.summaries).toMatchObject({
      throughput: { observedMergeCount: fixture.expected.previousObservedMergeCount },
      cost: {
        costs: {
          delivery: { ratioState: "no_observed_merges", knownCostPerObservedMergeUsd: null },
        },
      },
    });
    expect(primary.evidence.deployment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: fixture.deliveredSessionId,
          status: "measured",
          seconds: fixture.expected.deploymentMedianSeconds,
          requestObservationId: fixture.requestObservationId,
          mergeObservationId: fixture.mergeObservationId,
          deploymentObservationId: fixture.deploymentObservationId,
        }),
      ]),
    );
    expect(
      primary.evidence.deployment.some(
        (row) => row.deploymentObservationId === fixture.unlinkedDeploymentObservationId,
      ),
    ).toBe(false);
    expect(primary.evidence.merge).toContainEqual(
      expect.objectContaining({
        sessionId: fixture.unknownSessionId,
        status: "unknown",
        seconds: null,
      }),
    );
    expect(primary.evidence.deliveryCost).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          run_id: fixture.failedRunId,
          cost_state: "unavailable",
          cost_usd: null,
        }),
      ]),
    );
    expect(primary.evidence.revert).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          originalMergeId: fixture.verifiedRevertMergeId,
          hasVerifiedRevert: true,
          status: "covered",
        }),
        expect.objectContaining({
          originalMergeId: fixture.ambiguousRevertMergeId,
          status: "ambiguous",
        }),
      ]),
    );
    expect(
      primary.evidence.throughput.every(
        (row) =>
          row.credentialOwnerMemberId == null &&
          row.credentialOwnerServicePrincipalId == null &&
          row.budgetPayerMemberId == null,
      ),
    ).toBe(true);
    const csvRows = parseCsv(csv.bytes);
    for (const snapshotPeriod of first.periods) {
      const rows = csvRows.filter((row) => row.period === snapshotPeriod.key);
      const csvSummaries = Object.fromEntries(
        rows
          .filter((row) => row.record_type === "summary")
          .map((row) => [row.metric, csvRecord(row.record_json)]),
      );
      expect(csvSummaries).toEqual(snapshotPeriod.summaries);
      for (const [metric, facts] of Object.entries(snapshotPeriod.evidence)) {
        expect(
          rows
            .filter((row) => row.record_type === "observation" && row.metric === metric)
            .map((row) => csvRecord(row.record_json)),
        ).toEqual(facts);
      }
    }
    const csvDeployment = csvRows.find(
      (row) =>
        row.record_type === "observation" &&
        row.metric === "deployment" &&
        row.observation_id === fixture.deploymentObservationId,
    );
    expect(csvDeployment).toMatchObject({
      snapshot_id: first.id,
      workspace_id: fixture.workspaceId,
      factory_id: fixture.factoryId,
      period: "primary",
      from_inclusive: primary.window.from,
      to_exclusive: primary.window.to,
      metric_revision: "1",
      roles_visibility: "redacted",
    });
    expect(Number(csvDeployment?.elapsed_seconds)).toBe(fixture.expected.deploymentMedianSeconds);
    expect(
      csvRows.filter((row) => row.record_type === "summary" && row.metric === "throughput"),
    ).toHaveLength(2);
    for (const href of [json.href, csv.href]) {
      const privateDownload = await page.request.get(href);
      expect(privateDownload.ok()).toBe(true);
      expect(privateDownload.headers()["cache-control"]).toBe("private, no-store");
      expect(privateDownload.headers()["content-disposition"]).toMatch(/^attachment;/);
    }
    await screenshot(page, info, "05-outcome-private-exports");

    const owner = await managerContext.newPage();
    await signInViaMagicLink(owner, analytics, { baseURL: fixture.app, email: fixture.ownerEmail });
    expect((await owner.request.get(json.href)).status()).toBe(404);
    const otherPath = json.href
      .replace(`/workspaces/${fixture.workspaceId}/`, `/workspaces/${fixture.otherWorkspaceId}/`)
      .replace(`/factories/${fixture.factoryId}/`, `/factories/${fixture.otherFactoryId}/`);
    expect((await page.request.get(otherPath)).status()).toBe(404);
    expect((await owner.request.get(otherPath)).status()).toBe(404);
    await page.goto(`/w/${fixture.otherWorkspaceSlug}/analytics`);
    await expect(page.getByRole("region", { name: "Export analytics" })).toHaveCount(0);
    const siblingPath = json.href.replace(
      `/factories/${fixture.factoryId}/`,
      `/factories/${fixture.siblingFactoryId}/`,
    );
    expect((await page.request.get(siblingPath)).status()).toBe(404);
    await page.goto(
      `${workspace}/analytics?${new URLSearchParams({ ...scope, factory: fixture.siblingFactoryId })}`,
    );
    await expect(
      page.getByRole("heading", { name: "Factory unavailable", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Export analytics" })).toHaveCount(0);

    await fixture.observeSiblingPendingRequest();
    await page.goto(analytics);
    await expect(
      page.getByRole("region", { name: "Data health", exact: true }).getByText("Current", {
        exact: true,
      }),
    ).toBeVisible();

    const correction = await fixture.applyLateCorrection();
    await fixture.drainProjections();
    await page.goto(analytics);
    await expect(tile(page, "Median time to merge")).toContainText(
      formatDuration(fixture.expected.correctedMergeMedianSeconds),
    );
    await expect(tile(page, "Median time to deploy")).toContainText(
      formatDuration(fixture.expected.correctedDeploymentMedianSeconds),
    );
    await expect(tile(page, "Merged PRs")).toContainText(
      String(fixture.expected.observedMergeCount),
    );
    expect(await (await page.request.get(json.href)).body()).toEqual(json.bytes);
    expect(await (await page.request.get(csv.href)).body()).toEqual(csv.bytes);
    await expect(
      page
        .getByRole("table", { name: /^Recorded time by phase/ })
        .getByRole("row", { name: /^Approved, waiting to merge/ }),
    ).toContainText(formatDuration(fixture.expected.correctedDeliveryPhaseSeconds));
    await page.goto(`${analytics}&metric=deployment&facet=measured`);
    await expect(evidence).toContainText(correction.mergeObservationId);
    await expect(evidence).toContainText(correction.deploymentObservationId);
    await expect(evidence).not.toContainText(fixture.deploymentObservationId);

    await page.goto(analytics);
    await (await openExports(page))
      .getByRole("button", { name: "Create snapshot", exact: true })
      .click();
    const nextJson = await download(page, "JSON");
    const nextDocument: unknown = JSON.parse(nextJson.bytes.toString("utf8"));
    const next = snapshot.parse(nextDocument);
    assertFactoryOutcomeExportReconciles(nextDocument);
    expect(next.id).not.toBe(first.id);
    expect(next.periods[0].evidence.deployment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: fixture.deliveredSessionId,
          mergeObservationId: correction.mergeObservationId,
          deploymentObservationId: correction.deploymentObservationId,
          seconds: fixture.expected.correctedDeploymentMedianSeconds,
        }),
      ]),
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(analytics);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const menu = page.getByRole("button", { name: "Workspace navigation: Insights" });
    await menu.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    await expect(drawer.getByRole("link", { name: "Insights", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(tile(page, "Median time to deploy")).toContainText(
      formatDuration(fixture.expected.correctedDeploymentMedianSeconds),
    );
    await screenshot(page, info, "06-outcome-analytics-dark-mobile");
  } finally {
    try {
      await managerContext.close();
    } finally {
      await fixture.cleanup();
    }
  }
});
