import { describe, expect, it } from "vitest";

import {
  loginPath,
  onboardingWorkspacePath,
  workspaceBasePath,
  workspaceConnectorsPath,
  workspaceOnboardingPath,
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

  it("builds the factory connectors path with its scope and Slack return", () => {
    expect(workspaceConnectorsPath("northwind-labs")).toBe("/w/northwind-labs/connectors");
    expect(
      workspaceConnectorsPath("northwind-labs", {
        factory: "factory-1",
        connector: "slack",
        slackResult: "installed",
      }),
    ).toBe("/w/northwind-labs/connectors?factory=factory-1&connector=slack&slackResult=installed");
  });

  it("builds auth and onboarding paths", () => {
    expect(loginPath("/w/northwind-labs")).toBe("/login?next=%2Fw%2Fnorthwind-labs");
    expect(onboardingWorkspacePath()).toBe("/onboarding/workspace");
  });
});
