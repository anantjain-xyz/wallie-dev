import { describe, expect, it } from "vitest";

import {
  addressedWorkspaceScope,
  matchWorkspaceLocation,
  resolveWorkspaceScopeHint,
  resolveWorkspaceScope,
  restoreWorkspaceScope,
  workspaceFactorySwitchHref,
  workspaceLocationForRoute,
  workspaceScopeHref,
  workspaceScopePreference,
  workspaceScopePreferenceKey,
  type WorkspaceRoute,
} from "./workspace-location";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const slug = "tandem";
const platform = {
  id: "a111c1ae-9dcf-4f8d-8b45-eb537dbe782a",
  name: "Platform",
  isDefault: true,
  status: "active",
  canManage: true,
} satisfies FactorySelectionOption;
const mobile = {
  id: "029d7bb8-d497-4ad1-b085-d3264e568faf",
  name: "Mobile app",
  isDefault: false,
  status: "active",
  canManage: false,
} satisfies FactorySelectionOption;
const archived = {
  id: "b2aebcbd-9c7a-44ab-a434-1d27d21d0717",
  name: "Retired lab",
  isDefault: false,
  status: "archived",
  canManage: true,
} satisfies FactorySelectionOption;
const forbidden = "c154106c-75b2-47ea-bc76-9127fa38d5c7";
const factories = [platform, mobile, archived];
const chosen = (factory: FactorySelectionOption) => ({ kind: "factory" as const, factory });
const browse = (
  route: WorkspaceRoute,
  query?: string | readonly string[],
  options: FactorySelectionOption[] = factories,
) => resolveWorkspaceScope(workspaceLocationForRoute(route, slug), options, query);

