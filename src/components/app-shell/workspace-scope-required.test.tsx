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

it("does not infer a permission denial from an empty active catalog", () => {
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="workflows"
      snapshot={basic}
      title="Graph workflows"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("No factories are available for this view");
  expect(html).toContain("Ask a workspace admin to check setup or access.");
  expect(html).not.toContain("Factory manager access needed");
  expect(html).not.toContain("Factory picker");
  expect(html).not.toContain("Manage factories");
  expect(html).not.toContain("View all sessions");
});

it("names the missing manager role when an active factory is visible but not manageable", () => {
  const readOnly = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="workflows"
      snapshot={{ ...basic, factories: [factory] }}
      title="Graph workflows"
      workspaceSlug="acme"
    />,
  );
  expect(readOnly).toContain("Factory manager access needed");
  expect(readOnly).toContain("Ask a workspace admin for access to manage a factory.");
  expect(readOnly).not.toContain("Manage factories");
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

it("offers authorized management when an unselected view has no choices", () => {
  const manageFactoriesHref = "/w/acme/settings?category=workspace#factories";
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="agents"
      snapshot={{ ...basic, scope: { kind: "pick" }, manageFactoriesHref }}
      title="Agents"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("No factories are available for this view");
  expect(html).toMatch(
    /href="\/w\/acme\/settings\?category=workspace#factories"[^>]*>Manage factories/,
  );
  expect(html).not.toContain("Ask a workspace admin");
  expect(html).not.toContain("Factory picker");
});

it.each(["analytics", "failures", "improvements", "benchmarks"] as const)(
  "lets the Insights index %s recover with its eligible picker instead of Sessions",
  (route) => {
    const html = renderToStaticMarkup(
      <WorkspaceScopeRequired
        route={route}
        snapshot={{ ...basic, factories: [factory] }}
        title="Insights"
        workspaceSlug="acme"
      />,
    );
    expect(html).toContain("Factory unavailable");
    expect(html).toContain("Choose another factory.");
    expect(html).toContain("Factory picker");
    expect(html).not.toContain("View all sessions");
  },
);

it("keeps the Sessions fallback for other routes with an eligible picker", () => {
  const html = renderToStaticMarkup(
    <WorkspaceScopeRequired
      route="agents"
      snapshot={{ ...basic, factories: [factory] }}
      title="Agents"
      workspaceSlug="acme"
    />,
  );
  expect(html).toContain("Factory picker");
  expect(html).toMatch(/href="\/w\/acme\/sessions\?factory=all"[^>]*>View all sessions/);
});

it("preserves access and authorized management recovery when Insights has no picker choices", () => {
  const manageFactoriesHref = "/w/acme/settings?category=workspace#factories";
  for (const snapshot of [basic, { ...basic, manageFactoriesHref }]) {
    const html = renderToStaticMarkup(
      <WorkspaceScopeRequired
        route="analytics"
        snapshot={snapshot}
        title="Analytics"
        workspaceSlug="acme"
      />,
    );
    expect(html).not.toContain("Factory picker");
    expect(html).not.toContain("View all sessions");
    if ("manageFactoriesHref" in snapshot) {
      expect(html).toContain(`href="${manageFactoriesHref}"`);
      expect(html).toContain("Manage factories");
    } else {
      expect(html).toContain("No factories are available for this view");
      expect(html).toContain("Ask a workspace admin to check setup or access.");
    }
  }
});
