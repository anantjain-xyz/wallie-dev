// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SandboxFactoryChecks } from "@/features/settings/sandbox-factory-checks";
import type { SandboxConnectionFactoryChecksResponse } from "@/lib/factory-definitions/connection-check-contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const factoryId = "00000000-0000-4000-8000-0000000000f1";
const otherFactoryId = "00000000-0000-4000-8000-0000000000f2";
const revisionId = "00000000-0000-4000-8000-0000000000a1";
const draftId = "00000000-0000-4000-8000-0000000000a2";
const repositoryId = "00000000-0000-4000-8000-0000000000b1";
const listUrl = `/api/workspaces/${workspaceId}/sandbox-connections/e2b/factory-checks`;
const checkUrl = `/api/workspaces/${workspaceId}/factories/${factoryId}/definition/capability-check`;

function check(
  status: SandboxCapabilityCheckState["status"],
  revision = "revision-2",
  overrides: Partial<SandboxCapabilityCheckState> = {},
): SandboxCapabilityCheckState {
  return {
    agentModel: "claude-sonnet-4-6",
    agentProvider: "claude-code",
    capabilities: {},
    checkedAt: "2026-12-01T00:00:00.000Z",
    errorText: null,
    githubRepositoryId: repositoryId,
    id: `check-${status}`,
    sandboxConnectionRevision: revision,
    sandboxProvider: "e2b",
    sandboxVercelProjectId: null,
    sandboxVercelTeamId: null,
    status,
    ...overrides,
  };
}

