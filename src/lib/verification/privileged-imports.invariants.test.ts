import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { privilegedAdminClientAllowlist } from "../../../scripts/privileged-admin-allowlist";
import { privilegedImportBoundaryConfig } from "../../../scripts/privileged-import-boundaries.config";
import { verifyPrivilegedImports } from "../../../scripts/verify-privileged-imports";

const adminModule = "src/lib/supabase/admin.ts";
const allowlist: readonly string[] = privilegedAdminClientAllowlist;
type Importer = { importsAdmin: "no" | "type" | "value"; path: string; source: string };

/** Runs the shipped boundary config over a project made of the generated modules. */
function verifyProject(importers: readonly Importer[]) {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), "wallie-privileged-imports-")));
  try {
    const files: Record<string, string> = {
      "src/env/server.ts": 'import "server-only";\nexport const env = 1;\n',
      "src/lib/secrets/crypto.ts": 'import "server-only";\nexport const encrypt = 1;\n',
      "src/lib/supabase/browser.ts": "export const browser = 1;\n",
      [adminModule]:
        'import "server-only";\nexport type Admin = 1;\nexport const admin: Admin = 1;\nexport default admin;\n',
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          module: "esnext",
          moduleResolution: "bundler",
          noLib: true,
          paths: { "@/*": ["./src/*"] },
          types: [],
        },
        include: ["src/**/*", "cloudflare/**/*"],
      }),
      ...Object.fromEntries(importers.map(({ path, source }) => [path, source])),
    };
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(projectRoot, path)), { recursive: true });
      writeFileSync(join(projectRoot, path), source);
    }
    return verifyPrivilegedImports({ config: privilegedImportBoundaryConfig, projectRoot });
  } finally {
    rmSync(projectRoot, { force: true, recursive: true });
  }
}

const importForm = fc.constantFrom(
  { importsAdmin: "value", source: 'import { admin } from "@/lib/supabase/admin";\nvoid admin;' },
  { importsAdmin: "value", source: 'import admin from "@/lib/supabase/admin";\nvoid admin;' },
  { importsAdmin: "value", source: 'import * as db from "@/lib/supabase/admin";\nvoid db;' },
  { importsAdmin: "value", source: 'import "@/lib/supabase/admin";' },
  { importsAdmin: "value", source: 'export { admin } from "@/lib/supabase/admin";' },
  { importsAdmin: "value", source: 'export * from "@/lib/supabase/admin";' },
  { importsAdmin: "value", source: 'export const load = () => import("@/lib/supabase/admin");' },
  { importsAdmin: "value", source: 'export const db = require("@/lib/supabase/admin");' },
  {
    importsAdmin: "value",
    source:
      'import { type Admin, admin } from "@/lib/supabase/admin";\nexport const a: Admin = admin;',
  },
  {
    importsAdmin: "type",
    source: 'import type { Admin } from "@/lib/supabase/admin";\nexport type A = Admin;',
  },
  { importsAdmin: "type", source: 'export type { Admin } from "@/lib/supabase/admin";' },
  { importsAdmin: "type", source: 'export type A = import("@/lib/supabase/admin").Admin;' },
  { importsAdmin: "no", source: "export const nothing = 1;" },
) as fc.Arbitrary<Pick<Importer, "importsAdmin" | "source">>;

const segment = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const path = fc.oneof(
  segment.map((name) => `src/app/api/${name}/route.ts`),
  segment.map((name) => `src/lib/${name}/server.ts`),
  segment.map((name) => `src/features/${name}/data.ts`),
  segment.map((name) => `src/worker/${name}.ts`),
  segment.map((name) => `src/workers/${name}.ts`),
  segment.map((name) => `cloudflare/${name}.ts`),
  fc.constantFrom(...allowlist),
  fc.constantFrom(...allowlist).map((listed) => listed.replace(/\.tsx?$/, "-copy.ts")),
);
const importers = fc
  .uniqueArray(fc.record({ form: importForm, path, serverOnly: fc.boolean() }), {
    maxLength: 40,
    minLength: 30,
    selector: (importer) => importer.path,
  })
  .map((list) =>
    list.map(({ form, path, serverOnly }) => ({
      importsAdmin: form.importsAdmin,
      path,
      source: `${serverOnly ? 'import "server-only";\n' : ""}${form.source}\n`,
    })),
  );

describe("service-role client import boundary", () => {
  // Fix: 51c372aa (#1151)
  it("rejects exactly the value importers of the admin client that are neither worker modules nor allowlisted by path", () => {
    fc.assert(
      fc.property(importers, (list) => {
        const rejected = verifyProject(list)
          .filter(({ code, to }) => code === "unapproved-owner" && to === adminModule)
          .map(({ from }) => from);
        const expected = list
          .filter(
            ({ importsAdmin, path }) =>
              importsAdmin === "value" &&
              !/^(?:src\/worker|cloudflare)\//.test(path) &&
              !allowlist.includes(path),
          )
          .map(({ path }) => path);
        expect(rejected.sort()).toEqual(expected.sort());
      }),
      { numRuns: 8 },
    );
  });

  // Fix: 51c372aa (#1151)
  it("reports exactly the allowlist entries whose module does not value-import the admin client as stale", () => {
    fc.assert(
      fc.property(importers, (list) => {
        const stale = verifyProject(list)
          .filter(({ code }) => code === "stale-allowlist-entry")
          .map(({ from }) => from);
        const needed = new Set(
          list.filter(({ importsAdmin }) => importsAdmin === "value").map(({ path }) => path),
        );
        expect(stale).toEqual(allowlist.filter((listed) => !needed.has(listed)));
      }),
      { numRuns: 8 },
    );
  });
});
