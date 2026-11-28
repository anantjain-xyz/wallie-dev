import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { WorkspaceScopeRequired } from "./workspace-scope-required";

vi.mock("@/features/factories/factory-selector", () => ({
  FactorySelector: () => <button type="button">Factory picker</button>,
}));

const basic = {
  factories: [],
  locationKey: "location",
  picker: "header",
  scope: { kind: "unavailable" },
  viewerId: "viewer",
  workspaceId: "workspace",
} as const;
const factory = { id: "fictional", isDefault: false, name: "Mosslight", status: "active" } as const;

it("separates no access from a known missing factory-manager role", () => {
  const noAccess = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="automations"
      snapshot={basic}
      title="Automations"
      workspaceSlug="acme"
    />,
  );
  expect(noAccess).toContain("No factory access");
  expect(noAccess).not.toContain("Back to automations");
  expect(noAccess).not.toContain("View all sessions");
  const readOnly = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="automations"
      snapshot={{ ...basic, factories: [factory] }}
      title="Automations"
      workspaceSlug="acme"
    />,
  );
  expect(readOnly).toContain("Factory manager access needed");
  expect(readOnly).toContain("Ask a workspace admin for access to manage a factory.");
  expect(readOnly).not.toContain("Back to automations");
  expect(readOnly).not.toContain("Factory picker");
});

it("offers Automations recovery only where a manager can choose a different factory", () => {
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="automations"
      snapshot={{ ...basic, factories: [{ ...factory, canManage: true }] }}
      title="Automations"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("Factory unavailable");
  expect(html).toContain("Back to automations");
  expect(html).not.toContain("View all sessions");
});

it("offers authorized archive management ahead of asking for an active-factory role", () => {
  const manageHref = "/w/acme/settings?category=workspace#factories";
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="governance"
      snapshot={{ ...basic, factories: [factory], manageFactoriesHref: manageHref }}
      title="Access"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("Factory unavailable");
  expect(html).toContain(`href="${manageHref}"`);
  expect(html).not.toContain("Factory manager access needed");
  expect(html).not.toContain("View all sessions");
});

it("shows the eligible selector for an ordinary unselected leaf", () => {
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="agents"
      snapshot={{ ...basic, factories: [factory], scope: { kind: "pick" } }}
      title="Agents"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("Choose a factory");
  expect(html).toContain("Factory picker");
  expect(html).not.toContain("Select a factory to open");
  expect(html).not.toContain("View all sessions");
});
