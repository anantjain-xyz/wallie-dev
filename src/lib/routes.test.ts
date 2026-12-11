import { describe, expect, it } from "vitest";

import {
  factorySettingsApiPath,
  loginPath,
  onboardingWorkspacePath,
  workspaceBasePath,
  workspaceOnboardingPath,
  workspacePoliciesPath,
  workspaceSessionDetailPath,
  workspaceSessionsPath,
  workspaceSettingsPath,
} from "@/lib/routes";

describe("workspace route helpers", () => {
  it("builds the workspace home path (pipeline board)", () => {
    expect(workspaceBasePath("northwind-labs")).toBe("/w/northwind-labs");
  });

  it("builds a sessions list path with query params", () => {
    expect(
      workspaceSessionsPath("northwind-labs", {
        phase: "product",
        q: "realtime",
      }),
    ).toBe("/w/northwind-labs/sessions?phase=product&q=realtime");
  });

  it("builds detail and settings paths", () => {
    expect(workspaceSessionDetailPath("northwind-labs", 101)).toBe(
      "/w/northwind-labs/sessions/101",
    );
    expect(workspaceOnboardingPath("northwind-labs")).toBe("/w/northwind-labs/onboarding");
    expect(workspaceSettingsPath("northwind-labs")).toBe("/w/northwind-labs/settings");
    expect(
      workspaceSettingsPath("northwind-labs", {
        github: "connected",
      }),
    ).toBe("/w/northwind-labs/settings?github=connected");
  });

  it("builds the factory Policies page and its settings endpoint", () => {
    const factory = "54200000-0006-4000-8000-000000000004";
    expect(workspacePoliciesPath("northwind-labs", { factory })).toBe(
      `/w/northwind-labs/policies?factory=${factory}`,
    );
    expect(factorySettingsApiPath("ws-1")).toBe("/api/workspaces/ws-1/factory-definition/settings");
    expect(factorySettingsApiPath("ws-1", factory)).toBe(
      `/api/workspaces/ws-1/factories/${factory}/definition/settings`,
    );
  });

  it("builds auth and onboarding paths", () => {
    expect(loginPath("/w/northwind-labs")).toBe("/login?next=%2Fw%2Fnorthwind-labs");
    expect(onboardingWorkspacePath()).toBe("/onboarding/workspace");
  });
});
