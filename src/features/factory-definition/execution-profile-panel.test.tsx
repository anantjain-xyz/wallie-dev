// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  CredentialReadiness,
  FactoryEditorExecutionProfileResponse,
  SandboxReadiness,
} from "@/lib/factory-definitions/execution-profile-contracts";

import { FactoryExecutionProfilePanel } from "./execution-profile-panel";

const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const memberProfile: FactoryEditorExecutionProfileResponse["profile"] = {
  provider: "codex",
  model: "gpt-5.5",
  effort: "high",
  sandboxProvider: "vercel",
  credentialAuthority: { kind: "human", memberId: id(9) },
};
const serviceProfile: FactoryEditorExecutionProfileResponse["profile"] = {
  ...memberProfile,
  credentialAuthority: { kind: "service", grantId: id(7), grantVersion: 2, bindingId: id(8) },
};
const ready = { status: "ready" } as const;
const checked = (
  credential: CredentialReadiness = ready,
  sandbox: SandboxReadiness = ready,
): FactoryEditorExecutionProfileResponse["readiness"] => ({
  status: "checked",
  credential,
  sandbox,
});
const unavailable = <Code extends string>(code: Code) =>
  ({ status: "unavailable", reason: "Reason from the server.", code }) as const;

function renderPanel(body: FactoryEditorExecutionProfileResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body)),
  );
  render(
    <FactoryExecutionProfilePanel
      api="/api/factory"
      capabilityAnchorId="capability-check"
      refresh={0}
      target={{
        id: id(1),
        kind: "draft",
        digest: "a".repeat(64),
        bundle: {
          stages: [
            { id: id(2), name: "Plan" },
            { id: id(3), name: "Build" },
          ],
        },
      }}
      workspaceSlug="tandem"
    />,
  );
}

/** The `<dd>` for a metadata label. */
async function valueOf(label: string) {
  const term = await screen.findByText(label, { selector: "dt" });
  return within(term.nextElementSibling as HTMLElement);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("member-run profile", () => {
  it("says each person's own access is used and shows the viewer's status", async () => {
    renderPanel({ profile: memberProfile, readiness: checked() });
    expect(await screen.findByText("Each person’s own Codex access")).toBeVisible();
    const access = await valueOf("Your Codex access");
    expect(access.getByText("Connected")).toBeVisible();
    expect(access.getByRole("link", { name: "Manage your Codex access" })).toHaveAttribute(
      "href",
      "/w/tandem/settings?category=personal&provider=codex#provider-access",
    );
  });

  it.each([
    ["credential_not_connected", "Not connected", "Add your Codex access"],
    ["credential_reconnect", "Reconnect needed", "Reconnect Codex"],
  ] as const)("links %s to Provider access", async (code, label, link) => {
    renderPanel({ profile: memberProfile, readiness: checked(unavailable(code)) });
    const access = await valueOf("Your Codex access");
    expect(access.getByText(label)).toBeVisible();
    expect(access.getByRole("link", { name: link })).toHaveAttribute(
      "href",
      "/w/tandem/settings?category=personal&provider=codex#provider-access",
    );
  });

  it("does not offer a link when the check itself failed", async () => {
    renderPanel({ profile: memberProfile, readiness: checked(unavailable("check_error")) });
    const access = await valueOf("Your Codex access");
    expect(access.getByText("Status unavailable")).toBeVisible();
    expect(access.queryByRole("link")).toBeNull();
  });
});

describe("service-run profile", () => {
  it("shows binding readiness and links to Service credentials", async () => {
    renderPanel({ profile: serviceProfile, readiness: checked() });
    expect(await screen.findByText("Service credential", { exact: true })).toBeVisible();
    const binding = await valueOf("Binding status");
    expect(binding.getByText("Ready")).toBeVisible();
    expect(binding.getByRole("link", { name: "Service credentials" })).toHaveAttribute(
      "href",
      "#service-credentials",
    );
    expect(screen.queryByText(/Your .* access/u)).toBeNull();
  });

  it.each(["binding_missing", "binding_revoked", "grant_unavailable"] as const)(
    "reads %s as Missing",
    async (code) => {
      renderPanel({ profile: serviceProfile, readiness: checked(unavailable(code)) });
      const binding = await valueOf("Binding status");
      expect(binding.getByText("Missing")).toBeVisible();
      expect(binding.getByRole("link", { name: "Fix service credentials" })).toBeVisible();
    },
  );
});

describe("sandbox check", () => {
  it.each([
    ["ready", "Check passed", null, null],
    ["sandbox_disabled", "Disabled", null, null],
    [
      "sandbox_not_connected",
      "Not connected",
      "Connect Vercel Sandbox",
      "/w/tandem/settings?category=integrations#sandbox",
    ],
    ["check_missing", "Not checked", "Run sandbox check", "#capability-check"],
    ["check_stale", "Check out of date", "Run sandbox check", "#capability-check"],
    ["check_failed", "Check failed", "Review sandbox check", "#capability-check"],
    ["check_running", "Check running", "View sandbox check", "#capability-check"],
  ] as const)("shows %s", async (code, label, link, href) => {
    renderPanel({
      profile: memberProfile,
      readiness: checked(ready, code === "ready" ? ready : unavailable(code)),
    });
    const sandbox = await valueOf("Sandbox check");
    expect(sandbox.getByText(label)).toBeVisible();
    if (link) {
      expect(sandbox.getByRole("link", { name: link })).toHaveAttribute("href", href);
    } else {
      expect(sandbox.queryByRole("link")).toBeNull();
    }
  });
});

it("shows readiness for each stage runtime", async () => {
  renderPanel({
    profile: memberProfile,
    readiness: checked(),
    stageRuntimes: [
      {
        provider: "claude-code",
        model: "claude-sonnet-4-6",
        effort: null,
        stageIds: [id(3)],
        readiness: checked(unavailable("credential_not_connected")),
      },
    ],
  });
  expect(await screen.findByRole("heading", { name: "Stage runtimes" })).toBeVisible();
  expect(screen.getByText("Build stage")).toBeVisible();
  expect(screen.getByText("Claude Code")).toBeVisible();
  const access = await valueOf("Your Claude Code access");
  expect(access.getByText("Not connected")).toBeVisible();
  expect(access.getByRole("link", { name: "Add your Claude Code access" })).toHaveAttribute(
    "href",
    "/w/tandem/settings?category=personal&provider=claude-code#provider-access",
  );
});

it("keeps the single profile when no stage has its own runtime", async () => {
  renderPanel({ profile: memberProfile, readiness: checked() });
  expect(await screen.findByText("Codex")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Stage runtimes" })).toBeNull();
});

it("explains a runtime that cannot run instead of showing chips", async () => {
  renderPanel({
    profile: memberProfile,
    readiness: {
      status: "unavailable",
      reason: "Choose a model supported by the configured agent in Factory Definition.",
    },
  });
  expect(
    await screen.findByText(
      "Choose a model supported by the configured agent in Factory Definition.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("Sandbox check", { selector: "dt" })).toBeNull();
});
