// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import type { ConnectorInstallation, ConnectorResource } from "./resources";
import { ConnectorSetup } from "./setup";

const endpoint = "/api/fixture/connectors";
const installation: ConnectorInstallation = {
  id: "68500000-0000-4000-8000-000000000001",
  provider: "linear",
  status: "connected",
  generation: 7,
  externalTenantId: "fixture-linear",
  externalInstallationId: "fixture-linear",
};
const teamId = "68500000-0000-4000-8000-000000000002";
const projectId = "68500000-0000-4000-8000-000000000003";
const resourceId = "68500000-0000-4000-8000-000000000004";

function catalog(kind: "team" | "project", id: string, label: string) {
  return Response.json({
    provider: "linear",
    kind,
    tenant: { id: installation.externalTenantId, label: "Fixture Linear" },
    resources: [{ id, label }],
    nextCursor: null,
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("scopes Linear lookups and resets the mapping choice when resource type changes", async () => {
  const pendingMap = Promise.withResolvers<Response>();
  const request = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(catalog("team", teamId, "Fixture team"))
    .mockResolvedValueOnce(catalog("project", projectId, "Fixture project"))
    .mockReturnValueOnce(pendingMap.promise);
  vi.stubGlobal("fetch", request);
  const onChanged = vi.fn();
  const user = userEvent.setup();
  render(
    <ConnectorSetup
      disabled={false}
      endpoint={endpoint}
      installations={[installation]}
      onChanged={onChanged}
      provider="linear"
      resources={[]}
      workspaceSlug="acme"
    />,
    { wrapper: OverlayProvider },
  );

  const kind = screen.getByRole("combobox", { name: "Resource type" });
  const find = (kind: "teams" | "projects") => screen.getByRole("button", { name: `Find ${kind}` });
  expect(kind).toHaveTextContent("Team");
  await user.click(find("teams"));
  expect(request).toHaveBeenNthCalledWith(1, `${endpoint}/catalog?provider=linear&kind=team`);
  const team = await screen.findByRole("combobox", { name: "Resource to map" });
  await user.click(team);
  await user.click(screen.getByRole("option", { name: "Fixture team" }));
  expect(screen.getByRole("button", { name: "Map to factory" })).toBeEnabled();

  await user.click(kind);
  expect(screen.getByRole("listbox", { name: "Resource type" })).toBeVisible();
  expect(screen.getByRole("option", { name: "Team", selected: true })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(kind).toHaveFocus();
  expect(team).toHaveTextContent("Fixture team");
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(kind).toHaveTextContent("Project");
  expect(kind).toHaveFocus();
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Resource to map")).not.toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);

  await user.click(find("projects"));
  expect(request).toHaveBeenNthCalledWith(2, `${endpoint}/catalog?provider=linear&kind=project`);
  const project = await screen.findByRole("combobox", { name: "Resource to map" });
  const map = screen.getByRole("button", { name: "Map to factory" });
  expect(project).toHaveTextContent("Choose an option");
  expect(map).toBeDisabled();
  await user.click(project);
  await user.click(screen.getByRole("option", { name: "Fixture project" }));
  await user.click(map);
  expect(project).toBeDisabled();
  expect(kind).toBeDisabled();
  expect(request).toHaveBeenCalledTimes(3);
  const [url, init] = request.mock.calls[2];
  expect(url).toBe(`${endpoint}/setup`);
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({
    action: "map",
    installationId: installation.id,
    expectedGeneration: 7,
    expectedMappingRevision: 0,
    resource: { kind: "project", id: projectId },
  });

  pendingMap.resolve(Response.json({ resourceId, mappingRevision: 1 }));
  expect(await screen.findByText("Resource mapped to this factory.")).toBeVisible();
  expect(onChanged).toHaveBeenCalledWith(resourceId);
  expect(kind).toBeEnabled();
  expect(kind).toHaveTextContent("Project");
});

it("resets verified GitHub catalog choices and opens existing mappings by their mapped ID", async () => {
  const githubInstallation: ConnectorInstallation = {
    ...installation,
    provider: "github",
    externalTenantId: "8421",
    externalInstallationId: "4211",
  };
  const repositoryId = "68500000-0000-4000-8000-000000000005";
  const githubCatalog = {
    provider: "github",
    kind: "repository",
    tenant: { id: githubInstallation.externalTenantId, label: "Fixture GitHub" },
    resources: [
      {
        id: repositoryId,
        externalId: "4321",
        label: "fixture/repository",
      },
    ],
    nextCursor: null,
  };
  const otherInstallation: ConnectorInstallation = {
    ...githubInstallation,
    id: "68500000-0000-4000-8000-000000000006",
    externalTenantId: "8422",
    externalInstallationId: "4212",
  };
  const otherCatalog = {
    ...githubCatalog,
    tenant: { id: otherInstallation.externalTenantId, label: "Other fixture GitHub" },
    resources: [
      {
        id: "68500000-0000-4000-8000-000000000007",
        externalId: "4322",
        label: "other/repository",
      },
    ],
  };
  const request = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(
      Response.json({ ...githubCatalog, tenant: { id: "9999", label: "Unconnected fixture" } }),
    )
    .mockResolvedValueOnce(Response.json({ ...githubCatalog, resources: [] }))
    .mockResolvedValueOnce(Response.json({ ...githubCatalog, nextCursor: repositoryId }))
    .mockResolvedValueOnce(Response.json(otherCatalog))
    .mockResolvedValueOnce(Response.json(otherCatalog));
  vi.stubGlobal("fetch", request);
  const onSelectMapped = vi.fn();
  const user = userEvent.setup();
  render(
    <ConnectorSetup
      disabled={false}
      endpoint={endpoint}
      installations={[githubInstallation, otherInstallation]}
      onChanged={vi.fn()}
      onSelectMapped={onSelectMapped}
      provider="github"
      workspaceSlug="acme"
      resources={[
        {
          id: resourceId,
          installationId: githubInstallation.id,
          provider: "github",
          kind: "repository",
          externalId: "4321",
          label: "fixture/repository",
          mappingRevision: 4,
          enabled: true,
          connectionStatus: "connected",
          githubRequests: [],
        },
      ]}
    />,
    { wrapper: OverlayProvider },
  );

  const find = screen.getByRole("button", { name: "Find repositories" });
  await user.click(find);
  expect(await screen.findByRole("button", { name: "Connect GitHub" })).toBeEnabled();
  expect(screen.queryByRole("combobox", { name: "Resource to map" })).not.toBeInTheDocument();
  await user.click(find);
  expect(await screen.findByText("No available options were returned.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Map to factory" })).toBeDisabled();

  await user.click(find);
  const picker = await screen.findByRole("combobox", { name: "Resource to map" });
  await user.click(picker);
  await user.click(screen.getByRole("option", { name: "fixture/repository" }));
  expect(onSelectMapped).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "View mapped resource" }));
  expect(onSelectMapped).toHaveBeenCalledExactlyOnceWith(resourceId, "fixture/repository");

  await user.click(screen.getByRole("button", { name: "Load more options" }));
  expect(picker).toHaveTextContent("Choose an option");
  expect(screen.getByRole("button", { name: "Map to factory" })).toBeDisabled();
  await user.click(picker);
  expect(screen.queryByRole("option", { name: "fixture/repository" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "other/repository" }));
  await user.click(find);
  expect(picker).toHaveTextContent("Choose an option");
  expect(screen.getByRole("button", { name: "Map to factory" })).toBeDisabled();
  const lookup = `${endpoint}/catalog?provider=github&kind=repository`;
  expect(request.mock.calls).toEqual([
    [lookup],
    [lookup],
    [lookup],
    [`${lookup}&cursor=${repositoryId}`],
    [lookup],
  ]);
});

