// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { ConnectorResources, type ConnectorResource } from "./resources";

const workspaceId = "67600000-0000-4000-8000-000000000001";
const factoryId = "67600000-0000-4000-8000-000000000002";
const endpoint = `/api/workspaces/${workspaceId}/factories/${factoryId}/connectors`;
const emptyInventory = { canConfigure: false, installations: [], resources: [] };
const emptyDeliveries = { deliveries: [], nextCursor: null, linearDiscovery: null };
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let query = "";
const githubPurpose =
  "Map a GitHub repository to start sessions in this factory from labelled issues and pull requests.";
const linearPurpose =
  "Map a Linear team or project to start sessions in this factory from its issues and post updates back.";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(query),
}));

beforeEach(() => {
  query = "";
  request.mockReset();
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderResources() {
  render(
    <ConnectorResources factoryId={factoryId} workspaceId={workspaceId} workspaceSlug="fixture" />,
    { wrapper: OverlayProvider },
  );
  return screen.getByRole("combobox", { name: /^Provider$/ });
}

it("keeps Provider disabled until connector inventory loads successfully", async () => {
  const inventory = Promise.withResolvers<Response>();
  request
    .mockReturnValueOnce(inventory.promise)
    .mockResolvedValueOnce(Response.json(emptyInventory));
  const user = userEvent.setup();
  const provider = renderResources();

  expect(provider).toBeDisabled();
  expect(provider).toHaveTextContent("GitHub");
  expect(screen.getByText("Loading connector resources…")).toHaveAttribute("role", "status");
  await user.click(provider);
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

  inventory.resolve(Response.json({}, { status: 500 }));
  expect(await screen.findByText("Couldn’t load connector resources.")).toHaveAttribute(
    "role",
    "alert",
  );
  expect(provider).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Reload resources" }));
  expect(await screen.findByText(githubPurpose)).toBeVisible();
  expect(screen.getByText("Mapped repository")).toBeVisible();
  expect(screen.getByText("No repository mapped yet")).toBeVisible();
  expect(provider).toBeEnabled();
});

it("starts on Slack after OAuth and switches provider panels without mutating connections", async () => {
  query = "connector=slack&slackResult=linked";
  request
    .mockResolvedValueOnce(Response.json({ ...emptyInventory, canConfigure: true }))
    .mockResolvedValueOnce(
      Response.json({ configured: true, canConfigure: true, installations: [] }),
    );
  const user = userEvent.setup();
  const provider = renderResources();

  expect(await screen.findByText("Your Slack identity is linked.")).toBeVisible();
  expect(provider).toHaveTextContent("Slack");
  const slackSetup = await screen.findByRole("heading", { name: "Connector setup" });

  await user.tab();
  expect(provider).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  const options = within(screen.getByRole("listbox"));
  expect(options.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "GitHub",
    "Linear",
    "Slack",
  ]);
  expect(options.getByRole("option", { name: "Slack", selected: true })).toBeVisible();
  await user.keyboard("{Home}{Escape}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(provider).toHaveFocus();
  expect(provider).toHaveTextContent("Slack");

  await user.keyboard("{Enter}{ArrowUp}{Enter}");
  expect(provider).toHaveTextContent("Linear");
  expect(provider).toHaveFocus();
  expect(screen.getByText(linearPurpose)).toBeVisible();
  expect(slackSetup).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Connector setup" })).toBeVisible();

  await user.click(provider);
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "GitHub" }));
  expect(provider).toHaveTextContent("GitHub");
  expect(screen.getByText(githubPurpose)).toBeVisible();

  request.mockResolvedValueOnce(
    Response.json({ configured: true, canConfigure: true, installations: [] }),
  );
  await user.click(provider);
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Slack" }));
  expect(await screen.findByRole("heading", { name: "Slack access" })).toBeVisible();
  expect(screen.queryByText("Your Slack identity is linked.")).not.toBeInTheDocument();
  expect(request.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
    [endpoint, "GET"],
    [`${endpoint}/slack`, "GET"],
    [`${endpoint}/slack`, "GET"],
  ]);
});

