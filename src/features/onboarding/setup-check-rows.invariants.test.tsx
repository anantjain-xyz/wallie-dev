import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  onboardingData,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import {
  buildRuntimeReadiness,
  buildVerifyChecklist,
  type VerifyChecklistItem,
} from "@/features/onboarding/runtime-readiness";
import {
  buildSetupCheckRows,
  type SetupCheckTableRow,
} from "@/features/onboarding/setup-check-rows";
import { setupCheckStatus, setupCheckWaitingOn } from "@/features/onboarding/setup-check-status";
import { SetupCheckTable } from "@/features/onboarding/setup-check-table";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

type Data = ReturnType<typeof onboardingData>;

/** Setup states: a ready or fresh workspace with any steps done and the runtime step skipped or not. */
const setup = fc
  .record({
    completed: fc.subarray([...WORKSPACE_ONBOARDING_STEPS]),
    agentSaved: fc.boolean(),
    check: fc.constantFrom(null, "running" as const, "success" as const, "error" as const),
    github: fc.boolean(),
    ready: fc.boolean(),
    skipsRuntime: fc.boolean(),
  })
  .map(({ agentSaved, check, completed, github, ready, skipsRuntime }) => {
    const data = ready ? verificationData() : onboardingData();
    data.onboarding.completedSteps = completed;
    data.onboarding.skippedSteps = skipsRuntime ? ["runtime"] : [];
    data.setupHealth.agentConfig.configured = agentSaved;
    data.setupHealth.githubInstallation.connected = github;
    data.setupHealth.latestSandboxCapabilityCheck = check && verificationCheck(check);
    return data;
  });
function skippingLinear(data: Data) {
  const copy = structuredClone(data);
  copy.onboarding.completedSteps = data.onboarding.completedSteps.filter(
    (step) => step !== "linear",
  );
  copy.onboarding.skippedSteps = [...data.onboarding.skippedSteps, "linear"];
  return copy;
}
function withLinearKey(data: Data, configured: boolean) {
  const copy = structuredClone(data);
  copy.setupHealth.linearKey = {
    configured,
    status: configured ? "present" : "missing",
    updatedAt: configured ? "2026-05-16T18:00:00.000Z" : null,
  };
  return copy;
}

function settingsStatus(data: Data, id: VerifyChecklistItem["id"]) {
  const checklist = buildVerifyChecklist({
    agentConfig: data.agentConfig,
    health: data.setupHealth,
    mode: "settings",
    onboarding: data.onboarding,
  });
  const item = checklist.find((candidate) => candidate.id === id)!;
  return { item, status: setupCheckStatus(item, data, setupCheckWaitingOn(item, checklist)) };
}
const agentReadiness = (data: Data) =>
  buildRuntimeReadiness({
    ...data.setupHealth,
    agentConfig: data.agentConfig,
    primaryRepositoryId: data.setupHealth.primaryRepositoryProfile.repositoryId,
  });
const tonesOf = (rows: SetupCheckTableRow[]) =>
  rows.map((row) => {
    const table = <SetupCheckTable canManage onOpenStep={() => undefined} rows={[row]} />;
    return renderToStaticMarkup(table).match(/data-tone="(\w+)"/)![1];
  });

describe("Linear in the setup checks", () => {
  // Fix: ae4acf3a (#416)
  it("never warns about or waits for a Linear that was skipped, in the setup checks and the agent requirements", () => {
    fc.assert(
      fc.property(setup, (state) => {
        const without = withLinearKey(skippingLinear(state), false);
        const row = buildSetupCheckRows(without).find(({ id }) => id === "linear")!;
        expect([row.status, row.action]).toEqual(["skipped", null]);
        expect(row.label).toMatch(/optional/i);
        expect(["neutral", "subdued"]).toContain(tonesOf([row])[0]);
        // Everything else reads as it would with Linear connected.
        const others = (data: Data) =>
          buildSetupCheckRows(data).filter(({ id }) => id !== "linear");
        expect(others(without)).toEqual(others(withLinearKey(without, true)));
        expect(JSON.stringify(agentReadiness(without))).not.toMatch(/linear/i);
      }),
      { numRuns: 60 },
    );
  });

  // Fix: ae4acf3a (#416)
  it("never warns in the Settings checks about a Linear that was skipped", () => {
    fc.assert(
      fc.property(setup, (state) => {
        const without = withLinearKey(skippingLinear(state), false);
        const { item, status } = settingsStatus(without, "linear");
        expect([item.passed, status]).toEqual([true, "skipped"]);
      }),
      { numRuns: 60 },
    );
  });

  // Fix: 12218569 (#211)
  it("is never shown as done or saved without a Linear key, whatever steps were completed", () => {
    fc.assert(
      fc.property(setup, fc.boolean(), (state, skipped) => {
        const without = withLinearKey(skipped ? skippingLinear(state) : state, false);
        const row = buildSetupCheckRows(without).find(({ id }) => id === "linear")!;
        expect(row.status).not.toBe("done");
        expect(tonesOf([row])).not.toContain("success");
        expect(row.description).not.toMatch(/saved|routing/i);
        expect(settingsStatus(without, "linear").status).not.toBe("done");
      }),
      { numRuns: 60 },
    );
  });
});

describe("the sandbox check in setup", () => {
  // Fix: 598544d9 (#118)
  it("is danger exactly when the last check failed and success exactly when it passed", () => {
    const tones = { error: "danger", none: "warning", running: "progress", success: "success" };
    for (const check of ["error", "running", "success", null] as const) {
      const data = verificationData();
      data.setupHealth.latestSandboxCapabilityCheck = check && verificationCheck(check);
      const rows = buildSetupCheckRows(data).filter(({ id }) => id === "sandbox");
      expect(tonesOf(rows), `${check}`).toEqual([tones[check ?? "none"]]);
    }
  });
});
