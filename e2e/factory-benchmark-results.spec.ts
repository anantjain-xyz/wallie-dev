import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import {
  benchmarkComparisonExportManifestSchema,
  benchmarkComparisonExportPageSchema,
  benchmarkComparisonSchema,
} from "@/lib/factory-benchmarks/comparison-contracts";
import { signInViaMagicLink } from "./helpers/auth";
import { checked, seedBenchmarkResults } from "./helpers/factory-benchmark-results";

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: "disabled", caret: "hide" });
  await info.attach(name, { path, contentType: "image/png" });
}

async function downloadJson(page: Page, link: Locator) {
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toMatch(/\.json$/);
  return readFile(await download.path(), "utf8");
}

test("comparison pages and immutable exports reconcile every frozen trial", async ({
  baseURL,
  page,
}, info) => {
  test.skip(
    process.env.WALLIE_FACTORY_BENCHMARKS_E2E !== "1",
    "Requires a disposable loopback Supabase project.",
  );
  test.setTimeout(120_000);
  const fixture = await seedBenchmarkResults(baseURL);
  const { admin, saved, experimentId, sourceId, candidateId, sourceModel, candidateModel } =
    fixture;
  try {
    const suitePath = `/w/${fixture.slug}/benchmarks/${saved.suiteId}?factory=${fixture.factoryId}&revision=${saved.suiteRevisionId}`;
    const endpoint = `/api/workspaces/${fixture.workspaceId}/factories/${fixture.factoryId}/benchmarks/experiments/${experimentId}`;
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await signInViaMagicLink(page, suitePath, { baseURL: fixture.app, email: fixture.ownerEmail });
    const savedComparison = page
      .locator("#frozen-comparisons")
      .getByRole("link", { name: /^Comparison from / });
    await expect(savedComparison).toHaveCount(1);
    await savedComparison.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Comparison of 2 configurations", level: 1 }),
    ).toBeVisible();
    // Four of 40 compared trials ended, so the page reports progress, not a result.
    await expect(
      page.getByRole("heading", {
        name: /^No recommendation yet: 36 of 40 trials are still to run\.$/,
      }),
    ).toBeVisible();

    const configurations = page.getByRole("table", {
      name: "Progress by configuration",
      exact: true,
    });
    await expect(configurations.getByRole("row")).toHaveCount(3);
    await expect(configurations.getByText(sourceModel, { exact: true })).toBeVisible();
    await expect(configurations.getByText(candidateModel, { exact: true })).toBeVisible();

    const details = page.locator("#result-exports");
    await expect(
      details.getByRole("link", { name: "Invoice benchmark snapshot · Revision 1", exact: true }),
    ).toBeVisible();
    const fact = (label: string) =>
      details
        .locator("dt")
        .filter({ hasText: new RegExp(`^${label}$`) })
        .locator("+ dd");
    await expect(fact("Trials")).toHaveText("80 planned · 40 compared · 40 excluded");
    await expect(fact("Repeats")).toHaveText("20 per task and configuration");
    await expect(details.getByText(/^\$0\.\d\d measured$/)).toBeVisible();
    await expect(
      details.getByText(/\$0\.30 estimated · \d+ trials? with unavailable cost\./),
    ).toBeVisible();
    await expect(details.getByText(/Budget reserves are not charges\./)).toBeVisible();

    const table = page.getByRole("table", { name: "Frozen trials" });
    await expect(table.getByText("Trial pins", { exact: true })).toHaveCount(0);
    await capture(page, info, "benchmark-comparison-results-desktop");

    const shownIds: string[] = [];
    let afterTrialId: string | undefined;
    for (let index = 0; index < 4; index += 1) {
      const query = new URLSearchParams({ limit: "24" });
      if (afterTrialId) query.set("afterTrialId", afterTrialId);
      const response = await page.request.get(`${endpoint}/comparison?${query}`);
      expect(response.ok(), await response.text()).toBeTruthy();
      const report = benchmarkComparisonSchema.parse(await response.json());
      const rows = table.locator("tbody tr");
      await expect(rows).toHaveCount(report.trialRows.length);
      const trialIdOf = (elements: Element[]) =>
        elements.map((row) => row.querySelector("th a")?.id.replace(/^trial-/, "") ?? "");
      const ids = await rows.evaluateAll(trialIdOf);
      expect(ids).toEqual(report.trialRows.map(({ trialId }) => trialId));
      shownIds.push(...ids);

      if (index === 0) {
        const [trial] = report.trialRows;
        const configuration = report.candidates.find(
          ({ candidateKey }) => candidateKey === trial.candidateKey,
        );
        if (!configuration) throw new Error("The first trial has no frozen configuration.");
        const offPageUrl = new URL(page.url());
        offPageUrl.searchParams.set("afterFrontierCandidateKey", configuration.candidateKey);
        await page.goto(offPageUrl.toString());
        await expect(configurations.getByRole("row")).toHaveCount(2);
        await expect(
          configurations.getByText(configuration.plannedModel, { exact: true }),
        ).toHaveCount(0);
        // A trial keeps its configuration's name when that configuration is
        // on another page of the configuration table.
        await expect(rows.first().locator("th a")).toHaveId(`trial-${trial.trialId}`);
        await expect(
          rows.first().getByText(configuration.plannedModel, { exact: true }),
        ).toBeVisible();
        await expect(
          rows.first().getByText(`Repeat ${trial.repetition} of 20`, { exact: true }),
        ).toBeVisible();
        await page.getByRole("link", { name: "First configurations", exact: true }).click();
        await expect(configurations.getByRole("row")).toHaveCount(3);
      }

      const next = page.getByRole("link", { name: "Next trials", exact: true });
      if (report.nextCursor) {
        const cursor = report.nextCursor.trialId;
        await next.focus();
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL((url) => url.searchParams.get("afterTrialId") === cursor);
        await expect(rows.first().locator("th a")).not.toHaveId(`trial-${ids[0]}`);
        afterTrialId = cursor;
      } else {
        expect(index).toBe(3);
        await expect(next).toHaveCount(0);
      }
    }
    expect(shownIds).toHaveLength(80);
    expect(new Set(shownIds).size).toBe(80);

    const exports = page.locator("#result-exports");
    await exports.scrollIntoViewIfNeeded();
    const create = exports.getByRole("button", { name: "Create snapshot" });
    await create.focus();
    await page.keyboard.press("Enter");
    await expect(exports.getByRole("status")).toHaveText("Snapshot saved.");
    const manifestLink = exports.getByRole("link", {
      name: /^Download manifest of the snapshot taken /,
    });
    const manifestHref = await manifestLink.getAttribute("href");
    if (!manifestHref) throw new Error("The immutable result manifest link is missing.");
    const manifestBody = await downloadJson(page, manifestLink);
    const manifest = benchmarkComparisonExportManifestSchema.parse(JSON.parse(manifestBody));
    expect(manifest.trialIds).toEqual(shownIds);
    expect(manifest.summary).toMatchObject({
      experimentId,
      suite: { name: "Invoice benchmark snapshot", revisionId: saved.suiteRevisionId },
      repetitions: 20,
      counts: { planned: 80, eligible: 40, excluded: 40, terminal: 4, timedOut: 1, failed: 1 },
      candidateCount: 2,
      scorers: [{ id: saved.scorerRevisionId, revisionNumber: 1 }],
    });
    const showParts = exports.getByText("Trial rows · 3 parts", { exact: true });
    await showParts.focus();
    await page.keyboard.press("Enter");
    const partIds: string[] = [];
    const timedOutIds: string[] = [];
    for (const part of manifest.pages) {
      const body = await downloadJson(
        page,
        exports.getByRole("link", { name: `Download trial part ${part.ordinal}`, exact: true }),
      );
      expect(createHash("sha256").update(body, "utf8").digest("hex")).toBe(part.sha256);
      expect(Buffer.byteLength(body, "utf8")).toBe(part.sizeBytes);
      const parsed = benchmarkComparisonExportPageSchema.parse(JSON.parse(body));
      if (parsed.kind !== "trials") throw new Error("The trial export part had the wrong kind.");
      partIds.push(...parsed.trialRows.map(({ trialId }) => trialId));
      timedOutIds.push(
        ...parsed.trialRows
          .filter(({ status }) => status === "timed_out")
          .map(({ trialId }) => trialId),
      );
    }
    expect(partIds).toEqual(manifest.trialIds);
    expect(timedOutIds).toHaveLength(1);

    await exports.getByText("Configuration rows · 1 part", { exact: true }).click();
    const candidateIds: string[] = [];
    for (const part of manifest.candidatePages) {
      const body = await downloadJson(
        page,
        exports.getByRole("link", {
          name: `Download configuration part ${part.ordinal}`,
          exact: true,
        }),
      );
      expect(createHash("sha256").update(body, "utf8").digest("hex")).toBe(part.sha256);
      expect(Buffer.byteLength(body, "utf8")).toBe(part.sizeBytes);
      const parsed = benchmarkComparisonExportPageSchema.parse(JSON.parse(body));
      if (parsed.kind !== "candidates")
        throw new Error("The configuration export part had the wrong kind.");
      candidateIds.push(
        ...parsed.candidates.map(({ definitionRevisionId }) => definitionRevisionId),
      );
    }
    expect(candidateIds.sort()).toEqual([sourceId, candidateId].sort());

    checked(
      await admin.rpc("save_factory_benchmark_suite_revision", {
        p_workspace_id: fixture.workspaceId,
        p_factory_id: fixture.factoryId,
        p_actor_user_id: fixture.ownerId,
        p_name: "Renamed invoice suite",
        p_purpose: "regression",
        p_suite_id: saved.suiteId,
        p_expected_revision_id: saved.suiteRevisionId,
        p_task_revision_ids: saved.taskRevisionIds,
      }),
    );
    const repeated = await page.request.get(manifestHref);
    expect(repeated.headers()["cache-control"]).toBe("private, no-store");
    expect(await repeated.text()).toBe(manifestBody);
    const sibling = manifestHref.replace(fixture.factoryId, fixture.siblingFactoryId);
    expect((await page.request.get(sibling)).status()).toBe(404);
    await page.reload();
    await expect(manifestLink).toBeVisible();
    await expect(
      details.getByRole("link", { name: "Invoice benchmark snapshot · Revision 1", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(page, info, "benchmark-comparison-results-mobile-dark");
  } finally {
    await fixture.cleanup();
  }
});
