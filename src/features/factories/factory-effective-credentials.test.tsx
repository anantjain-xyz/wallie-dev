// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FactoryEffectiveCredentialsRelease } from "@/lib/factory-definitions/effective-credentials-contracts";

import { FactoryEffectiveCredentials } from "./factory-effective-credentials";

const workspaceId = "a0000000-0000-4000-8000-000000000001";
const factoryId = "a0000000-0000-4000-8000-000000000002";
const revisionId = "a0000000-0000-4000-8000-000000000003";
const repositoryId = "a0000000-0000-4000-8000-000000000004";
const manager = { revisionId, repositoryId };
const providerAccess = "/w/tandem/settings?category=personal&provider=codex#provider-access";
const serviceCredentials = `/w/tandem/settings/factory-definition?factory=${factoryId}&revision=${revisionId}#service-credentials`;
const capabilityCheck = `/w/tandem/settings/factory-definition?factory=${factoryId}&revision=${revisionId}&capabilityRepository=${repositoryId}#capability-check`;

function release(
  overrides: Partial<FactoryEffectiveCredentialsRelease> = {},
): FactoryEffectiveCredentialsRelease {
  return {
    activationNumber: 4,
    mode: "member",
    sandboxProvider: "e2b",
    runtimes: [{ provider: "codex", model: "gpt-5.5", credential: "ready" }],
    ...overrides,
  };
}

function renderRows(
  response: Response | (() => Promise<Response>),
  mode: "member" | "service" = "member",
) {
  const fetch = vi.fn(typeof response === "function" ? response : async () => response);
  vi.stubGlobal("fetch", fetch);
  render(
    <dl>
      <FactoryEffectiveCredentials
        activationNumber={4}
        factoryId={factoryId}
        fallback={{ mode, agentProvider: "codex", sandboxProvider: "e2b" }}
        workspaceId={workspaceId}
        workspaceSlug="tandem"
      />
    </dl>,
  );
  return fetch;
}

function renderRelease(value: FactoryEffectiveCredentialsRelease) {
  return renderRows(Response.json({ release: value }));
}