function listResponse(
  overrides: Partial<SandboxConnectionFactoryChecksResponse> = {},
): SandboxConnectionFactoryChecksResponse {
  return {
    provider: "e2b",
    connectionRevision: "revision-2",
    hasFactoryDefinitions: true,
    factories: [
      {
        id: factoryId,
        name: "Payments",
        isDefault: true,
        definitions: [
          {
            kind: "revision",
            id: revisionId,
            activationNumber: 4,
            repository: { id: repositoryId, fullName: "acme/payments" },
            runtimes: [
              {
                provider: "claude-code",
                model: "claude-sonnet-4-6",
                isDefinitionAgent: true,
                stageNames: ["Plan", "Build"],
                latestCheck: check("success", "revision-1"),
                status: "stale",
              },
            ],
          },
          {
            kind: "draft",
            id: draftId,
            activationNumber: null,
            repository: { id: repositoryId, fullName: "acme/payments" },
            runtimes: [
              {
                provider: "codex",
                model: "gpt-5.6-sol",
                isDefinitionAgent: true,
                stageNames: ["Build"],
                latestCheck: null,
                status: "never_run",
              },
            ],
          },
        ],
      },
      {
        id: otherFactoryId,
        name: "Docs",
        isDefault: false,
        definitions: [
          {
            kind: "revision",
            id: "00000000-0000-4000-8000-0000000000c1",
            activationNumber: 1,
            repository: { id: repositoryId, fullName: "acme/payments" },
            runtimes: [
              {
                provider: "claude-code",
                model: "claude-sonnet-4-6",
                isDefinitionAgent: true,
                stageNames: [],
                latestCheck: check("error", "revision-2", {
                  capabilities: {
                    git: { ok: true, detail: null },
                    node: { ok: false, detail: "x" },
                  },
                }),
                status: "failed",
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderChecks(props: Partial<Parameters<typeof SandboxFactoryChecks>[0]> = {}) {
  const setFlashMessage = vi.fn();
  const all = {
    active: true,
    canManage: true,
    connectionRevision: "revision-2",
    provider: "e2b" as const,
    providerLabel: "E2B",
    setFlashMessage,
    workspaceId,
    workspaceSlug: "acme",
    ...props,
  };
  const view = render(<SandboxFactoryChecks {...all} />);
  return {
    ...view,
    rerenderWith: (next: Partial<typeof all>) =>
      view.rerender(<SandboxFactoryChecks {...all} {...next} />),
    setFlashMessage,
  };
}

function factoryItem(name: string) {
  return screen.getByRole("listitem", { name });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SandboxFactoryChecks", () => {
  it("lists each affected factory's checks without starting one", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json(listResponse()));
    renderChecks();

    expect(screen.getByRole("status")).toHaveTextContent("Loading factories that use E2B…");
    const payments = await screen.findByRole("listitem", { name: "Payments" });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(listUrl, expect.objectContaining({ cache: "no-store" }));

    expect(within(payments).getByText("Live release #4")).toBeVisible();
    expect(within(payments).getByText("Unpublished draft")).toBeVisible();
    expect(within(payments).getByText("Factory default · Plan, Build")).toBeVisible();
    expect(within(payments).getByText("Stale")).toBeVisible();
    expect(within(payments).getByText(/ran against an earlier connection/)).toBeVisible();
    expect(within(payments).getByText("Never run")).toBeVisible();
    expect(within(payments).getAllByRole("button", { name: /Run check/ })).toHaveLength(2);
    const [openLive] = within(payments).getAllByRole("link", { name: /Open in Factory/ });
    expect(openLive).toHaveAttribute(
      "href",
      `/w/acme/settings/factory-definition?factory=${factoryId}&revision=${revisionId}&capabilityRepository=${repositoryId}#capability-check`,
    );

    const docs = factoryItem("Docs");
    expect(within(docs).getByText("Failed")).toBeVisible();
    expect(within(docs).getByText("Failed: Node.js")).toBeVisible();
  });

  it("runs one check in place, blocks the factory's other checks and shows the result", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let polls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url === listUrl) return Response.json(listResponse());
      if (init?.method === "POST") {
        return Response.json({ check: check("running") }, { status: 202 });
      }
      polls += 1;
      return Response.json({ check: polls < 2 ? check("running") : check("success") });
    });
    const { setFlashMessage } = renderChecks();

    const payments = await screen.findByRole("listitem", { name: "Payments" });
    const [liveCheck, draftCheck] = within(payments).getAllByRole("button", { name: /Run check/ });
    await user.dblClick(liveCheck!);

    const posts = requests.filter(({ init }) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe(checkUrl);
    expect(JSON.parse(posts[0]!.init!.body as string)).toEqual({
      target: { kind: "revision", id: revisionId },
      repositoryId,
      runtime: { provider: "claude-code", model: "claude-sonnet-4-6" },
    });
    expect(await within(payments).findByText("Running")).toBeVisible();
    expect(liveCheck).toBeDisabled();
    expect(liveCheck).toHaveTextContent("Checking…");
    expect(draftCheck).toBeDisabled();
    expect(within(payments).getByText(/Another check for this factory is running/)).toBeVisible();
    // Another factory's check stays available.
    expect(within(factoryItem("Docs")).getByRole("button", { name: /Run check/ })).toBeEnabled();
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "success",
      text: "Sandbox check started for Payments.",
    });

    await act(() => vi.advanceTimersByTimeAsync(2000));
    await act(() => vi.advanceTimersByTimeAsync(2000));

    await waitFor(() => expect(within(payments).getByText("Passing")).toBeVisible());
    const query = new URLSearchParams({
      revisionId,
      repositoryId,
      agentProvider: "claude-code",
      agentModel: "claude-sonnet-4-6",
    });
    expect(requests.some(({ url }) => url === `${checkUrl}?${query}`)).toBe(true);
    expect(liveCheck).toBeEnabled();
    expect(draftCheck).toBeEnabled();
    expect(within(payments).queryByText(/ran against an earlier connection/)).toBeNull();
    expect(setFlashMessage).toHaveBeenLastCalledWith({
      kind: "success",
      text: "Sandbox check passed for Payments.",
    });
  });

  it("reloads the list when the connection is replaced", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json(listResponse()));
    const { rerenderWith } = renderChecks();
    await screen.findByRole("listitem", { name: "Payments" });

    rerenderWith({ connectionRevision: "revision-3" });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("keeps the workspace check in Verify setup for a workspace without factory definitions", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json(listResponse({ hasFactoryDefinitions: false, factories: [] })),
    );
    renderChecks();

    expect(await screen.findByRole("link", { name: "Go to sandbox check" })).toHaveAttribute(
      "href",
      "#verify",
    );
    cleanup();

    renderChecks({ active: false });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.queryByRole("link", { name: "Go to sandbox check" })).toBeNull();
  });

  it("says when no factory runs on the provider", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(listResponse({ factories: [] })));
    renderChecks();

    expect(
      await screen.findByText("No factory’s live release or draft runs on E2B."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run check/ })).toBeNull();
  });

  it("does not load other factories for a member who cannot manage the workspace", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderChecks({ canManage: false });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/A workspace owner or admin can run sandbox checks/)).toBeVisible();
  });

  it("offers a retry when the list fails to load", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: "nope" }, { status: 500 }))
      .mockResolvedValueOnce(Response.json(listResponse()));
    renderChecks();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load the factories that use E2B.",
    );
    await user.click(screen.getByRole("button", { name: "Retry loading factories" }));
    expect(await screen.findByRole("listitem", { name: "Payments" })).toBeVisible();
  });
});
