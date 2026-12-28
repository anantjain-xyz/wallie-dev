// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { verificationData, workspaceSecret } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { LinearIntegrationIsland } from "@/features/settings/islands/integration-islands";
import { VerifySetupIsland } from "@/features/settings/islands/setup-usage-islands";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/settings/sandbox-capability-section", () => ({
  SandboxCapabilitySection: () => null,
}));

const connectorsHref = "/w/northwind/connectors";
const savedKey = workspaceSecret("LINEAR_API_KEY", { updatedAt: "2026-12-01T00:00:00.000Z" });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let workspaces = 0;
function settingsData(
  linearConnector: SettingsPageData["setupHealth"]["linearConnector"],
  { canManage = true, keySaved = true } = {},
): SettingsPageData {
  const data = verificationData();
  data.setupHealth.linearConnector = linearConnector;
  data.setupHealth.linearKey = {
    configured: keySaved,
    status: keySaved ? "present" : "missing",
    updatedAt: keySaved ? savedKey.updatedAt : null,
  };
  const secrets = keySaved && canManage ? [savedKey] : [];
  return {
    ...data,
    canManage,
    linearSecret: secrets[0] ?? null,
    workspace: {
      ...data.workspace,
      avatarUrl: null,
      id: `linear-reconnect-${(workspaces += 1)}`,
      slug: "northwind",
    },
    workspaceSecrets: secrets,
  };
}

function show(data: SettingsPageData) {
  return render(
    <>
      <LinearIntegrationIsland connectorsHref={connectorsHref} initialData={data} />
      <VerifySetupIsland initialData={data} />
    </>,
    { wrapper: OverlayProvider },
  );
}

const linearSection = () => document.getElementById("linear")!;
const linearRow = () => document.querySelector<HTMLElement>('tr[data-setup-check="linear"]')!;

function expectReconnect(needed: boolean) {
  const links = within(linearSection())
    .queryAllByRole("link", { hidden: true, name: "Factory → Connectors" })
    .map((link) => link.getAttribute("href"));
  expect(links).toEqual(needed ? [connectorsHref] : []);
  expect(linearRow()).toHaveAttribute("data-status", needed ? "needs-action" : "done");
  if (needed) expect(linearRow()).toHaveTextContent("Reconnect Linear in Factory → Connectors");
  // The sandbox check doesn’t use the connector, so it never waits on it.
  expect(document.querySelector('tr[data-setup-check="sandbox"]')).toHaveAttribute(
    "data-status",
    "needs-action",
  );
}

async function replaceKey(label: string, button: string) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    String(input) === "/api/secrets"
      ? Response.json({ secret: { ...savedKey, updatedAt: "2026-12-02T00:00:00.000Z" } })
      : Response.json({ ok: true }),
  );
  fireEvent.change(screen.getByLabelText(label), { target: { value: "lin_api_new" } });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { hidden: true, name: button })),
  );
}

it("asks to reconnect as soon as the key of a connected connector is replaced", async () => {
  show(settingsData("connected"));
  expectReconnect(false);

  await replaceKey("Replace Linear API key", "Replace and test key");

  expect(screen.getByText("Linear accepted the API key.")).toBeInTheDocument();
  expectReconnect(true);
});

it("asks nothing after a key is replaced in a workspace without a connector", async () => {
  show(settingsData(null));
  await replaceKey("Replace Linear API key", "Replace and test key");
  expectReconnect(false);
});

it("asks to reconnect once a new key is saved for a connector whose key was removed", async () => {
  show(settingsData("needs_reconnect", { keySaved: false }));
  expect(within(linearSection()).queryByText(/Linear API key changed/)).toBeNull();
  await replaceKey("Linear API key", "Save and test key");
  expectReconnect(true);
});

it("shows members, who can’t see the key, that the connector must be reconnected", () => {
  show(settingsData("needs_reconnect", { canManage: false }));
  expectReconnect(true);
});

it("stops asking once a refresh reports the connector connected again", () => {
  const data = settingsData("needs_reconnect");
  const view = render(
    <LinearIntegrationIsland connectorsHref={connectorsHref} initialData={data} />,
    { wrapper: OverlayProvider },
  );
  expect(within(linearSection()).getByText(/Linear API key changed/)).toBeInTheDocument();
  view.rerender(
    <LinearIntegrationIsland
      connectorsHref={connectorsHref}
      initialData={{
        ...data,
        setupHealth: { ...data.setupHealth, linearConnector: "connected" },
      }}
    />,
  );
  expect(within(linearSection()).queryByText(/Linear API key changed/)).toBeNull();
});
