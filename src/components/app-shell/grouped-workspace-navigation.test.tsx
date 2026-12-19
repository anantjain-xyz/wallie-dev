import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import type { WorkspaceNavigationScope } from "@/components/app-shell/workspace-location";
import { WorkspaceSubNavigation } from "@/components/app-shell/workspace-subnavigation";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mobile = {
  id: "mobile",
  name: "Mobile app",
  isDefault: false,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;

const nav = (partial: Partial<Parameters<typeof getGroupedWorkspaceNavigation>[0]> = {}) =>
  getGroupedWorkspaceNavigation({
    canManageDefinition: true,
    factories: [mobile],
    pathname: "/w/tandem",
    scope: { kind: "factory", factory: mobile },
    workspaceSlug: "tandem",
    ...partial,
  });

describe("grouped workspace navigation", () => {
  it("has seven destinations led by Wallie, lands Factory on Overview, and leaves Wallie, Workspace and Settings global", () => {
    expect(nav().sidebar.map(({ label }) => label)).toEqual([
      "Wallie",
      "Inbox",
      "Sessions",
      "Analytics",
      "Factory",
      "Workspace",
      "Settings",
    ]);
    expect(nav().sidebar.map(({ href }) => href)).toEqual([
      "/w/tandem/wallie",
      "/w/tandem/inbox?factory=mobile",
      "/w/tandem?factory=mobile",
      "/w/tandem/analytics?factory=mobile",
      "/w/tandem/factory?factory=mobile",
      "/w/tandem/workspace",
      "/w/tandem/settings",
    ]);
  });

  it("links Settings' Factory entries to a validated remembered factory without a hint", () => {
    const fromSettings = (scope: WorkspaceNavigationScope) =>
      nav({ pathname: "/w/tandem/settings", preferRememberedScope: true, scope });
    const remembered = fromSettings({ kind: "factory", factory: mobile });
    expect(remembered.sidebar.find(({ id }) => id === "factory")?.href).toBe(
      "/w/tandem/factory?factory=mobile",
    );
    expect(
      remembered.drawer.factory?.flatMap(({ items }) => items).map(({ href }) => href),
    ).toEqual([
      "/w/tandem/factory?factory=mobile",
      "/w/tandem/workflows?factory=mobile",
      "/w/tandem/automations?factory=mobile",
      "/w/tandem/connectors?factory=mobile",
      "/w/tandem/agents?factory=mobile",
      "/w/tandem/context?factory=mobile",
      "/w/tandem/memory?factory=mobile",
      "/w/tandem/scorers?factory=mobile",
      "/w/tandem/definition?factory=mobile",
      "/w/tandem/policies?factory=mobile",
      "/w/tandem/governance?factory=mobile",
    ]);

    const unknown = "5f0c8a52-0d0e-4a4f-9d7c-2b8f3c6e1a90";
    expect(
      fromSettings({ kind: "remembered", value: unknown }).sidebar.find(
        ({ id }) => id === "factory",
      )?.href,
    ).toBe(`/w/tandem/factory?lastFactory=${unknown}`);
    expect(fromSettings({ kind: "global" }).sidebar.find(({ id }) => id === "factory")?.href).toBe(
      "/w/tandem/factory",
    );
  });

  it.each([
    ["/runs", { kind: "all" }, "?factory=all"],
    ["/runs", { kind: "unavailable" }, "?factory=unavailable"],
    ["/runs/run-id", { kind: "factory", factory: mobile }, "?factory=mobile"],
    ["/runs/run-id", { kind: "resource-pending" }, ""],
  ] as const)(
    "places Runs at %s with %j under Analytics as its last view",
    (path, scope, query) => {
      const runs = nav({ pathname: `/w/tandem${path}`, scope });
      expect(runs.activeItem).toEqual({
        active: true,
        href: `/w/tandem/runs${query}`,
        id: "insights",
        label: "Analytics",
      });
      expect(runs.tabs).toEqual(
        [
          ["Overview", "analytics"],
          ["Failure groups", "failure-groups"],
          ["Improvements", "improvements"],
          ["Benchmarks", "benchmarks"],
          ["Runs", "runs"],
        ].map(([label, route]) => ({
          active: label === "Runs",
          href: `/w/tandem/${route}${query}`,
          label,
        })),
      );
      // Analytics views are a rail group like Factory's, with no headings.
      expect(runs.groups).toEqual([{ id: "insights", items: runs.tabs }]);
      expect(runs.rail.insights).toEqual(runs.groups);
    },
  );

  it("offers Runs across factories from an Analytics view that still needs a factory", () => {
    const { tabs } = nav({ pathname: "/w/tandem/analytics", scope: { kind: "pick" } });
    expect(tabs.at(-1)).toEqual({
      active: false,
      href: "/w/tandem/runs?factory=all",
      label: "Runs",
    });
  });

  it("preserves current Analytics views on their existing URLs", () => {
    const improvement = nav({ pathname: "/w/tandem/improvements/proposal" });
    expect(improvement.activeItem?.id).toBe("insights");
    expect(improvement.tabs.filter(({ active }) => active)).toEqual([
      { active: true, href: "/w/tandem/improvements?factory=mobile", label: "Improvements" },
    ]);
  });

  it("renders Analytics views below the rail's breakpoint as a picker naming the current view", () => {
    const { groups } = nav({ pathname: "/w/tandem/benchmarks/suite-1/comparisons/comparison-1" });
    const markup = renderToStaticMarkup(
      <WorkspaceSubNavigation label="Analytics" groups={groups} />,
    );
    expect(markup).toContain("data-workspace-subnav");
    expect(markup).toContain("lg:hidden");
    expect(markup).not.toContain("<nav ");
    expect(markup).toContain("Analytics view:");
    expect(markup).toContain("Benchmarks");
    expect(markup).toContain("4 of 5");
  });

  it.each([
    ["analytics", "Overview"],
    ["failure-groups", "Failure groups"],
    ["failure-groups/cohort-1", "Failure groups"],
    ["failure-groups/cohort-1/validation/member-1", "Failure groups"],
    ["improvements", "Improvements"],
    ["improvements/proposal-1", "Improvements"],
    ["benchmarks", "Benchmarks"],
    ["benchmarks/suite-1/comparisons/comparison-1", "Benchmarks"],
    ["runs", "Runs"],
    ["runs/run-1", "Runs"],
  ])("marks one current view for /%s", (path, view) => {
    const { tabs } = nav({ pathname: `/w/tandem/${path}` });
    expect(tabs.filter(({ active }) => active).map(({ label }) => label)).toEqual([view]);
  });

  it.each([
    [{ kind: "factory", factory: mobile }, "?factory=mobile"],
    [{ kind: "pick" }, "?factory=all"],
    [{ kind: "unavailable" }, "?factory=unavailable"],
    [{ kind: "resource-pending" }, ""],
  ] as const)("carries the factory scope %j on every Analytics view", (scope, query) => {
    const { tabs } = nav({ pathname: "/w/tandem/failure-groups/cohort-1", scope });
    expect(tabs.map(({ href }) => href)).toEqual(
      ["analytics", "failure-groups", "improvements", "benchmarks", "runs"].map(
        (route) => `/w/tandem/${route}${query}`,
      ),
    );
  });

  it("marks Wallie current on its page without a rail group or factory scope", () => {
    const wallie = nav({ pathname: "/w/tandem/wallie" });
    expect(wallie.activeItem).toEqual({
      active: true,
      href: "/w/tandem/wallie",
      id: "bots",
      label: "Wallie",
    });
    expect(wallie.groups).toEqual([]);
    expect(wallie.rail.bots).toBeUndefined();
  });

  it("recognizes Inbox as the origin of a review without carrying the inbox filter as the resource owner", () => {
    const review = nav({
      pathname: "/w/tandem/sessions/112",
      returnTo: "/w/tandem/inbox?factory=all",
    });
    expect(review.activeItem?.href).toBe("/w/tandem/inbox?factory=all");
    expect(review.sidebar.find(({ id }) => id === "sessions")?.href).toBe(
      "/w/tandem/sessions?factory=mobile",
    );
    expect(
      nav({ pathname: "/w/tandem/sessions/112", returnTo: "/w/other/inbox" }).activeItem?.id,
    ).toBe("sessions");
  });

  it("groups Factory views around Overview, Execution, Building blocks, and Environment without API docs", () => {
    const factory = nav({ pathname: "/w/tandem/factory" });
    expect(
      factory.groups.map(({ label, items }) => [label ?? null, items.map((i) => i.label)]),
    ).toEqual([
      [null, ["Overview"]],
      ["Execution", ["Workflows", "Automations", "Connectors"]],
      ["Building blocks", ["Agents", "Context", "Memory", "Scorers"]],
      ["Environment", ["Runtime & Releases", "Policies", "Access"]],
    ]);
    expect(factory.tabs).toEqual(
      [
        ["Overview", "factory"],
        ["Workflows", "workflows"],
        ["Automations", "automations"],
        ["Connectors", "connectors"],
        ["Agents", "agents"],
        ["Context", "context"],
        ["Memory", "memory"],
        ["Scorers", "scorers"],
        ["Runtime & Releases", "definition"],
        ["Policies", "policies"],
        ["Access", "governance"],
      ].map(([label, path]) => ({
        active: label === "Overview",
        label,
        href: `/w/tandem/${path}?factory=mobile`,
      })),
    );
    // The desktop rail shows these as the Factory group; Analytics, Factory and Workspace are the rail groups.
    expect(factory.rail).toEqual({
      insights: factory.drawer.insights,
      factory: factory.groups,
      workspace: factory.drawer.workspace,
    });
    expect(nav({ pathname: "/w/tandem/inbox" }).rail).toEqual(
      nav({ pathname: "/w/tandem/inbox" }).drawer,
    );
    expect(nav({ pathname: "/w/tandem/inbox" }).groups).toEqual([]);
    // Below the rail's breakpoint the same pages are a picker, not a second column.
    const markup = renderToStaticMarkup(
      <WorkspaceSubNavigation label="Factory" groups={factory.groups} />,
    );
    expect(markup).not.toContain("<nav ");
    expect(markup).toContain("lg:hidden");
    expect(markup).not.toContain("md:w-46");
    expect(markup).toContain("Factory view:");
    expect(markup).not.toContain('href="/docs"');
    expect(
      renderToStaticMarkup(
        <WorkspaceSubNavigation label="Factory" groups={factory.groups} wideContent />,
      ),
    ).toContain("xl:hidden");
  });

  it.each([
    ["factory", "Overview"],
    ["workflows/workflow-1", "Workflows"],
    ["automations", "Automations"],
    ["connectors", "Connectors"],
    ["agents/agent-1", "Agents"],
    ["context", "Context"],
    ["memory", "Memory"],
    ["scorers/scorer-1", "Scorers"],
    ["definition", "Runtime & Releases"],
    ["policies", "Policies"],
    ["governance", "Access"],
  ])("marks one current item by route for %s", (path, label) => {
    const { tabs } = nav({ pathname: `/w/tandem/${path}` });
    expect(tabs.filter(({ active }) => active).map((item) => item.label)).toEqual([label]);
  });

  it("keeps Runtime & Releases and Policies operator-only, preserves management gates, and omits empty groups", () => {
    const reader = { ...mobile, canManage: false };
    const retired = { ...mobile, status: "archived" as const };
    const summary = (
      factories: FactorySelectionOption[],
      canManageDefinition: boolean,
      factory = factories[0],
    ) => {
      const result = nav({
        pathname: "/w/tandem/agents",
        canManageDefinition,
        factories,
        scope: { kind: "factory", factory },
      });
      return {
        groups: result.groups.map(({ id }) => id),
        labels: result.tabs.map(({ label }) => label),
      };
    };

    expect(summary([reader], false)).toEqual({
      groups: ["overview", "building-blocks"],
      labels: ["Overview", "Agents", "Scorers"],
    });
    expect(summary([retired], true)).toEqual({
      groups: ["overview", "building-blocks"],
      labels: ["Overview", "Agents", "Scorers"],
    });
    expect(summary([mobile], false)).toEqual({
      groups: ["overview", "execution", "building-blocks", "environment"],
      labels: [
        "Overview",
        "Workflows",
        "Automations",
        "Connectors",
        "Agents",
        "Context",
        "Memory",
        "Scorers",
        "Access",
      ],
    });
  });

  it("keeps Factory Overview and catalog views available when no factory is active", () => {
    const { tabs } = nav({
      pathname: "/w/tandem/agents",
      canManageDefinition: false,
      factories: [],
      scope: { kind: "unavailable" },
    });
    expect(tabs.map(({ label }) => label)).toEqual(["Overview", "Agents", "Scorers"]);
  });

  it.each([
    ["global", "all"],
    ["resource-pending", "all"],
    ["pick", "all"],
    ["unavailable", "unavailable"],
  ] as const)("never opens Default when Factory scope is %s", (kind, request) => {
    const { activeItem, tabs } = nav({
      pathname: "/w/tandem/definition",
      scope: { kind },
    });
    expect(activeItem?.href).toBe(`/w/tandem/definition?factory=${request}`);
    expect(tabs).toContainEqual({
      active: true,
      href: `/w/tandem/definition?factory=${request}`,
      label: "Runtime & Releases",
    });
    expect(tabs.every(({ href }) => href.endsWith(`?factory=${request}`))).toBe(true);
  });

  it.each([
    ["Inbox", "/w/tandem/inbox"],
    ["Analytics", "/w/tandem/analytics"],
    ["Factory", "/w/tandem/factory"],
    ["Settings", "/w/tandem/settings"],
    ["a session detail page", "/w/tandem/sessions/112"],
  ])("routes Sessions to Board from %s when the preference is board", (_label, pathname) => {
    const { sidebar } = nav({ pathname, preferredSessionsView: "board" });
    expect(sidebar.find(({ id }) => id === "sessions")?.href).toBe("/w/tandem?factory=mobile");
  });

  it.each([
    ["Inbox", "/w/tandem/inbox"],
    ["Analytics", "/w/tandem/analytics"],
    ["Factory", "/w/tandem/factory"],
    ["Settings", "/w/tandem/settings"],
    ["a session detail page", "/w/tandem/sessions/112"],
  ])("routes Sessions to List from %s when the preference is list", (_label, pathname) => {
    const { sidebar } = nav({ pathname, preferredSessionsView: "list" });
    expect(sidebar.find(({ id }) => id === "sessions")?.href).toBe(
      "/w/tandem/sessions?factory=mobile",
    );
  });

  it("defaults the Sessions entry to List when no preference is provided", () => {
    const { sidebar } = nav({ pathname: "/w/tandem/inbox" });
    expect(sidebar.find(({ id }) => id === "sessions")?.href).toBe(
      "/w/tandem/sessions?factory=mobile",
    );
  });

  it("keeps the current browse route regardless of the remembered preference", () => {
    expect(
      nav({ pathname: "/w/tandem", preferredSessionsView: "list" }).sidebar.find(
        ({ id }) => id === "sessions",
      )?.href,
    ).toBe("/w/tandem?factory=mobile");
    expect(
      nav({ pathname: "/w/tandem/sessions", preferredSessionsView: "board" }).sidebar.find(
        ({ id }) => id === "sessions",
      )?.href,
    ).toBe("/w/tandem/sessions?factory=mobile");
  });

  it("honors the preference for an Inbox-origin session review", () => {
    const { activeItem, sidebar } = nav({
      pathname: "/w/tandem/sessions/112",
      preferredSessionsView: "board",
      returnTo: "/w/tandem/inbox?factory=all",
    });
    expect(activeItem?.id).toBe("inbox");
    expect(sidebar.find(({ id }) => id === "sessions")?.href).toBe("/w/tandem?factory=mobile");
  });
  describe("drawer sections", () => {
    const pages = (sections: ReturnType<typeof nav>["drawer"]) =>
      Object.fromEntries(
        Object.entries(sections).map(([id, groups]) => [
          id,
          groups.map(({ label, items }) => [label ?? null, items.map((item) => item.label)]),
        ]),
      );
    const current = (sections: ReturnType<typeof nav>["drawer"]) =>
      Object.values(sections)
        .flat()
        .flatMap(({ items }) => items)
        .filter(({ active }) => active)
        .map(({ label }) => label);

    it("lists every page under Analytics, Factory (grouped), and Workspace from any destination", () => {
      const { drawer } = nav({ pathname: "/w/tandem/inbox" });
      expect(pages(drawer)).toEqual({
        insights: [[null, ["Overview", "Failure groups", "Improvements", "Benchmarks", "Runs"]]],
        factory: [
          [null, ["Overview"]],
          ["Execution", ["Workflows", "Automations", "Connectors"]],
          ["Building blocks", ["Agents", "Context", "Memory", "Scorers"]],
          ["Environment", ["Runtime & Releases", "Policies", "Access"]],
        ],
        workspace: [
          [
            null,
            [
              "General",
              "Members",
              "Factories",
              "Integrations",
              "OAuth clients",
              "Usage & retention",
            ],
          ],
        ],
      });
      // Settings is one personal page, so it has no drawer pages of its own.
      expect(drawer.settings).toBeUndefined();
      expect(current(drawer)).toEqual([]);
    });

    it("links Factory pages with the same scope as the Factory entry", () => {
      const { drawer, sidebar } = nav({ pathname: "/w/tandem/analytics" });
      const overview = drawer.factory?.[0].items[0];
      expect(overview?.href).toBe(sidebar.find(({ id }) => id === "factory")?.href);
      expect(
        drawer.factory
          ?.flatMap(({ items }) => items)
          .every(({ href }) => href.endsWith("?factory=mobile")),
      ).toBe(true);
      expect(nav({ pathname: "/w/tandem/agents" }).drawer.factory).toEqual(
        nav({ pathname: "/w/tandem/agents" }).groups,
      );
    });

    it.each([
      ["/w/tandem/agents/agent-1", ["Agents"]],
      ["/w/tandem/runs/run-1", ["Runs"]],
      ["/w/tandem/settings", []],
      ["/w/tandem/definition", ["Runtime & Releases"]],
      ["/w/tandem/policies", ["Policies"]],
      ["/w/tandem/sessions", []],
      ["/w/tandem/workspace", ["General"]],
      ["/w/tandem/workspace/usage/", ["Usage & retention"]],
      ["/w/tandem/workspace/integrations", ["Integrations"]],
    ])("marks the current page at %s", (pathname, labels) => {
      expect(current(nav({ pathname }).drawer)).toEqual(labels);
    });
  });

  describe("Workspace group", () => {
    it("lists the Workspace pages in the rail and drawer", () => {
      const { drawer, rail } = nav({ pathname: "/w/tandem/inbox" });
      expect(rail.workspace).toEqual(drawer.workspace);
      expect(rail.factory).toEqual(drawer.factory);
      expect(drawer.workspace?.[0].items.map(({ href }) => href)).toEqual([
        "/w/tandem/workspace",
        "/w/tandem/workspace/members",
        "/w/tandem/workspace/factories",
        "/w/tandem/workspace/integrations",
        "/w/tandem/workspace/access",
        "/w/tandem/workspace/usage",
      ]);
    });

    it("hides OAuth clients from members and keeps the other pages", () => {
      const member = nav({ canManageDefinition: false, pathname: "/w/tandem/workspace" });
      expect(member.drawer.workspace?.[0].items.map(({ label }) => label)).toEqual([
        "General",
        "Members",
        "Factories",
        "Integrations",
        "Usage & retention",
      ]);
      expect(member.rail.workspace).toEqual(member.drawer.workspace);
    });

    it("marks Workspace and the current page active without a factory scope", () => {
      const members = nav({ pathname: "/w/tandem/workspace/members" });
      expect(members.activeItem).toEqual({
        active: true,
        href: "/w/tandem/workspace",
        id: "workspace",
        label: "Workspace",
      });
      expect(members.groups).toEqual(members.drawer.workspace);
      expect(members.tabs.filter(({ active }) => active).map(({ label }) => label)).toEqual([
        "Members",
      ]);
      expect(members.sidebar.find(({ id }) => id === "settings")?.active).toBe(false);
      expect(
        nav({ pathname: "/w/tandem/settings" }).sidebar.find(({ id }) => id === "workspace")
          ?.active,
      ).toBe(false);
    });
  });
});