it("checks Linear access before connecting and shows fetched choices after connecting", async () => {
  const request = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(catalog("team", teamId, "Fixture team"))
    .mockResolvedValueOnce(
      Response.json({ installationId: installation.id, generation: installation.generation }),
    );
  vi.stubGlobal("fetch", request);
  const onChanged = vi.fn();
  const user = userEvent.setup();
  const props = {
    disabled: false,
    endpoint,
    factoryName: "Product Development",
    onChanged,
    provider: "linear" as const,
    resources: [],
    workspaceSlug: "acme",
  };
  const { rerender } = render(<ConnectorSetup {...props} installations={[]} />, {
    wrapper: OverlayProvider,
  });

  expect(screen.getByText(/to find teams and projects\./)).toBeVisible();
  expect(screen.getByText(/which issue statuses start sessions/)).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Resource type" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Find / })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Check Linear access" }));
  expect(request).toHaveBeenNthCalledWith(1, `${endpoint}/catalog?provider=linear&kind=team`);
  expect(await screen.findByText("Access confirmed for Fixture Linear")).toBeVisible();
  expect(
    screen.getByText(
      "Connecting adds Fixture Linear to this workspace. Every factory can then map its teams and projects.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Resource to map" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Connect Linear" }));
  expect(await screen.findByText("Connector connected.")).toBeVisible();
  const [url, init] = request.mock.calls[1];
  expect(url).toBe(`${endpoint}/setup`);
  expect(JSON.parse(String(init?.body))).toEqual({
    action: "connect",
    provider: "linear",
    expectedGeneration: 0,
    expectedTenantId: installation.externalTenantId,
  });
  expect(onChanged).toHaveBeenCalledOnce();

  rerender(
    <ConnectorSetup {...props} installation={installation} installations={[installation]} />,
  );
  expect(screen.getByRole("combobox", { name: "Resource type" })).toHaveTextContent("Team");
  expect(screen.getByText("Choose a team or project to map to Product Development.")).toBeVisible();
  expect(screen.queryByText(/Save a key/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Find teams" })).toBeEnabled();
  const picker = screen.getByRole("combobox", { name: "Resource to map" });
  await user.click(picker);
  await user.click(screen.getByRole("option", { name: "Fixture team" }));
  expect(screen.getByRole("button", { name: "Map to factory" })).toBeEnabled();
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps the key instruction while Linear access is unavailable", () => {
  render(
    <ConnectorSetup
      disabled={false}
      endpoint={endpoint}
      installation={{ ...installation, status: "credential_unavailable" }}
      installations={[{ ...installation, status: "credential_unavailable" }]}
      onChanged={vi.fn()}
      provider="linear"
      resources={[]}
      workspaceSlug="acme"
    />,
    { wrapper: OverlayProvider },
  );

  expect(screen.getByText(/to find teams and projects\./)).toHaveTextContent(
    "Save a key in Linear settings to find teams and projects.",
  );
  // The key is saved in Workspace → Integrations, not on the Connectors page.
  expect(screen.getByRole("link", { name: "Linear settings" })).toHaveAttribute(
    "href",
    "/w/acme/workspace/integrations#linear",
  );
  expect(screen.getByRole("button", { name: "Check Linear access" })).toBeEnabled();
  expect(screen.queryByRole("combobox", { name: "Resource type" })).not.toBeInTheDocument();
});

it("explains the workspace scope of connecting GitHub", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<(url: string) => Promise<Response>>().mockResolvedValueOnce(
      Response.json({
        provider: "github",
        kind: "repository",
        tenant: { id: "8421", label: "Fixture GitHub" },
        resources: [],
        nextCursor: null,
      }),
    ),
  );
  const user = userEvent.setup();
  render(
    <ConnectorSetup
      disabled={false}
      endpoint={endpoint}
      installations={[]}
      onChanged={vi.fn()}
      provider="github"
      resources={[]}
      workspaceSlug="acme"
    />,
    { wrapper: OverlayProvider },
  );

  expect(screen.queryByText(/which issue statuses/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "GitHub App" })).toHaveAttribute(
    "href",
    "/w/acme/workspace/integrations#github",
  );
  await user.click(screen.getByRole("button", { name: "Check GitHub access" }));
  expect(
    await screen.findByText(
      "Connecting adds Fixture GitHub to this workspace. Every factory can then map its repositories.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Connect GitHub" })).toBeEnabled();
});

