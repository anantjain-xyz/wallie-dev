import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Sources that import `vitest`, a devDependency, or `ws`, which only other packages declare. */
const SOURCES = {
  "dev-dynamic": `export const load = () => import("vitest");`,
  "dev-static": `import { it } from "vitest";\nexport const value = it;`,
  "dev-type": `import type { it } from "vitest";\nexport type Value = typeof it;`,
  "dev-type-expression": `export type Value = typeof import("vitest");`,
  "production-static": `import { z } from "zod";\nexport const value = z;`,
  "undeclared-dynamic": `export const load = () => import("ws");`,
  "undeclared-static": `import ws from "ws";\nexport const value = ws;`,
  "workerd-static": `import { env } from "cloudflare:workers";\nexport const value = env;`,
};

describe("the no-dev-dependencies-at-runtime rule", () => {
  let directory: string;
  beforeAll(() => {
    // Packages and their kinds are looked up from the importing file, so it must be in the checkout.
    mkdirSync(".wallie", { recursive: true });
    directory = mkdtempSync(join(".wallie", "layering-"));
    for (const [name, source] of Object.entries(SOURCES)) {
      writeFileSync(join(directory, `${name}.ts`), source);
    }
  });
  afterAll(() => rmSync(directory, { force: true, recursive: true }));

  it("rejects an undeclared package, and a dev-only one unless only its types are used", () => {
    const { stderr, stdout } = spawnSync(
      join("node_modules", ".bin", "depcruise"),
      [directory, "--config", ".dependency-cruiser.mjs", "--output-type", "json"],
      { encoding: "utf8" },
    );
    expect(stderr).toBe("");
    const { summary } = JSON.parse(stdout) as {
      summary: { violations: { from: string; rule: { name: string } }[] };
    };
    const rejected = summary.violations.map(({ from, rule }) => [
      rule.name,
      from.slice(directory.length + 1, -".ts".length),
    ]);
    expect(rejected.sort()).toEqual(
      ["dev-dynamic", "dev-static", "undeclared-dynamic", "undeclared-static"].map((name) => [
        "no-dev-dependencies-at-runtime",
        name,
      ]),
    );
  }, 60_000);
});
