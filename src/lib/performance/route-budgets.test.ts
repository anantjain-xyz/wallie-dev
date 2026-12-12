import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  establishedMaximumBytes,
  evaluateRouteBudgets,
  parseBudgetConfig,
  parseRouteBundleStats,
  runRouteBudgetCheck,
  sharedRootBytes,
} from "../../../scripts/check-route-budgets";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

const routeStats = [
  ["/w/[workspaceSlug]", 700_000],
  ["/w/[workspaceSlug]/sessions", 700_000],
  ["/w/[workspaceSlug]/runs", 700_000],
  ["/w/[workspaceSlug]/settings", 800_000],
  ["/w/[workspaceSlug]/settings/factory-definition", 800_000],
  ["/w/[workspaceSlug]/sessions/[sessionNumber]", 900_000],
  ["/w/[workspaceSlug]/runs/[runId]", 900_000],
  ["/w/[workspaceSlug]/onboarding", 680_000],
  ["/w/[workspaceSlug]/inbox", 700_000],
  ["/w/[workspaceSlug]/analytics", 700_000],
  ["/w/[workspaceSlug]/factory", 700_000],
  ["/w/[workspaceSlug]/connectors", 700_000],
  ["/w/[workspaceSlug]/policies", 700_000],
  ["/w/[workspaceSlug]/workspace", 700_000],
  ["/w/[workspaceSlug]/workspace/members", 700_000],
  ["/w/[workspaceSlug]/workspace/factories", 700_000],
  ["/w/[workspaceSlug]/workspace/integrations", 700_000],
  ["/w/[workspaceSlug]/workspace/access", 700_000],
  ["/w/[workspaceSlug]/workspace/usage", 700_000],
].map(([route, bytes]) => ({
  firstLoadChunkPaths: [`.next/${route}.js`],
  firstLoadUncompressedJsBytes: bytes,
  route,
}));

describe("route bundle budgets", () => {
  it("parses diagnostics and reports every total when one route is over budget", () => {
    const stats = parseRouteBundleStats(JSON.stringify(routeStats));
    const results = evaluateRouteBudgets({
      budgets: establishedMaximumBytes,
      sharedRootBytes: 450_000,
      stats: stats.map((stat) =>
        stat.route.endsWith("/settings")
          ? {
              ...stat,
              firstLoadUncompressedJsBytes: 450_000 + establishedMaximumBytes.settings + 1,
            }
          : stat,
      ),
    });

    expect(results).toHaveLength(20);
    expect(results.map((result) => result.name)).toEqual([
      "shared/root",
      "pipeline",
      "sessions",
      "runs",
      "settings",
      "factory-definition",
      "detail",
      "run-detail",
      "onboarding",
      "inbox",
      "insights",
      "factory",
      "connectors",
      "policies",
      "workspace",
      "workspace-members",
      "workspace-factories",
      "workspace-integrations",
      "workspace-access",
      "workspace-usage",
    ]);
    expect(results.find((result) => result.name === "settings")?.overBudgetBytes).toBe(1);
  });

  it.each([
    { name: "runs", route: "/w/[workspaceSlug]/runs", ceiling: establishedMaximumBytes.sessions },
    {
      name: "factory-definition",
      route: "/w/[workspaceSlug]/settings/factory-definition",
      ceiling: establishedMaximumBytes["factory-definition"],
    },
    {
      name: "policies",
      route: "/w/[workspaceSlug]/policies",
      ceiling: establishedMaximumBytes.policies,
    },
    {
      name: "workspace-integrations",
      route: "/w/[workspaceSlug]/workspace/integrations",
      ceiling: establishedMaximumBytes["workspace-integrations"],
    },
    {
      name: "run-detail",
      route: "/w/[workspaceSlug]/runs/[runId]",
      ceiling: establishedMaximumBytes.detail,
    },
  ])(
    "enforces the $name route ceiling and requires its build diagnostic",
    ({ name, route, ceiling }) => {
      const stats = parseRouteBundleStats(JSON.stringify(routeStats));
      const results = evaluateRouteBudgets({
        budgets: establishedMaximumBytes,
        sharedRootBytes: 450_000,
        stats: stats.map((stat) =>
          stat.route === route
            ? {
                ...stat,
                firstLoadUncompressedJsBytes: 450_000 + ceiling + 1,
              }
            : stat,
        ),
      });
      expect(results.find((result) => result.name === name)).toMatchObject({
        route,
        budgetBytes: ceiling,
        currentBytes: ceiling + 1,
        overBudgetBytes: 1,
      });
      expect(() =>
        evaluateRouteBudgets({
          budgets: establishedMaximumBytes,
          sharedRootBytes: 450_000,
          stats: stats.filter((stat) => stat.route !== route),
        }),
      ).toThrow(`Missing route bundle stat for ${route}.`);
      expect(() =>
        parseBudgetConfig(
          JSON.stringify({
            ...establishedMaximumBytes,
            [name]: ceiling + 1,
          }),
        ),
      ).toThrow("increased above its established ceiling");
    },
  );

  it("rejects malformed diagnostics and budget increases", () => {
    expect(() => parseRouteBundleStats('{"route":"/"}')).toThrow("must be an array");
    expect(() =>
      parseBudgetConfig(
        JSON.stringify({
          ...establishedMaximumBytes,
          sessions: establishedMaximumBytes.sessions + 1,
        }),
      ),
    ).toThrow("increased above its established ceiling");
  });

  it("counts only JavaScript assets in the shared root budget", () => {
    const projectDirectory = mkdtempSync(join(tmpdir(), "wallie-route-budgets-"));
    temporaryDirectories.push(projectDirectory);
    const nextDirectory = join(projectDirectory, ".next");
    mkdirSync(join(nextDirectory, "static/chunks"), { recursive: true });
    mkdirSync(join(nextDirectory, "static/css"), { recursive: true });
    writeFileSync(
      join(nextDirectory, "build-manifest.json"),
      JSON.stringify({
        rootMainFiles: ["static/chunks/root.js", "static/css/root.css"],
      }),
    );
    writeFileSync(join(nextDirectory, "static/chunks/root.js"), "12345");
    writeFileSync(join(nextDirectory, "static/css/root.css"), "123456789");

    expect(sharedRootBytes(projectDirectory)).toBe(5);
  });

  it("fails the intentional fixture after printing all route totals", () => {
    const logs: string[] = [];
    const errors: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((message) => logs.push(message));
    const error = vi.spyOn(console, "error").mockImplementation((message) => errors.push(message));

    try {
      expect(
        runRouteBudgetCheck([
          "--stats",
          "test/fixtures/route-bundle-stats.over-budget.json",
          "--root-bytes",
          "450000",
        ]),
      ).toBe(1);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }

    expect(logs).toHaveLength(20);
    for (const name of Object.keys(establishedMaximumBytes)) {
      expect(logs.some((line) => line.includes(` ${name}:`))).toBe(true);
    }
    expect(errors.join("\n")).toContain("settings +1");
  });
});
