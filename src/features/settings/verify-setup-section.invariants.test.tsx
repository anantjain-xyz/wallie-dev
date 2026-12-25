// @vitest-environment jsdom

import { render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { verificationCheck, verificationData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { VerifySetupSection } from "@/features/settings/verify-setup-section";
import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";

vi.mock("./factory-settings", () => ({
  FactorySettingsHandoff: () => null,
  useFactorySettings: () => null,
}));
vi.mock("./sandbox-capability-section", () => ({ SandboxCapabilitySection: () => null }));

const PIPELINE_HREF = "/w/northwind/factory/pipeline";

type Setup = {
  provider: (typeof AGENT_PROVIDERS)[number];
  credentials: boolean;
  github: boolean;
  profile: boolean;
  repositorySetup: "ready" | "pr_open" | "error";
  pipeline: boolean;
  linear: "saved" | "skipped" | "missing";
  agent: "configured" | "skipped" | "missing";
  sandbox: "connected" | "error";
  check: "none" | "running" | "success" | "error" | "stale";
};

function settingsData(setup: Setup): SettingsPageData {
  const base = verificationData();
  const health = base.setupHealth;
  health.githubInstallation.connected = setup.github;
  health.codexConnection.connected = setup.credentials;
  health.primaryRepositoryProfile.configured = setup.profile;
  health.repositorySetup.status = setup.repositorySetup;
  health.defaultPipeline.configured = setup.pipeline;
  health.linearKey.configured = setup.linear === "saved";
  health.agentConfig.configured = setup.agent === "configured";
  health.sandboxConnection.connected = setup.sandbox === "connected";
  health.sandboxConnection.status = setup.sandbox;
  const check =
    setup.check === "none"
      ? null
      : verificationCheck(setup.check === "stale" ? "success" : setup.check);
  if (check && setup.check === "stale") check.sandboxConnectionRevision = "an-older-connection";
  health.latestSandboxCapabilityCheck = check;
  base.onboarding.completedSteps = [];
  base.onboarding.skippedSteps = [
    ...(setup.linear === "skipped" ? (["linear"] as const) : []),
    ...(setup.agent === "skipped" ? (["runtime"] as const) : []),
  ];
  return {
    ...base,
    agentConfig: { ...base.agentConfig, agent_provider: setup.provider },
    latestSandboxCapabilityCheck: check,
    usage: {
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 0,
      tokensUnavailable: false,
      costUnavailable: false,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    },
    workspace: { ...base.workspace, avatarPath: null, avatarUrl: null },
    workspaceInvitations: [],
  };
}

function withSection(setup: Setup, read: (section: HTMLElement) => void) {
  const view = render(
    <VerifySetupSection
      data={settingsData(setup)}
      pipelineRecoveryHref={PIPELINE_HREF}
      setData={vi.fn()}
      setFlashMessage={vi.fn()}
    />,
  );
  try {
    read(view.container);
  } finally {
    view.unmount();
  }
}

const rowsOf = (section: HTMLElement) =>
  [...section.querySelectorAll<HTMLElement>("tr[data-setup-check]")].map((row) => ({
    check: row.dataset.setupCheck ?? "",
    links: [...row.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    status: row.dataset.status,
  }));

// Each part is usually fine, so states with one or two problems are as common as broken ones.
const mostly = <T,>(good: T, ...bad: T[]) =>
  fc.oneof(
    { weight: 2, arbitrary: fc.constant(good) },
    { weight: 1, arbitrary: fc.constantFrom(...bad) },
  );
const setups: fc.Arbitrary<Setup> = fc.record({
  provider: fc.constantFrom(...AGENT_PROVIDERS),
  credentials: fc.boolean(),
  github: mostly(true, false),
  profile: mostly(true, false),
  repositorySetup: mostly<Setup["repositorySetup"]>("ready", "pr_open", "error"),
  pipeline: mostly(true, false),
  linear: fc.constantFrom<Setup["linear"]>("saved", "skipped", "missing"),
  agent: fc.constantFrom<Setup["agent"]>("configured", "skipped", "missing"),
  sandbox: mostly<Setup["sandbox"]>("connected", "error"),
  check: fc.constantFrom<Setup["check"]>("none", "running", "success", "error", "stale"),
});

describe("Verify setup section", () => {
  // Fix: a183d38a (#159)
  it("counts as passing exactly the checks shown as done or skipped, and as blocked only checks shown as blocked", () => {
    fc.assert(
      fc.property(setups, (setup) => {
        withSection(setup, (section) => {
          const summary = section.querySelector("summary")?.textContent ?? "";
          const count = (words: RegExp) => Number(words.exec(summary)?.[1] ?? 0);
          const shownAs = (...statuses: string[]) =>
            rowsOf(section).filter(({ status = "" }) => statuses.includes(status)).length;
          expect(rowsOf(section).length).toBeGreaterThan(0);
          expect(count(/(\d+) passing/)).toBe(shownAs("done", "skipped"));
          expect(count(/(\d+) blocked/)).toBe(shownAs("blocked"));
        });
      }),
      { numRuns: 40 },
    );
  });

  // Fix: f789017e (#871)
  it("links every check that needs work to the section that fixes it, if it has one, and agent credentials to provider access", () => {
    const fixedIn: Record<string, string | null> = {
      github: "#github",
      "repository-profile": "#repository",
      "repository-setup": "#repository",
      pipeline: PIPELINE_HREF,
      linear: "#linear",
      runtime: "#runtime",
      "sandbox-connection": "#sandbox",
      // Runs from the box above the table, so its row has no link.
      sandbox: null,
    };
    fc.assert(
      fc.property(setups, (setup) => {
        withSection(setup, (section) => {
          const providerAccess = `/w/northwind/settings?provider=${setup.provider}#provider-access`;
          for (const { check, links, status } of rowsOf(section)) {
            const target = check === "provider-credentials" ? providerAccess : fixedIn[check];
            expect(target, `${check} has a known place`).toBeDefined();
            const needsWork = status === "needs-action" || status === "failed";
            expect(links, `${check} is ${status}`).toEqual(needsWork && target ? [target] : []);
          }
          expect(
            within(section)
              .getByRole("link", { hidden: true, name: "Settings → Provider access" })
              .getAttribute("href"),
          ).toBe(providerAccess);
          expect(screen.getAllByRole("table", { hidden: true })).toHaveLength(1);
        });
      }),
      { numRuns: 40 },
    );
  });
});
