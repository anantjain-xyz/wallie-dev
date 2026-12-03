import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import {
  WorkspaceSectionNavigation,
  WorkspaceSubNavigation,
} from "@/components/app-shell/workspace-subnavigation";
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
  it("has five destinations, lands Factory on Overview, and leaves Settings global", () => {
    expect(nav().sidebar.map(({ label }) => label)).toEqual([
      "Inbox",
      "Sessions",
      "Insights",
      "Factory",
      "Settings",
    ]);
    expect(nav().sidebar.map(({ href }) => href)).toEqual([
      "/w/tandem/inbox?factory=mobile",
      "/w/tandem?factory=mobile",
      "/w/tandem/analytics?factory=mobile",
      "/w/tandem/factory?factory=mobile",
      "/w/tandem/settings",
    ]);
  });

  it.each([
    ["/runs", { kind: "all" }, "?factory=all"],
    ["/runs", { kind: "unavailable" }, "?factory=unavailable"],
    ["/runs/run-id", { kind: "factory", factory: mobile }, "?factory=mobile"],
    ["/runs/run-id", { kind: "resource-pending" }, ""],
  ] as const)("places Runs at %s with %j under Insights as its last tab", (path, scope, query) => {
    const runs = nav({ pathname: `/w/tandem${path}`, scope });
    expect(runs.activeItem).toEqual({
      active: true,
      href: `/w/tandem/runs${query}`,
      id: "insights",
      label: "Insights",
    });
    expect(runs.tabs).toEqual(
      [
        ["Analytics", "analytics"],
        ["Failures", "failure-groups"],
        ["Benchmarks", "benchmarks"],
        ["Runs", "runs"],
      ].map(([label, route]) => ({
        active: label === "Runs",
        href: `/w/tandem/${route}${query}`,
        label,
      })),
    );
    expect(runs.groups).toEqual([{ id: "insights", items: runs.tabs }]);
    expect(runs.sections).toBeNull();
  });

  it("offers Runs across factories from an Insights view that still needs a factory", () => {
    const { tabs } = nav({ pathname: "/w/tandem/analytics", scope: { kind: "pick" } });
    expect(tabs.at(-1)).toEqual({
      active: false,
      href: "/w/tandem/runs?factory=all",
      label: "Runs",
    });
  });

  it("preserves current Insights views on their existing URLs", () => {
    const improvement = nav({ pathname: "/w/tandem/improvements/proposal" });
    expect(improvement.activeItem?.id).toBe("insights");
    expect(improvement.tabs.filter(({ active }) => active).map(({ label }) => label)).toEqual([
      "Failures",
    ]);
    expect(improvement.sections).toEqual({
      id: "failures",
      label: "Failures",
      items: [
        { active: false, href: "/w/tandem/failure-groups?factory=mobile", label: "Failure groups" },
        { active: true, href: "/w/tandem/improvements?factory=mobile", label: "Improvements" },
      ],
    });
  });

  it("renders Insights views as the Factory-style second sidebar with one current view", () => {
    const { groups } = nav({ pathname: "/w/tandem/benchmarks/suite-1/comparisons/comparison-1" });
    const markup = renderToStaticMarkup(
      <WorkspaceSubNavigation label="Insights" groups={groups} />,
    );
    expect(markup).toContain("data-workspace-subnav");
    expect(markup).toContain("md:w-46");
    expect(markup).toContain("md:dark:bg-canvas");
    expect(markup.match(/<nav /gu)).toHaveLength(1);
    expect(markup).toContain('aria-label="Insights views"');
    expect(markup).not.toContain('role="group"');
    expect(markup.match(/class="ui-factory-nav-link"/gu)).toHaveLength(4);
    expect(markup.match(/aria-current="page"[^>]*>Benchmarks</gu)).toHaveLength(1);
    expect(markup.match(/aria-current="page"/gu)).toHaveLength(1);
  });

  it.each([
    ["analytics", "Analytics", null],
    ["failure-groups", "Failures", "Failure groups"],
    ["failure-groups/cohort-1", "Failures", "Failure groups"],
    ["failure-groups/cohort-1/validation/member-1", "Failures", "Failure groups"],
    ["improvements", "Failures", "Improvements"],
    ["improvements/proposal-1", "Failures", "Improvements"],
    ["benchmarks", "Benchmarks", null],
    ["benchmarks/suite-1/comparisons/comparison-1", "Benchmarks", null],
    ["runs", "Runs", null],
    ["runs/run-1", "Runs", null],
  ])("marks one current view and section for /%s", (path, view, section) => {
    const { sections, tabs } = nav({ pathname: `/w/tandem/${path}` });
    expect(tabs.filter(({ active }) => active).map(({ label }) => label)).toEqual([view]);
    expect(
      sections?.items.filter(({ active }) => active).map(({ label }) => label) ?? null,
    ).toEqual(section ? [section] : null);
  });

  it.each([
    [{ kind: "factory", factory: mobile }, "?factory=mobile"],
    [{ kind: "pick" }, "?factory=all"],
    [{ kind: "unavailable" }, "?factory=unavailable"],
    [{ kind: "resource-pending" }, ""],
  ] as const)("carries the factory scope %j on every Failures section link", (scope, query) => {
    const { sections } = nav({ pathname: "/w/tandem/failure-groups/cohort-1", scope });
    expect(sections?.items.map(({ href }) => href)).toEqual([
      `/w/tandem/failure-groups${query}`,
      `/w/tandem/improvements${query}`,
    ]);
  });

  it("renders Failures sections as route links in the third column", () => {
    const { sections } = nav({ pathname: "/w/tandem/failure-groups/cohort-1" });
    const markup = renderToStaticMarkup(
      <WorkspaceSectionNavigation label="Insights" group={sections!} />,
    );
    expect(markup.match(/<nav /gu)).toHaveLength(1);
    expect(markup).toContain('aria-label="Insights sections"');
    expect(markup).toContain(">Failures</p>");
    expect(markup).toContain('aria-label="Failures"');
    expect(markup.match(/settings-anchor-active/gu)).toHaveLength(1);
    expect(markup).toMatch(
      /aria-current="page" class="settings-anchor whitespace-nowrap settings-anchor-active" href="\/w\/tandem\/failure-groups\?factory=mobile"/u,
    );
    expect(markup).not.toContain('aria-current="location"');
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
    expect(factory.sections).toBeNull();
    expect(
      factory.groups.map(({ label, items }) => [label ?? null, items.map((i) => i.label)]),
    ).toEqual([
      [null, ["Overview"]],
      ["Execution", ["Workflows", "Automations"]],
      ["Building blocks", ["Agents", "Context", "Memory", "Scorers"]],
      ["Environment", ["Runtime & Releases", "Access"]],
    ]);
    expect(factory.tabs).toEqual(
      [
        ["Overview", "factory"],
        ["Workflows", "workflows"],
        ["Automations", "settings/automations"],
        ["Agents", "agents"],
        ["Context", "context"],
        ["Memory", "memory"],
        ["Scorers", "scorers"],
        ["Runtime & Releases", "settings/factory-definition"],
        ["Access", "governance"],
      ].map(([label, path]) => ({
        active: label === "Overview",
        label,
        href: `/w/tandem/${path}?factory=mobile`,
      })),
    );
    const markup = renderToStaticMarkup(
      <WorkspaceSubNavigation label="Factory" groups={factory.groups} />,
    );
    expect(markup.match(/<nav /gu)).toHaveLength(1);
    expect(markup).toContain('aria-label="Factory views"');
    expect(markup.match(/aria-current="page"/gu)).toHaveLength(1);
    expect(markup).toContain(">Execution<");
    expect(markup).toContain(">Building blocks<");
    expect(markup).toContain(">Environment<");
    expect(markup).not.toContain('href="/docs"');
  });

  it.each([
    ["factory", "Overview"],
    ["workflows/workflow-1", "Workflows"],
    ["settings/automations", "Automations"],
    ["agents/agent-1", "Agents"],
    ["context", "Context"],
    ["memory", "Memory"],
    ["scorers/scorer-1", "Scorers"],
    ["settings/factory-definition", "Runtime & Releases"],
    ["governance", "Access"],
  ])("marks one current item by route for %s", (path, label) => {
    const { tabs } = nav({ pathname: `/w/tandem/${path}` });
    expect(tabs.filter(({ active }) => active).map((item) => item.label)).toEqual([label]);
  });

  it("keeps Runtime & Releases operator-only, preserves management gates, and omits empty groups", () => {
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
      pathname: "/w/tandem/settings/factory-definition",
      scope: { kind },
    });
    expect(activeItem?.href).toBe(`/w/tandem/settings/factory-definition?factory=${request}`);
    expect(tabs).toContainEqual({
      active: true,
      href: `/w/tandem/settings/factory-definition?factory=${request}`,
      label: "Runtime & Releases",
    });
    expect(tabs.every(({ href }) => href.endsWith(`?factory=${request}`))).toBe(true);
  });
});
