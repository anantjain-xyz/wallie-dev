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

const ownLinksEndpoint = `/api/workspaces/${workspaceId}/slack-links`;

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

const ownLink = {
  id: linkId,
  userId: "U12345",
  installationId: north.id,
  teamId: north.teamId,
  teamName: north.teamName,
};

type Respond = (url: string, init?: RequestInit) => Promise<Response>;
const request = vi.fn<Respond>();

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function sentCommands() {
  return request.mock.calls.flatMap(([url, init]) =>
    init?.method ? [{ method: init.method, url, body: JSON.parse(String(init.body)) }] : [],
  );
}

/** Answers the member's own links; every other request goes to `handle`. */
function respond(links: () => unknown[], handle: Respond) {
  request.mockImplementation(async (url, init) => {
    if (url !== ownLinksEndpoint) return handle(url, init);
    return Response.json({ links: links() });
  });
}

function setupResponse(installations: unknown[], configured = true) {
  return Response.json({ configured, canConfigure: false, installations });
}

it("lists each Slack workspace once across factories and links through the factory that sees it", async () => {
  respond(
    () => [ownLink],
    async (url, init) => {
      if (init?.method === "POST")
        return Response.json({ error: "Slack authorization expired." }, { status: 409 });
      if (url === slackEndpoint(productFactory)) return setupResponse([north]);
      if (url === slackEndpoint(supportFactory))
        return setupResponse([south, { ...north, linkedActor: { id: linkId, userId: "U12345" } }]);
      return Response.json({}, { status: 404 });
    },
  );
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
  expect(sentCommands()).toEqual([
    {
      method: "POST",
      url: slackEndpoint(supportFactory),
      body: { action: "link", installationId: south.id, expectedGeneration: 5 },
    },
  ]);
});

it("confirms before unlinking and reloads the list", async () => {
  let linked = true;
  request.mockImplementation(async (url, init) => {
    if (init?.method === "DELETE") {
      linked = false;
      return Response.json({ revoked: true });
    }
    if (url === ownLinksEndpoint) return Response.json({ links: linked ? [ownLink] : [] });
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
  expect(sentCommands()).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Unlink account" }));

  expect(await screen.findByRole("button", { name: "Link my Slack account" })).toBeEnabled();
  expect(screen.getByText("Your Slack account was unlinked.")).toBeVisible();
  expect(sentCommands()).toEqual([{ method: "DELETE", url: ownLinksEndpoint, body: { linkId } }]);
});

it("explains when there is nothing to link and recovers from a failed load", async () => {
  const answers = [Response.json({ error: "Unavailable" }, { status: 503 }), setupResponse([])];
  respond(
    () => [],
    async () => answers.shift()!,
  );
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

it("asks for factory access when the member has no factory and no link", async () => {
  respond(
    () => [],
    async () => Response.json({}, { status: 404 }),
  );
  render(<PersonalSlackAccountPanel factoryIds={[]} result={null} workspaceId={workspaceId} />);

  expect(await screen.findByText(/Slack accounts are linked through a factory/u)).toBeVisible();
  expect(request.mock.calls.map(([url]) => url)).toEqual([ownLinksEndpoint]);
});

it("does not hide a failed read of the member's own links", async () => {
  request.mockResolvedValue(Response.json({ error: "Unavailable" }, { status: 503 }));
  render(<PersonalSlackAccountPanel factoryIds={[]} result={null} workspaceId={workspaceId} />);

  expect(await screen.findByRole("alert")).toHaveTextContent("Slack accounts are unavailable.");
  expect(screen.getByRole("button", { name: "Reload Slack accounts" })).toBeEnabled();
});

it("shows and unlinks a member's own Slack account when they have no factory", async () => {
  let linked = true;
  request.mockImplementation(async (url, init) => {
    if (url !== ownLinksEndpoint) return Response.json({}, { status: 404 });
    if (init?.method === "DELETE") {
      linked = false;
      return Response.json({ revoked: true });
    }
    return Response.json({ links: linked ? [ownLink] : [] });
  });
  const user = userEvent.setup();
  render(<PersonalSlackAccountPanel factoryIds={[]} result={null} workspaceId={workspaceId} />, {
    wrapper: OverlayProvider,
  });

  const item = await screen.findByRole("listitem");
  expect(within(item).getByText("North Slack")).toBeVisible();
  await user.click(within(item).getByRole("button", { name: "Unlink my Slack account" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Unlink account" }));

  expect(await screen.findByText("Your Slack account was unlinked.")).toBeVisible();
  expect(await screen.findByText(/Slack accounts are linked through a factory/u)).toBeVisible();
  expect(sentCommands()).toEqual([{ method: "DELETE", url: ownLinksEndpoint, body: { linkId } }]);
});
