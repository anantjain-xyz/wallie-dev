import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  formatPrivilegedImportDiagnostics,
  generateExactPathAllowlist,
  type PrivilegedImportBoundaryConfig,
  renderAdminAllowlist,
  verifyPrivilegedImports,
} from "../../../scripts/verify-privileged-imports";

const fixtureRoot = resolve(process.cwd(), "test/fixtures/privileged-imports");

function fixtureConfig(fixture: string): PrivilegedImportBoundaryConfig {
  const root = `cases/${fixture}`;
  return {
    browserEntryPoints: [],
    ownerRules: [
      {
        boundary: "worker-runtime",
        description: "fixture worker",
        id: "worker",
        pathPrefix: `${root}/worker/`,
      },
      {
        boundary: "next-route",
        description: "fixture privileged route",
        id: "privileged-route",
        pathPrefix: `${root}/app/`,
        pathSuffix: "/route.ts",
      },
      {
        boundary: "server-only-import",
        description: "fixture server service",
        id: "server-service",
      },
    ],
    privilegedModules: [
      {
        approvedOwnerIds: ["worker", "privileged-route", "server-service"],
        description: "fixture service-role client",
        path: `${root}/admin.ts`,
        requiresServerOnlyImport: true,
      },
    ],
    sourceRoots: [root],
  };
}

function verifyFixture(fixture: string) {
  return verifyPrivilegedImports({
    config: fixtureConfig(fixture),
    projectRoot: fixtureRoot,
    tsconfigPath: "tsconfig.json",
  });
}

const allowlistRoot = "cases/explicit-allowlist";

function allowlistConfig(exactPaths: readonly string[]): PrivilegedImportBoundaryConfig {
  const base = fixtureConfig("explicit-allowlist");
  return {
    ...base,
    ownerRules: [
      ...base.ownerRules,
      {
        boundary: "explicit-allowlist",
        description: "fixture service-role allowlist",
        exactPaths,
        id: "admin-client-allowlist",
      },
    ],
    privilegedModules: [
      {
        approvedOwnerIds: ["worker", "admin-client-allowlist"],
        description: "fixture service-role client",
        path: `${allowlistRoot}/admin.ts`,
        remediation: "Add a reviewed entry to the fixture allowlist file.",
        requiresServerOnlyImport: true,
      },
    ],
  };
}

function verifyAllowlist(exactPaths: readonly string[]) {
  return verifyPrivilegedImports({
    config: allowlistConfig(exactPaths),
    projectRoot: fixtureRoot,
    tsconfigPath: "tsconfig.json",
  });
}

const exactAllowlist = [
  `${allowlistRoot}/app/api/jobs/route.ts`,
  `${allowlistRoot}/server/allowlisted.ts`,
  `${allowlistRoot}/server/server-only-importer.ts`,
];

describe("explicit service-role allowlist", () => {
  it("accepts allowlisted importers and worker-runtime importers", () => {
    expect(verifyAllowlist(exactAllowlist)).toEqual([]);
  });

  it("rejects a new importer that only adds server-only, pointing to the allowlist", () => {
    const diagnostics = verifyAllowlist(
      exactAllowlist.filter((path) => !path.endsWith("server-only-importer.ts")),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      approvedOwners: ["fixture worker", "fixture service-role allowlist"],
      code: "unapproved-owner",
      from: `${allowlistRoot}/server/server-only-importer.ts`,
      to: `${allowlistRoot}/admin.ts`,
    });
    expect(diagnostics[0]?.message).toContain(
      "Add a reviewed entry to the fixture allowlist file.",
    );
  });

  it("rejects a route handler that is not allowlisted", () => {
    const diagnostics = verifyAllowlist(
      exactAllowlist.filter((path) => !path.endsWith("route.ts")),
    );

    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "unapproved-owner",
        from: `${allowlistRoot}/app/api/jobs/route.ts`,
      }),
    ]);
  });

  it("fails on stale entries for removed, type-only, and already-covered modules", () => {
    const diagnostics = verifyAllowlist(
      [
        ...exactAllowlist,
        `${allowlistRoot}/server/removed.ts`,
        `${allowlistRoot}/server/type-only.ts`,
        `${allowlistRoot}/worker/process.ts`,
      ].sort(),
    );

    expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.from])).toEqual([
      ["stale-allowlist-entry", `${allowlistRoot}/server/removed.ts`],
      ["stale-allowlist-entry", `${allowlistRoot}/server/type-only.ts`],
      ["stale-allowlist-entry", `${allowlistRoot}/worker/process.ts`],
    ]);
    expect(diagnostics[0]?.message).toContain("Remove this stale entry");
  });

  it("requires a sorted, duplicate-free list", () => {
    const diagnostics = verifyAllowlist([...exactAllowlist].reverse());

    expect(diagnostics).toEqual([expect.objectContaining({ code: "invalid-config" })]);
    expect(diagnostics[0]?.message).toContain("sorted and without duplicates");
  });

  it("generates exactly the list the check enforces", () => {
    const generated = generateExactPathAllowlist({
      config: allowlistConfig([]),
      ownerId: "admin-client-allowlist",
      projectRoot: fixtureRoot,
      tsconfigPath: "tsconfig.json",
    });

    expect(generated).toEqual(exactAllowlist);
    expect(renderAdminAllowlist(generated)).toContain(
      `export const privilegedAdminClientAllowlist = [\n  "${exactAllowlist[0]}",\n`,
    );
  });
});