describe("workspace location contract", () => {
  it.each([
    ["", "sessions", "Board", false],
    ["/sessions/112", "sessions", "List", true],
    ["/runs", "insights", "Runs", false],
    ["/runs/run", "insights", "Runs", true],
    ["/analytics", "insights", "Overview", false],
    ["/failure-groups/cohort", "insights", "Failure groups", true],
    ["/improvements/proposal", "insights", "Improvements", true],
    ["/benchmarks/suite/comparisons/comparison/trials/trial", "insights", "Benchmarks", true],
    ["/factory", "factory", undefined, false],
    ["/definition", "factory", undefined, false],
    ["/policies", "factory", undefined, false],
    ["/automations", "factory", undefined, false],
    ["/context", "factory", undefined, false],
    ["/memory", "factory", undefined, false],
    ["/connectors", "factory", undefined, false],
    ["/settings", "settings", undefined, false],
    ["/workspace", "workspace", undefined, false],
    ["/workspace/members", "workspace", undefined, true],
    ["/workspace/integrations/", "workspace", undefined, true],
  ])("keeps the legacy address %s in its new section", (suffix, destination, tab, detail) => {
    expect(matchWorkspaceLocation(`/w/${slug}${suffix}`, slug)).toMatchObject({
      destination,
      detail,
    });
    expect(matchWorkspaceLocation(`/w/${slug}${suffix}`, slug)?.tab).toBe(tab);
  });

  it("serves Automations and Runtime & Releases as Factory pages, not Settings sub-routes", () => {
    expect(matchWorkspaceLocation(`/w/${slug}/automations`, slug)).toMatchObject({
      destination: "factory",
      route: "automations",
      detail: false,
    });
    expect(matchWorkspaceLocation(`/w/${slug}/definition/`, slug)).toMatchObject({
      destination: "factory",
      route: "definition",
      detail: false,
    });
    expect(workspaceLocationForRoute("automations", slug).indexPath).toBe("/w/tandem/automations");
    expect(workspaceLocationForRoute("definition", slug).indexPath).toBe("/w/tandem/definition");
  });

  it("keeps Runtime & Releases setup anchors across a factory switch", () => {
    for (const hash of ["#factory-setup", "#definition-field-stages"]) {
      expect(workspaceFactorySwitchHref("/w/tandem/definition", "?factory=a", "b", [], hash)).toBe(
        `/w/tandem/definition?factory=b${hash}`,
      );
    }
    expect(
      workspaceFactorySwitchHref("/w/tandem/definition", "?factory=a", "b", [], "#history"),
    ).toBe("/w/tandem/definition?factory=b");
    expect(
      workspaceFactorySwitchHref("/w/tandem/automations", "?factory=a", "b", [], "#factory-setup"),
    ).toBe("/w/tandem/automations?factory=b");
  });

  it.each([
    ["/workspace", false],
    ["/workspace/members", true],
    ["/workspace/factories", true],
    ["/workspace/integrations", true],
    ["/workspace/access", true],
    ["/workspace/usage", true],
  ] as const)("matches the Workspace page %s as a global location", (suffix, detail) => {
    const location = matchWorkspaceLocation(`/w/${slug}${suffix}`, slug);
    expect(location).toMatchObject({
      destination: "workspace",
      detail,
      indexPath: `/w/${slug}/workspace`,
      mode: "global",
      route: "workspace",
    });
    expect(resolveWorkspaceScope(location, factories, mobile.id)).toEqual({ kind: "global" });
    expect(workspaceScopeHref("workspace", slug, chosen(mobile))).toBe(`/w/${slug}/workspace`);
  });

  it("serves Wallie as a global page with no factory scope, and each other bot as its detail", () => {
    const location = matchWorkspaceLocation(`/w/${slug}/wallie/`, slug);
    expect(location).toMatchObject({
      destination: "bots",
      detail: false,
      indexPath: `/w/${slug}/wallie`,
      mode: "global",
      route: "bots",
    });
    expect(resolveWorkspaceScope(location, factories, mobile.id)).toEqual({ kind: "global" });
    expect(workspaceScopeHref("bots", slug, chosen(mobile), true)).toBe(`/w/${slug}/wallie`);
    expect(workspaceScopeHref("bots", slug, { kind: "remembered", value: forbidden }, true)).toBe(
      `/w/${slug}/wallie`,
    );
    const other = matchWorkspaceLocation(
      `/w/${slug}/wallie/11111111-1111-4111-8111-111111111111`,
      slug,
    );
    expect(other).toMatchObject({ destination: "bots", detail: true, route: "bots" });
    expect(resolveWorkspaceScope(other, factories, mobile.id)).toEqual({ kind: "global" });
    expect(matchWorkspaceLocation(`/w/${slug}/wallies`, slug)).toBeUndefined();
  });

  it("does not match neighbouring paths as the Workspace area", () => {
    expect(matchWorkspaceLocation(`/w/${slug}/workspaces`, slug)).toBeUndefined();
    expect(matchWorkspaceLocation(`/w/tandem-old/workspace`, slug)).toBeUndefined();
  });

  it("does not resolve retired Activity routes as scoped views", () => {
    expect(matchWorkspaceLocation(`/w/${slug}/activity`, slug)).toBeUndefined();
    expect(matchWorkspaceLocation(`/w/${slug}/activity/actors`, slug)).toBeUndefined();
  });

  it("does not interpret neighboring workspaces, onboarding, or prefix collisions as scoped views", () => {
    expect(matchWorkspaceLocation("/w/tandem-old/sessions", slug)).toBeUndefined();
    expect(matchWorkspaceLocation("/w/tandem/onboarding", slug)).toBeUndefined();
    expect(matchWorkspaceLocation("/w/tandem/activity-history", slug)).toBeUndefined();
  });

  it("preserves a valid explicit factory in every URL, regardless of what was remembered", () => {
    expect(browse("inbox", mobile.id.toUpperCase())).toEqual(chosen(mobile));
    const opened = new URL(
      workspaceScopeHref("inbox", slug, browse("sessions", mobile.id)),
      "http://localhost",
    );
    expect(opened.pathname).toBe("/w/tandem/inbox");
    expect(opened.search).toBe(`?factory=${mobile.id}`);
    expect(browse("inbox", opened.searchParams.get("factory")!)).toEqual(chosen(mobile));
    expect(browse("inbox", platform.id)).toEqual(chosen(platform));
    expect(restoreWorkspaceScope(mobile.id, factories)).toEqual(chosen(mobile));
  });

  it("never interprets repeated, empty, other-workspace, or forbidden IDs as a fallback", () => {
    for (const value of [forbidden, "", [mobile.id, platform.id], ["all", "all"]]) {
      expect(browse("board", value)).toEqual({ kind: "unavailable" });
    }
    expect(workspaceScopeHref("analytics", slug, browse("board", forbidden))).toBe(
      "/w/tandem/analytics?factory=unavailable",
    );
    expect(workspaceScopeHref("inbox", slug, browse("board", forbidden))).toBe(
      "/w/tandem/inbox?factory=unavailable",
    );
    expect(workspaceScopeHref("runs", slug, browse("sessions", [mobile.id, forbidden]))).toBe(
      "/w/tandem/runs?factory=unavailable",
    );
  });

  it("supports All only on Inbox, Sessions and Runs lists", () => {
    for (const route of ["inbox", "board", "sessions", "runs"] as const) {
      expect(browse(route, "all")).toEqual({ kind: "all" });
    }
    for (const route of [
      "analytics",
      "failures",
      "benchmarks",
      "definition",
      "policies",
      "agents",
      "context",
    ] as const) {
      expect(browse(route, "all")).toEqual({ kind: "pick" });
      expect(browse(route)).toEqual({ kind: "pick" });
    }
    expect(workspaceScopeHref("analytics", slug, browse("inbox", "all"))).toBe(
      "/w/tandem/analytics?factory=all",
    );
    expect(workspaceScopeHref("runs", slug, browse("analytics", "all"))).toBe(
      "/w/tandem/runs?factory=all",
    );
  });

  it("keeps the Board landing and legacy unqualified aggregate semantics without guessing among factories", () => {
    expect(browse("board")).toEqual(chosen(platform));
    expect(browse("sessions")).toEqual(chosen(platform));
    expect(browse("runs")).toEqual(chosen(platform));
    expect(browse("inbox")).toEqual({ kind: "all" });
    expect(workspaceScopeHref("board", slug, browse("inbox"))).toBe("/w/tandem?factory=all");
    expect(workspaceScopeHref("inbox", slug, browse("sessions"))).toBe(
      `/w/tandem/inbox?factory=${platform.id}`,
    );
    const noDefault = [mobile, { ...platform, isDefault: false }];
    expect(browse("sessions", undefined, noDefault)).toEqual(chosen(mobile));
    expect(browse("board", undefined, noDefault)).toEqual({
      kind: "all",
    });
  });

  it("resolves the sole active accessible factory without requiring a default flag", () => {
    for (const route of ["inbox", "sessions", "runs", "analytics", "agents"] as const) {
      expect(browse(route, undefined, [mobile])).toEqual(chosen(mobile));
    }
    expect(browse("analytics", "all", [mobile])).toEqual({ kind: "pick" });
    expect(browse("analytics", undefined, [])).toEqual({ kind: "pick" });
  });

  it("never moves a user from an explicit factory to some other factory with management access", () => {
    for (const route of ["automations", "workflows"] as const) {
      expect(browse(route, mobile.id)).toEqual({ kind: "unavailable" });
      expect(browse(route, archived.id)).toEqual({ kind: "unavailable" });
      expect(browse(route)).toEqual({ kind: "pick" });
      expect(browse(route, platform.id)).toEqual(chosen(platform));
    }
    expect(browse("definition", archived.id)).toEqual({ kind: "unavailable" });
    expect(browse("policies", archived.id)).toEqual({ kind: "unavailable" });
    expect(browse("policies", mobile.id)).toEqual(chosen(mobile));
  });

  it("keeps managed factory selection on Governance, Context and Memory", () => {
    for (const route of ["governance", "context", "memory"] as const) {
      expect(browse(route, mobile.id)).toEqual({ kind: "unavailable" });
      expect(browse(route, archived.id)).toEqual({ kind: "unavailable" });
    }
    expect(browse("agents", mobile.id)).toEqual(chosen(mobile));
  });

  it("lets any member open an active factory's Connectors page, where management stays per factory", () => {
    expect(browse("connectors", mobile.id)).toEqual(chosen(mobile));
    expect(browse("connectors", platform.id)).toEqual(chosen(platform));
    expect(browse("connectors", archived.id)).toEqual({ kind: "unavailable" });
    expect(browse("connectors")).toEqual({ kind: "pick" });
    expect(workspaceLocationForRoute("connectors", slug).indexPath).toBe(`/w/${slug}/connectors`);
  });

  it("leaves Settings global and restores only active allowed choices within the same account and workspace", () => {
    expect(browse("settings", mobile.id)).toEqual({ kind: "global" });
    expect(workspaceScopeHref("settings", slug, chosen(mobile))).toBe("/w/tandem/settings");
    expect(workspaceScopePreferenceKey("viewer", "workspace")).not.toBe(
      workspaceScopePreferenceKey("viewer", "other-workspace"),
    );
    expect(workspaceScopePreferenceKey("viewer", "workspace")).not.toBe(
      workspaceScopePreferenceKey("other-viewer", "workspace"),
    );
    expect(restoreWorkspaceScope(mobile.id, [platform])).toEqual({
      kind: "remembered",
      value: mobile.id,
    });
    expect(restoreWorkspaceScope(archived.id, factories)).toEqual({
      kind: "remembered",
      value: archived.id,
    });
    expect(
      workspaceScopeHref("inbox", slug, restoreWorkspaceScope(archived.id, [platform]), true),
    ).toBe(`/w/tandem/inbox?lastFactory=${archived.id}`);
    expect(restoreWorkspaceScope("all", factories)).toEqual({ kind: "all" });
    expect(workspaceScopePreference(chosen(archived))).toBeNull();
    expect(browse("sessions", archived.id)).toEqual({ kind: "unavailable" });
  });

  it("links a remembered factory the client validated straight to its canonical URL", () => {
    // Entering Factory from Settings must not need the server's hint redirect,
    // which leaves the pane blank for a second round trip.
    const remembered = restoreWorkspaceScope(platform.id, factories);
    expect(remembered).toEqual(chosen(platform));
    expect(workspaceScopeHref("factory", slug, remembered, true)).toBe(
      `/w/tandem/factory?factory=${platform.id}`,
    );
    expect(workspaceScopeHref("inbox", slug, chosen(mobile), true)).toBe(
      `/w/tandem/inbox?factory=${mobile.id}`,
    );
    expect(workspaceScopeHref("governance", slug, remembered, true)).toBe(
      `/w/tandem/governance?factory=${platform.id}`,
    );
    expect(workspaceScopeHref("factory", slug, { kind: "all" }, true)).toBe(
      "/w/tandem/factory?factory=all",
    );
    expect(workspaceScopeHref("sessions", slug, { kind: "all" }, true)).toBe(
      "/w/tandem/sessions?factory=all",
    );
    expect(workspaceScopeHref("factory", slug, { kind: "global" }, true)).toBe("/w/tandem/factory");
  });

  it("revalidates a remembered link on the server before giving it an explicit factory", () => {
    const route = workspaceLocationForRoute("inbox", slug);
    // Ids the client cannot vouch for still travel as a hint: unknown or
    // archived factories, and factories the viewer cannot manage on a managed page.
    expect(
      workspaceScopeHref("factory", slug, restoreWorkspaceScope(forbidden, factories), true),
    ).toBe(`/w/tandem/factory?lastFactory=${forbidden}`);
    expect(workspaceScopeHref("governance", slug, chosen(mobile), true)).toBe(
      `/w/tandem/governance?lastFactory=${mobile.id}`,
    );
    expect(
      resolveWorkspaceScopeHint(route, { lastFactory: mobile.id, kind: "review" }, factories),
    ).toBe(`/w/tandem/inbox?kind=review&factory=${mobile.id}`);
    expect(resolveWorkspaceScopeHint(route, { lastFactory: archived.id }, factories)).toBe(
      `/w/tandem/inbox?factory=${archived.id}`,
    );
    for (const value of [forbidden, [mobile.id, "all"]]) {
      expect(resolveWorkspaceScopeHint(route, { lastFactory: value }, factories)).toBe(
        "/w/tandem/inbox",
      );
    }
    expect(
      resolveWorkspaceScopeHint(route, { factory: archived.id, lastFactory: mobile.id }, factories),
    ).toBeNull();
    const managed = workspaceLocationForRoute("automations", slug);
    expect(resolveWorkspaceScopeHint(managed, { lastFactory: mobile.id }, factories)).toBe(
      "/w/tandem/automations",
    );
  });

  it("uses the authorized detail resource, never a return filter or remembered factory", () => {
    const location = matchWorkspaceLocation("/w/tandem/sessions/112", slug);
    expect(resolveWorkspaceScope(location, factories, platform.id)).toEqual({
      kind: "resource-pending",
    });
    expect(resolveWorkspaceScope(location, factories, "all", mobile.id)).toEqual(chosen(mobile));
    expect(resolveWorkspaceScope(location, factories, undefined, archived.id)).toEqual(
      chosen(archived),
    );
    expect(workspaceScopeHref("runs", slug, chosen(archived))).toBe(
      "/w/tandem/runs?factory=unavailable",
    );
    expect(resolveWorkspaceScope(location, factories, mobile.id, forbidden)).toEqual({
      kind: "unavailable",
    });
  });

  it.each([
    ["policies", `factory=${platform.id}`, chosen(platform)],
    ["policies", `factory=${platform.id.toUpperCase()}`, chosen(platform)],
    ["policies", "factory=all", { kind: "pick" }],
    ["sessions", "factory=all", { kind: "all" }],
    ["policies", "", { kind: "pick" }],
    // Newer than the shell's list, not the viewer's, or not for this page: the server decides.
    ["policies", `factory=${forbidden}`, { kind: "global" }],
    ["workflows", `factory=${mobile.id}`, { kind: "global" }],
    ["policies", `factory=${platform.id}&factory=${mobile.id}`, { kind: "global" }],
    ["policies", `lastFactory=${platform.id}`, { kind: "global" }],
    ["workflows/one", `factory=${platform.id}`, chosen(platform)],
    ["agents/one", `factory=${mobile.id}`, chosen(mobile)],
    ["agents/one", "", { kind: "resource-pending" }],
    ["agents/one", `factory=${forbidden}`, { kind: "resource-pending" }],
    ["sessions/112", `factory=${platform.id}`, { kind: "resource-pending" }],
    ["runs/one", `factory=${platform.id}`, { kind: "resource-pending" }],
  ])("reads the scope %s?%s names before its page confirms it", (path, query, expected) => {
    expect(
      addressedWorkspaceScope(
        matchWorkspaceLocation(`/w/${slug}/${path}`, slug),
        [platform, mobile],
        new URLSearchParams(query),
      ),
    ).toEqual(expected);
  });

  it("needs no factory in the URL when there is only one", () => {
    const location = workspaceLocationForRoute("policies", slug);
    expect(addressedWorkspaceScope(location, [platform], new URLSearchParams())).toEqual(
      chosen(platform),
    );
  });
});
