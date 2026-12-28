import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";

import { ImprovementQualification } from "./improvement-qualification";
import {
  holdoutExperimentId,
  receipt,
  suites,
  targetedExperimentId,
  unfinishedReceipt,
} from "./improvement-qualification.fixtures";

function qualification(
  receiptValue: FactoryImprovementValidationReceipt | null | undefined,
  canManage = true,
) {
  return renderToStaticMarkup(
    <ImprovementQualification
      baseActivationNumber={3}
      canManage={canManage}
      factoryId="fixture-factory"
      receipt={receiptValue}
      suites={suites}
      workspaceSlug="test"
    />,
  );
}

it("shows both pinned comparisons with links to their benchmark pages", () => {
  const html = qualification(receipt("qualified"));
  expect(html).toContain('id="benchmark-qualification"');
  expect(html).toContain("Qualified");
  expect(html).toContain(
    `/targeted-suite/comparisons/${targetedExperimentId}?factory=fixture-factory`,
  );
  expect(html).toContain(
    `/held-out-suite/comparisons/${holdoutExperimentId}?factory=fixture-factory`,
  );
  expect(html).toContain("Fixture targeted suite");
  expect(html).toContain("6 of 6");
  expect(html).toContain("As of");
});

it("falls back to plain labels when a suite name could not be read", () => {
  const html = renderToStaticMarkup(
    <ImprovementQualification
      baseActivationNumber={3}
      canManage
      factoryId="fixture-factory"
      receipt={receipt("qualified")}
      suites={new Map()}
      workspaceSlug="test"
    />,
  );
  expect(html).toContain("Suite name unavailable");
  expect(html).not.toContain("/comparisons/");
});

it("keeps not run, unavailable and restricted distinct", () => {
  expect(qualification(null)).toContain("Not run yet.");
  expect(qualification(undefined)).toContain("Could not load qualification");
  const restricted = qualification(receipt("qualified"), false);
  expect(restricted).toContain("Factory managers can see qualification results");
  expect(restricted).not.toContain("/comparisons/");
});

it.each([
  ["inconclusive", true, "Qualifying"],
  ["inconclusive", false, "Inconclusive"],
  ["failed", false, "Failed"],
  ["stale", false, "A newer proposal revision exists."],
] as const)("labels %s receipts by pending work (%s)", (status, pending, expected) => {
  expect(qualification(receipt(status, pending))).toContain(expected);
});

it.each([
  ["active", "Qualifying"],
  ["paused", "Paused"],
] as const)("labels unfinished %s comparisons %s, not inconclusive", (scheduleState, label) => {
  const html = qualification(unfinishedReceipt(scheduleState));
  expect(html).not.toContain("Inconclusive");
  // The section header and both rows.
  expect(html.match(new RegExp(`>${label}<`, "g"))).toHaveLength(3);
  expect(html).not.toContain("enough independent tasks");
});

it("shows a canceled comparison as inconclusive even if a trial is still stopping", () => {
  const value = receipt("inconclusive", true);
  value.targeted.scheduleState = "canceled";
  value.targeted.reasons.push("schedule_canceled");
  const html = qualification(value);
  expect(html).toContain("A comparison schedule was canceled.");
  expect(html).not.toContain("Qualifying");
});

it("shows a candidate pass-rate gain as a rise", () => {
  const value = receipt("qualified");
  value.targeted = {
    ...value.targeted,
    baseline: { ...value.targeted.baseline, passRateBps: 5000 },
    candidate: { ...value.targeted.candidate, passRateBps: 8000 },
  };
  const html = qualification(value);
  expect(html).toContain("50% → 80%");
  expect(html).toContain("↑");
  expect(html).not.toContain("↓");
});

it("shows stored thresholds and allowances at basis-point precision", () => {
  const value = receipt("failed");
  value.thresholds = {
    ...value.thresholds,
    minimumCandidatePassRateBps: 9049,
    maxPassRateDropBps: 4,
    maxMeanCostIncreaseBps: 1000,
  };
  value.targeted = {
    ...value.targeted,
    candidate: { ...value.targeted.candidate, meanCostUsd: 0.05502 },
  };
  const html = qualification(value);
  expect(html).toContain("90.49%");
  expect(html).toContain("0.04 pts");
  expect(html).toContain("over the limit");
});