describe("privileged import boundary verifier", () => {
  it("reports an indirect aliased browser path and its forbidden edge", () => {
    const diagnostics = verifyFixture("indirect-alias");

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "client-reachability",
      from: "cases/indirect-alias/bridge.ts",
      to: "cases/indirect-alias/admin.ts",
    });
    expect(formatPrivilegedImportDiagnostics(diagnostics)).toContain(
      "cases/indirect-alias/client.ts -> cases/indirect-alias/bridge.ts -> cases/indirect-alias/admin.ts",
    );
    expect(diagnostics[0]?.message).toContain("fixture server service");
  });

  it("allows erased type-only imports", () => {
    expect(verifyFixture("type-only")).toEqual([]);
  });

  it("does not accept an erased server-only import as a privileged boundary", () => {
    const diagnostics = verifyFixture("type-only-boundary");

    expect(diagnostics).toHaveLength(2);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "missing-server-only-boundary",
          from: "cases/type-only-boundary/admin.ts",
        }),
        expect.objectContaining({
          code: "unapproved-owner",
          from: "cases/type-only-boundary/shared.ts",
          to: "cases/type-only-boundary/admin.ts",
        }),
      ]),
    );
  });

  it("rejects a mixed type-and-value import from a client module", () => {
    const diagnostics = verifyFixture("mixed-type-value");

    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "unapproved-owner",
      "client-reachability",
    ]);
  });

  it("inspects dynamic imports that include import options", () => {
    const diagnostics = verifyFixture("dynamic-import-options");

    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "unapproved-owner",
      "client-reachability",
    ]);
    expect(diagnostics[0]).toMatchObject({
      from: "cases/dynamic-import-options/client.ts",
      to: "cases/dynamic-import-options/admin.ts",
    });
  });

  it("rejects direct service-role imports without an approved owner boundary", () => {
    const diagnostics = verifyFixture("invalid-owner");

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      approvedOwners: ["fixture worker", "fixture privileged route", "fixture server service"],
      code: "unapproved-owner",
      from: "cases/invalid-owner/shared.ts",
      line: 1,
      to: "cases/invalid-owner/admin.ts",
    });
  });

  it("rejects a privileged module without a direct server-only boundary", () => {
    const diagnostics = verifyFixture("missing-boundary");

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "missing-server-only-boundary",
      from: "cases/missing-boundary/admin.ts",
    });
  });

  it("accepts declared worker, route, and server-service seams", () => {
    expect(verifyFixture("valid-seams")).toEqual([]);
  });

  it("reports every forbidden edge that one client module reaches", () => {
    const diagnostics = verifyFixture("parallel-edges");

    expect(diagnostics.map(({ code, from, to }) => ({ code, from, to }))).toEqual(
      ["bridge-a", "bridge-b"].map((bridge) => ({
        code: "client-reachability",
        from: `cases/parallel-edges/${bridge}.ts`,
        to: "cases/parallel-edges/admin.ts",
      })),
    );
    expect(diagnostics[1]?.message).toContain(
      "cases/parallel-edges/client.ts -> cases/parallel-edges/bridge-b.ts -> cases/parallel-edges/admin.ts",
    );
  });
});