it("offers release only for a disabled mapping and sends the exact revisions", async () => {
  const mapping: ConnectorResource = {
    id: resourceId,
    installationId: installation.id,
    provider: "linear",
    kind: "team",
    externalId: teamId,
    label: "Platform",
    mappingRevision: 4,
    enabled: true,
    connectionStatus: "connected",
    githubRequests: [],
  };
  const props = {
    disabled: false,
    endpoint,
    factoryName: "Delivery",
    installation,
    installations: [installation],
    provider: "linear" as const,
    workspaceSlug: "acme",
  };
  const { rerender } = render(
    <ConnectorSetup {...props} onChanged={vi.fn()} resource={mapping} resources={[mapping]} />,
    { wrapper: OverlayProvider },
  );
  expect(screen.getByRole("button", { name: "Disable mapping" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Release resource" })).not.toBeInTheDocument();

  const fetchMock = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(Response.json({ released: true }));
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  const disabledMapping = { ...mapping, enabled: false, mappingRevision: 5 };
  rerender(
    <ConnectorSetup
      {...props}
      onChanged={onChanged}
      resource={disabledMapping}
      resources={[disabledMapping]}
    />,
  );
  const user = userEvent.setup();
  expect(screen.queryByRole("button", { name: "Disable mapping" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Release resource" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Release Platform from this factory?");
  expect(dialog).toHaveTextContent("another factory or workspace can map it");
  await user.click(within(dialog).getByRole("button", { name: "Release resource" }));

  expect(fetchMock).toHaveBeenCalledWith(`${endpoint}/setup`, expect.anything());
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    action: "release",
    resourceId,
    expectedGeneration: 7,
    expectedMappingRevision: 5,
  });
  expect(onChanged).toHaveBeenCalled();
  expect(
    await screen.findByText("Resource released. Another factory or workspace can map it now."),
  ).toBeVisible();
});

it("explains when a shared Linear organization needs a Linear admin key", async () => {
  const request = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(catalog("team", teamId, "Fixture team"))
    .mockResolvedValueOnce(
      Response.json(
        { code: "linear_admin_required", error: "Refused by the server." },
        { status: 403 },
      ),
    );
  vi.stubGlobal("fetch", request);
  const onChanged = vi.fn();
  const user = userEvent.setup();
  render(
    <ConnectorSetup
      disabled={false}
      endpoint={endpoint}
      installations={[]}
      onChanged={onChanged}
      provider="linear"
      resources={[]}
      workspaceSlug="acme"
    />,
    { wrapper: OverlayProvider },
  );

  await user.click(screen.getByRole("button", { name: "Check Linear access" }));
  await user.click(await screen.findByRole("button", { name: "Connect Linear" }));
  expect(
    await screen.findByText(
      "Another workspace already uses this Linear organization. To connect it here too, save an API key from a Linear admin in Linear settings.",
    ),
  ).toBeVisible();
  expect(onChanged).not.toHaveBeenCalled();
});
