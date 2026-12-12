// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { PersonalSlackAccountPanel } from "./personal-slack-account-panel";

const workspaceId = "67700000-0000-4000-8000-000000000001";
const productFactory = "67700000-0000-4000-8000-000000000002";
const supportFactory = "67700000-0000-4000-8000-000000000003";
const linkId = "67700000-0000-4000-8000-000000000004";
const slackEndpoint = (factoryId: string) =>
  `/api/workspaces/${workspaceId}/factories/${factoryId}/connectors/slack`;

const north = {
  id: "67700000-0000-4000-8000-000000000010",
  teamId: "T12345",
  teamName: "North Slack",
  generation: 3,
  status: "connected",
  grantedScopes: [],
  missingScopes: [],
  linkedActor: null,
};
const south = {
  ...north,
  id: "67700000-0000-4000-8000-000000000011",
  teamId: "T54321",
  teamName: "South Slack",
  generation: 5,
};

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function postedCommands() {
  return request.mock.calls.flatMap(([url, init]) =>
    init?.method === "POST" ? [{ url, body: JSON.parse(String(init.body)) }] : [],
  );
}

function setupResponse(installations: unknown[], configured = true) {
  return Response.json({ configured, canConfigure: false, installations });
}

it("lists each Slack workspace once across factories and links through the factory that sees it", async () => {
  request.mockImplementation(async (url, init) => {
    if (init?.method === "POST")
      return Response.json({ error: "Slack authorization expired." }, { status: 409 });
    if (url === slackEndpoint(productFactory)) return setupResponse([north]);
    if (url === slackEndpoint(supportFactory))
      return setupResponse([south, { ...north, linkedActor: { id: linkId, userId: "U12345" } }]);
    return Response.json({}, { status: 404 });
  });
  const user = userEvent.setup();
  render(
    <PersonalSlackAccountPanel
      factoryIds={[productFactory, supportFactory]}
      result="linked"
      workspaceId={workspaceId}
    />,
  );

  expect(screen.getByText("Your Slack identity is linked.")).toBeVisible();
  const items = await screen.findAllByRole("listitem");
  expect(items.map((item) => item.querySelector("strong")?.textContent)).toEqual([
    "North Slack",
    "South Slack",
  ]);
  expect(within(items[0]!).getByText("Slack account linked")).toBeVisible();
  expect(within(items[0]!).getByRole("button", { name: "Unlink my Slack account" })).toBeVisible();

  await user.click(within(items[1]!).getByRole("button", { name: "Link my Slack account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t start Slack authorization. Try again.",
  );
  expect(postedCommands()).toEqual([
    {
      url: slackEndpoint(supportFactory),
      body: { action: "link", installationId: south.id, expectedGeneration: 5 },
    },
  ]);
});

it("confirms before unlinking and reloads the list", async () => {
  let linked = true;
  request.mockImplementation(async (url, init) => {
    if (init?.method === "POST") {
      linked = false;
      return Response.json({ revoked: true });
    }
    return setupResponse([
      { ...north, linkedActor: linked ? { id: linkId, userId: "U12345" } : null },
    ]);
  });
  const user = userEvent.setup();
  render(
    <PersonalSlackAccountPanel
      factoryIds={[productFactory]}
      result={null}
      workspaceId={workspaceId}
    />,
    { wrapper: OverlayProvider },
  );

  await user.click(await screen.findByRole("button", { name: "Unlink my Slack account" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(postedCommands()).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Unlink account" }));

  expect(await screen.findByRole("button", { name: "Link my Slack account" })).toBeEnabled();
  expect(screen.getByText("Your Slack account was unlinked.")).toBeVisible();
  expect(postedCommands()).toEqual([
    {
      url: slackEndpoint(productFactory),
      body: { action: "revoke", installationId: north.id, linkId },
    },
  ]);
});

it("explains when there is nothing to link and recovers from a failed load", async () => {
  request
    .mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(setupResponse([]));
  const user = userEvent.setup();
  render(
    <PersonalSlackAccountPanel
      factoryIds={[productFactory]}
      result={null}
      workspaceId={workspaceId}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent("Slack accounts are unavailable.");
  await user.click(screen.getByRole("button", { name: "Reload Slack accounts" }));
  expect(
    await screen.findByText(/No Slack workspace is connected to your factories yet/u),
  ).toBeVisible();
});

it("asks for factory access before any Slack request", () => {
  render(<PersonalSlackAccountPanel factoryIds={[]} result={null} workspaceId={workspaceId} />);

  expect(screen.getByText(/Slack accounts are linked through a factory/u)).toBeVisible();
  expect(request).not.toHaveBeenCalled();
});