it("keeps disabled mappings inspectable, caches verified names and resets resource history", async () => {
  const team = {
    id: "67600000-0000-4000-8000-000000000003",
    installationId: "67600000-0000-4000-8000-000000000004",
    provider: "linear",
    kind: "team",
    externalId: "platform",
    label: null,
    mappingRevision: 1,
    enabled: true,
    connectionStatus: "connected",
    githubRequests: [],
  } satisfies ConnectorResource;
  const archivedTeam = {
    ...team,
    id: "67600000-0000-4000-8000-000000000005",
    externalId: "archive",
    label: "Archived team",
    enabled: false,
  };
  request.mockImplementation(async (url) => {
    if (url === endpoint) {
      return Response.json({
        ...emptyInventory,
        canConfigure: true,
        resources: [team, archivedTeam],
      });
    }
    if (url === `${endpoint}/catalog?provider=linear&kind=resource&resourceId=${team.id}`) {
      return Response.json({
        provider: "linear",
        kind: "resource",
        tenant: { id: "fixture-org", label: "Fixture organization" },
        resources: [{ id: team.externalId, label: "Platform team" }],
        nextCursor: null,
      });
    }
    return Response.json(emptyDeliveries);
  });
  const user = userEvent.setup();
  const provider = renderResources();
  await screen.findByText(githubPurpose);
  await user.click(provider);
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Linear" }));

  const picker = screen.getByRole("combobox", { name: "Mapped Linear resource" });
  expect(await screen.findByText("Platform team")).toBeVisible();
  expect(picker).toHaveAttribute("data-value", team.id);
  const direction = await screen.findByRole("combobox", { name: "Direction" });
  await user.click(direction);
  await user.click(
    within(screen.getByRole("listbox", { name: "Direction" })).getByRole("option", {
      name: "Incoming",
    }),
  );
  expect(request).toHaveBeenCalledWith(
    `${endpoint}/${team.id}/deliveries?lane=ingress`,
    expect.anything(),
  );
  picker.focus();
  await user.keyboard("{Enter}");
  const options = within(screen.getByRole("listbox", { name: "Mapped Linear resource" }));
  expect(options.getByRole("option", { name: "Platform team", selected: true })).toHaveFocus();
  await user.keyboard("{ArrowDown}{Escape}");
  expect(picker).toHaveFocus();
  expect(picker).toHaveAttribute("data-value", team.id);
  expect(direction).toHaveTextContent(/^Incoming$/);

  await user.keyboard("{Enter}{ArrowDown}{Enter}");
  expect(picker).toHaveFocus();
  expect(picker).toHaveAttribute("data-value", archivedTeam.id);
  expect(picker).toHaveTextContent("Archived team (disabled)");
  expect(screen.getByText(/Mapping disabled/)).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Direction" })).toHaveTextContent(/^All deliveries$/);
  expect(request).toHaveBeenCalledWith(
    `${endpoint}/${archivedTeam.id}/deliveries?lane=all`,
    expect.anything(),
  );

  await user.click(picker);
  const updatedOptions = within(screen.getByRole("listbox", { name: "Mapped Linear resource" }));
  expect(
    updatedOptions.getByRole("option", { name: "Archived team (disabled)", selected: true }),
  ).toBeVisible();
  expect(updatedOptions.getByRole("option", { name: "Platform team" })).toBeVisible();
});

it("shows the saved name while a workspace admin's lookup checks for a new one", async () => {
  query = "connector=slack";
  const channel = {
    id: "67600000-0000-4000-8000-000000000003",
    installationId: "67600000-0000-4000-8000-000000000004",
    provider: "slack",
    kind: "channel",
    externalId: "C12345",
    label: "#triage",
    mappingRevision: 1,
    enabled: true,
    connectionStatus: "connected",
    githubRequests: [],
  } satisfies ConnectorResource;
  const lookups = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
  let lookup = 0;
  request.mockImplementation(async (url) => {
    if (url === endpoint)
      return Response.json({ ...emptyInventory, canConfigure: true, resources: [channel] });
    if (url === `${endpoint}/catalog?provider=slack&kind=resource&resourceId=${channel.id}`)
      return lookups[lookup++].promise;
    if (url === `${endpoint}/slack`)
      return Response.json({ configured: true, canConfigure: true, installations: [] });
    return Response.json(emptyDeliveries);
  });
  renderResources();

  const picker = await screen.findByRole("combobox", { name: "Mapped channel" });
  expect(picker).toHaveTextContent("#triage");
  expect(screen.queryByText("Loading mapped resource name…")).not.toBeInTheDocument();
  lookups[0].resolve(Response.json({}, { status: 502 }));
  await userEvent.click(await screen.findByRole("button", { name: "Retry current name lookup" }));
  expect(picker).toHaveTextContent("#triage");
  lookups[1].resolve(
    Response.json({
      provider: "slack",
      kind: "resource",
      tenant: { id: "T12345", label: "Fixture North" },
      resources: [{ id: channel.externalId, label: "#support-triage" }],
      nextCursor: null,
    }),
  );
  expect(await screen.findByText("#support-triage")).toBeVisible();
});