/** The `<dd>` for a metadata label, once the status has settled (unless `settled` is false). */
async function valueOf(label: string, settled = true) {
  if (settled) await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull());
  const term = await screen.findByText(label, { selector: "dt" });
  return within(term.nextElementSibling as HTMLElement);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("loading and failure", () => {
  it("shows what the release names while checking, from the factory's own route", async () => {
    const fetch = renderRows(() => new Promise<Response>(() => {}));
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/factories/${factoryId}/effective-credentials`,
      expect.objectContaining({ cache: "no-store" }),
    );
    const runsAs = await valueOf("Runs as", false);
    expect(runsAs.getByText("Each person’s own Codex access")).toBeVisible();
    expect(runsAs.getByText("Checking…")).toBeVisible();
    expect((await valueOf("Sandbox", false)).getByText("E2B")).toBeVisible();
  });

  it("keeps the plain statement when the status cannot load", async () => {
    renderRows(Response.json({ error: "nope" }, { status: 500 }), "service");
    const runsAs = await valueOf("Runs as");
    expect(runsAs.getByText("Service credential")).toBeVisible();
    expect(await runsAs.findByText(/Status unavailable/u)).toBeVisible();
    expect(runsAs.queryByRole("link")).toBeNull();
  });

  it("does not mix in a release newer than the one on the page", async () => {
    renderRelease(release({ activationNumber: 5 }));
    expect(await (await valueOf("Runs as")).findByText(/Status unavailable/u)).toBeVisible();
  });
});

describe("member-run", () => {
  it.each([
    ["ready", "Connected", "Manage your Codex access"],
    ["credential_not_connected", "Not connected", "Add your Codex access"],
    ["credential_reconnect", "Reconnect needed", "Reconnect Codex"],
  ] as const)(
    "shows the viewer's %s status and links to Provider access",
    async (credential, label, link) => {
      renderRelease(release({ runtimes: [{ provider: "codex", model: "gpt-5.5", credential }] }));
      const runsAs = await valueOf("Runs as");
      expect(runsAs.getByText("Each person’s own Codex access")).toBeVisible();
      expect(await runsAs.findByText(label)).toBeVisible();
      expect(runsAs.getByRole("link", { name: link })).toHaveAttribute("href", providerAccess);
    },
  );

  it("lists each provider once, with the status that needs attention first", async () => {
    renderRelease(
      release({
        runtimes: [
          { provider: "codex", model: "gpt-5.5", credential: "ready" },
          { provider: "claude-code", model: "claude-sonnet-4-6", credential: "ready" },
          { provider: "codex", model: "gpt-5.4", credential: "credential_not_connected" },
        ],
      }),
    );
    const runsAs = await valueOf("Runs as");
    expect(await runsAs.findByText("Each person’s own Codex and Claude Code access")).toBeVisible();
    expect(runsAs.getByText("Codex: Not connected")).toBeVisible();
    expect(runsAs.getByText("Claude Code: Connected")).toBeVisible();
    expect(runsAs.getByRole("link", { name: "Manage your Claude Code access" })).toHaveAttribute(
      "href",
      "/w/tandem/settings?category=personal&provider=claude-code#provider-access",
    );
  });
});

describe("service-run", () => {
  it.each([
    ["ready", "Ready", "Service credentials"],
    ["binding_missing", "Missing", "Fix service credentials"],
    ["binding_revoked", "Missing", "Fix service credentials"],
    ["grant_unavailable", "Missing", "Fix service credentials"],
  ] as const)(
    "shows %s binding readiness to a manager with a link",
    async (credential, label, link) => {
      renderRelease(
        release({
          mode: "service",
          runtimes: [{ provider: "codex", model: "gpt-5.5", credential, sandbox: "ready" }],
          manager,
        }),
      );
      const runsAs = await valueOf("Runs as");
      expect(await runsAs.findByText("Service credential")).toBeVisible();
      expect(runsAs.getByText(label)).toBeVisible();
      expect(runsAs.getByRole("link", { name: link })).toHaveAttribute("href", serviceCredentials);
    },
  );

  it("shows binding readiness without a link to members who cannot manage it", async () => {
    renderRelease(
      release({
        mode: "service",
        runtimes: [{ provider: "codex", model: "gpt-5.5", credential: "binding_missing" }],
      }),
    );
    const runsAs = await valueOf("Runs as");
    expect(await runsAs.findByText("Missing")).toBeVisible();
    expect(runsAs.queryByRole("link")).toBeNull();
    expect(runsAs.queryByText(/Your|personal/u)).toBeNull();
  });
});

describe("sandbox", () => {
  it.each([
    ["ready", "Check passed", null, null],
    ["sandbox_disabled", "Disabled", null, null],
    [
      "sandbox_not_connected",
      "Not connected",
      "Connect E2B",
      "/w/tandem/settings?category=integrations#sandbox",
    ],
    ["check_missing", "Not checked", "Run sandbox check", capabilityCheck],
    ["check_stale", "Check out of date", "Run sandbox check", capabilityCheck],
    ["check_failed", "Check failed", "Review sandbox check", capabilityCheck],
    ["check_running", "Check running", "View sandbox check", capabilityCheck],
  ] as const)("shows %s to a manager", async (sandbox, label, link, href) => {
    renderRelease(
      release({
        runtimes: [{ provider: "codex", model: "gpt-5.5", credential: "ready", sandbox }],
        manager,
      }),
    );
    const row = await valueOf("Sandbox");
    expect(row.getByText("E2B")).toBeVisible();
    expect(await row.findByText(label)).toBeVisible();
    if (link) {
      expect(row.getByRole("link", { name: link })).toHaveAttribute("href", href);
    } else {
      expect(row.queryByRole("link")).toBeNull();
    }
  });

  it("combines stage runtimes, leading with what needs attention", async () => {
    renderRelease(
      release({
        runtimes: [
          { provider: "codex", model: "gpt-5.5", credential: "ready", sandbox: "ready" },
          { provider: "codex", model: "gpt-5.4", credential: "ready", sandbox: "check_failed" },
        ],
        manager,
      }),
    );
    expect(await (await valueOf("Sandbox")).findByText("Check failed")).toBeVisible();
  });

  it("shows only the provider to members who cannot manage it", async () => {
    renderRelease(release());
    const runsAs = await valueOf("Runs as");
    expect(await runsAs.findByText("Connected")).toBeVisible();
    const row = await valueOf("Sandbox");
    expect(row.getByText("E2B")).toBeVisible();
    expect(row.queryByRole("link")).toBeNull();
    expect(row.queryByText(/Check|connected/iu)).toBeNull();
  });
});

describe("switching factory or release", () => {
  const otherFactoryId = "a0000000-0000-4000-8000-000000000009";
  const otherRevisionId = "a0000000-0000-4000-8000-00000000000a";
  const otherRepositoryId = "a0000000-0000-4000-8000-00000000000b";

  function deferred() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function rows(id: string, activationNumber = 4) {
    return (
      <dl>
        <FactoryEffectiveCredentials
          activationNumber={activationNumber}
          factoryId={id}
          fallback={{ mode: "member", agentProvider: "codex", sandboxProvider: "e2b" }}
          workspaceId={workspaceId}
          workspaceSlug="tandem"
        />
      </dl>
    );
  }

  const first = release({
    mode: "service",
    runtimes: [
      { provider: "codex", model: "gpt-5.5", credential: "ready", sandbox: "check_failed" },
    ],
    manager,
  });
  const second = release({
    sandboxProvider: "daytona",
    runtimes: [
      { provider: "codex", model: "gpt-5.5", credential: "ready", sandbox: "check_missing" },
    ],
    manager: { revisionId: otherRevisionId, repositoryId: otherRepositoryId },
  });

  it("shows the fallback, never the old factory's status, until the new one loads", async () => {
    const pending = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes(otherFactoryId) ? pending.promise : Response.json({ release: first }),
      ),
    );
    const view = render(rows(factoryId));
    expect(await (await valueOf("Runs as")).findByText("Service credential")).toBeVisible();

    view.rerender(rows(otherFactoryId));
    const runsAs = await valueOf("Runs as", false);
    expect(runsAs.getByText("Checking…")).toBeVisible();
    expect(runsAs.getByText("Each person’s own Codex access")).toBeVisible();
    expect(screen.queryByText("Service credential")).toBeNull();
    expect(screen.queryByText("Check failed")).toBeNull();
    expect(screen.queryAllByRole("link")).toEqual([]);

    pending.resolve(Response.json({ release: second }));
    const sandbox = await valueOf("Sandbox");
    expect(sandbox.getByText("Daytona")).toBeVisible();
    const link = sandbox.getByRole("link", { name: "Run sandbox check" });
    expect(link).toHaveAttribute(
      "href",
      `/w/tandem/settings/factory-definition?factory=${otherFactoryId}&revision=${otherRevisionId}&capabilityRepository=${otherRepositoryId}#capability-check`,
    );
    expect(link.getAttribute("href")).not.toContain(revisionId);
  });

  it("shows the fallback when the live release changes", async () => {
    const pending = deferred();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ release: first }))
        .mockReturnValueOnce(pending.promise),
    );
    const view = render(rows(factoryId));
    expect(await (await valueOf("Runs as")).findByText("Service credential")).toBeVisible();
    view.rerender(rows(factoryId, 5));
    expect((await valueOf("Runs as", false)).getByText("Checking…")).toBeVisible();
    expect(screen.queryByText("Service credential")).toBeNull();
  });

  it("lets the latest request win when an earlier response arrives last", async () => {
    const slow = deferred();
    const fast = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes(otherFactoryId) ? fast.promise : slow.promise)),
    );
    const view = render(rows(factoryId));
    view.rerender(rows(otherFactoryId));
    fast.resolve(Response.json({ release: second }));
    expect(await (await valueOf("Sandbox")).findByText("Daytona")).toBeVisible();
    slow.resolve(Response.json({ release: first }));
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByText("Daytona")).toBeVisible();
    expect(screen.queryByText("Service credential")).toBeNull();
    expect(screen.queryByText("Check failed")).toBeNull();
  });
});