it("shows a factory manager the saved name without a provider lookup", async () => {
  query = "connector=slack";
  const channel = {
    id: "67600000-0000-4000-8000-000000000003",
    installationId: "67600000-0000-4000-8000-000000000004",
    provider: "slack",
    kind: "channel",
    externalId: "C12345",
    label: "#triage",
    mappingRevision: 1,
    enabled: true,
    connectionStatus: "connected",
    githubRequests: [],
  } satisfies ConnectorResource;
  request.mockImplementation(async (url) => {
    if (url === endpoint) return Response.json({ ...emptyInventory, resources: [channel] });
    if (url === `${endpoint}/slack`)
      return Response.json({ configured: true, canConfigure: false, installations: [] });
    return Response.json(emptyDeliveries);
  });
  renderResources();

  expect(await screen.findByRole("combobox", { name: "Mapped channel" })).toHaveTextContent(
    "#triage",
  );
  expect(request.mock.calls.some(([url]) => url.includes("/catalog"))).toBe(false);
});

it("only lists Slack mappings in the selected installation", async () => {
  query = "connector=slack";
  const [north, south, archive] = ["T12345", "T54321", "T67890"].map((teamId, index) => ({
    id: `67600000-0000-4000-8000-00000000001${index}`,
    provider: "slack",
    generation: index + 1,
    status: index === 2 ? "disconnected" : "connected",
    externalTenantId: teamId,
    externalInstallationId: teamId,
  }));
  const resources = ["North alerts", null, "South alerts"].map((label, index) => ({
    id: `67600000-0000-4000-8000-00000000002${index}`,
    installationId: index === 2 ? south.id : north.id,
    provider: "slack",
    kind: "channel",
    externalId: `C1234${index}`,
    label,
    mappingRevision: 1,
    enabled: true,
    connectionStatus: "connected",
    githubRequests: [],
  }));
  const slack = Promise.withResolvers<Response>();
  let verificationCount = 0;
  request.mockImplementation(async (url, init) => {
    if (url === endpoint) {
      return Response.json({
        canConfigure: true,
        installations: [south, north, archive],
        resources,
      });
    }
    if (init?.method === "POST") {
      return Response.json({ error: "Fixture disconnect failed." }, { status: 409 });
    }
    if (url === `${endpoint}/slack`) return slack.promise;
    if (url === `${endpoint}/catalog?provider=slack&kind=resource&resourceId=${resources[1].id}`) {
      if (verificationCount++ > 0) return Response.json({}, { status: 503 });
      return Response.json({
        provider: "slack",
        kind: "resource",
        tenant: { id: north.externalTenantId, label: "Fixture North" },
        resources: [{ id: resources[1].externalId, label: "North triage" }],
        nextCursor: null,
      });
    }
    const installation = [north, south].find(
      (item) => url === `${endpoint}/catalog?provider=slack&kind=channel&installationId=${item.id}`,
    );
    if (installation) {
      return Response.json({
        provider: "slack",
        kind: "channel",
        tenant: {
          id: installation.externalTenantId,
          label: installation === north ? "Fixture North" : "Fixture South",
        },
        resources: [{ id: "C99999", label: "A channel to map" }],
        nextCursor: null,
      });
    }
    return Response.json(emptyDeliveries);
  });
  const user = userEvent.setup();
  renderResources();

  const picker = await screen.findByRole("combobox", { name: "Mapped channel" });
  const workspace = screen.getByRole("combobox", { name: "Slack workspace" });
  expect(workspace).toHaveAttribute("data-value", north.id);
  expect(workspace).toHaveTextContent("Loading Slack workspace… · Connected");
  slack.resolve(
    Response.json({
      configured: true,
      canConfigure: false,
      installations: [north, south].map((item) => ({
        id: item.id,
        teamId: item.externalTenantId,
        teamName: item === north ? "Fixture North" : "Fixture South",
        generation: item.generation,
        status: item.status,
        grantedScopes: ["channels:read"],
        missingScopes: [],
        linkedActor: null,
      })),
    }),
  );
  expect(await screen.findByText("Fixture North · Connected")).toBeVisible();
  await user.click(picker);
  const options = within(screen.getByRole("listbox", { name: "Mapped channel" }));
  expect(options.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "North alerts",
    "Unnamed Slack channel mapping",
  ]);
  await user.click(options.getByRole("option", { name: "Unnamed Slack channel mapping" }));
  expect(picker).toHaveAttribute("data-value", resources[1].id);
  expect(await screen.findByText("North triage")).toBeVisible();
  const findChannels = () => screen.getByRole("button", { name: "Find Slack channels" });
  await user.click(findChannels());
  expect(await screen.findByRole("combobox", { name: "Slack channel to map" })).toBeVisible();
  const direction = () => screen.getByRole("combobox", { name: "Direction" });
  await user.click(await screen.findByRole("combobox", { name: "Direction" }));
  await user.click(screen.getByRole("option", { name: "Incoming" }));
  expect(direction()).toHaveAttribute("data-value", "ingress");

  workspace.focus();
  await user.keyboard("{Enter}");
  const workspaces = within(screen.getByRole("listbox", { name: "Slack workspace" }));
  expect(
    workspaces.getByRole("option", {
      name: "Fixture North · Connected",
      selected: true,
    }),
  ).toHaveFocus();
  expect(
    workspaces.getByRole("option", { name: "Workspace name unavailable · Disconnected" }),
  ).toHaveAttribute("data-value", archive.id);
  await user.keyboard("{ArrowUp}{Escape}");
  expect(workspace).toHaveFocus();
  expect(workspace).toHaveAttribute("data-value", north.id);
  expect(direction()).toHaveAttribute("data-value", "ingress");

  await user.keyboard("{Enter}{ArrowUp}{Enter}");
  expect(workspace).toHaveFocus();
  expect(workspace).toHaveAttribute("data-value", south.id);
  expect(picker).toHaveAttribute("data-value", resources[2].id);
  expect(direction()).toHaveAttribute("data-value", "all");
  expect(request).toHaveBeenCalledWith(
    `${endpoint}/${resources[2].id}/deliveries?lane=all`,
    expect.anything(),
  );
  expect(screen.queryByRole("combobox", { name: "Slack channel to map" })).not.toBeInTheDocument();
  await user.click(picker);
  const southOptions = within(screen.getByRole("listbox", { name: "Mapped channel" }));
  expect(southOptions.getAllByRole("option")).toHaveLength(1);
  await user.click(southOptions.getByRole("option", { name: "South alerts", selected: true }));

  await user.click(findChannels());
  expect(await screen.findByRole("combobox", { name: "Slack channel to map" })).toBeVisible();
  const catalogQueries = request.mock.calls
    .filter(([url]) => url.startsWith(`${endpoint}/catalog?provider=slack&kind=channel`))
    .map(([url]) => new URL(url, "https://wallie.test").searchParams.get("installationId"));
  expect(catalogQueries).toEqual([north.id, south.id]);
  const commands = () =>
    request.mock.calls.flatMap(([url, init]) =>
      init?.method === "POST" ? [{ url, body: JSON.parse(String(init.body)) }] : [],
    );
  expect(commands()).toEqual([]);
  expect(screen.queryByRole("button", { name: "Link my Slack account" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Link your own Slack account" })).toHaveAttribute(
    "href",
    "/w/fixture/settings#slack-account",
  );
  await user.click(screen.getByRole("button", { name: "Disconnect connector" }));
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect connector" }),
  );
  const dialog = screen.getByRole("alertdialog");
  expect(
    await within(dialog).findByText(
      "Couldn’t disconnect the connector. Reload resources and try again.",
    ),
  ).toBeVisible();
  expect(within(dialog).queryByText("Fixture disconnect failed.")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(commands()).toEqual([
    {
      url: `${endpoint}/setup`,
      body: {
        action: "disconnect",
        installationId: south.id,
        expectedGeneration: south.generation,
      },
    },
  ]);

  await user.click(workspace);
  await user.click(
    within(screen.getByRole("listbox", { name: "Slack workspace" })).getByRole("option", {
      name: "Fixture North · Connected",
    }),
  );
  expect(picker).toHaveAttribute("data-value", resources[1].id);
  expect(
    await screen.findByText("Could not load mapped resource name for this resource."),
  ).toBeVisible();
  expect(picker).toHaveTextContent("North triage");
});

it("explains what a Linear mapping does", async () => {
  request.mockResolvedValueOnce(Response.json({ ...emptyInventory, canConfigure: true }));
  const user = userEvent.setup();
  render(
    <ConnectorResources
      factoryId={factoryId}
      factoryName="Product Development"
      workspaceId={workspaceId}
      workspaceSlug="fixture"
    />,
    { wrapper: OverlayProvider },
  );
  const provider = screen.getByRole("combobox", { name: /^Provider$/ });
  await screen.findByRole("heading", { name: "Connector setup" });
  await user.click(provider);
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Linear" }));

  expect(
    screen.getByText(
      "Map a Linear team or project to start sessions in Product Development from its issues and post updates back.",
    ),
  ).toBeVisible();
  expect(screen.getByText("No Linear team or project mapped yet")).toBeVisible();
  expect(screen.getByRole("button", { name: "Check Linear access" })).toBeEnabled();
  expect(screen.queryByRole("combobox", { name: "Resource type" })).not.toBeInTheDocument();
});

it("refreshes the pages the browser kept once Linear is reconnected with its new key", async () => {
  const tenantId = "67600000-0000-4000-8000-000000000005";
  const installation = {
    id: "67600000-0000-4000-8000-000000000004",
    provider: "linear",
    generation: 1,
    status: "credential_unavailable",
    externalTenantId: tenantId,
    externalInstallationId: tenantId,
  };
  request.mockImplementation(async (url) => {
    if (url === `${endpoint}/setup`) {
      return Response.json({ installationId: installation.id, generation: 2 });
    }
    return Response.json(
      url === endpoint
        ? { canConfigure: true, installations: [installation], resources: [] }
        : {
            provider: "linear",
            kind: "team",
            tenant: { id: tenantId, label: "Fixture Linear" },
            resources: [],
            nextCursor: null,
          },
    );
  });
  const user = userEvent.setup();
  const provider = renderResources();
  await vi.waitFor(() => expect(provider).toBeEnabled());
  await user.click(provider);
  await user.click(screen.getByRole("option", { name: "Linear" }));
  await user.click(await screen.findByRole("button", { name: "Check Linear access" }));
  router.refresh.mockClear();
  await user.click(await screen.findByRole("button", { name: "Reconnect Linear" }));

  await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
});

it("lets a manager stop a GitHub request rule reported off while the connection is unavailable", async () => {
  const installationId = "67600000-0000-4000-8000-000000000004";
  request.mockImplementation(async (url) =>
    Response.json(
      url === endpoint
        ? {
            canConfigure: true,
            installations: [
              {
                id: installationId,
                provider: "github",
                generation: 1,
                status: "credential_unavailable",
                externalTenantId: "81",
                externalInstallationId: "82",
              },
            ],
            resources: [
              {
                id: "67600000-0000-4000-8000-000000000003",
                installationId,
                provider: "github",
                kind: "repository",
                externalId: "84",
                label: "fixture-org/demo",
                mappingRevision: 1,
                enabled: true,
                connectionStatus: "credential_unavailable",
                githubRequests: [{ sourceKind: "issue", revision: 2, enabled: false, labelId: 90 }],
              },
            ],
          }
        : emptyDeliveries,
    ),
  );
  renderResources();

  expect(await screen.findByRole("heading", { name: "GitHub requests" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop issue requests" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Edit request label" })).not.toBeInTheDocument();
});
